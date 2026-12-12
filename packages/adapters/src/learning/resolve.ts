import { createHash } from "node:crypto";
import { disabledBuiltinToolSet, Id } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError, Prisma, withTransactionRetry } from "@rakazo/db";
import { z } from "zod";
import { editionSummary, relevance, searchTerms } from "./resolve-edition.prompt.js";
import { SEARCH_LEARNING_ASSETS } from "./search.tool-definition.js";

const id = Id.max(256).refine((value) => value.trim() === value);
const actor = z.object({ spaceId: id, userId: id, botId: id });
const kinds = z.enum(["knowledge", "experience", "memory"]);
const pin = z.object({
  bindingId: id,
  publicationId: id,
  revisionId: id,
  editionId: id,
  version: z.int32().positive(),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  kind: kinds,
  mode: z.enum(["reference", "subscribe"]),
});
const request = actor.extend({
  purpose: z.enum(["search", "recall"]),
  query: z.string().max(4096),
  kind: kinds.optional(),
  limit: z.int().positive().optional(),
});
type Actor = z.infer<typeof actor>;
type Pin = z.infer<typeof pin>;
type Tx = Prisma.TransactionClient;
type Selection = Actor & Pick<z.infer<typeof request>, "purpose" | "kind">;

/** Internal provenance for rechecks and audit. Only project title, summary, kind and version to a model. */
export type ResolvedLearningAsset = Pin & { title: string; summary: string };

const pageSize = 16;
const maxPages = 4;
const maxResults = 8;

function checkTenant(input: Actor) {
  const context = currentDbContext();
  if (
    context?.kind !== "tenant" ||
    context.spaceId !== input.spaceId ||
    context.userId !== input.userId ||
    !actor.safeParse(input).success
  )
    throw new IsolationError();
}

// The same live predicate as the SELECT policy verifies the connection's tenant, active
// membership, owned bot, exact publication, audience, validity, evidence and dependencies.
// Call it explicitly even on connections that can see unpublished editions.
async function visible(
  tx: Tx,
  target: Selection,
  filter: { ids: string[] } | { after?: { createdAt: Date; bindingId: string } },
) {
  checkTenant(target);
  const { purpose, kind } = target;
  const range =
    "ids" in filter
      ? Prisma.sql`AND b.id = ANY(${filter.ids}::text[])`
      : filter.after
        ? Prisma.sql`AND (b."createdAt", b.id) < (${filter.after.createdAt}::timestamptz, ${filter.after.bindingId})`
        : Prisma.empty;
  const rows = await tx.$queryRaw<(Pin & { createdAt: Date; disabledBuiltinTools: string[] })[]>`
    SELECT b.id AS "bindingId", b."publicationId", b."revisionId", b."editionId",
           b.version, b."contentDigest", b.kind, b.mode, b."createdAt", bot."disabledBuiltinTools"
    FROM public.learning_asset_bindings b
    JOIN public.bots bot ON bot.id = b."botId" AND bot."spaceId" = b."spaceId"
      AND bot."userId" = b."userId" AND bot."archivedAt" IS NULL
    WHERE b."spaceId" = ${target.spaceId} AND b."userId" = ${target.userId}
      AND b."botId" = ${target.botId} AND b."invalidatedAt" IS NULL
      AND b.kind = ANY(${kind ? [kind] : kinds.options}::text[])
      AND b.mode = ANY(${purpose === "recall" ? ["subscribe"] : ["reference", "subscribe"]}::text[])
      ${range}
      AND public.learning_binding_visible(b)
    ORDER BY b."createdAt" DESC, b.id DESC
    LIMIT ${"ids" in filter ? filter.ids.length : pageSize}`;
  // One bot per statement. Apply the run tool selector's normalization on every page
  // and final check. A disabled search also closes automatic access to these subscriptions.
  const disabled = rows[0]?.disabledBuiltinTools;
  if (!disabled || disabledBuiltinToolSet(disabled).has(SEARCH_LEARNING_ASSETS)) return [];
  return rows;
}

function samePin(a: Pin, b: Pin | undefined) {
  return (
    b &&
    a.bindingId === b.bindingId &&
    a.publicationId === b.publicationId &&
    a.revisionId === b.revisionId &&
    a.editionId === b.editionId &&
    a.version === b.version &&
    a.contentDigest === b.contentDigest &&
    a.kind === b.kind &&
    a.mode === b.mode
  );
}

