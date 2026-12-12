import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest } from "@rakazo/adapters/learning";
import type { Actor } from "@rakazo/contracts";
import { appContract } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError, withTransactionRetry } from "@rakazo/db";
import { z } from "zod";

type User = Pick<Actor, "spaceId" | "userId">;
const contract = appContract.assets.catalog["~orpc"];
const input = contract.inputSchema!;
const published = contract.outputSchema!.shape.items.element.shape;
const publication = z.object({
  publicationId: published.publicationId,
  editionId: published.editionId,
  revisionId: published.revisionId,
  kind: published.kind,
  version: published.version,
  audience: published.audience,
  publishedAt: z.date(),
  validFrom: z.date().nullable(),
  validUntil: z.date().nullable(),
  contentDigest: published.contentDigest,
});

function invalid(): never {
  throw new ClientError("BAD_REQUEST", "Invalid learning catalog query.");
}

function paging({ spaceId, userId }: User, { kind, cursor }: z.infer<typeof input>) {
  // A cursor positions the next query only. Its publication may since have been withdrawn.
  function encode({ publishedAt, publicationId }: { publishedAt: Date; publicationId: string }) {
    const position = `${publishedAt.getTime()}.${Buffer.from(publicationId).toString("base64url")}`;
    return `${position}.${digest("learning-catalog-v1", spaceId, userId, kind, position)}`;
  }
  if (!cursor) return { encode, time: null, key: null };
  const [timestamp, encoded] = cursor.split(".");
  const publishedAt = new Date(Number(timestamp));
  const publicationId = Buffer.from(encoded ?? "", "base64url").toString();
  if (
    !Number.isFinite(publishedAt.getTime()) ||
    !published.publicationId.safeParse(publicationId).success ||
    cursor !== encode({ publishedAt, publicationId })
  )
    invalid();
  return { encode, time: publishedAt.toISOString(), key: publicationId };
}

async function read(
  tx: Prisma.TransactionClient,
  actor: User,
  { kind, limit = 20 }: z.infer<typeof input>,
  { encode, time, key }: ReturnType<typeof paging>,
) {
  async function visible() {
    const rows = await tx.$queryRaw<unknown[]>`
      SELECT "publicationId", "editionId", "revisionId", kind, version, audience,
             "publishedAt", "validFrom", "validUntil", "contentDigest"
      FROM public.learning_catalog()
      WHERE current_setting('app.space_id', true) = ${actor.spaceId}
        AND current_setting('app.user_id', true) = ${actor.userId}
        AND (${kind ?? null}::text IS NULL OR kind = ${kind ?? null})
        AND (${time}::timestamp IS NULL OR ("publishedAt", "publicationId" COLLATE "C")
             < (${time}::timestamp, ${key}::text))
      ORDER BY "publishedAt" DESC, "publicationId" COLLATE "C" DESC
      LIMIT ${limit + 1}`;
    return publication.array().parse(rows);
  }

  const before = await visible();
  const page = before.slice(0, limit);
  if (!page.length) return { items: [], nextCursor: null };
  // Managers can preview unpublished editions under RLS. Only decrypt the catalog's page.
  const editions = await tx.learningAssetEdition.findMany({
    where: { id: { in: page.map((row) => row.editionId) } },
    select: { id: true, revisionId: true, kind: true, contentDigest: true, content: true },
  });
  const byId = new Map(editions.map((edition) => [edition.id, edition]));
  const items = page.map((row) => {
    const edition = byId.get(row.editionId);
    if (
      !edition ||
      edition.revisionId !== row.revisionId ||
      edition.kind !== row.kind ||
      edition.contentDigest !== row.contentDigest ||
      !published.redactedEdition.safeParse(edition.content).success ||
      createHash("sha256").update(edition.content).digest("hex") !== row.contentDigest
    )
      throw new IsolationError();
    return {
      ...row,
      decision: "approve" as const,
      status: "published" as const,
      publishedAt: row.publishedAt.toISOString(),
      validFrom: row.validFrom?.toISOString() ?? null,
      validUntil: row.validUntil?.toISOString() ?? null,
      withdrawnAt: null,
      redactedEdition: edition.content,
    };
  });
  // READ COMMITTED gives this check a fresh snapshot, including revocations during decryption.
  if (!isDeepStrictEqual(before, await visible())) throw new IsolationError();
  return { items, nextCursor: before.length > limit ? encode(page[limit - 1]!) : null };
}

export function learningAssetCatalog(prisma: Pick<PrismaClient, "$transaction">) {
  return async ({ spaceId, userId }: User, request: z.infer<typeof input>) => {
    const tenant = currentDbContext();
    if (
      !spaceId ||
      !userId ||
      tenant?.kind !== "tenant" ||
      tenant.spaceId !== spaceId ||
      tenant.userId !== userId
    )
      throw new IsolationError();
    const parsed = input.safeParse(request);
    if (!parsed.success) invalid();
    const actor = { spaceId, userId };
    const position = paging(actor, parsed.data);
    try {
      return await withTransactionRetry(() =>
        prisma.$transaction((tx) => read(tx, actor, parsed.data, position), {
          isolationLevel: "ReadCommitted",
        }),
      );
    } catch (error) {
      if (error instanceof IsolationError) throw new IsolationError();
      throw new ClientError("SERVICE_UNAVAILABLE", "Learning catalog unavailable.");
    }
  };
}
