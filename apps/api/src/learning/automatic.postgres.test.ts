import {
  createBackgroundJobHandlers,
  GraphileJobPublisher,
  GraphileJobWorkerHost,
  PiAgentRuntime,
} from "@rakazo/adapters";
import type { CompilationDependencies } from "@rakazo/adapters/learning";
import {
  authorizeLearningEvents,
  captureLearningChanges,
  compileAuthorizedLearning,
  configureLearningCompilation,
  createLearningAutomationWorker,
  learningAutomationSweep,
  runAutomaticCompilation,
  stopFailedCompilation,
} from "@rakazo/adapters/learning";
import { createPool, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { learningFixture } from "./learning-fixture.test-support.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "automatic extraction (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);
    async function setup() {
      const { actor, enable, send } = await fixture.provision();
      const { prisma } = fixture;
      return runAsTenant(actor, async () => {
        const partition = await enable();
        const message = await send("Deduct outstanding reservations before confirming stock.");
        const { links } = await captureLearningChanges(prisma, partition);
        const response = {
          candidates: [
            {
              kind: "knowledge",
              topicKey: "stock-rule",
              title: "Inventory calculation",
              scope: "Warehouse",
              exclusions: ["Damaged goods"],
              sourceIds: [links[0]!.fragmentId],
              reason: "Private rationale",
              body: { rule: "Use available stock", exceptions: [] },
            },
          ],
        };
        const configure = (enabled: boolean) =>
          configureLearningCompilation(prisma, partition, enabled);
        const state = {
          calls: 0,
          before: async () => {},
          after: async () => {},
          reply: response as unknown,
        };
        const execute: CompilationDependencies["execute"] = async (batch) => {
          await state.before();
          const result = await compileAuthorizedLearning(prisma, {
            authorize: authorizeLearningEvents(batch, batch.events),
            loadContext: batch.loadContext,
            execute: async () => {
              state.calls++;
              return state.reply;
            },
          });
          await state.after();
          return result;
        };
        const run = (expected?: { completed: bigint; consentVersion: bigint }) =>
          runAutomaticCompilation(
            { prisma, execute },
            partition,
            new AbortController().signal,
            expected,
          );
        const position = async () =>
          (await prisma.learningCompilationQueue.findFirstOrThrow()).completed;
        return { actor, configure, state, run, position, partition, message, execute };
      });
    }

    it("only extracts on explicit consent and commits a space draft with the cursor exactly once", async () => {
      const { actor, configure, run, state, position } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        expect(await run()).toBeNull();
        expect(state.calls).toBe(0);
        await configure(true);
        expect(await run()).toMatchObject({ created: 1 });
        expect(await position()).toBe(1n);
        expect(await run()).toBeNull();
        expect(state.calls).toBe(1);
        expect(
          await prisma.learningAssetRevision.findMany({
            select: { audience: true, authorUserId: true },
          }),
        ).toEqual([{ audience: "space", authorUserId: actor.userId }]);
        expect(await prisma.learningPublication.count()).toBe(0);
      });
    });

    it("keeps unavailable and malformed replies retryable, but accepts a valid empty result", async () => {
      const { actor, configure, run, state, position } = await setup();
      await runAsTenant(actor, async () => {
        await configure(true);
        for (const reply of [null, { candidates: "not an array" }]) {
          state.reply = reply;
          await expect(run()).rejects.toMatchObject({ kind: "SERVICE_UNAVAILABLE" });
          expect(await position()).toBe(0n);
        }
        state.reply = { candidates: [] };
        expect(await run()).toMatchObject({ created: 0, status: "empty" });
        expect(await position()).toBe(1n);
        expect(state.calls).toBe(3);
      });
    });

    it("rechecks consent before sending, then rolls back a late response after reauthorization", async () => {
      const { actor, configure, run, state, position } = await setup();
      await runAsTenant(actor, async () => {
        await configure(true);
        const renew = async () => {
          await configure(false);
          await configure(true);
        };
        state.before = renew;
        await expect(run()).rejects.toThrow(IsolationError);
        expect(state.calls).toBe(0);
        state.before = async () => {};
        state.after = renew;
        await expect(run()).rejects.toThrow(IsolationError);
        expect(state.calls).toBe(1);
        expect(await fixture.prisma.learningAssetRevision.count()).toBe(0);
        expect(await fixture.prisma.learningAsset.count()).toBe(0);
        expect(await position()).toBe(0n);
        state.after = async () => {};
        expect(await run()).toMatchObject({ created: 1 });
        expect(await position()).toBe(1n);
      });
    });

    it("stops only the exhausted position and never applies a retry against a new consent", async () => {
      const { actor, configure, run, state, partition, position } = await setup();
      const { prisma } = fixture;
      const { spaceId } = actor;
      const job = {
        spaceId,
        policyRevision: partition.revision,
        kind: partition.kind,
        completed: "0",
        consentVersion: "1",
      };
      const stop = () =>
        runAsSystem("settle exhausted test job", () => stopFailedCompilation(prisma, job));
      await runAsTenant(actor, async () => {
        await configure(true);
        await expect(stopFailedCompilation(prisma, job)).rejects.toThrow(IsolationError);
        await stop();
        expect(await run()).toBeNull();
        await configure(true);
        await stop();
        expect(await run({ completed: 0n, consentVersion: 1n })).toBeNull();
        expect(await run({ completed: 1n, consentVersion: 3n })).toBeNull();
        expect(state.calls).toBe(0);
        expect(await run({ completed: 0n, consentVersion: 3n })).toMatchObject({ created: 1 });
        job.consentVersion = "3";
        await stop();
        expect(await position()).toBe(1n);
        expect((await prisma.learningCompilationQueue.findFirstOrThrow()).enabled).toBe(true);
      });
    });

    it("sends one captured batch through Graphile and settles it as the live signer", async () => {
      const { actor, configure, state, partition, execute } = await setup();
      const { spaceId, userId } = actor;
      const { prisma, system } = fixture;
      const pool = createPool(url!);
      const publisher = new GraphileJobPublisher(pool);
      const host = new GraphileJobWorkerHost(pool, {
        concurrency: 1,
        pollInterval: 25,
        workload: "maintenance",
      });
      const work = createLearningAutomationWorker(
        {
          prisma,
          mode: "pi",
          runtime: new PiAgentRuntime(),
          billingEnabled: false,
          async resolveModel() {
            throw new Error("Unexpected model resolution");
          },
        },
        (deps, current, signal, claimed) =>
          runAutomaticCompilation({ ...deps, execute }, current, signal, claimed),
      );
      const handlers = createBackgroundJobHandlers({
        prisma,
        learningCompilationWork: work,
      } as Parameters<typeof createBackgroundJobHandlers>[0]);
      const tick = learningAutomationSweep(prisma, publisher);
      const scan = () =>
        runAsSystem("test scheduled learning", () => tick(new AbortController().signal));
      try {
        await system.spaceMember.updateMany({
          where: { spaceId, userId },
          data: {
            organizationModelConnectionId: partition.connectionId,
            organizationModelProvider: "fixture",
            organizationModelId: "synthetic",
          },
        });
        await runAsTenant(actor, () => configure(true));
        await scan();
        await scan();
        await host.start(handlers);
        await vi.waitFor(
          async () => {
            const row = await system.learningCompilationQueue.findFirstOrThrow({
              where: { spaceId },
            });
            expect(row.completed).toBe(1n);
          },
          { timeout: 5000, interval: 50 },
        );
        await scan();
        expect(state.calls).toBe(1);
        expect(
          await system.learningAssetRevision.count({
            where: { spaceId, authorUserId: userId, audience: "space" },
          }),
        ).toBe(1);
        expect(await system.learningPublication.count({ where: { spaceId } })).toBe(0);
      } finally {
        await host.stop();
        await publisher.close();
        await pool.end();
      }
    }, 15000);

    it("advances past deleted sources without invoking a model", async () => {
      const { actor, configure, run, state, position, message } = await setup();
      await runAsTenant(actor, async () => {
        await configure(true);
        await fixture.prisma.message.delete({ where: { id: message.id } });
        expect(await run()).toMatchObject({ created: 0, status: "empty" });
        expect(state.calls).toBe(0);
        expect(await position()).toBe(1n);
      });
    });
  },
);