async function stillVisible<T extends Pin>(tx: Tx, target: Selection, items: readonly T[]) {
  if (!items.length) return [];
  const rows = await visible(tx, target, { ids: items.map((item) => item.bindingId) });
  const byId = new Map(rows.map((row) => [row.bindingId, row]));
  return items.filter((item) => samePin(item, byId.get(item.bindingId)));
}

async function readEditions(tx: Tx, target: Actor, pins: Pin[]) {
  if (!pins.length) return [];
  // Prisma decrypts only the approved projection. Never load a revision or a source.
  const rows = await tx.learningAssetEdition.findMany({
    where: { id: { in: [...new Set(pins.map((item) => item.editionId))] } },
    select: { id: true, revisionId: true, kind: true, contentDigest: true, content: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return pins.flatMap((item) => {
    const row = byId.get(item.editionId);
    if (
      !row ||
      row.revisionId !== item.revisionId ||
      row.kind !== item.kind ||
      row.contentDigest !== item.contentDigest ||
      createHash("sha256").update(row.content).digest("hex") !== item.contentDigest
    )
      return [];
    const edition = editionSummary(row.content, item.kind);
    if (!edition) return [];
    const { title, summary } = edition;
    const identifiers = [
      target.spaceId,
      target.userId,
      target.botId,
      item.bindingId,
      item.publicationId,
      item.revisionId,
      item.editionId,
      item.contentDigest,
    ];
    const rendered = `${title}\n${summary}`.normalize("NFKC");
    if (identifiers.some((key) => key.length >= 8 && rendered.includes(key))) return [];
    return [{ asset: { ...item, title, summary }, edition }];
  });
}

function read(prisma: PrismaClient, action: (tx: Tx) => Promise<ResolvedLearningAsset[]>) {
  // The final statement gets a fresh snapshot even if access changed during decryption.
  return withTransactionRetry(() =>
    prisma.$transaction(action, { isolationLevel: "ReadCommitted" }),
  );
}

export async function resolveLearningAssets(
  prisma: PrismaClient,
  input: z.infer<typeof request>,
): Promise<ResolvedLearningAsset[]> {
  checkTenant(input);
  const parsed = request.safeParse(input);
  if (!parsed.success) throw new ClientError("BAD_REQUEST", "Invalid learning asset query.");
  const target = parsed.data;
  const terms = searchTerms(target.query);
  if (!terms.length) return [];
  const limit = Math.min(target.limit ?? (target.purpose === "recall" ? 3 : 5), maxResults);
  return read(prisma, async (tx) => {
    let after: { createdAt: Date; bindingId: string } | undefined;
    const ranked: { asset: ResolvedLearningAsset; score: number }[] = [];
    for (let page = 0; page < maxPages; page++) {
      const rows = await visible(tx, target, { after });
      const pins = rows.map((row) => pin.parse(row));
      for (const { asset, edition } of await readEditions(tx, target, pins)) {
        const score = relevance(terms, edition, target.purpose);
        if (score > 0) ranked.push({ asset, score });
      }
      if (rows.length < pageSize) break;
      after = rows.at(-1);
    }
    ranked.sort((a, b) => b.score - a.score);
    const current = await stillVisible(
      tx,
      target,
      ranked.map(({ asset }) => asset),
    );
    // The same edition can be both referenced and subscribed. Prefer the subscription.
    const unique = new Map<string, ResolvedLearningAsset>();
    for (const item of current) {
      if (!unique.has(item.editionId) || item.mode === "subscribe")
        unique.set(item.editionId, item);
    }
    return [...unique.values()].slice(0, limit);
  });
}

export async function revalidateLearningAssets(
  prisma: PrismaClient,
  input: Actor,
  items: readonly ResolvedLearningAsset[],
): Promise<ResolvedLearningAsset[]> {
  checkTenant(input);
  const target = { ...actor.parse(input), purpose: "search" as const };
  if (items.length > pageSize * maxPages)
    throw new ClientError("BAD_REQUEST", "Too many learning assets to revalidate.");
  // Copy only immutable identifiers before awaiting. Never reuse caller-provided text.
  const pins = items.flatMap((item) => {
    const parsed = pin.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  if (!pins.length) return [];
  return read(prisma, async (tx) => {
    const authorized = await stillVisible(tx, target, pins);
    const editions = await readEditions(tx, target, authorized);
    return stillVisible(
      tx,
      target,
      editions.map(({ asset }) => asset),
    );
  });
}
