import { createHmac } from "node:crypto";
import type { Actor, EnableLearning, LearningSelection } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockOrganizationMembers,
  managedOrganizationId,
  OrganizationAdminRequiredError,
  organizationModelConnectionIn,
  recordAuditEventInTransaction,
  runAsSystemInTransaction,
} from "@rakazo/db";
import { digest } from "./source-fragments.js";
import type { AuthorizeLearning, LearningSourceGrant } from "./sources.js";
import { eligibleDocuments, eligibleMemories, eligibleMessages } from "./sources.js";

type Scope = Pick<Actor, "spaceId" | "userId">;
type Tx = Prisma.TransactionClient;
type Row = Prisma.LearningPolicyGetPayload<object>;

async function manager(tx: Tx, actor: Scope, lock = false) {
  const context = currentDbContext();
  const { spaceId, userId } = actor;
  if (context?.kind !== "tenant" || context.spaceId !== spaceId || context.userId !== userId)
    throw new IsolationError();
  const space = await tx.space.findFirst({
    where: { id: spaceId, pausedAt: null, deletingAt: null, memberships: { some: { userId } } },
    select: { organizationId: true },
  });
  if (!space) throw new IsolationError();
  if (lock) await lockOrganizationMembers(tx, space.organizationId);
  if ((await managedOrganizationId(tx, actor)) !== space.organizationId)
    throw new OrganizationAdminRequiredError();
  return space.organizationId;
}

async function recipient(tx: Tx, actor: Scope, organizationId: string, connectionId: string) {
  // Organization credentials are system-only. Check the live membership and return metadata only.
  const connection = await runAsSystemInTransaction(tx, "validate a learning model recipient", () =>
    tx.organizationModelConnection.findFirst({
      where: { id: connectionId, organizationId, ...organizationModelConnectionIn(actor) },
      select: { id: true, provider: true, modelId: true, createdAt: true },
    }),
  );
  if (!connection) throw new ClientError("NOT_FOUND", "Choose an available organization model.");
  return connection;
}

