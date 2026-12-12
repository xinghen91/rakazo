import { randomUUID } from "node:crypto";
import type { LearningSourceGrant } from "@rakazo/adapters/learning";
import { captureLearningSources } from "@rakazo/adapters/learning";
import type { PrismaClient, ProvisionedMessagingIdentity } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  ensureMemberThread,
  IsolationError,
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

const databaseUrl = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !databaseUrl)(
  "learning capture (PostgreSQL)",
  () => {
    let prisma: PrismaClient;
    let system: PrismaClient;
    let close: () => Promise<void>;
    let actor: ProvisionedMessagingIdentity;
    let grant: LearningSourceGrant;
    const fixtures: ProvisionedMessagingIdentity[] = [];
    async function provision() {
      const identity = await runAsSystem("learning fixture", () =>
        provisionMessagingIdentity(prisma, {
          provider: "test",
          address: `learning-${randomUUID()}`,
        }),
      );
      fixtures.push(identity);
      return identity;
    }
    beforeAll(() => {
      const db = createDb(databaseUrl!);
      prisma = db.prisma;
      system = asSystem(prisma);
      close = async () => {
        await prisma.$disconnect();
        await db.pool.end();
      };
    });
    beforeEach(async () => {
      actor = await provision();
      const { spaceId, userId } = actor;
      const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
      grant = { spaceId, userId, organizationId, purpose: "learning", policyRevision: "1" };
    });
    afterEach(async () => {
      for (const { spaceId, userId } of fixtures.splice(0)) {
        await system.messagingIdentity.deleteMany({ where: { userId } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    });
    afterAll(async () => close?.());

    function capture() {
      return captureLearningSources(prisma, async () => grant);
    }
    function send(text: string, threadId = actor.threadId, authorUserId = actor.userId) {
      return createThreadMessage(prisma, {
        threadId,
        role: "user",
        authorUserId,
        blocks: [{ kind: "text", text }],
      });
    }

    it("requires the active tenant, membership and current purpose grant, including at replay", async () => {
      await expect(capture()).rejects.toThrow(IsolationError);
      await expect(runAsSystem("no learning bypass", capture)).rejects.toThrow(IsolationError);
      await runAsTenant(actor, async () => {
        const line = await send("Only reserve available inventory");
        const empty = await capture();
        expect(empty.input.sources).toEqual([]);
        grant.conversations = [
          { threadId: line.threadId, fromSeq: line.seq, throughSeq: line.seq },
        ];
        const batch = await capture();
        expect(batch.input.sources).toHaveLength(1);
        await system.space.update({ where: { id: actor.spaceId }, data: { pausedAt: new Date() } });
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
        await system.space.update({ where: { id: actor.spaceId }, data: { pausedAt: null } });
        await expect(captureLearningSources(prisma, async () => null)).rejects.toThrow(
          IsolationError,
        );
        for (const key of ["spaceId", "userId", "organizationId"] as const) {
          await expect(
            captureLearningSources(prisma, async () => ({ ...grant, [key]: "other" })),
          ).rejects.toThrow(IsolationError);
        }
        await expect(runAsTenant({ ...actor, userId: "other" }, batch.recheck)).rejects.toThrow(
          IsolationError,
        );
        grant.policyRevision = "2";
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
        const renewed = await capture();
        grant.conversations = [];
        await expect(renewed.recheck()).rejects.toThrow(IsolationError);
        await system.spaceMember.delete({
          where: { spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId } },
        });
        await expect(empty.recheck()).rejects.toThrow(IsolationError);
        await expect(capture()).rejects.toThrow(IsolationError);
      });
    });

    it("unions overlapping windows without learning hidden messages, generated replies or foreign threads", async () => {
      const other = await provision();
      await runAsTenant(other, () => send("Elsewhere", other.threadId, other.userId));
      await runAsTenant(actor, async () => {
        const { spaceId, userId, threadId } = actor;
        await send("Before window");
        const line = await send("Check stock");
        await createThreadMessage(prisma, {
          threadId,
          role: "bot",
          botId: actor.botId,
          blocks: [{ kind: "text", text: "Generated" }],
        });
        await createThreadMessage(prisma, {
          threadId,
          role: "user",
          blocks: [{ kind: "text", text: "Unattributed" }],
        });
        await createThreadMessage(prisma, {
          threadId,
          role: "user",
          authorUserId: userId,
          clientNonce: "messaging:test:external",
          blocks: [{ kind: "text", text: "External" }],
        });
        const reply = await createThreadMessage(prisma, {
          threadId,
          role: "user",
          authorUserId: userId,
          blocks: [{ kind: "text", text: "Exclude reserved stock" }],
          replyToMessageId: line.id,
          replyQuote: "Quoted",
        });
        await send("After window");
        const group = await system.chatGroup.create({
          data: { spaceId, userId, name: "Planning" },
        });
        const shared = await system.thread.create({ data: { spaceId, userId, groupId: group.id } });
        await send("Review", shared.id);
        const window = { threadId, fromSeq: line.seq, throughSeq: reply.seq };
        grant.conversations = [
          window,
          { ...window, fromSeq: reply.seq },
          { threadId: shared.id, fromSeq: 0, throughSeq: 10 },
          { threadId: other.threadId, fromSeq: 0, throughSeq: 10 },
        ];
        const batch = await capture();
        expect(batch.input.sources.map((source) => source.text).sort()).toEqual([
          "Check stock",
          "Exclude reserved stock",
          "Review",
        ]);
        expect([...batch.locations.values()]).toContainEqual(
          expect.objectContaining({
            messageId: reply.id,
            replyToMessageId: line.id,
            seq: reply.seq,
          }),
        );
        expect(await batch.recheck()).toEqual(batch.input);
        await system.message.update({
          where: { id: line.id },
          data: { blocks: [{ kind: "text", text: "Updated" }] },
        });
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
        const edited = await capture();
        await system.message.delete({ where: { id: reply.id } });
        await expect(edited.recheck()).rejects.toThrow(IsolationError);
        await system.bot.update({
          where: { id: actor.botId },
          data: { conversationMode: "private" },
        });
        const privateId = await ensureMemberThread(prisma, actor);
        await send("My private note", privateId);
        grant.conversations.push({ threadId: privateId, fromSeq: 0, throughSeq: 10 });
        expect((await capture()).input.sources.map((source) => source.text)).toEqual(["Review"]);
      });
    });

    it("reads only current, original Markdown revisions and isolates member memory", async () => {
      await runAsTenant(actor, async () => {
        const store = new MarkdownMemoryStore(prisma);
        const { userId, spaceId, botId } = actor;
        const context = {
          userId,
          spaceId,
          operationId: "test",
          traceId: "test",
          signal: new AbortController().signal,
        };
        const request = { scope: "user" as const, path: "rules.md", content: "Rule A" };
        const note = await store.commit(request, context);
        const bot = await store.commit(
          { scope: "bot", botId, path: "notes.md", content: "Team note" },
          context,
        );
        const member = await store.commit(
          { scope: "member", botId, memberUserId: userId, path: "personal.md", content: "Private" },
          context,
        );
        const derived = await store.commit(
          { ...request, path: "summary.md", sourceThreadId: actor.threadId },
          context,
        );
        grant.memories = [note, note, bot, member, derived].map(({ id, revision }) => ({
          documentId: id,
          revision,
        }));
        const batch = await capture();
        expect(batch.input.sources.map((source) => source.text).sort()).toEqual([
          "Rule A",
          "Team note",
        ]);
        const updated = await store.commit(
          { ...request, content: "Rule B", expectedRevision: note.revision },
          context,
        );
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
        expect((await capture()).input.sources.map((source) => source.text)).toEqual(["Team note"]);
        grant.memories = [
          { documentId: updated.id, revision: updated.revision, authoritative: true },
        ];
        const current = await capture();
        expect(current.input.sources).toMatchObject([{ text: "Rule B", signal: "authoritative" }]);
        grant.memories[0]!.authoritative = false;
        await expect(current.recheck()).rejects.toThrow(IsolationError);
        const ordinary = await capture();
        await store.remove({ scope: "user", path: note.path, id: note.id }, context);
        await expect(ordinary.recheck()).rejects.toThrow(IsolationError);
      });
    });

    it("pins shared library text to its current version, excluding even the reader's private library", async () => {
      await runAsTenant(actor, async () => {
        const documents = [];
        for (const scope of ["private", "shared"] as const) {
          const library = await createDocumentLibrary(prisma, actor, {
            name: "Rules",
            scope,
            access: "managers",
          });
          const item = await createDocumentItem(prisma, actor, {
            libraryId: library.id,
            name: "Rules",
            content: { kind: "markdown", text: scope },
          });
          documents.push({ libraryId: item.libraryId, itemId: item.id, updatedAt: item.updatedAt });
        }
        grant.documents = documents;
        const batch = await capture();
        expect(batch.input.sources).toMatchObject([{ text: "shared" }]);
        expect(batch.input.sources[0]!.signal).toBeUndefined();
        const { libraryId, itemId } = documents[1]!;
        await updateDocumentItem(prisma, actor, {
          libraryId,
          itemId,
          content: { kind: "markdown", text: "Changed" },
        });
        await expect(batch.recheck()).rejects.toThrow(IsolationError);
      });
    });
  },
);
