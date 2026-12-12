import { captureLearningChanges, withLearningCompilationClaim } from "@rakazo/adapters/learning";
import type { RpcInput } from "@rakazo/contracts";
import { createThreadEvents, IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { learningAutomation } from "./automation.js";
import { learningFixture } from "./learning-fixture.test-support.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "learning automation consent (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);
    const off = { enabled: false, enabledAt: null, completed: "0", captured: "0" };

    async function setup() {
      const { actor, send, enable } = await fixture.provision();
      const partition = await runAsTenant(actor, enable);
      const { prisma } = fixture;
      const events = createThreadEvents(prisma);
      const learningModel = vi.fn(async () => {
        throw new Error("Changing consent must not dispatch model work.");
      });
      const service = learningAutomation({ prisma, events, learningModel });
      const unavailable = learningAutomation({ prisma, events });
      const read = { expectedRevision: partition.revision };
      const write: RpcInput<"learning/configureAutomation"> = {
        ...read,
        kind: "conversation",
        confirmed: true,
        enabled: true,
      };
      return { actor, send, enable, partition, service, unavailable, learningModel, read, write };
    }

    it("reports captured history and new completed prefixes independently of issued events", async () => {
      const { actor, send, partition, service, read, write, learningModel } = await setup();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        const status = () => service.read(actor, read);
        expect(await status()).toEqual({
          revision: partition.revision,
          sources: [{ kind: "conversation", ...off }],
        });
        await send("Already captured before consent");
        const history = await captureLearningChanges(prisma, partition);
        expect(history.links).toHaveLength(1);
        await send("New but still awaiting capture");
        expect((await status()).sources).toEqual([{ kind: "conversation", ...off, captured: "1" }]);
        await service.configure(actor, write);
        const enabled = await status();
        expect(enabled.sources).toEqual([
          {
            kind: "conversation",
            enabled: true,
            enabledAt: expect.any(String),
            completed: "0",
            captured: "1",
          },
        ]);
        await service.configure(actor, write);
        expect(await status()).toEqual(enabled);
        const complete = () =>
          withLearningCompilationClaim(prisma, partition, {}, async (claim) => {
            await prisma.$transaction(claim.finish);
            return claim.linkIds;
          });
        expect(await complete()).toEqual(history.links.map(({ id }) => id));
        await service.configure(actor, { ...write, enabled: false });
        const recent = await captureLearningChanges(prisma, partition);
        expect(recent.links).toHaveLength(1);
        expect(await complete()).toBeNull();
        expect((await status()).sources).toEqual([
          { kind: "conversation", ...off, completed: "1", captured: "2" },
        ]);
        await service.configure(actor, write);
        expect(await complete()).toEqual(recent.links.map(({ id }) => id));
        expect((await status()).sources[0]).toMatchObject({ completed: "2", captured: "2" });
        expect(learningModel).not.toHaveBeenCalled();
      });
    });

    it("can revoke consent without a model and refuses signing for disabled sources", async () => {
      const { actor, service, unavailable, read, write } = await setup();
      await runAsTenant(actor, async () => {
        await expect(service.configure(actor, { ...write, kind: "memory" })).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        await expect(unavailable.configure(actor, write)).rejects.toMatchObject({
          kind: "SERVICE_UNAVAILABLE",
        });
        await service.configure(actor, write);
        expect((await unavailable.read(actor, read)).sources[0]?.enabled).toBe(true);
        expect(await unavailable.configure(actor, { ...write, enabled: false })).toEqual({
          enabled: false,
        });
        expect((await unavailable.read(actor, read)).sources).toEqual([
          { kind: "conversation", ...off },
        ]);
      });
    });

    it("requires fresh consent for each source after a change and rejects stale controls in both directions", async () => {
      const { actor, service, partition, read, write } = await setup();
      const { policies } = fixture;
      await runAsTenant(actor, async () => {
        await service.configure(actor, write);
        const selection = {
          purpose: "learning" as const,
          conversations: true,
          documents: true,
          memories: true,
          startsAt: null,
          retentionDays: 14,
          connectionId: partition.connectionId,
        };
        const { previewKey, revision } = await policies.preview(actor, selection);
        const { policy } = await policies.enable(actor, {
          ...selection,
          previewKey,
          expectedRevision: revision,
        });
        const fresh = { expectedRevision: policy.revision };
        await expect(service.read(actor, read)).rejects.toMatchObject({ kind: "CONFLICT" });
        expect((await service.read(actor, fresh)).sources).toEqual([
          { kind: "conversation", ...off },
          { kind: "document", ...off },
          { kind: "memory", ...off },
        ]);
        await service.configure(actor, { ...write, ...fresh, kind: "memory" });
        for (const enabled of [false, true]) {
          await expect(
            service.configure(actor, { ...write, enabled, kind: "memory" }),
          ).rejects.toMatchObject({
            kind: "CONFLICT",
          });
        }
        expect((await service.read(actor, fresh)).sources).toEqual([
          { kind: "conversation", ...off },
          { kind: "document", ...off },
          { kind: "memory", ...off, enabled: true, enabledAt: expect.any(String) },
        ]);
      });
    });

    it("binds reads and writes to the live manager and tenant even for equal revision numbers", async () => {
      const { actor, service, read, write } = await setup();
      const other = await setup();
      await runAsTenant(actor, async () => {
        await service.configure(actor, write);
        await expect(service.read(other.actor, read)).rejects.toThrow(IsolationError);
        await expect(service.configure(other.actor, write)).rejects.toThrow(IsolationError);
      });
      await runAsTenant(other.actor, async () => {
        expect((await service.read(other.actor, read)).sources).toEqual([
          { kind: "conversation", ...off },
        ]);
        await expect(service.configure(actor, { ...write, enabled: false })).rejects.toThrow(
          IsolationError,
        );
      });
      await fixture.system.member.updateMany({
        where: { userId: actor.userId },
        data: { role: "member" },
      });
      await runAsTenant(actor, async () => {
        await expect(service.read(actor, read)).rejects.toMatchObject({ kind: "FORBIDDEN" });
        await expect(service.configure(actor, { ...write, enabled: false })).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
      });
    });
  },
);
