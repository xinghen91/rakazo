import { isEmptyBotMemory } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { authorizeLearningEvents } from "./policy.js";
import { messageText, sourceFragments } from "./source-fragments.js";
import type { AuthorizeLearning } from "./sources.js";
import { eligibleDocuments, eligibleMemories, eligibleMessages } from "./sources.js";

type Event = Parameters<typeof authorizeLearningEvents>[1][number];
export type Partition = Parameters<typeof authorizeLearningEvents>[0] & { kind: Event["kind"] };
export type Principal = Parameters<AuthorizeLearning>[0];
export type Change = {
  id: string;
  objectId: string;
  parentId: string | null;
  position: number | null;
  replyToId: string | null;
  businessAt: Date;
};

function event(kind: Partition["kind"], row: Change): Event {
  switch (kind) {
    case "conversation":
      return { kind, messageId: row.objectId };
    case "document":
      return { kind, itemId: row.objectId, updatedAt: row.businessAt };
    case "memory":
      if (!row.position) throw new IsolationError();
      return { kind, documentId: row.objectId, revision: row.position };
    default:
      throw new IsolationError();
  }
}

// Only the locator and the compiler's stable ids may cross the storage boundary.
export async function captureFragments(
  tx: Prisma.TransactionClient,
  actor: Principal,
  partition: Partition,
  rows: readonly Change[],
) {
  const { kind } = partition;
  const { spaceId } = actor;
  const events = rows.map((row) => event(kind, row));
  const grant = await authorizeLearningEvents(partition, events)(actor, tx);
  if (!grant) throw new IsolationError();
  const refs = new Map(rows.map((row) => [row.objectId, row]));
  if (refs.size !== rows.length) throw new IsolationError();
  const fragments: {
    changeId: string;
    fragmentId: string;
    caseKey: string;
    lineageKey: string;
    startOffset: number;
    endOffset: number;
  }[] = [];
  function add(ref: Change, values: ReturnType<typeof sourceFragments>) {
    for (const { source, location } of values) {
      fragments.push({
        changeId: ref.id,
        fragmentId: source.id,
        caseKey: source.caseKey,
        lineageKey: source.lineageKey,
        startOffset: location.start,
        endOffset: location.end,
      });
    }
  }
  // Read bodies through the encrypted delegates, never raw SQL. A sequence alone
  // cannot identify a message after history pruning or thread replacement.
  if (kind === "conversation" && grant.conversations?.length) {
    const messages = await tx.message.findMany({
      where: {
        ...eligibleMessages(spaceId),
        id: { in: [...refs.keys()] },
        OR: grant.conversations.map(({ threadId, fromSeq }) => ({ threadId, seq: fromSeq })),
      },
      select: {
        id: true,
        threadId: true,
        seq: true,
        replyToMessageId: true,
        createdAt: true,
        blocks: true,
      },
    });
    for (const row of messages) {
      const { id: messageId, threadId, seq, replyToMessageId } = row;
      const ref = refs.get(messageId);
      if (
        !ref ||
        ref.parentId !== threadId ||
        ref.position !== seq ||
        ref.replyToId !== replyToMessageId ||
        ref.businessAt.getTime() !== row.createdAt.getTime()
      )
        throw new IsolationError();
      add(
        ref,
        sourceFragments(actor, { threadId, messageId, seq, replyToMessageId }, messageText(row)),
      );
    }
  }
  if (kind === "document" && grant.documents?.length) {
    const items = await tx.docItem.findMany({
      where: {
        ...eligibleDocuments(spaceId),
        OR: grant.documents.map(({ libraryId, itemId, updatedAt }) => ({
          libraryId,
          id: itemId,
          updatedAt,
        })),
      },
      select: { id: true, libraryId: true, updatedAt: true, body: true },
    });
    for (const { id: itemId, libraryId, updatedAt, body } of items) {
      const ref = refs.get(itemId);
      if (!ref || ref.parentId !== libraryId || ref.businessAt.getTime() !== updatedAt.getTime())
        throw new IsolationError();
      if (body)
        add(
          ref,
          sourceFragments(actor, { libraryId, itemId, updatedAt: updatedAt.toISOString() }, body),
        );
    }
  }
  if (kind === "memory" && grant.memories?.length) {
    const revisions = await tx.memoryRevision.findMany({
      where: {
        ...eligibleMemories(spaceId),
        OR: grant.memories.map(({ documentId, revision }) => ({
          documentId,
          revision,
          document: { revision },
        })),
      },
      select: {
        documentId: true,
        revision: true,
        content: true,
        createdAt: true,
        document: { select: { path: true, content: true } },
      },
    });
    for (const { documentId, revision, content, document, createdAt } of revisions) {
      const ref = refs.get(documentId);
      if (!ref || ref.position !== revision || ref.businessAt.getTime() !== createdAt.getTime())
        throw new IsolationError();
      if (content === document.content && !isEmptyBotMemory(document))
        add(ref, sourceFragments(actor, { documentId, revision }, content));
    }
  }
  return { events, fragments };
}
