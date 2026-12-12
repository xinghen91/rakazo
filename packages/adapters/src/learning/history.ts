import { IsolationError, Prisma } from "@rakazo/db";
import type { Partition, Principal } from "./capture-fragments.js";

type Scope = Partition & Principal;
type Tx = Prisma.TransactionClient;
type Checkpoint = {
  now: Date;
  fingerprint: string;
  historyScope: string | null;
  historyThrough: Date | null;
  historyAt: Date | null;
  historyObjectId: string | null;
  historyCompletedAt: Date | null;
  historyRetryAt: Date | null;
  historyGeneration: bigint | null;
};
type Reference = { objectId: string; businessAt: Date; missing: boolean };

// Scope changes can invalidate old evidence without changing businessAt. Use only
// container metadata as a rescan hint, never as a grant. In particular, a thread's
// xmin changes on every send, so fingerprint its routing fields, not its row version.
function containers({ kind, spaceId }: Scope) {
  if (kind === "document")
    return Prisma.sql`SELECT bit_xor(hashtextextended(l.id || ':' || l.xmin::text, 0))
      FROM doc_libraries l WHERE l."spaceId"=${spaceId} AND l."privateOwnerId" IS NULL`;
  const bots = Prisma.sql`SELECT bit_xor(hashtextextended(b.id || ':' || b.xmin::text, 0))
    FROM bots b WHERE b."spaceId"=${spaceId} AND b."conversationMode"='shared'`;
  if (kind === "memory") return bots;
  return Prisma.sql`SELECT concat_ws('/', (${bots}),
    (SELECT bit_xor(hashtextextended(json_build_array(t.id,t."botId",t."groupId")::text, 0))
      FROM threads t WHERE t."spaceId"=${spaceId} AND t."memberUserId" IS NULL
        AND t."memberBotId" IS NULL AND t."helperBotId" IS NULL AND t."ticketId" IS NULL
        AND t."externalConversationId" IS NULL))`;
}

export async function historyWindow(tx: Tx, scope: Scope) {
  const { spaceId, organizationId, userId, kind, revision } = scope;
  // The space tuple changes even if pause and resume both occur between sweeps.
  const [state] = await tx.$queryRaw<Checkpoint[]>`
    SELECT (statement_timestamp() AT TIME ZONE 'UTC')::timestamp(3) AS now,
      concat_ws(':', s.xmin::text, sm.xmin::text, m.xmin::text, (${containers(scope)})) AS fingerprint,
      c."historyScope", c."historyThrough", c."historyAt", c."historyObjectId",
      c."historyCompletedAt", c."historyRetryAt", c."historyGeneration"
    FROM spaces s JOIN space_members sm ON sm."spaceId"=s.id AND sm."organizationId"=s."organizationId"
    JOIN "member" m ON m."organizationId"=sm."organizationId" AND m."userId"=sm."userId"
    LEFT JOIN learning_cursors c ON c."spaceId"=s.id AND c."organizationId"=s."organizationId"
      AND c.kind=${kind} AND c."policyRevision"=${revision}
    WHERE s.id=${spaceId} AND s."organizationId"=${organizationId} AND sm."userId"=${userId}`;
  if (!state) throw new IsolationError();
  if (state.historyRetryAt && state.historyRetryAt > state.now) return null;
  const finished = state.historyCompletedAt;
  // Reconcile very late commits and scope changes that left identical routing
  // metadata. Never restart an unfinished pass just because another day elapsed.
  if (
    finished &&
    state.historyScope === state.fingerprint &&
    state.now.getTime() - finished.getTime() < 86_400_000
  )
    return null;
  const resume = !finished && state.historyThrough !== null;
  return {
    generation: state.historyGeneration ?? 0n,
    through: resume ? state.historyThrough! : state.now,
    at: resume ? state.historyAt : null,
    objectId: resume ? state.historyObjectId : null,
    // If visibility changes during pagination, finish the bounded window first.
    // Retaining its old fingerprint schedules a fresh pass without starving the tail.
    fingerprint: resume ? state.historyScope : state.fingerprint,
  };
}