function view(row: Row) {
  const { revision, enabled, conversations, documents, memories, retentionDays, connectionId } =
    row;
  return {
    revision,
    enabled,
    conversations,
    documents,
    memories,
    retentionDays,
    connectionId,
    purpose: "learning" as const,
    startsAt: row.startsAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function lowerBound(startsAt: Date, retentionDays: number, now: Date) {
  return new Date(Math.max(startsAt.getTime(), now.getTime() - retentionDays * 86_400_000));
}

// A document with ten previous versions contributes one current source, never eleven.
async function currentMemoryCount(tx: Tx, spaceId: string, start: Date, end: Date) {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM memory_documents d
      JOIN memory_revisions r ON r."documentId" = d.id AND r.revision = d.revision
    WHERE d."spaceId" = ${spaceId} AND r."sourceThreadId" IS NULL AND r."sourceRunId" IS NULL
      AND r."createdAt" >= ${start} AND r."createdAt" < ${end}
      AND ((d.scope = 'user' AND d."botId" IS NULL)
        OR (d.scope = 'bot' AND EXISTS (
          SELECT 1 FROM bots b WHERE b.id = d."botId" AND b."spaceId" = d."spaceId"
            AND b."conversationMode" = 'shared'
        )))`;
  return row?.count ?? 0;
}

async function previewKey(
  key: string | undefined,
  tx: Tx,
  actor: Scope,
  organizationId: string,
  revision: number,
  input: LearningSelection,
) {
  if (!key) throw new ClientError("BAD_REQUEST", "Learning preview is unavailable.");
  const connection = await recipient(tx, actor, organizationId, input.connectionId);
  return createHmac("sha256", key)
    .update(
      digest(
        organizationId,
        actor.spaceId,
        actor.userId,
        revision,
        connection,
        input.purpose,
        input.startsAt,
        input.retentionDays,
        input.conversations,
        input.documents,
        input.memories,
      ),
    )
    .digest("hex");
}

function stale(): never {
  throw new ClientError("CONFLICT", "The learning policy or its scope changed. Preview it again.");
}

export function learningPolicies(prisma: PrismaClient, signingKey: string | undefined) {
  function change(actor: Scope, expectedRevision: number, input?: EnableLearning) {
    return prisma.$transaction(
      async (tx) => {
        const organizationId = await manager(tx, actor, true);
        const { spaceId, userId } = actor;
        const where = { spaceId };
        const current = await tx.learningPolicy.findUnique({ where });
        if ((current?.revision ?? 0) !== expectedRevision) stale();
        let row: Row;
        if (input) {
          if (
            (await previewKey(signingKey, tx, actor, organizationId, expectedRevision, input)) !==
            input.previewKey
          )
            stale();
          const data = {
            enabled: true,
            connectionId: input.connectionId,
            recipientOrgId: organizationId,
            conversations: input.conversations,
            documents: input.documents,
            memories: input.memories,
            startsAt: input.startsAt ? new Date(input.startsAt) : new Date(),
            retentionDays: input.retentionDays,
            revision: expectedRevision + 1,
          };
          row = await tx.learningPolicy.upsert({
            where,
            create: { spaceId, organizationId, ...data },
            update: data,
          });
        } else {
          if (!current) stale();
          if (!current.enabled) return { organizationId, policy: view(current) };
          row = await tx.learningPolicy.update({
            where,
            data: { enabled: false, revision: { increment: 1 } },
          });
        }
        await recordAuditEventInTransaction(tx, {
          action: row.enabled ? "learning.enabled" : "learning.paused",
          actor: { type: "user", id: userId },
          spaceId,
          target: { type: "space", id: spaceId },
          metadata: {
            revision: row.revision,
            retentionDays: row.retentionDays,
            conversations: row.conversations,
            documents: row.documents,
            memories: row.memories,
          },
        });
        return { organizationId, policy: view(row) };
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
  return {
    get: (actor: Scope) =>
      prisma.$transaction(async (tx) => {
        await manager(tx, actor);
        const row = await tx.learningPolicy.findUnique({ where: { spaceId: actor.spaceId } });
        return row ? view(row) : null;
      }),
    progress: (actor: Scope) =>
      prisma.$transaction(
        async (tx) => {
          const organizationId = await manager(tx, actor);
          const { spaceId } = actor;
          const row = await tx.learningPolicy.findUnique({ where: { spaceId } });
          if (
            !row?.enabled ||
            !row.connectionId ||
            row.organizationId !== organizationId ||
            row.recipientOrgId !== organizationId
          )
            return null;
          await recipient(tx, actor, organizationId, row.connectionId);
          const where = { spaceId, organizationId, policyRevision: row.revision };
          const cursors = await tx.learningCursor.findMany({
            where,
            select: { kind: true, issued: true, completed: true },
          });
          const sources = [];
          const now = new Date();
          for (const [kind, enabled] of [
            ["conversation", row.conversations],
            ["document", row.documents],
            ["memory", row.memories],
          ] as const) {
            if (!enabled) continue;
            const cursor = cursors.find((item) => item.kind === kind);
            // The cursor counts every terminal step, including revoked or expired changes.
            // Only active fragments can contribute to the current evidence count.
            const fragments = await tx.learningSource.count({
              where: {
                ...where,
                change: {
                  ...where,
                  kind,
                  invalidatedAt: null,
                  processedAt: { not: null },
                  expiresAt: { gt: now },
                },
              },
            });
            sources.push({
              kind,
              pending: cursor ? Number(cursor.issued - cursor.completed) : 0,
              processed: Number(cursor?.completed ?? 0n),
              fragments,
            });
          }
          return { revision: row.revision, sources };
        },
        { isolationLevel: "RepeatableRead" },
      ),
    preview: (actor: Scope, input: LearningSelection) =>
      prisma.$transaction(
        async (tx) => {
          const organizationId = await manager(tx, actor);
          const { spaceId } = actor;
          const existing = await tx.learningPolicy.findUnique({ where: { spaceId } });
          const revision = existing?.revision ?? 0;
          const key = await previewKey(signingKey, tx, actor, organizationId, revision, input);
          const now = new Date();
          const start = input.startsAt ? new Date(input.startsAt) : now;
          if (start > now)
            throw new ClientError("BAD_REQUEST", "The history window cannot start in the future.");
          const gte = lowerBound(start, input.retentionDays, now);
          const window = { gte, lt: now };
          const history = input.startsAt !== null;
          return {
            revision,
            previewKey: key,
            effectiveFrom: gte.toISOString(),
            conversations:
              history && input.conversations
                ? await tx.message.count({
                    where: { ...eligibleMessages(spaceId), createdAt: window },
                  })
                : 0,
            documents:
              history && input.documents
                ? await tx.docItem.count({
                    where: {
                      ...eligibleDocuments(spaceId),
                      updatedAt: window,
                      body: { not: null },
                    },
                  })
                : 0,
            memories:
              history && input.memories ? await currentMemoryCount(tx, spaceId, gte, now) : 0,
            excluded: [
              ...(["private", "generated", "external", "unsupported", "expired"] as const),
            ],
          };
        },
        { isolationLevel: "RepeatableRead" },
      ),
    enable: (actor: Scope, input: EnableLearning) => change(actor, input.expectedRevision, input),
    pause: (actor: Scope, expectedRevision: number) => change(actor, expectedRevision),
  };
}

// These references are produced by server-side events. No RPC accepts a raw source grant.
type SourceEvent =
  | { kind: "conversation"; messageId: string }
  | { kind: "document"; itemId: string; updatedAt: Date }
  | { kind: "memory"; documentId: string; revision: number };

export function authorizeLearningEvents(
  expected: { revision: number; connectionId: string },
  events: readonly SourceEvent[],
): AuthorizeLearning {
  return async (actor, tx) => {
    const { spaceId } = actor;
    const policy = await tx.learningPolicy.findUnique({ where: { spaceId } });
    if (
      !policy?.enabled ||
      policy.revision !== expected.revision ||
      policy.connectionId !== expected.connectionId ||
      policy.organizationId !== actor.organizationId
    )
      return null;
    await recipient(tx, actor, actor.organizationId, expected.connectionId);
    const gte = lowerBound(policy.startsAt, policy.retentionDays, new Date());
    const grant: LearningSourceGrant = {
      ...actor,
      purpose: "learning",
      policyRevision: String(policy.revision),
    };
    if (policy.conversations) {
      const ids = events.flatMap((event) =>
        event.kind === "conversation" ? [event.messageId] : [],
      );
      const rows = await tx.message.findMany({
        where: { ...eligibleMessages(spaceId), id: { in: ids }, createdAt: { gte } },
        select: { threadId: true, seq: true },
      });
      grant.conversations = rows.map(({ threadId, seq }) => ({
        threadId,
        fromSeq: seq,
        throughSeq: seq,
      }));
    }
    if (policy.documents) {
      const refs = events.flatMap((event) =>
        event.kind === "document" ? [{ id: event.itemId, updatedAt: event.updatedAt }] : [],
      );
      const rows = await tx.docItem.findMany({
        where: { ...eligibleDocuments(spaceId), updatedAt: { gte }, OR: refs },
        select: { libraryId: true, id: true, updatedAt: true },
      });
      grant.documents = rows.map((row) => ({
        libraryId: row.libraryId,
        itemId: row.id,
        updatedAt: row.updatedAt.toISOString(),
      }));
    }
    if (policy.memories) {
      const refs = events.flatMap((event) =>
        event.kind === "memory" ? [{ documentId: event.documentId, revision: event.revision }] : [],
      );
      grant.memories = await tx.memoryRevision.findMany({
        where: { ...eligibleMemories(spaceId), createdAt: { gte }, OR: refs },
        select: { documentId: true, revision: true },
      });
    }
    return grant;
  };
}
