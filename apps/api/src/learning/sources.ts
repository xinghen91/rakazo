import { Id, isEmptyBotMemory } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError } from "@rakazo/db";
import * as z from "zod";
import type { SourceFragment, SourceLocation } from "./source-fragments.js";
import { digest, messageText, sourceFragments } from "./source-fragments.js";

// As in conversation memory, backfill in bounded windows. Never truncate a grant silently.
const maxMessages = 200;
const maxDocuments = 100;
const conversation = z
  .strictObject({
    threadId: Id,
    fromSeq: z.int32().nonnegative(),
    throughSeq: z.int32().nonnegative(),
  })
  .refine((row) => row.fromSeq <= row.throughSeq);
const memory = z.strictObject({
  documentId: Id,
  revision: z.int32().positive(),
  authoritative: z.boolean().optional(),
});
const document = z.strictObject({
  libraryId: Id,
  itemId: Id,
  updatedAt: z.iso.datetime(),
  authoritative: z.boolean().optional(),
});

const grant = z.strictObject({
  purpose: z.literal("learning"),
  organizationId: Id,
  spaceId: Id,
  userId: Id,
  policyRevision: Id,
  conversations: z.array(conversation).max(maxMessages).optional(),
  memories: z.array(memory).max(maxDocuments).optional(),
  documents: z.array(document).max(maxDocuments).optional(),
});

export type LearningSourceGrant = z.infer<typeof grant>;
type Principal = Pick<LearningSourceGrant, "organizationId" | "spaceId" | "userId">;

/** Resolve the current server-side learning policy. Never use a request body as a grant. */
export type AuthorizeLearning = (
  principal: Readonly<Principal>,
  tx: Prisma.TransactionClient,
) => Promise<LearningSourceGrant | null>;

// Use identical eligibility rules for scope estimates, event resolution, and the final read.
export function eligibleMessages(spaceId: string): Prisma.MessageWhereInput {
  return {
    role: "user",
    authorUserId: { not: null },
    botId: null,
    AND: { OR: [{ clientNonce: null }, { clientNonce: { not: { startsWith: "messaging:" } } }] },
    thread: {
      spaceId,
      memberUserId: null,
      memberBotId: null,
      helperBotId: null,
      ticketId: null,
      externalConversationId: null,
      OR: [
        { groupId: null, bot: { spaceId, conversationMode: "shared" } },
        { botId: null, group: { spaceId } },
      ],
    },
  };
}

export function eligibleMemories(spaceId: string): Prisma.MemoryRevisionWhereInput {
  return {
    sourceThreadId: null,
    sourceRunId: null,
    document: {
      spaceId,
      OR: [
        { scope: "user", botId: null },
        { scope: "bot", bot: { spaceId, conversationMode: "shared" } },
      ],
    },
  };
}

export function eligibleDocuments(spaceId: string): Prisma.DocItemWhereInput {
  return {
    spaceId,
    kind: { in: ["markdown", "table"] },
    library: { spaceId, privateOwnerId: null },
  };
}

