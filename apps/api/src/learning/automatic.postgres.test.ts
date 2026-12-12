import type { CompilationDependencies } from "@rakazo/adapters/learning";
import {
  authorizeLearningEvents,
  captureLearningChanges,
  compileAuthorizedLearning,
  configureLearningCompilation,
  runAutomaticCompilation,
} from "@rakazo/adapters/learning";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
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
        const run = () =>
          runAutomaticCompilation({ prisma, execute }, partition, new AbortController().signal);
        const position = async () =>
          (await prisma.learningCompilationQueue.findFirstOrThrow()).completed;
        return { actor, configure, state, run, position, response, message };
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
