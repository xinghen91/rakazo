import { randomUUID } from "node:crypto";
import type { LearningCompilationClaim } from "@rakazo/adapters/learning";
import {
  captureLearningChanges,
  configureLearningCompilation,
  withLearningCompilationClaim,
} from "@rakazo/adapters/learning";
import {
  IsolationError,
  LeaseHeldError,
  LeaseLostError,
  runAsSystem,
  runAsTenant,
  setSpacePaused,
} from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { learningFixture } from "./learning-fixture.test-support.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "automatic learning compilation queue (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);

    async function setup() {
      const { actor, enable, send } = await fixture.provision();
      const { prisma, system } = fixture;
      const { spaceId } = actor;
      const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
      const policy = await runAsTenant(actor, enable);
      const where = { spaceId, organizationId, policyRevision: policy.revision, kind: policy.kind };
      const configure = (enabled: boolean) => configureLearningCompilation(prisma, policy, enabled);
      const capture = () => captureLearningChanges(prisma, policy);
      const state = () =>
        prisma.learningCompilationQueue.findFirstOrThrow({
          where,
          select: { enabled: true, enabledByUserId: true, completed: true },
        });
      async function start() {
        expect(await configure(true)).toBe(true);
        const message = await send("Deduct outstanding reservations before confirming stock.");
        expect((await capture()).links).toHaveLength(1);
        return message;
      }
      async function run(work: (page: LearningCompilationClaim) => Promise<void>, limit?: number) {
        const entered = await withLearningCompilationClaim(
          prisma,
          policy,
          { limit },
          async (page) => {
            await work(page);
            return true;
          },
        );
        expect(entered).toBe(true);
      }
      return { actor, policy, where, enable, send, configure, capture, start, state, run };
    }

    it("takes one shared lease and freezes a prefix of captured changes across concurrent work", async () => {
      const { actor, policy, send, configure, capture, run, state } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        await send("First captured change");
        const { links } = await capture();
        const tryClaim = (limit?: number) =>
          withLearningCompilationClaim(prisma, policy, { limit }, async () => true);
        expect(await tryClaim()).toBeNull();
        await configure(true);
        for (const size of [0, 101, 1.5]) {
          await expect(tryClaim(size)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
        }
        await send("Issued but awaiting capture");
        await run(async (page) => {
          expect(page).toMatchObject({ completed: 0n, through: 1n, linkIds: [links[0]!.id] });
          await expect(tryClaim()).rejects.toThrow(LeaseHeldError);
          await configure(true);
          await send("Third change");
          await send("Fourth change");
          expect((await capture()).processed).toBe(3);
          await prisma.$transaction(page.check);
          await prisma.$transaction(page.finish);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
        });
        await run(async (page) => {
          expect(page).toMatchObject({ completed: 1n, through: 3n });
          expect(page.linkIds).toHaveLength(2);
          await prisma.$transaction(page.finish);
        }, 2);
        await run(async (page) => {
          expect(page).toMatchObject({ completed: 3n, through: 4n });
          await prisma.$transaction(page.finish);
        });
        expect(await tryClaim()).toBeNull();
        expect(await state()).toMatchObject({ completed: 4n, enabledByUserId: actor.userId });
      });
    });

    it("rolls back progress with the candidate transaction and propagates failure for a job retry", async () => {
      const { actor, start, run, state, where } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        await start();
        const failure = new Error("Discard compilation");
        await expect(
          run(async (page) => {
            await prisma.$transaction(async (tx) => {
              await page.finish(tx);
              const current = await tx.learningCompilationQueue.findFirstOrThrow({
                where,
                select: { completed: true },
              });
              expect(current.completed).toBe(1n);
              throw failure;
            });
          }),
        ).rejects.toThrow(failure);
        expect((await state()).completed).toBe(0n);
        await run(async (page) => {
          expect(page.completed).toBe(0n);
          await prisma.$transaction(page.finish);
        });
        expect((await state()).completed).toBe(1n);
      });
    });

    it("rejects a released holder after another worker acquires the same unchanged prefix", async () => {
      const { actor, policy, start, run } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        await start();
        const old = await withLearningCompilationClaim(prisma, policy, {}, async (page) => page);
        expect(old).not.toBeNull();
        await run(async (current) => {
          expect(current.consentVersion).toBe(old!.consentVersion);
          expect(current.linkIds).toEqual(old!.linkIds);
          await expect(prisma.$transaction(old!.check)).rejects.toThrow(LeaseLostError);
          await expect(prisma.$transaction(old!.finish)).rejects.toThrow(LeaseLostError);
          await prisma.$transaction(current.finish);
        });
      });
    });

    it("rejects a late response after the same signer switches off and back on during one lease", async () => {
      const { actor, start, run, send, capture, configure, state } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        await start();
        await run((page) => prisma.$transaction(page.finish));
        await send("A later eligible source");
        await capture();
        let previous = 0n;
        await run(async (page) => {
          previous = page.consentVersion;
          await prisma.$transaction(page.check);
          expect(await configure(false)).toBe(false);
          expect(await state()).toMatchObject({
            enabled: false,
            completed: 1n,
            enabledByUserId: null,
          });
          await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
          await configure(true);
          await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
        });
        await run(async (fresh) => {
          expect(fresh.consentVersion).toBeGreaterThan(previous);
          expect(fresh).toMatchObject({ completed: 1n, through: 2n });
          await prisma.$transaction(fresh.finish);
        });
      });
    });

    it("blocks a paused space and requires separate permission on the next policy revision", async () => {
      const { actor, policy, start, enable, configure, run, where, send } = await setup();
      const { prisma, system, policies } = fixture;
      await runAsTenant(actor, async () => {
        await start();
        await run(async (page) => {
          expect(await setSpacePaused(system, actor.spaceId, true)).toBe(true);
          await expect(configure(true)).rejects.toThrow(IsolationError);
          await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
          expect(await setSpacePaused(system, actor.spaceId, false)).toBe(true);
          await prisma.$transaction(page.check);
          await policies.pause(actor, policy.revision);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
        });
        expect(
          await system.learningCompilationQueue.findFirstOrThrow({
            where,
            select: { enabled: true, enabledByUserId: true, completed: true },
          }),
        ).toEqual({ enabled: false, enabledByUserId: null, completed: 0n });
        const fresh = await enable();
        expect(fresh.revision).toBeGreaterThan(policy.revision);
        await expect(configure(true)).rejects.toThrow(IsolationError);
        await send("Evidence under a new policy");
        expect((await captureLearningChanges(prisma, fresh)).links).toHaveLength(1);
        const process = () =>
          withLearningCompilationClaim(prisma, fresh, {}, async (page) => {
            await prisma.$transaction(page.finish);
            return page.through;
          });
        expect(await process()).toBeNull();
        await configureLearningCompilation(prisma, fresh, true);
        expect(await process()).toBe(1n);
      });
    });

    it("rejects foreign, system and non-manager work and binds each grant to its live signer", async () => {
      const { actor, policy, where, start, configure, run, state } = await setup();
      const { actor: foreign } = await fixture.provision();
      const { prisma, system } = fixture;
      await runAsTenant(actor, start);
      const attempt = () => withLearningCompilationClaim(prisma, policy, {}, async () => true);
      async function forbidden() {
        await expect(configure(true)).rejects.toThrow(IsolationError);
        await expect(attempt()).rejects.toThrow(IsolationError);
      }
      await runAsSystem("compilation queue scan", forbidden);
      await runAsTenant(foreign, async () => {
        expect(await prisma.learningCompilationQueue.count({ where })).toBe(0);
        await forbidden();
      });
      const { spaceId, organizationId } = where;
      const peer = { spaceId, userId: foreign.userId };
      const member = { organizationId, userId: peer.userId, createdAt: new Date() };
      const id = randomUUID();
      await system.member.create({ data: { ...member, id, role: "member" } });
      await system.spaceMember.createMany({
        data: [{ ...member, spaceId, id: randomUUID() }],
        skipDuplicates: true,
      });
      await runAsTenant(peer, async () => {
        expect(await prisma.learningCompilationQueue.count({ where })).toBe(0);
        await forbidden();
      });
      await system.member.update({ where: { id }, data: { role: "admin" } });
      await runAsTenant(peer, async () => {
        expect(await attempt()).toBeNull();
        await configure(true);
        expect((await state()).enabledByUserId).toBe(peer.userId);
        await run(async (page) => {
          await runAsTenant(actor, async () => {
            await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
            await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
          });
          await system.member.update({ where: { id }, data: { role: "member" } });
          await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
        });
      });
      await runAsTenant(actor, async () => {
        expect(await attempt()).toBeNull();
        await configure(true);
        await run((page) => prisma.$transaction(page.finish));
      });
    });

    it("rejects changed evidence, then drains the tombstone without picking up a later sequence", async () => {
      const { actor, policy, start, run, capture, send, state } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        for (const invalid of [
          { ...policy, kind: "document" as const },
          { ...policy, connectionId: randomUUID() },
        ]) {
          await expect(configureLearningCompilation(prisma, invalid, true)).rejects.toThrow(
            IsolationError,
          );
        }
        const message = await start();
        await run(async (page) => {
          await prisma.message.delete({ where: { id: message.id } });
          await expect(prisma.$transaction(page.check)).rejects.toThrow(IsolationError);
          await expect(prisma.$transaction(page.finish)).rejects.toThrow(IsolationError);
        });
        expect((await state()).completed).toBe(0n);
        await send("A new independent change");
        const { links } = await capture();
        await run(async (page) => {
          expect(page).toMatchObject({ completed: 0n, through: 1n, linkIds: [] });
          await prisma.$transaction(page.finish);
        }, 1);
        await run(async (page) => {
          expect(page).toMatchObject({ completed: 1n, through: 2n, linkIds: [links[0]!.id] });
          await prisma.$transaction(page.finish);
        });
      });
    });
  },
);