async function readSources(tx: Prisma.TransactionClient, policy: LearningSourceGrant) {
  const { spaceId, conversations = [], memories = [], documents = [] } = policy;
  const sources: SourceFragment[] = [];
  const locations = new Map<string, SourceLocation>();
  function add(fragments: ReturnType<typeof sourceFragments>) {
    for (const { source, location } of fragments) {
      sources.push(source);
      locations.set(source.id, location);
    }
  }

  if (conversations.length) {
    // One query over the union of approved windows returns overlapping messages just once.
    const rows = await tx.message.findMany({
      where: {
        ...eligibleMessages(spaceId),
        OR: conversations.map(({ threadId, fromSeq, throughSeq }) => ({
          threadId,
          seq: { gte: fromSeq, lte: throughSeq },
        })),
      },
      select: { threadId: true, id: true, seq: true, replyToMessageId: true, blocks: true },
      orderBy: [{ threadId: "asc" }, { seq: "asc" }],
      take: maxMessages + 1,
    });
    if (rows.length > maxMessages)
      throw new ClientError(
        "BAD_REQUEST",
        "Split the learning request into smaller message windows.",
      );
    for (const { threadId, id, seq, replyToMessageId, blocks } of rows) {
      add(
        sourceFragments(
          policy,
          { threadId, messageId: id, seq, replyToMessageId },
          messageText({ id, blocks }),
        ),
      );
    }
  }

  if (memories.length) {
    // MarkdownMemoryStore calls space-wide notes "user". A member's notes live separately.
    // Run and thread derivatives cannot serve as a second original source.
    const rows = await tx.memoryRevision.findMany({
      where: {
        ...eligibleMemories(spaceId),
        OR: memories.map(({ documentId, revision }) => ({
          documentId,
          revision,
          document: { revision },
        })),
      },
      select: {
        documentId: true,
        revision: true,
        content: true,
        document: { select: { path: true, content: true } },
      },
      orderBy: { documentId: "asc" },
    });
    for (const { documentId, revision, content, document } of rows) {
      if (content !== document.content || isEmptyBotMemory(document)) continue;
      const approved = memories.some(
        (ref) => ref.documentId === documentId && ref.revision === revision && ref.authoritative,
      );
      add(sourceFragments(policy, { documentId, revision }, content, approved));
    }
  }

  if (documents.length) {
    const rows = await tx.docItem.findMany({
      where: {
        ...eligibleDocuments(spaceId),
        OR: documents.map(({ libraryId, itemId, updatedAt }) => ({
          libraryId,
          id: itemId,
          updatedAt,
        })),
      },
      select: { libraryId: true, id: true, updatedAt: true, body: true },
      orderBy: { id: "asc" },
    });
    for (const { libraryId, id: itemId, updatedAt, body } of rows) {
      if (!body) continue;
      const approved = documents.some(
        (ref) =>
          ref.libraryId === libraryId &&
          ref.itemId === itemId &&
          Date.parse(ref.updatedAt) === updatedAt.getTime() &&
          ref.authoritative,
      );
      add(
        sourceFragments(
          policy,
          { libraryId, itemId, updatedAt: updatedAt.toISOString() },
          body,
          approved,
        ),
      );
    }
  }
  return { sources, locations };
}

/**
 * Call inside the authenticated tenant context. Only pass `input` to learning.
 * After extraction, recheck the whole batch (including uncited context) before using the reply.
 */
export async function captureLearningSources(prisma: PrismaClient, authorize: AuthorizeLearning) {
  const actor = currentDbContext();
  if (actor?.kind !== "tenant" || !actor.spaceId || !actor.userId) throw new IsolationError();
  const { spaceId, userId } = actor;
  async function read() {
    const context = currentDbContext();
    if (context?.kind !== "tenant" || context.spaceId !== spaceId || context.userId !== userId)
      throw new IsolationError();
    return prisma.$transaction(
      async (tx) => {
        const membership = await tx.spaceMember.findFirst({
          where: { spaceId, userId, space: { pausedAt: null, deletingAt: null } },
          select: { id: true, organizationId: true },
        });
        if (!membership) throw new IsolationError();
        const { organizationId } = membership;
        const result = grant.safeParse(await authorize({ organizationId, spaceId, userId }, tx));
        if (
          !result.success ||
          result.data.organizationId !== organizationId ||
          result.data.spaceId !== spaceId ||
          result.data.userId !== userId
        )
          throw new IsolationError();
        const { sources, locations } = await readSources(tx, result.data);
        const fingerprint = digest(
          membership.id,
          organizationId,
          result.data.policyRevision,
          sources.map(({ id, signal }) => [id, signal]),
        );
        return { input: { sources }, locations, fingerprint };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
  const { input, locations, fingerprint } = await read();
  return {
    input,
    locations,
    fingerprint,
    async recheck() {
      const current = await read();
      if (current.fingerprint !== fingerprint) throw new IsolationError();
      return current.input;
    },
  };
}
