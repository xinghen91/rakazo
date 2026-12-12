import type { BackgroundJobPayloads } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { HeldLease, PrismaClient } from "@rakazo/db";
import {
  assertLeaseHeld,
  currentDbContext,
  IsolationError,
  lockManagedOrganization,
  Prisma,
  runAsTenant,
  withLease,
  withTransactionRetry,
} from "@rakazo/db";
import { checkLearningLinks, learningPageSize } from "./capture.js";
import type { Partition, Principal } from "./capture-fragments.js";
import { authorizeLearningEvents } from "./policy.js";
import { digest } from "./source-fragments.js";

type Tx = Prisma.TransactionClient;
type Window = { completed: bigint; captured: bigint; consentVersion: bigint };
type Tenant = Pick<Principal, "spaceId" | "userId">;
const sources = {
  conversation: "conversations",
  document: "documents",
  memory: "memories",
} as const;

export type LearningCompilationClaim = Readonly<{
  completed: bigint;
  through: bigint;
  consentVersion: bigint;
  linkIds: readonly string[];
  signal: AbortSignal;
  /** Revalidate in a short tenant transaction immediately before model dispatch. */
  check(tx: Tx): Promise<void>;
  /** Call last in the candidate write transaction, including for an empty prefix. */
  finish(tx: Tx): Promise<void>;
}>;

function tenant(): Tenant {
  const context = currentDbContext();
  if (context?.kind !== "tenant" || !context.spaceId || !context.userId) throw new IsolationError();
  return { spaceId: context.spaceId, userId: context.userId };
}

async function authorize(tx: Tx, actor: Tenant, partition: Partition) {
  const bound = tenant();
  const { spaceId, userId } = actor;
  if (
    bound.spaceId !== spaceId ||
    bound.userId !== userId ||
    ("$connect" in tx && typeof tx.$connect === "function")
  )
    throw new IsolationError();
  const { revision, connectionId, kind } = partition;
  if (
    !Object.hasOwn(sources, kind) ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    revision > 2147483647 ||
    !connectionId
  )
    throw new IsolationError();
  const organizationId = await lockManagedOrganization(tx, actor);
  if (!organizationId) throw new IsolationError();
  const policy = await tx.learningPolicy.findFirst({
    where: {
      spaceId,
      organizationId,
      enabled: true,
      revision,
      connectionId,
      recipientOrgId: organizationId,
      [sources[kind]]: true,
      space: {
        pausedAt: null,
        deletingAt: null,
        memberships: { some: { userId, member: { user: { deactivatedAt: null } } } },
      },
    },
    select: { revision: true },
  });
  if (!policy) throw new IsolationError();
  return { spaceId, userId, organizationId };
}

function args({ spaceId, organizationId }: Principal, { revision, kind }: Partition) {
  return Prisma.sql`${spaceId}, ${organizationId}, ${revision}::int, ${kind}`;
}

export async function configureLearningCompilation(
  prisma: PrismaClient,
  expected: Partition,
  enabled: boolean,
) {
  const actor = tenant();
  const partition = { ...expected };
  if (typeof enabled !== "boolean")
    throw new ClientError("BAD_REQUEST", "Choose whether to enable compilation.");
  return withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        const principal = await authorize(tx, actor, partition);
        if (enabled && !(await authorizeLearningEvents(partition, [])(principal, tx)))
          throw new IsolationError();
        const [row] = await tx.$queryRaw<{ enabled: boolean }[]>`
      SELECT public.learning_compilation_configure(${args(principal, partition)}, ${enabled}) AS enabled`;
        if (row?.enabled !== enabled) throw new IsolationError();
        return row.enabled;
      },
      { isolationLevel: "RepeatableRead" },
    ),
  );
}

async function readWindow(tx: Tx, actor: Tenant, partition: Partition) {
  const principal = await authorize(tx, actor, partition);
  const [row] = await tx.$queryRaw<Window[]>`
    SELECT * FROM public.learning_compilation_window(${args(principal, partition)})`;
  return { principal, row };
}

