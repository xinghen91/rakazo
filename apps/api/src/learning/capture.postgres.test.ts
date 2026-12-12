import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient, ProvisionedMessagingIdentity } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  createThreadMessageInTransaction,
  ensureMemberThread,
  IsolationError,
  LocalKeyProvider,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDocumentItem,
  createDocumentLibrary,
  updateDocumentItem,
} from "../content/document-library.js";
import { backfillLearning, captureLearningChanges, checkLearningLinks } from "./capture.js";
import type { Partition } from "./capture-fragments.js";
import { authorizeLearningEvents, learningPolicies } from "./policy.js";
import { captureLearningSources } from "./sources.js";

const databaseUrl = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !databaseUrl)(
  "learning change ledger (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    let prisma: PrismaClient;
    let system: PrismaClient;
    let actor: ProvisionedMessagingIdentity;
    let service: ReturnType<typeof learningPolicies>;
    let partition: Partition;
    const fixtures: ProvisionedMessagingIdentity[] = [];
    async function provision() {
      const identity = await runAsSystem("capture fixture", () =>
        provisionMessagingIdentity(prisma, {
          provider: "test",
          address: `capture-${randomUUID()}`,
        }),
      );
      fixtures.push(identity);
      return identity;
    }
    beforeAll(() => {
      db = createDb(databaseUrl!, {
        encryptContent: true,
        keyProvider: new LocalKeyProvider([{ id: "capture-fixture", key: randomBytes(32) }]),
      });
      prisma = db.prisma;
      system = asSystem(prisma);
      service = learningPolicies(prisma, randomUUID());
    });
    beforeEach(async () => {
      actor = await provision();
      const { organizationId } = await system.space.findUniqueOrThrow({
        where: { id: actor.spaceId },
      });
      const connection = await system.organizationModelConnection.create({
        data: {
          organizationId,
          label: "test",
          provider: "fixture",
          modelId: "local",
          secretId: randomUUID(),
          ciphertext: "unused",
        },
      });
      partition = { kind: "conversation", revision: 1, connectionId: connection.id };
    });
    afterEach(async () => {
      for (const { spaceId, userId } of fixtures.splice(0)) {
        await system.messagingIdentity.deleteMany({ where: { userId } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    });
    afterAll(async () => {
      await prisma.$disconnect();
      await db.pool.end();
    });
    async function enable() {
      const input = {
        purpose: "learning" as const,
        startsAt: "2020-01-01T00:00:00.000Z",
        retentionDays: 30,
        conversations: true,
        documents: true,
        memories: true,
        connectionId: partition.connectionId,
      };
      const { revision, previewKey } = await service.preview(actor, input);
      await service.enable(actor, { ...input, expectedRevision: revision, previewKey });
      return { ...partition, revision: revision + 1 };
    }
    function message(text: string, threadId = actor.threadId) {
      return {
        threadId,
        authorUserId: actor.userId,
        role: "user" as const,
        blocks: [{ kind: "text" as const, text }],
      };
    }
    function check(ids: string[], scope = partition) {
      return prisma.$transaction((tx) => checkLearningLinks(tx, scope, ids));
    }
    async function visible() {
      return prisma.$queryRaw<
        { id: string }[]
      >`SELECT id FROM learning_sources WHERE "spaceId"=${actor.spaceId}`;
    }

    it("rolls back registration with the business transaction, merges backfill and live events, and stores no body", async () => {
      await runAsTenant(actor, async () => {
        await createThreadMessage(prisma, message("Historical evidence"));
        await enable();
        await expect(
          prisma.$transaction(async (tx) => {
            await createThreadMessageInTransaction(tx, message("Rolled back"));
            throw new Error("abort");
          }),
        ).rejects.toThrow("abort");
        const current = await createThreadMessage(prisma, message("Current evidence"));
        await createThreadMessage(prisma, {
          ...message("External"),
          clientNonce: "messaging:remote",
        });
        expect((await backfillLearning(prisma, partition)).registered).toBe(1);
        expect((await backfillLearning(prisma, partition)).registered).toBe(0);
        const pages = await Promise.all([
          captureLearningChanges(prisma, partition),
          captureLearningChanges(prisma, partition),
        ]);
        expect(pages.map((page) => page.processed).sort()).toEqual([0, 2]);
        const ids = pages.flatMap((page) => page.links.map((link) => link.id));
        expect(ids).toHaveLength(2);
        const batch = await check(ids);
        const actual = await captureLearningSources(
          prisma,
          authorizeLearningEvents(batch, batch.events),
        );
        expect(actual.input.sources.map((source) => source.id).sort()).toEqual(
          batch.links.map((link) => link.fragmentId).sort(),
        );
        const raw = await prisma.$queryRaw<
          { blocks: string }[]
        >`SELECT blocks::text FROM messages WHERE id=${current.id}`;
        expect(raw[0]?.blocks).toContain("rkz1:");
        const metadata =
          await prisma.$queryRaw`SELECT to_jsonb(c) AS ref,to_jsonb(s) AS link FROM learning_changes c JOIN learning_sources s ON s."changeId"=c.id WHERE c."spaceId"=${actor.spaceId}`;
        expect(JSON.stringify(metadata)).not.toMatch(/evidence|rkz1:/i);
      });
    });

    it("ends previous occurrences on edits, deletion, pause and model removal even when an old event returns", async () => {
      await runAsTenant(actor, async () => {
        await enable();
        const line = await createThreadMessage(prisma, message("Original"));
        const capture = async () =>
          (await captureLearningChanges(prisma, partition)).links.map((link) => link.id);
        const first = await capture();
        expect(first).toHaveLength(1);
        await system.message.update({
          where: { id: line.id },
          data: { blocks: message("Corrected").blocks },
        });
        await expect(check(first)).rejects.toThrow(IsolationError);
        const corrected = await capture();
        expect(corrected).toHaveLength(1);
        await service.pause(actor, 1);
        expect(await visible()).toEqual([]);
        await expect(check(corrected)).rejects.toThrow(IsolationError);
        const renewed = await enable();
        await expect(backfillLearning(prisma, partition)).rejects.toThrow(IsolationError);
        partition = renewed;
        await backfillLearning(prisma, partition);
        const again = await capture();
        expect(again).toHaveLength(1);
        expect(again).not.toEqual(corrected);
        await expect(check(corrected)).rejects.toThrow(IsolationError);
        await system.message.delete({ where: { id: line.id } });
        await expect(check(again)).rejects.toThrow(IsolationError);
        await createThreadMessage(prisma, message("Pending review"));
        const latest = await capture();
        await system.organizationModelConnection.delete({ where: { id: partition.connectionId } });
        await expect(check(latest)).rejects.toThrow(IsolationError);
        expect(await visible()).toEqual([]);
      });
    });

    it("skips stale revisions in sequence and rejects a partial document or a generated memory", async () => {
      await runAsTenant(actor, async () => {
        await enable();
        const docs = { ...partition, kind: "document" as const };
        const memory = { ...partition, kind: "memory" as const };
        const library = await createDocumentLibrary(prisma, actor, {
          name: "Shared",
          scope: "shared",
          access: "managers",
        });
        const item = await createDocumentItem(prisma, actor, {
          libraryId: library.id,
          name: "Rule",
          content: { kind: "markdown", text: "Old" },
        });
        await updateDocumentItem(prisma, actor, {
          libraryId: library.id,
          itemId: item.id,
          content: { kind: "markdown", text: "量".repeat(32001) },
        });
        const page = await captureLearningChanges(prisma, docs);
        expect(page.processed).toBe(2);
        expect(page.links).toHaveLength(2);
        const ids = page.links.map((link) => link.id);
        await expect(check(ids.slice(0, 1), docs)).rejects.toThrow(IsolationError);
        expect((await check(ids, docs)).events).toHaveLength(1);
        await system.docLibrary.update({
          where: { id: library.id },
          data: { privateOwnerId: actor.userId },
        });
        await expect(check(ids, docs)).rejects.toThrow(IsolationError);
        expect((await backfillLearning(prisma, docs)).registered).toBe(0);
        const store = new MarkdownMemoryStore(prisma);
        const ctx = {
          spaceId: actor.spaceId,
          userId: actor.userId,
          operationId: "test",
          traceId: "test",
          signal: new AbortController().signal,
        };
        const note = { scope: "user" as const, path: "team.md", content: "First" };
        await store.commit(note, ctx);
        const current = await store.commit({ ...note, content: "Second" }, ctx);
        await store.commit({ ...note, path: "generated.md", sourceThreadId: actor.threadId }, ctx);
        const result = await captureLearningChanges(prisma, memory);
        expect(result.links).toHaveLength(1);
        expect(
          (
            await check(
              result.links.map((link) => link.id),
              memory,
            )
          ).events,
        ).toEqual([{ kind: "memory", documentId: current.id, revision: current.revision }]);
      });
    });

    it("hides records from another space and former managers and excludes private chats", async () => {
      const other = await provision();
      await runAsTenant(actor, async () => {
        await enable();
        await createThreadMessage(prisma, message("Shared"));
        const { links } = await captureLearningChanges(prisma, partition);
        expect(await visible()).toHaveLength(1);
        await runAsTenant(other, async () => {
          expect(await visible()).toEqual([]);
          await expect(check(links.map((link) => link.id))).rejects.toThrow(IsolationError);
        });
        await system.member.updateMany({
          where: { userId: actor.userId },
          data: { role: "member" },
        });
        expect(await visible()).toEqual([]);
        await expect(captureLearningChanges(prisma, partition)).rejects.toThrow(IsolationError);
        await system.member.updateMany({
          where: { userId: actor.userId },
          data: { role: "owner" },
        });
        await system.bot.update({
          where: { id: actor.botId },
          data: { conversationMode: "private" },
        });
        expect(await visible()).toEqual([]);
        await createThreadMessage(
          prisma,
          message("Private", await ensureMemberThread(prisma, actor)),
        );
        expect((await captureLearningChanges(prisma, partition)).processed).toBe(0);
        expect((await backfillLearning(prisma, partition)).registered).toBe(0);
      });
    });
  },
);
