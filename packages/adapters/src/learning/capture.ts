import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockManagedOrganization,
  Prisma,
  runAsSystemInTransaction,
  withTransactionRetry,
} from "@rakazo/db";
import type { Change, Partition, Principal } from "./capture-fragments.js";
import { captureFragments } from "./capture-fragments.js";
import { deferHistory, historyPage, historyWindow, saveHistory } from "./history.js";
import { authorizeLearningEvents } from "./policy.js";

type Tx = Prisma.TransactionClient;
type Scope = Principal & Partition;
type Link = { id: string; changeId: string; fragmentId: string };
export const learningPageSize = 100;

function partition({ spaceId, organizationId, revision, kind }: Scope) {
  return Prisma.sql`"spaceId" = ${spaceId} AND "organizationId" = ${organizationId}
    AND "policyRevision" = ${revision} AND kind = ${kind}`;
}

async function authorized<T>(
  prisma: PrismaClient,
  expected: Partition,
  work: (tx: Tx, scope: Scope) => Promise<T>,
) {
  const context = currentDbContext();
  if (context?.kind !== "tenant") throw new IsolationError();
  const { userId, spaceId } = context;
  const { revision, connectionId, kind } = expected;
  return withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const organizationId = await lockManagedOrganization(tx, { spaceId, userId });
        if (!organizationId) throw new IsolationError();
        const [allowed] = await tx.$queryRaw<{ revision: number }[]>`
        SELECT p.revision FROM learning_policies p
        JOIN spaces s ON s.id=p."spaceId" AND s."organizationId"=p."organizationId"
        JOIN space_members sm ON sm."spaceId"=s.id AND sm."organizationId"=s."organizationId"
        JOIN "user" u ON u.id=sm."userId"
        WHERE s.id=${spaceId} AND sm."userId"=${userId} AND p."organizationId"=${organizationId}
          AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL AND u."deactivatedAt" IS NULL
          AND p.enabled AND p.revision=${revision} AND p."connectionId"=${connectionId}
          AND CASE ${kind}::text WHEN 'conversation' THEN p.conversations
            WHEN 'document' THEN p.documents WHEN 'memory' THEN p.memories ELSE false END
        FOR SHARE OF p, s, sm`;
        if (!allowed) throw new IsolationError();
        return work(tx, { userId, spaceId, organizationId, revision, connectionId, kind });
      },
      { isolationLevel: "RepeatableRead" },
    ),
  );
}

function principal({ organizationId, spaceId, userId }: Scope): Principal {
  return { organizationId, spaceId, userId };
}

/** The history checkpoint and registrations commit together, even on an empty page. */
export async function backfillLearning(prisma: PrismaClient, expected: Partition) {
  let generation: bigint | undefined;
  try {
    return await authorized(prisma, expected, async (tx, scope) => {
      generation = undefined;
      if (!(await authorizeLearningEvents(scope, [])(principal(scope), tx)))
        throw new IsolationError();
      const window = await historyWindow(tx, scope);
      if (!window) return { registered: 0, more: false };
      generation = window.generation;
      const where = partition(scope);
      const { ids, next } = await historyPage(tx, scope, where, window, learningPageSize);
      const registered = ids.length ? await registerHistory(tx, scope, ids) : 0;
      await saveHistory(tx, scope, where, window, next);
      return { registered, more: next !== null };
    });
  } catch (error) {
    const failed = generation;
    if (failed !== undefined && !(error instanceof IsolationError)) {
      await authorized(prisma, expected, async (tx, scope) => {
        if (!(await authorizeLearningEvents(scope, [])(principal(scope), tx)))
          throw new IsolationError();
        await deferHistory(tx, scope, partition(scope), failed);
      });
    }
    throw error;
  }
}

async function registerHistory(tx: Tx, { kind, spaceId, revision }: Scope, ids: string[]) {
  // An edit racing a history read must either invalidate the new link or force a retry.
  if (kind === "conversation")
    await tx.$queryRaw`SELECT id FROM messages WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  else if (kind === "document")
    await tx.$queryRaw`SELECT id FROM doc_items WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  else
    await tx.$queryRaw`SELECT id FROM memory_documents WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  return runAsSystemInTransaction(
    tx,
    "register authorized learning history references",
    async () => {
      const rows = await tx.$queryRaw<{ added: boolean }[]>`
        SELECT learning_register(${kind}, ${spaceId}, ref, ${revision}::integer) AS added
        FROM unnest(${ids}::text[]) AS ref`;
      return rows.filter((row) => row.added).length;
    },
  );
}

function liveChanges(scope: Scope) {
  return Prisma.sql`SELECT id::text, "objectId", "parentId", "position", "replyToId", "businessAt"
    FROM learning_changes WHERE ${partition(scope)}
    AND "invalidatedAt" IS NULL AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')`;
}

function insertFragments(
  scope: Scope,
  fragments: Awaited<ReturnType<typeof captureFragments>>["fragments"],
) {
  return Prisma.sql`INSERT INTO learning_sources
    ("spaceId","organizationId","policyRevision","changeId","fragmentId","caseKey","lineageKey","startOffset","endOffset")
    SELECT ${scope.spaceId},${scope.organizationId},${scope.revision}::integer,
      f."changeId",f."fragmentId",f."caseKey",f."lineageKey",f."startOffset",f."endOffset"
    FROM jsonb_to_recordset(${JSON.stringify(fragments)}::jsonb)
      AS f("changeId" uuid,"fragmentId" text,"caseKey" text,"lineageKey" text,"startOffset" integer,"endOffset" integer)
    RETURNING id::text, "changeId"::text, "fragmentId"`;
}

