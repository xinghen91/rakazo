import { randomUUID } from "node:crypto";
import { createJobReconciler, InMemoryJobQueue } from "@rakazo/adapters";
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
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadCompilationBatch } from "./compilation-batch.js";
import { createLearningModelExecution } from "./model-execution.js";
import { previewLearningCompilation } from "./preview-compilation.js";

const databaseUrl = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !databaseUrl)(
  "conversation learning ledger (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    let prisma: PrismaClient;
    let system: PrismaClient;
    let policies: ReturnType<typeof learningPolicies>;
    const fixtures: ProvisionedMessagingIdentity[] = [];

    beforeAll(() => {
      db = createDb(databaseUrl!);
      prisma = db.prisma;
      system = asSystem(prisma);
      policies = learningPolicies(prisma, randomUUID());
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

    async function provision() {
      const actor = await runAsSystem("learning ledger fixture", () =>
        provisionMessagingIdentity(prisma, { provider: "test", address: `ledger-${randomUUID()}` }),
      );
      fixtures.push(actor);
      const { spaceId, userId, threadId } = actor;
      const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
      const connection = await system.organizationModelConnection.create({
        data: {
          organizationId,
          label: "Ledger fixture",
          provider: "fixture",
          modelId: "synthetic",
          secretId: randomUUID(),
          ciphertext: "unused",
        },
      });
      const selection: LearningSelection = {
        conversations: true,
        documents: false,
        memories: false,
        retentionDays: 30,
        purpose: "learning",
        connectionId: connection.id,
        startsAt: "2020-01-01T00:00:00.000Z",
      };
      async function enable(): Promise<Partition> {
        const { revision, previewKey } = await policies.preview(actor, selection);
        const { policy } = await policies.enable(actor, {
          ...selection,
          expectedRevision: revision,
          previewKey,
        });
        return { kind: "conversation", revision: policy.revision, connectionId: connection.id };
      }
      function send(text: string, replyToMessageId?: string) {
        return createThreadMessage(prisma, {
          threadId,
          authorUserId: userId,
          role: "user",
          blocks: [{ kind: "text", text }],
          replyToMessageId,
        });
      }
      return { actor, enable, send };
    }

    function check(scope: Partition, ids: string[]) {
      return prisma.$transaction((tx) => checkLearningLinks(tx, scope, ids));
    }

    async function cursor(spaceId: string, scope: Partition) {
      return prisma.$queryRaw<{ issued: bigint; completed: bigint }[]>`
        SELECT issued, completed FROM learning_cursors
        WHERE "spaceId"=${spaceId} AND "policyRevision"=${scope.revision} AND kind=${scope.kind}`;
    }

    it("captures authorized history and live messages on background passes and stops at pause", async () => {
      const { actor, enable, send } = await provision();
      const scope = await runAsTenant(actor, async () => {
        await send("Record the scheduled delivery date.");
        const active = await enable();
        await send("Confirm the receiving team.");
        return active;
      });
      const pass = () =>
        runAsSystem("learning background test", async () => {
          // A fresh instance simulates a restart. Wait for the auxiliary pass before stopping.
          const sweep = learningCaptureSweep(prisma);
          const jobs = new InMemoryJobQueue();
          let finished: Promise<void> | undefined;
          const reconciler = createJobReconciler({
            prisma,
            jobs,
            reconcileLearning: (signal) => (finished = sweep(signal)),
          });
          try {
            await reconciler.reconcileOnce();
            expect(finished).toBeDefined();
            await finished;
          } finally {
            await reconciler.stop();
            await jobs.close();
          }
        });
      const count = () => system.learningSource.count({ where: { spaceId: actor.spaceId } });
      const progress = () => runAsTenant(actor, () => policies.progress(actor));
      expect(await progress()).toEqual({
        revision: scope.revision,
        sources: [{ kind: "conversation", pending: 1, processed: 0, fragments: 0 }],
      });
      await pass();
      expect(await count()).toBe(2);
      await runAsTenant(actor, async () => {
        const first = await loadCompilationBatch(prisma, scope, { limit: 1 });
        expect(first.linkIds).toHaveLength(1);
        expect(first.nextCursor).toBeTruthy();
        const last = await loadCompilationBatch(prisma, scope, {
          limit: 1,
          cursor: first.nextCursor,
        });
        expect(last.linkIds).toHaveLength(1);
        expect(last.nextCursor).toBeNull();
        expect(last.fingerprint).not.toEqual(first.fingerprint);
        const execute = createLearningModelExecution({
          prisma,
          billingEnabled: false,
          resolveModel: async () => {
            throw new Error("The fixture has no selected recipient");
          },
        });
        const preview = await previewLearningCompilation({ prisma, execute }, scope, [
          ...first.linkIds,
          ...last.linkIds,
        ]);
        expect(preview).toMatchObject({ status: "pending_extraction", candidates: [] });
      });
      expect(await progress()).toEqual({
        revision: scope.revision,
        sources: [{ kind: "conversation", pending: 0, processed: 2, fragments: 2 }],
      });
      await pass();
      expect(await count()).toBe(2);
      await runAsTenant(actor, async () => {
        await send("Review a pending delivery.");
        await policies.pause(actor, scope.revision);
        await send("This one is outside the authorized interval.");
      });
      await pass();
      expect(await count()).toBe(2);
      await runAsTenant(actor, async () => {
        expect(await prisma.learningSource.count({ where: { spaceId: actor.spaceId } })).toBe(0);
      });
      expect(await progress()).toBeNull();
    });

    it("resumes history once and advances past tombstones without losing concurrent sends", async () => {
      const { actor, enable, send } = await provision();
      await runAsTenant(actor, async () => {
        const { threadId, userId, spaceId } = actor;
        const { nextMessageSeq } = await prisma.thread.update({
          where: { id: threadId },
          data: { nextMessageSeq: { increment: 101 } },
          select: { nextMessageSeq: true },
        });
        const start = Date.now() - 60_000;
        const history = Array.from({ length: 101 }, (_, i) => ({
          id: randomUUID(),
          threadId,
          seq: nextMessageSeq - 101 + i,
          authorUserId: userId,
          role: "user",
          blocks: [{ kind: "text", text: `Stock check ${i}` }],
          createdAt: new Date(start + i),
        }));
        await prisma.message.createMany({ data: history });
        const scope = await enable();
        const resume = () => backfillLearning(prisma, scope);
        expect(await resume()).toEqual({ registered: 100, more: true });
        const tail = await Promise.all([resume(), resume()]);
        expect(tail.map((page) => page.registered).sort()).toEqual([0, 1]);
        expect(tail.every((page) => !page.more)).toBe(true);
        const [edited, removed] = [history[0]!.id, history[99]!.id];
        const [first, second] = await Promise.all([
          send("Count incoming deliveries"),
          send("Exclude reserved stock"),
          prisma.message.update({
            where: { id: edited },
            data: { blocks: [{ kind: "text", text: "Adjusted count" }] },
          }),
          prisma.message.delete({ where: { id: removed } }),
        ]);
        expect(await resume()).toEqual({ registered: 0, more: false });
        expect(await cursor(spaceId, scope)).toEqual([{ issued: 104n, completed: 0n }]);
        const page = await captureLearningChanges(prisma, scope);
        expect(page).toMatchObject({ processed: 100, more: true });
        expect(page.links).toHaveLength(98);
        expect(await cursor(spaceId, scope)).toEqual([{ issued: 104n, completed: 100n }]);
        const rest = await captureLearningChanges(prisma, scope);
        expect(rest).toMatchObject({ processed: 4, more: false });
        expect(rest.links).toHaveLength(4);
        const events = [];
        for (const { links } of [page, rest]) {
          const batch = await check(
            scope,
            links.map(({ id }) => id),
          );
          events.push(...batch.events);
        }
        const expected = [...history, first, second].filter(({ id }) => id !== removed);
        expect(events).toHaveLength(expected.length);
        expect(events).toEqual(
          expect.arrayContaining(
            expected.map(({ id }) => ({ kind: "conversation", messageId: id })),
          ),
        );
        expect(await cursor(spaceId, scope)).toEqual([{ issued: 104n, completed: 104n }]);
        expect(await captureLearningChanges(prisma, scope)).toEqual({
          processed: 0,
          links: [],
          more: false,
        });
      });
    });

    it("keeps only the corrected version when a write races the history scan", async () => {
      const { actor, enable, send } = await provision();
      await runAsTenant(actor, async () => {
        const message = await send("Draft total");
        const scope = await enable();
        const [history] = await Promise.all([
          backfillLearning(prisma, scope),
          prisma.message.update({
            where: { id: message.id },
            data: { blocks: [{ kind: "text", text: "Reconciled total" }] },
          }),
        ]);
        // Either the trigger wins, or it supersedes a just-registered historical occurrence.
        const page = await captureLearningChanges(prisma, scope);
        expect(page.processed).toBe(history.registered + 1);
        expect(page.links).toHaveLength(1);
        const batch = await check(scope, [page.links[0]!.id]);
        expect(batch.events).toEqual([{ kind: "conversation", messageId: message.id }]);
        expect(await backfillLearning(prisma, scope)).toEqual({ registered: 0, more: false });
        expect((await captureLearningChanges(prisma, scope)).processed).toBe(0);
      });
    });

    it("rejects late links even when a correction restores the exact original fragment", async () => {
      const { actor, enable, send } = await provision();
      await runAsTenant(actor, async () => {
        const scope = await enable();
        const original = "Use the confirmed quantity";
        const message = await send(original);
        async function captureOne() {
          const { links } = await captureLearningChanges(prisma, scope);
          expect(links).toHaveLength(1);
          return links[0]!;
        }
        const first = await captureOne();
        for (const text of ["Use the estimated quantity", original]) {
          await prisma.message.update({
            where: { id: message.id },
            data: { blocks: [{ kind: "text", text }] },
          });
        }
        const restored = await captureOne();
        expect(restored.fragmentId).toBe(first.fragmentId);
        expect(restored.changeId).not.toBe(first.changeId);
        expect(restored.id).not.toBe(first.id);
        expect((await check(scope, [restored.id])).events).toEqual([
          { kind: "conversation", messageId: message.id },
        ]);
        await expect(check(scope, [first.id])).rejects.toThrow(IsolationError);
        await expect(check(scope, [restored.id, first.id])).rejects.toThrow(IsolationError);
        await expect(check(scope, [restored.id, restored.id])).rejects.toThrow(IsolationError);
        expect(await cursor(actor.spaceId, scope)).toEqual([{ issued: 3n, completed: 3n }]);
      });
    });

    it("replaces the reply locator on parent deletion and ignores repeated registration", async () => {
      const { actor, enable, send } = await provision();
      await runAsTenant(actor, async () => {
        const scope = await enable();
        const parent = await send("Verify the count");
        const reply = await send("Use the signed report", parent.id);
        const { links } = await captureLearningChanges(prisma, scope);
        expect(links).toHaveLength(2);
        const before = await check(scope, links.map(({ id }) => id).reverse());
        expect(before.events).toEqual(
          [parent, reply].map(({ id }) => ({
            kind: "conversation",
            messageId: id,
          })),
        );
        await prisma.message.delete({ where: { id: parent.id } });
        // The FK clears replyToMessageId. Replaying either locator must not issue a fourth sequence.
        const replay = (id: string) => prisma.$queryRaw<{ added: boolean }[]>`
          SELECT learning_register('conversation', ${actor.spaceId}, ${id}, ${scope.revision}::int) AS added`;
        for (const result of await Promise.all([
          replay(parent.id),
          replay(reply.id),
          replay(reply.id),
        ]))
          expect(result).toEqual([{ added: false }]);
        const next = await captureLearningChanges(prisma, scope);
        expect(next.processed).toBe(1);
        expect(next.links).toHaveLength(1);
        expect(next.links[0]!.fragmentId).not.toBe(before.links[1]!.fragmentId);
        expect((await check(scope, [next.links[0]!.id])).events).toEqual([
          { kind: "conversation", messageId: reply.id },
        ]);
        for (const link of links)
          await expect(check(scope, [link.id])).rejects.toThrow(IsolationError);
        expect(await backfillLearning(prisma, scope)).toEqual({ registered: 0, more: false });
        expect(await cursor(actor.spaceId, scope)).toEqual([{ issued: 3n, completed: 3n }]);
      });
    });

    it("fences a send racing revocation and only replays surviving messages under a fresh grant", async () => {
      const { actor, enable, send } = await provision();
      await runAsTenant(actor, async () => {
        const old = await enable();
        const original = await send("Confirm the order");
        const { links } = await captureLearningChanges(prisma, old);
        expect(links).toHaveLength(1);
        const ids = links.map(({ id }) => id);
        await check(old, ids);
        const [racing] = await Promise.all([
          send("Check the supplier"),
          policies.pause(actor, old.revision),
        ]);
        const removed = await send("Withdrawn before the next grant");
        await prisma.message.delete({ where: { id: removed.id } });
        await expect(check(old, ids)).rejects.toThrow(IsolationError);
        await expect(captureLearningChanges(prisma, old)).rejects.toThrow(IsolationError);
        await expect(backfillLearning(prisma, old)).rejects.toThrow(IsolationError);

        const renewed = await enable();
        expect(renewed.revision).toBe(old.revision + 2);
        await expect(backfillLearning(prisma, old)).rejects.toThrow(IsolationError);
        await expect(captureLearningChanges(prisma, old)).rejects.toThrow(IsolationError);
        expect(await backfillLearning(prisma, renewed)).toEqual({ registered: 2, more: false });
        const fresh = await captureLearningChanges(prisma, renewed);
        expect(fresh.links).toHaveLength(2);
        const current = fresh.links.map(({ id }) => id);
        const batch = await check(renewed, current);
        expect(batch.events).toEqual(
          expect.arrayContaining(
            [original, racing].map(({ id }) => ({
              kind: "conversation",
              messageId: id,
            })),
          ),
        );
        await expect(check(old, ids)).rejects.toThrow(IsolationError);
        await expect(check(renewed, [...current, ...ids])).rejects.toThrow(IsolationError);
        expect(await cursor(actor.spaceId, renewed)).toEqual([{ issued: 2n, completed: 2n }]);
      });
    });

    it("rejects mixed evidence across two active tenants and restores the caller after switching", async () => {
      const left = await provision();
      const right = await provision();
      function collect({ actor, enable, send }: typeof left) {
        return runAsTenant(actor, async () => {
          const scope = await enable();
          const message = await send("Confirm the same stock rule");
          const { links } = await captureLearningChanges(prisma, scope);
          expect(links).toHaveLength(1);
          return { scope, messageId: message.id, link: links[0]! };
        });
      }
      const [a, b] = await Promise.all([collect(left), collect(right)]);
      expect(a.scope.revision).toBe(b.scope.revision);
      const visible = () => prisma.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM learning_sources WHERE id IN (${a.link.id}::uuid, ${b.link.id}::uuid)`;
      await runAsTenant(left.actor, async () => {
        await runAsTenant(right.actor, async () => {
          expect(await visible()).toEqual([{ id: b.link.id }]);
          await expect(backfillLearning(prisma, a.scope)).rejects.toThrow(IsolationError);
          await expect(captureLearningChanges(prisma, a.scope)).rejects.toThrow(IsolationError);
          await expect(check(a.scope, [a.link.id])).rejects.toThrow(IsolationError);
          await expect(check(b.scope, [b.link.id, a.link.id])).rejects.toThrow(IsolationError);
          expect((await check(b.scope, [b.link.id])).events).toEqual([
            { kind: "conversation", messageId: b.messageId },
          ]);
        });
        expect(await visible()).toEqual([{ id: a.link.id }]);
        await expect(check(a.scope, [b.link.id])).rejects.toThrow(IsolationError);
        const batch = await check(a.scope, [a.link.id]);
        expect(batch.actor).toMatchObject({
          spaceId: left.actor.spaceId,
          userId: left.actor.userId,
        });
        expect(batch.events).toEqual([{ kind: "conversation", messageId: a.messageId }]);
        await system.member.updateMany({
          where: { userId: left.actor.userId, organizationId: batch.actor.organizationId },
          data: { role: "member" },
        });
        expect(await visible()).toEqual([]);
        await expect(check(a.scope, [a.link.id])).rejects.toThrow(IsolationError);
        await expect(backfillLearning(prisma, a.scope)).rejects.toThrow(IsolationError);
        await expect(captureLearningChanges(prisma, a.scope)).rejects.toThrow(IsolationError);
      });
    });
  },
);
