import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { backfillLearning, captureLearningChanges, checkLearningLinks } from "./capture.js";
import type { Change, Partition } from "./capture-fragments.js";
import { captureFragments } from "./capture-fragments.js";
import { authorizeLearningEvents } from "./policy.js";
import { captureLearningSources } from "./sources.js";

const principal = { userId: "manager", spaceId: "workshop", organizationId: "factory" };
const time = new Date("2026-10-01T00:00:00.000Z");
const conversation = { kind: "conversation", revision: 2, connectionId: "fixture" } as const;
function fixture() {
  const policy = {
    ...conversation,
    enabled: true,
    organizationId: principal.organizationId,
    conversations: true,
    documents: true,
    memories: true,
    startsAt: new Date(0),
    retentionDays: 3650,
  };
  const message = {
    id: "line",
    threadId: "topic",
    seq: 5,
    replyToMessageId: "parent",
    createdAt: time,
    blocks: [{ kind: "text", text: "核算产能时还要核对库存" }],
  };
  const item = { id: "manual", libraryId: "library", updatedAt: time, body: "备".repeat(32001) };
  const note = {
    documentId: "note",
    revision: 3,
    createdAt: time,
    content: "交期须复核",
    document: { path: "team.md", content: "交期须复核" },
  };
  const tx = {
    $queryRaw: async () => [],
    learningPolicy: { findUnique: async () => policy },
    organizationModelConnection: { findFirst: async () => ({ id: conversation.connectionId }) },
    spaceMember: {
      findFirst: async () => ({ organizationId: principal.organizationId, id: "member" }),
    },
    message: { findMany: vi.fn(async () => [message]) },
    docItem: { findMany: async () => [item] },
    memoryRevision: {
      findMany: async ({ select }: { select: { content?: boolean } }) =>
        select.content ? [note] : [{ documentId: note.documentId, revision: note.revision }],
    },
  };
  const prisma = {
    $transaction: (read: (client: typeof tx) => Promise<unknown>) => read(tx),
  } as unknown as PrismaClient;
  const capture = (partition: Partition, ...changes: Change[]) =>
    captureFragments(tx as unknown as Prisma.TransactionClient, principal, partition, changes);
  return { policy, message, note, tx, capture, prisma };
}

const line = {
  id: "change",
  objectId: "line",
  parentId: "topic",
  position: 5,
  replyToId: "parent",
  businessAt: time,
};
const doc = { ...line, objectId: "manual", parentId: "library", position: null, replyToId: null };
const memory = { ...doc, objectId: "note", parentId: null, position: 3 };

describe("durable learning fragment references", () => {
  it.each([
    ["conversation", line],
    ["document", doc],
    ["memory", memory],
  ] as const)(
    "matches every %s fragment and exact offsets used by the compiler without copying content",
    async (kind, row) => {
      const partition = { ...conversation, kind };
      const { capture, prisma } = fixture();
      const { events, fragments } = await capture(partition, row);
      const batch = await runAsTenant(principal, () =>
        captureLearningSources(prisma, authorizeLearningEvents(partition, events)),
      );
      const sources = batch.input.sources.filter((source) => {
        const location = batch.locations.get(source.id)!;
        return kind === "document"
          ? "itemId" in location
          : kind === "memory"
            ? "documentId" in location
            : "messageId" in location;
      });
      expect(sources).toHaveLength(kind === "document" ? 2 : 1);
      expect(fragments).toEqual(
        sources.map(({ id, caseKey, lineageKey }) => {
          const { start, end } = batch.locations.get(id)!;
          return {
            changeId: row.id,
            fragmentId: id,
            caseKey,
            lineageKey,
            startOffset: start,
            endOffset: end,
          };
        }),
      );
      for (const source of sources) expect(JSON.stringify(fragments)).not.toContain(source.text);
    },
  );

  it("rejects stale authorization before even reading message metadata", async () => {
    const { policy, tx, capture } = fixture();
    policy.enabled = false;
    await expect(capture(conversation, line)).rejects.toThrow(IsolationError);
    expect(tx.message.findMany).not.toHaveBeenCalled();
  });

  it("does not attach an edited locator, duplicate object or replacement version", async () => {
    const { capture } = fixture();
    for (const patch of [
      { position: 4 },
      { parentId: "other" },
      { replyToId: null },
      { businessAt: new Date(0) },
    ])
      await expect(capture(conversation, { ...line, ...patch })).rejects.toThrow(IsolationError);
    await expect(capture(conversation, line, { ...line, id: "duplicate" })).rejects.toThrow(
      IsolationError,
    );
    await expect(
      capture({ ...conversation, kind: "document" }, { ...doc, businessAt: new Date(0) }),
    ).rejects.toThrow(IsolationError);
    await expect(
      capture({ ...conversation, kind: "memory" }, { ...memory, position: 1 }),
    ).rejects.toThrow(IsolationError);
  });

  it("drops sensitive message bodies and noncurrent memory revisions", async () => {
    const { message, note, capture } = fixture();
    message.blocks[0]!.text = "口令：合成样本";
    note.document.content = "已修订";
    expect((await capture(conversation, line)).fragments).toEqual([]);
    expect((await capture({ ...conversation, kind: "memory" }, memory)).fragments).toEqual([]);
  });

  it("denies unscoped capture, backfill and link lookups before a query", async () => {
    const { prisma, tx } = fixture();
    await expect(captureLearningChanges(prisma, conversation)).rejects.toThrow(IsolationError);
    await expect(backfillLearning(prisma, conversation)).rejects.toThrow(IsolationError);
    await expect(
      checkLearningLinks(tx as unknown as Prisma.TransactionClient, conversation, ["link"]),
    ).rejects.toThrow(IsolationError);
  });
});
