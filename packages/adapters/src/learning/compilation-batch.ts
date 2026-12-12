import { Id } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockManagedOrganization,
  withTransactionRetry,
} from "@rakazo/db";
import * as z from "zod";
import { checkLearningLinks } from "./capture.js";
import type { Partition } from "./capture-fragments.js";
import { authorizeLearningEvents } from "./policy.js";
import { digest } from "./source-fragments.js";

const maxChanges = 100;
const partitionSchema = z.strictObject({
  kind: z.enum(["conversation", "document", "memory"]),
  revision: z.int32().positive(),
  connectionId: Id,
});
const pageSchema = z.strictObject({
  limit: z.int().min(1).max(maxChanges).default(maxChanges),
  cursor: z
    .string()
    .regex(/^[1-9]\d{0,18}\.[0-9a-f]{64}$/)
    .nullish(),
});

type Page = z.output<typeof pageSchema>;
type Scope = { spaceId: string; userId: string };
const flags = { conversation: "conversations", document: "documents", memory: "memories" } as const;

function invalidPage(): never {
  throw new ClientError("BAD_REQUEST", "Invalid learning batch request.");
}

async function readPage(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: Scope,
  partition: Partition,
  { limit, cursor }: Page,
) {
  const bound = currentDbContext();
  if (bound?.kind !== "tenant" || bound.spaceId !== spaceId || bound.userId !== userId)
    throw new IsolationError();
  const organizationId = await lockManagedOrganization(tx, { spaceId, userId });
  if (!organizationId) throw new IsolationError();
  const { kind, revision, connectionId } = partition;
  const scope = { spaceId, organizationId };
  const policy = await tx.learningPolicy.findFirst({
    where: {
      ...scope,
      enabled: true,
      revision,
      connectionId,
      recipientOrgId: organizationId,
      [flags[kind]]: true,
      space: {
        pausedAt: null,
        deletingAt: null,
        memberships: { some: { userId, member: { user: { deactivatedAt: null } } } },
      },
    },
    select: { revision: true },
  });
  if (!policy) throw new IsolationError();

  const key = digest(organizationId, spaceId, kind, revision, connectionId);
  // A cursor only positions a scan. Reauthorize the tenant and every link on every page.
  const encode = (sequence: bigint) =>
    `${sequence}.${digest("learning-page-v1", key, userId, String(sequence))}`;
  const after = cursor ? BigInt(cursor.slice(0, cursor.indexOf("."))) : 0n;
  if (cursor && (after > 9_223_372_036_854_775_807n || cursor !== encode(after))) invalidPage();

  const sourceScope = { ...scope, policyRevision: revision };
  // Limit changes, never their fragments. A processed change with no usable text has no links.
  const changes = await tx.learningChange.findMany({
    where: {
      ...sourceScope,
      kind,
      sequence: { gt: after },
      processedAt: { not: null },
      invalidatedAt: null,
      expiresAt: { gt: new Date() },
      sources: { some: sourceScope },
    },
    select: {
      id: true,
      sequence: true,
      sources: {
        where: sourceScope,
        orderBy: [{ startOffset: "asc" }, { id: "asc" }],
        select: { id: true },
      },
    },
    orderBy: { sequence: "asc" },
    take: limit + 1,
  });
  if (!changes.length) {
    // checkLearningLinks rejects empty sets. Still check the live model grant on an empty page.
    if (!(await authorizeLearningEvents(partition, [])({ ...scope, userId }, tx)))
      throw new IsolationError();
    return { linkIds: [], fingerprint: null, nextCursor: null };
  }

  // Do not reveal even the existence of a next page without checking its first change.
  // The adapter accepts at most 100 changes per call, including any lookahead.
  const linkIds: string[] = [];
  const fragments: string[] = [];
  for (let offset = 0; offset < changes.length; offset += maxChanges) {
    const group = changes.slice(offset, offset + maxChanges);
    const ids = group.flatMap((change) => change.sources.map((source) => source.id));
    const checked = await checkLearningLinks(tx, partition, ids);
    const byId = new Map(checked.links.map((link) => [link.id, link]));
    for (const [index, change] of group.entries()) {
      if (!change.sources.length) throw new IsolationError();
      for (const { id } of change.sources) {
        const link = byId.get(id);
        if (!link || link.changeId !== change.id) throw new IsolationError();
        if (offset + index < limit) {
          linkIds.push(id);
          fragments.push(link.fragmentId);
        }
      }
    }
  }
  // Replaying an identical version may allocate new ledger UUIDs. Only the selected
  // content-derived versions belong in the deduplication key, never the lookahead.
  return {
    linkIds,
    fingerprint: digest("learning-compilation-v1", key, fragments.sort()),
    nextCursor: changes.length > limit ? encode(changes[limit - 1]!.sequence) : null,
  };
}

/** Read-only, tenant-scoped input for previewLearningCompilation. No model or capture writes. */
export async function loadCompilationBatch(
  prisma: Pick<PrismaClient, "$transaction">,
  expected: Partition,
  options: z.input<typeof pageSchema> = {},
) {
  const context = currentDbContext();
  if (context?.kind !== "tenant" || !context.spaceId || !context.userId) throw new IsolationError();
  const scope = { spaceId: context.spaceId, userId: context.userId };
  const partition = partitionSchema.safeParse(expected);
  const page = pageSchema.safeParse(options);
  if (!partition.success || !page.success) invalidPage();
  try {
    return await withTransactionRetry(() =>
      prisma.$transaction((tx) => readPage(tx, scope, partition.data, page.data), {
        isolationLevel: "RepeatableRead",
      }),
    );
  } catch (error) {
    if (
      error instanceof IsolationError ||
      (error instanceof ClientError &&
        ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
    )
      throw new IsolationError();
    if (error instanceof ClientError && error.kind === "BAD_REQUEST") invalidPage();
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Learning batch is unavailable.",
      "LEARNING_UNAVAILABLE",
    );
  }
}