async function claimPage(
  tx: Tx,
  actor: Tenant,
  partition: Partition,
  limit: number,
  lease: HeldLease,
): Promise<LearningCompilationClaim | null> {
  const { principal, row } = await readWindow(tx, actor, partition);
  if (!row || row.completed === row.captured) return null;
  const { consentVersion, completed, captured } = row;
  if (completed > captured) throw new IsolationError();
  const size = BigInt(limit);
  const through = captured - completed > size ? completed + size : captured;
  const { spaceId, organizationId } = principal;
  const scope = { spaceId, organizationId, policyRevision: partition.revision };
  // Bound by sequence, not by visible rows. Tombstones and empty changes consume a
  // position, and all fragments of a single occurrence travel together.
  const changes = await tx.learningChange.findMany({
    where: {
      ...scope,
      kind: partition.kind,
      sequence: { gt: completed, lte: through },
      processedAt: { not: null },
      invalidatedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { sequence: "asc" },
    select: {
      sources: {
        where: scope,
        orderBy: [{ startOffset: "asc" }, { id: "asc" }],
        select: { id: true },
      },
    },
  });
  const linkIds = Object.freeze(changes.flatMap(({ sources }) => sources.map(({ id }) => id)));

  async function verify(current: Tx) {
    lease.signal.throwIfAborted();
    if (linkIds.length) await checkLearningLinks(current, partition, linkIds);
    else if (!(await authorizeLearningEvents(partition, [])(principal, current)))
      throw new IsolationError();
    await assertLeaseHeld(current, lease);
    lease.signal.throwIfAborted();
  }
  await verify(tx);

  async function check(current: Tx) {
    const live = await readWindow(current, actor, partition);
    if (
      live.principal.organizationId !== organizationId ||
      live.row?.consentVersion !== consentVersion ||
      live.row.completed !== completed ||
      live.row.captured < through
    )
      throw new IsolationError();
    await verify(current);
  }

  async function finish(current: Tx) {
    await check(current);
    const [receipt] = await current.$queryRaw<{ done: boolean }[]>`
      SELECT public.learning_compilation_finish(${args(principal, partition)},
        ${consentVersion}::bigint, ${completed}::bigint, ${through}::bigint) AS done`;
    if (!receipt?.done) throw new IsolationError();
    lease.signal.throwIfAborted();
  }

  return Object.freeze({
    completed,
    through,
    consentVersion,
    linkIds,
    signal: lease.signal,
    check,
    finish,
  });
}

/** The callback runs outside the claim transaction. Failed work leaves the prefix
 * pending and rejects to the Graphile job. No model call is inside a retry loop. */
export async function withLearningCompilationClaim<T>(
  prisma: PrismaClient,
  expected: Partition,
  { limit = learningPageSize, signal }: { limit?: number; signal?: AbortSignal },
  work: (claim: LearningCompilationClaim) => Promise<T>,
): Promise<T | null> {
  const actor = tenant();
  const partition = { ...expected };
  if (!Number.isInteger(limit) || limit < 1 || limit > learningPageSize)
    throw new ClientError("BAD_REQUEST", "Invalid learning compilation batch size.");
  // The space key is global. Neither changing the signer nor re-enabling the
  // same partition may let a second holder start alongside the first one.
  const key = `learning-compilation:${digest(actor.spaceId, partition.revision, partition.kind)}`;
  return withLease(prisma, key, { ttlMs: 120_000, signal }, async (lease) => {
    const claim = await withTransactionRetry(() =>
      prisma.$transaction((tx) => claimPage(tx, actor, partition, limit, lease), {
        isolationLevel: "RepeatableRead",
      }),
    );
    lease.signal.throwIfAborted();
    return claim ? work(claim) : null;
  });
}

/** Exhausted failures must not be re-enqueued indefinitely by the periodic sweep.
 * Disable only the exact grant and unprocessed position. A manager can re-enable
 * it after correcting the model, with no loss of pending progress. */
export async function stopFailedCompilation(
  prisma: PrismaClient,
  job: BackgroundJobPayloads["learning.compile"],
) {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
  const { spaceId, policyRevision: revision, kind } = job;
  const row = await prisma.learningCompilationQueue.findFirst({
    where: {
      spaceId,
      policyRevision: revision,
      kind,
      enabled: true,
      consentVersion: BigInt(job.consentVersion),
      completed: BigInt(job.completed),
    },
    select: {
      enabledByUserId: true,
      cursor: { select: { policy: { select: { connectionId: true } } } },
    },
  });
  const userId = row?.enabledByUserId;
  const connectionId = row?.cursor.policy.connectionId;
  if (!userId || !connectionId) return;
  const actor = { spaceId, userId };
  const partition = { kind, revision, connectionId };
  await runAsTenant(actor, () =>
    withTransactionRetry(() =>
      prisma.$transaction(
        async (tx) => {
          const { principal, row: live } = await readWindow(tx, actor, partition);
          if (
            !live ||
            live.consentVersion !== BigInt(job.consentVersion) ||
            live.completed !== BigInt(job.completed) ||
            live.captured <= live.completed
          )
            return;
          await tx.$queryRaw`SELECT public.learning_compilation_configure(${args(principal, partition)}, false)`;
        },
        { isolationLevel: "RepeatableRead" },
      ),
    ),
  );
}
