import { randomUUID } from "node:crypto";
import type { Partition } from "@rakazo/adapters/learning";
import {
  backfillLearning,
  captureLearningChanges,
  checkLearningLinks,
  learningCaptureSweep,
  learningPolicies,
} from "@rakazo/adapters/learning";
import type { LearningSelection } from "@rakazo/contracts";
import type { PrismaClient, ProvisionedMessagingIdentity } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadMessage,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  setSpacePaused,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const databaseUrl = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !databaseUrl)(
  "durable learning history (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    let prisma: PrismaClient;
    let system: PrismaClient;
    let policies: ReturnType<typeof learningPolicies>;
    let actor: ProvisionedMessagingIdentity;
    let organizationId: string;
    let connectionId: string;
    let start: Date;
    const fixtures: ProvisionedMessagingIdentity[] = [];

    beforeAll(() => {
      db = createDb(databaseUrl!);
      prisma = db.prisma;
      system = asSystem(prisma);
      policies = learningPolicies(prisma, randomUUID());
    });
    beforeEach(async () => {
      actor = await runAsSystem("learning history fixture", () =>
        provisionMessagingIdentity(prisma, {
          provider: "test",
          address: `history-${randomUUID()}`,
        }),
      );
      fixtures.push(actor);
      const space = await system.space.findUniqueOrThrow({ where: { id: actor.spaceId } });
      organizationId = space.organizationId;
      const connection = await system.organizationModelConnection.create({
        data: {
          organizationId,
          label: "History fixture",
          provider: "fixture",
          modelId: "synthetic",
          secretId: randomUUID(),
          ciphertext: "unused",
        },
      });
      connectionId = connection.id;
      start = new Date(Date.now() - 3_600_000);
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

    async function enable(startsAt: string | null = start.toISOString()): Promise<Partition> {
      const selection: LearningSelection = {
        conversations: true,
        documents: false,
        memories: false,
        retentionDays: 30,
        purpose: "learning",
        connectionId,
        startsAt,
      };
      const { revision, previewKey } = await policies.preview(actor, selection);
      const { policy } = await policies.enable(actor, {
        ...selection,
        expectedRevision: revision,
        previewKey,
      });
      return { kind: "conversation", revision: policy.revision, connectionId };
    }

    // Identical business times force the second page to use the object id tie-breaker.
    async function seed(count: number, createdAt = start) {
      const { threadId, userId } = actor;
      const { nextMessageSeq } = await prisma.thread.update({
        where: { id: threadId },
        data: { nextMessageSeq: { increment: count } },
        select: { nextMessageSeq: true },
      });
      const prefix = randomUUID();
      const rows = Array.from({ length: count }, (_, index) => ({
        id: `${prefix}-${String(index).padStart(3, "0")}`,
        threadId,
        seq: nextMessageSeq - count + index,
        authorUserId: userId,
        role: "user",
        createdAt,
        blocks: [{ kind: "text", text: `Reconcile shipment ${index}` }],
      }));
      await prisma.message.createMany({ data: rows });
      return rows.map((row) => row.id);
    }

    function send(text: string) {
      return createThreadMessage(prisma, {
        threadId: actor.threadId,
        authorUserId: actor.userId,
        role: "user",
        blocks: [{ kind: "text", text }],
      });
    }

    // Discard all process-local scheduling state on every pass.
    function restart(client = prisma) {
      return runAsSystem("learning history restart", () =>
        learningCaptureSweep(client)(new AbortController().signal),
      );
    }

    function partition({ revision, kind }: Partition) {
      return { spaceId: actor.spaceId, organizationId, policyRevision: revision, kind };
    }
    function checkpoint(scope: Partition) {
      return prisma.learningCursor.findUniqueOrThrow({
        where: { spaceId_organizationId_policyRevision_kind: partition(scope) },
      });
    }
    function links(scope: Partition) {
      return prisma.learningSource.findMany({
        where: { change: { ...partition(scope), invalidatedAt: null } },
        select: { id: true, change: { select: { objectId: true } } },
        orderBy: { change: { sequence: "asc" } },
      });
    }
    function recheck(scope: Partition, id: string) {
      return prisma.$transaction((tx) => checkLearningLinks(tx, scope, [id]));
    }

    it("resumes an inclusive start boundary after restart and leaves the completed window untouched on live sends", async () => {
      await runAsTenant(actor, async () => {
        await seed(1, new Date(start.getTime() - 1));
        const ids = await seed(101);
        const scope = await enable();
        await restart();
        const first = await checkpoint(scope);
        expect(first).toMatchObject({
          issued: 100n,
          completed: 100n,
          historyAt: start,
          historyObjectId: ids[99],
          historyCompletedAt: null,
          historyGeneration: 1n,
          historyThrough: expect.any(Date),
        });
        const live = await send("Use the latest dispatch note");
        await restart();
        const done = await checkpoint(scope);
        expect(done).toMatchObject({
          issued: 102n,
          completed: 102n,
          historyAt: null,
          historyObjectId: null,
          historyCompletedAt: expect.any(Date),
          historyThrough: first.historyThrough,
          historyGeneration: 2n,
        });
        const expected = [...ids.slice(0, 100), live.id, ids[100]];
        expect((await links(scope)).map((link) => link.change.objectId)).toEqual(expected);
        await restart();
        expect(await checkpoint(scope)).toEqual(done);
        const next = await send("Verify the signature");
        await restart();
        expect(await checkpoint(scope)).toEqual({ ...done, issued: 103n, completed: 103n });
        expect((await links(scope)).at(-1)?.change.objectId).toBe(next.id);
      });
    });

    it("commits live work despite a history row lock, persists backoff and retries the same tail", async () => {
      const url = new URL(databaseUrl!);
      url.searchParams.set(
        "options",
        `${url.searchParams.get("options") ?? ""} -c lock_timeout=150ms`.trim(),
      );
      const worker = createDb(url.href);
      try {
        await runAsTenant(actor, async () => {
          const ids = await seed(101);
          const scope = await enable();
          await restart();
          const before = await checkpoint(scope);
          const first = await send("Current stock was counted");
          // Only the isolated worker has a short lock timeout. The outer transaction
          // holds the missing history row until the entire worker pass has returned.
          await prisma.$transaction(
            async (tx) => {
              const locked = await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM messages WHERE id=${ids[100]!} FOR UPDATE`;
              expect(locked).toHaveLength(1);
              await restart(worker.prisma);
            },
            { timeout: 20_000 },
          );
          const failed = await checkpoint(scope);
          expect(failed).toMatchObject({
            issued: 101n,
            completed: 101n,
            historyFailures: 1,
            historyRetryAt: expect.any(Date),
            historyAt: start,
            historyObjectId: ids[99],
            historyThrough: before.historyThrough,
            historyCompletedAt: null,
            historyGeneration: before.historyGeneration + 1n,
          });
          expect((await links(scope)).at(-1)?.change.objectId).toBe(first.id);
          const second = await send("Reconcile current stock");
          await restart();
          expect(await checkpoint(scope)).toEqual({ ...failed, issued: 102n, completed: 102n });
          // Make the retry due without sleeping or altering the resume position.
          await system.learningCursor.update({
            where: { spaceId_organizationId_policyRevision_kind: partition(scope) },
            data: { historyRetryAt: new Date(0) },
          });
          await restart();
          expect(await checkpoint(scope)).toMatchObject({
            issued: 103n,
            completed: 103n,
            historyFailures: 0,
            historyRetryAt: null,
            historyThrough: before.historyThrough,
            historyCompletedAt: expect.any(Date),
          });
          expect((await links(scope)).slice(-2).map((link) => link.change.objectId)).toEqual([
            second.id,
            ids[100],
          ]);
        });
      } finally {
        await worker.prisma.$disconnect();
        await worker.pool.end();
      }
    });

    it("serializes simultaneous workers through a duplicate-only page and the final missing object", async () => {
      await runAsTenant(actor, async () => {
        const tail = await seed(1, new Date(start.getTime() + 1));
        const scope = await enable();
        const live = await seed(100);
        const pages = await Promise.all([
          backfillLearning(prisma, scope),
          backfillLearning(prisma, scope),
        ]);
        expect(pages).toEqual(
          expect.arrayContaining([
            { registered: 0, more: true },
            { registered: 1, more: false },
          ]),
        );
        const done = await checkpoint(scope);
        expect(done).toMatchObject({
          issued: 101n,
          completed: 0n,
          historyGeneration: 2n,
          historyCompletedAt: expect.any(Date),
          historyFailures: 0,
          historyRetryAt: null,
        });
        const results = await Promise.all([
          captureLearningChanges(prisma, scope),
          captureLearningChanges(prisma, scope),
        ]);
        expect(results.map((page) => page.processed).sort((a, b) => a - b)).toEqual([1, 100]);
        expect((await links(scope)).map((link) => link.change.objectId).sort()).toEqual(
          [...live, ...tail].sort(),
        );
        await Promise.all([restart(), restart()]);
        expect(await checkpoint(scope)).toEqual({ ...done, completed: 101n });
        expect(await links(scope)).toHaveLength(101);
      });
    });

    it("denies a revoked signer mid-window and starts a new policy revision without old evidence", async () => {
      await runAsTenant(actor, async () => {
        await seed(101);
        const scope = await enable();
        await restart();
        const prior = await checkpoint(scope);
        expect(prior.historyObjectId).toBeTruthy();
        const oldLink = (await links(scope))[0]!.id;
        const where = { organizationId_userId: { organizationId, userId: actor.userId } };
        const { role } = await system.member.findUniqueOrThrow({ where });
        await system.member.update({ where, data: { role: "member" } });
        await restart();
        await expect(backfillLearning(prisma, scope)).rejects.toThrow(IsolationError);
        await expect(recheck(scope, oldLink)).rejects.toThrow(IsolationError);
        await system.member.update({ where, data: { role } });
        expect(await checkpoint(scope)).toEqual(prior);

        await policies.pause(actor, scope.revision);
        await restart();
        const fresh = await enable(null);
        await expect(backfillLearning(prisma, scope)).rejects.toThrow(IsolationError);
        const message = await send("Only the current grant applies");
        await restart();
        expect(await checkpoint(fresh)).toMatchObject({
          issued: 1n,
          completed: 1n,
          historyGeneration: 1n,
          historyCompletedAt: expect.any(Date),
        });
        expect((await links(fresh)).map((link) => link.change.objectId)).toEqual([message.id]);
        await expect(recheck(fresh, oldLink)).rejects.toThrow(IsolationError);
        await expect(recheck(scope, oldLink)).rejects.toThrow(IsolationError);
      });
    });

    it("repairs edits behind the completed window on space resume and never revives stale links after sharing again", async () => {
      await runAsTenant(actor, async () => {
        const [original] = await seed(1);
        const scope = await enable();
        await restart();
        const done = await checkpoint(scope);
        const old = (await links(scope))[0]!;
        expect(await setSpacePaused(system, actor.spaceId, true)).toBe(true);
        await system.message.update({
          where: { id: original! },
          data: { blocks: [{ kind: "text", text: "Corrected before reopening" }] },
        });
        await restart();
        await expect(backfillLearning(prisma, scope)).rejects.toThrow(IsolationError);
        expect(await setSpacePaused(system, actor.spaceId, false)).toBe(true);
        expect(await checkpoint(scope)).toEqual(done);
        await restart();
        const resumed = await checkpoint(scope);
        expect(resumed.historyScope).not.toBe(done.historyScope);
        expect(resumed).toMatchObject({ issued: 2n, completed: 2n, historyGeneration: 2n });
        const corrected = (await links(scope))[0]!;
        expect(corrected.id).not.toBe(old.id);
        expect((await recheck(scope, corrected.id)).events).toEqual([
          { kind: "conversation", messageId: original },
        ]);
        await expect(recheck(scope, old.id)).rejects.toThrow(IsolationError);

        const where = { id: actor.botId };
        await system.bot.update({ where, data: { conversationMode: "private" } });
        await restart();
        expect(await links(scope)).toEqual([]);
        await system.bot.update({ where, data: { conversationMode: "shared" } });
        await restart();
        const shared = await links(scope);
        expect(shared).toHaveLength(1);
        expect(shared[0]!.change.objectId).toBe(original);
        expect(shared[0]!.id).not.toBe(corrected.id);
        await expect(recheck(scope, corrected.id)).rejects.toThrow(IsolationError);
        expect(await checkpoint(scope)).toMatchObject({ issued: 3n, completed: 3n });
      });
    });
  },
);
