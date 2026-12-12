import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Actor, RpcInput, RpcOutput } from "@rakazo/contracts";
import { appContract } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  LIVE_ORGANIZATION,
  withTransactionRetry,
} from "@rakazo/db";
import { z } from "zod";

type User = Pick<Actor, "spaceId" | "userId">;
type Tx = Prisma.TransactionClient;
type Target = RpcInput<"assets/previewReference">;
type Receipt = RpcOutput<"assets/reference">;
type Kind = Receipt["kind"];
const assets = appContract.assets;
const kinds = z.enum(["knowledge", "memory", "experience"]);
const edition = z.object({ kind: kinds, title: z.string().min(1) });
const ttl = 5 * 60 * 1000;

function conflict(): never {
  throw new ClientError("CONFLICT", "Refresh the public edition and confirm the target again.");
}
function invalid(): never {
  throw new ClientError("BAD_REQUEST", "Invalid reference request.");
}
function sign(key: string | undefined, ...parts: unknown[]) {
  if (!key) throw new ClientError("SERVICE_UNAVAILABLE", "Reference preview unavailable.");
  return createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
}
function matches(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function title(kind: Kind, digest: string, content: string) {
  if (createHash("sha256").update(content).digest("hex") !== digest) throw new IsolationError();
  const parsed = edition.parse(JSON.parse(content));
  if (parsed.kind !== kind) throw new IsolationError();
  return parsed.title;
}

async function preview(tx: Tx, actor: User, { pin, botId, mode }: Target) {
  if (
    botId !== null &&
    !(await tx.bot.findFirst({
      where: { ...actor, id: botId, archivedAt: null },
      select: { id: true },
    }))
  )
    throw new IsolationError();
  // Candidate access and catalog access are different. Verify the exact publication.
  const [row] = await tx.$queryRaw<{ kind: string; dependencies: number | null }[]>`
    SELECT kind, public.learning_reference_dependencies("editionId") AS dependencies
    FROM public.learning_catalog()
    WHERE "publicationId" = ${pin.publicationId} AND "editionId" = ${pin.editionId}
      AND "revisionId" = ${pin.revisionId} AND version = ${pin.version}::int
      AND "contentDigest" = ${pin.contentDigest}`;
  if (!row || row.dependencies === null) throw new IsolationError();
  const kind = kinds.safeParse(row.kind).data;
  if (!kind) throw new IsolationError();
  const item = await tx.learningAssetEdition.findFirst({
    where: {
      id: pin.editionId,
      revisionId: pin.revisionId,
      kind,
      contentDigest: pin.contentDigest,
    },
    select: { content: true },
  });
  if (!item) throw new IsolationError();
  return {
    pin,
    botId,
    mode,
    kind,
    title: title(kind, pin.contentDigest, item.content),
    dependencyCount: row.dependencies,
  };
}

const selection = {
  id: true,
  publicationId: true,
  revisionId: true,
  editionId: true,
  version: true,
  contentDigest: true,
  kind: true,
  botId: true,
  mode: true,
  createdAt: true,
  edition: { select: { content: true } },
} satisfies Prisma.LearningAssetBindingSelect;
type Row = Prisma.LearningAssetBindingGetPayload<{ select: typeof selection }>;

function receipt(row: Row): Receipt {
  const {
    id: bindingId,
    publicationId,
    revisionId,
    editionId,
    version,
    contentDigest,
    botId,
    mode,
    createdAt,
  } = row;
  const kind = kinds.safeParse(row.kind).data;
  if (!kind) throw new IsolationError();
  if (mode !== "reference" && mode !== "subscribe") throw new IsolationError();
  return {
    bindingId,
    pin: { publicationId, revisionId, editionId, version, contentDigest },
    botId,
    mode,
    kind,
    title: title(kind, contentDigest, row.edition.content),
    createdAt: createdAt.toISOString(),
  };
}

export function learningReferences(
  prisma: Pick<PrismaClient, "$transaction">,
  key: string | undefined,
) {
  async function run<T>(
    user: User,
    action: (tx: Tx, actor: User, organizationId: string) => Promise<T>,
  ) {
    const { spaceId, userId } = user;
    const actor = { spaceId, userId };
    const bound = currentDbContext();
    if (bound?.kind !== "tenant" || bound.spaceId !== spaceId || bound.userId !== userId)
      throw new IsolationError();
    try {
      return await withTransactionRetry(() =>
        prisma.$transaction(
          async (tx) => {
            const member = await tx.spaceMember.findFirst({
              where: {
                ...actor,
                space: { pausedAt: null, deletingAt: null, organization: LIVE_ORGANIZATION },
                member: { role: { not: "guest" }, user: { deactivatedAt: null } },
              },
              select: { organizationId: true },
            });
            if (!member) throw new IsolationError();
            return action(tx, actor, member.organizationId);
          },
          { isolationLevel: "ReadCommitted" },
        ),
      );
    } catch (error) {
      if (error instanceof IsolationError || error instanceof ClientError) throw error;
      if (error instanceof z.ZodError) invalid();
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        ["P2002", "P2003", "P2004", "P2025", "P2034"].includes(String(error.code))
      )
        conflict();
      throw new ClientError("SERVICE_UNAVAILABLE", "Public references unavailable.");
    }
  }

  function token(actor: User, details: Awaited<ReturnType<typeof preview>>, expires: number) {
    return `${String(expires)}.${sign(key, "reference-v1", actor, details, expires)}`;
  }
  function cursor(actor: User, time: number, id: string, botId?: string) {
    return [
      time,
      Buffer.from(id).toString("base64url"),
      sign(key, "references-v1", actor, time, id, botId),
    ].join(".");
  }
  return {
    previewReference(user: User, input: Target) {
      return run(user, async (tx, actor) => {
        const target = assets.previewReference["~orpc"].inputSchema!.parse(input);
        const details = await preview(tx, actor, target);
        const expires = Date.now() + ttl;
        return {
          ...details,
          previewKey: token(actor, details, expires),
          expiresAt: new Date(expires).toISOString(),
        };
      });
    },
    reference(user: User, input: RpcInput<"assets/reference">) {
      return run(user, async (tx, actor, organizationId) => {
        const data = assets.reference["~orpc"].inputSchema!.parse(input);
        const details = await preview(tx, actor, data);
        const { previewKey, requestId, botId, pin, mode } = data;
        const expires = Number(previewKey.split(".")[0]);
        if (
          !Number.isSafeInteger(expires) ||
          expires <= Date.now() ||
          expires > Date.now() + ttl ||
          !matches(token(actor, details, expires), previewKey)
        )
          conflict();
        const request = { ...actor, organizationId, requestId };
        const intent = { ...pin, botId, mode, kind: details.kind };
        // A concurrent retry waits for the original transaction, then reads its
        // receipt. A reused request key or a removed receipt cannot change intent.
        await tx.learningAssetBinding.createMany({
          data: [{ ...request, ...intent }],
          skipDuplicates: true,
        });
        const row = await tx.learningAssetBinding.findFirst({
          where: { ...request, ...intent },
          select: selection,
        });
        if (!row) conflict();
        return receipt(row);
      });
    },
    references(user: User, input: RpcInput<"assets/references">) {
      return run(user, async (tx, actor) => {
        const {
          limit = 20,
          cursor: offset,
          botId,
        } = assets.references["~orpc"].inputSchema!.parse(input);
        const where: Prisma.LearningAssetBindingWhereInput = {
          ...actor,
          ...(botId ? { botId } : {}),
          mode: { in: ["reference", "subscribe"] },
        };
        if (offset) {
          const [stamp, encoded] = offset.split(".");
          const time = Number(stamp);
          const id = Buffer.from(encoded ?? "", "base64url").toString();
          if (
            !Number.isSafeInteger(time) ||
            !id ||
            !matches(cursor(actor, time, id, botId), offset)
          )
            invalid();
          const createdAt = new Date(time);
          where.OR = [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }];
        }
        const rows = await tx.learningAssetBinding.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
          select: selection,
        });
        const items = rows.slice(0, limit).map(receipt);
        // Recheck after edition decryption. A withdrawal or target change must
        // not leak even a cached title across the two READ COMMITTED statements.
        if (items.length) {
          const visible = await tx.learningAssetBinding.count({
            where: { ...actor, id: { in: items.map(({ bindingId }) => bindingId) } },
          });
          if (visible !== items.length) throw new IsolationError();
        }
        const last = rows[limit - 1];
        return {
          items,
          nextCursor:
            rows.length > limit && last
              ? cursor(actor, last.createdAt.getTime(), last.id, botId)
              : null,
        };
      });
    },
    unbind(user: User, input: RpcInput<"assets/unbind">) {
      return run(user, async (tx, actor) => {
        const { bindingId } = assets.unbind["~orpc"].inputSchema!.parse(input);
        await tx.$executeRaw`SELECT public.learning_unbind(id) FROM public.learning_asset_bindings
          WHERE id=${bindingId} AND "spaceId"=${actor.spaceId} AND "userId"=${actor.userId}
            AND mode IN ('reference','subscribe')`;
        return { removed: true as const };
      });
    },
  };
}