/** One contiguous page per transaction. Invalidated and expired references are terminal skips. */
export function captureLearningChanges(
  prisma: PrismaClient,
  expected: Partition,
  budget = learningPageSize,
) {
  return authorized(prisma, expected, async (tx, scope) => {
    if (!Number.isSafeInteger(budget) || budget < 1 || budget > learningPageSize)
      throw new ClientError("BAD_REQUEST", "Invalid learning page size.");
    const where = partition(scope);
    const [cursor] = await tx.$queryRaw<{ completed: bigint; issued: bigint }[]>`
      SELECT completed, issued FROM learning_cursors WHERE ${where} FOR UPDATE`;
    if (!cursor || cursor.completed === cursor.issued) {
      return { links: [], more: false, processed: 0 };
    }
    const first = cursor.completed + 1n;
    const processed = Math.min(budget, Number(cursor.issued - cursor.completed));
    const through = cursor.completed + BigInt(processed);
    const range = Prisma.sql`sequence BETWEEN ${first} AND ${through}`;
    const changes = await tx.$queryRaw<Change[]>`
      ${liveChanges(scope)} AND ${range} ORDER BY sequence FOR UPDATE`;
    const { fragments } = await captureFragments(tx, principal(scope), scope, changes);
    // A tenant cannot see tombstones. Touch only the locked partition's metadata
    // under system scope and insist that the full sequence range actually exists.
    const links = await runAsSystemInTransaction(
      tx,
      "finish a contiguous learning capture page",
      async () => {
        const inserted = fragments.length
          ? await tx.$queryRaw<Link[]>(insertFragments(scope, fragments))
          : [];
        const count = await tx.$executeRaw`
        UPDATE learning_changes SET "processedAt"=clock_timestamp() AT TIME ZONE 'UTC'
        WHERE ${where} AND ${range} AND "processedAt" IS NULL
          AND (id=ANY(${changes.map((row) => row.id)}::uuid[]) OR "invalidatedAt" IS NOT NULL
            OR "expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC'))`;
        if (count !== processed || inserted.length !== fragments.length) throw new IsolationError();
        const advanced = await tx.$executeRaw`
        UPDATE learning_cursors SET completed=${through} WHERE ${where} AND completed=${cursor.completed}`;
        if (advanced !== 1) throw new IsolationError();
        return inserted;
      },
    );
    return { links, more: through < cursor.issued, processed };
  });
}

/** Re-authorize the entire selected set before compilation, review or accepting a late result.
 * Use the transaction variant to bind the check to the downstream write. */
export async function checkLearningLinks(tx: Tx, expected: Partition, ids: readonly string[]) {
  const context = currentDbContext();
  if (context?.kind !== "tenant" || !ids.length || new Set(ids).size !== ids.length)
    throw new IsolationError();
  const { spaceId, userId } = context;
  const organizationId = await lockManagedOrganization(tx, { spaceId, userId });
  if (!organizationId) throw new IsolationError();
  const scope = { ...expected, organizationId, spaceId, userId };
  const links = await tx.$queryRaw<Link[]>`
    SELECT s.id::text, s."changeId"::text, s."fragmentId" FROM learning_sources s
    JOIN learning_changes c ON s."changeId"=c.id
    JOIN learning_policies p ON p."spaceId"=c."spaceId" AND p."organizationId"=c."organizationId"
    JOIN spaces sp ON sp.id=p."spaceId"
    JOIN space_members sm ON sm."spaceId"=sp.id AND sm."userId"=${userId}
    JOIN "user" u ON u.id=sm."userId"
    WHERE s.id=ANY(${[...ids]}::uuid[]) AND s."spaceId"=${spaceId} AND s."organizationId"=${organizationId}
      AND sp."pausedAt" IS NULL AND sp."deletingAt" IS NULL AND u."deactivatedAt" IS NULL
      AND c."invalidatedAt" IS NULL AND c."processedAt" IS NOT NULL AND c.kind=${scope.kind}
      AND c."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AND c."policyRevision"=p.revision
      AND p.enabled AND p.revision=${scope.revision} AND p."connectionId"=${scope.connectionId}
    ORDER BY c.sequence,s."startOffset" FOR SHARE OF p,sp,sm,c,s`;
  if (links.length !== ids.length) throw new IsolationError();
  const changeIds = [...new Set(links.map((link) => link.changeId))];
  if (changeIds.length > learningPageSize)
    throw new ClientError("BAD_REQUEST", "Split the learning evidence batch.");
  const changes = await tx.$queryRaw<Change[]>`
    ${liveChanges(scope)} AND id=ANY(${changeIds}::uuid[]) ORDER BY sequence`;
  const { events, fragments } = await captureFragments(tx, principal(scope), scope, changes);
  const current = new Map(fragments.map((row) => [row.fragmentId, row.changeId]));
  // One event gives the compiler the entire source, so a partial fragment set is unsafe.
  if (
    links.length !== fragments.length ||
    links.some((link) => current.get(link.fragmentId) !== link.changeId)
  )
    throw new IsolationError();
  return {
    actor: principal(scope),
    revision: scope.revision,
    connectionId: scope.connectionId,
    events,
    links,
  };
}