type Window = NonNullable<Awaited<ReturnType<typeof historyWindow>>>;

export async function historyPage(
  tx: Tx,
  scope: Scope,
  where: Prisma.Sql,
  window: Window,
  limit: number,
) {
  const { kind, spaceId } = scope;
  const after = window.at
    ? Prisma.sql`AND (o."businessAt",o."objectId") > (${window.at}::timestamp,${window.objectId}::text)`
    : Prisma.empty;
  // Bound the candidate page before checking registrations. Already registered
  // objects consume scan budget too, and advance the keyset even on a duplicate page.
  const rows = await tx.$queryRaw<Reference[]>`
    WITH candidates AS MATERIALIZED (
      SELECT o."businessAt",o."objectId" FROM learning_objects(${kind},${spaceId},NULL) o
      JOIN learning_policies p ON p."spaceId"=o."spaceId"
      WHERE o."businessAt" >= p."startsAt"
        AND o."businessAt" > (statement_timestamp() AT TIME ZONE 'UTC') - make_interval(days => p."retentionDays")
        AND o."businessAt" <= ${window.through}::timestamp ${after}
      ORDER BY o."businessAt",o."objectId" LIMIT ${limit + 1}
    )
    SELECT o.*, NOT EXISTS (SELECT FROM learning_changes WHERE ${where}
      AND "objectId"=o."objectId" AND "invalidatedAt" IS NULL) AS missing
    FROM candidates o ORDER BY o."businessAt",o."objectId"`;
  const page = rows.slice(0, limit);
  return {
    ids: page.filter((row) => row.missing).map((row) => row.objectId),
    next: rows.length > limit ? page.at(-1)! : null,
  };
}

// Source writers lock their object before the cursor. Take the cursor last here
// too. A racing writer or another history page forces a RepeatableRead retry.
export async function saveHistory(
  tx: Tx,
  scope: Scope,
  where: Prisma.Sql,
  window: Window,
  next: Reference | null,
) {
  await ensureCursor(tx, scope);
  const changed = await tx.$executeRaw`
    UPDATE learning_cursors SET "historyThrough"=${window.through}::timestamp,
      "historyScope"=${window.fingerprint}, "historyGeneration"="historyGeneration"+1,
      "historyAt"=${next?.businessAt ?? null}::timestamp, "historyObjectId"=${next?.objectId ?? null},
      "historyCompletedAt"=CASE WHEN ${!next} THEN statement_timestamp() AT TIME ZONE 'UTC' END,
      "historyRetryAt"=NULL,"historyFailures"=0
    WHERE ${where} AND "historyGeneration"=${window.generation}`;
  if (changed !== 1) throw new IsolationError();
}

async function ensureCursor(tx: Tx, { spaceId, organizationId, revision, kind }: Scope) {
  await tx.$executeRaw`
    INSERT INTO learning_cursors ("spaceId","organizationId","policyRevision",kind)
    VALUES (${spaceId},${organizationId},${revision}::integer,${kind}) ON CONFLICT DO NOTHING`;
}

// The failed page rolled back. A different process may already have completed
// it, so only postpone the exact generation that failed.
export async function deferHistory(tx: Tx, scope: Scope, where: Prisma.Sql, generation: bigint) {
  await ensureCursor(tx, scope);
  await tx.$executeRaw`
    UPDATE learning_cursors SET "historyRetryAt"=(statement_timestamp() AT TIME ZONE 'UTC')
      + interval '1 minute' * (1 << LEAST("historyFailures", 5)),
      "historyFailures"="historyFailures"+1, "historyGeneration"="historyGeneration"+1
    WHERE ${where} AND "historyGeneration"=${generation}`;
}
