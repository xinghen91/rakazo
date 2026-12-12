import { randomUUID } from "node:crypto";
import { resolveLearningAssets, revalidateLearningAssets } from "@rakazo/adapters/learning";
import type { RpcOutput } from "@rakazo/contracts";
import { IsolationError, runAsSystem, runAsTenant, setSpacePaused } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { bindingFixture } from "./bindings-fixture.test-support.js";
import { learningFixture } from "./learning-fixture.test-support.js";
import { learningReferences } from "./references.js";

type Flow = Awaited<ReturnType<typeof bindingFixture>>;
type Release = Awaited<ReturnType<Flow["publish"]>>;
type Receipt = RpcOutput<"assets/reference">;
type Actor = Flow["reader"] & { botId: string };
type Asset = Awaited<ReturnType<typeof resolveLearningAssets>>[number];
type Options = Partial<
  Pick<Parameters<typeof resolveLearningAssets>[1], "purpose" | "kind" | "limit" | "query">
>;
const url = process.env.DATABASE_URL;
const memoryRecall = { purpose: "recall", kind: "memory", query: "Order review" } as const;

function expected({ bindingId, pin, mode, kind, title }: Receipt) {
  return { bindingId, ...pin, mode, kind, title, summary: expect.stringMatching(/\S/) };
}

describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "resolving published learning assets for a bot (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);

    async function setup() {
      const flow = await bindingFixture(fixture);
      const { prisma } = fixture;
      const { reader, bot } = flow;
      const actor = { ...reader, botId: bot.id };
      const refs = learningReferences(prisma, randomUUID());
      async function bind(
        release: Release,
        mode: Receipt["mode"] = "reference",
        botId: string | null = bot.id,
      ) {
        const { kind: _, ...pin } = release.pin;
        const target = { pin, mode, botId };
        return runAsTenant(reader, async () => {
          const { previewKey } = await refs.previewReference(reader, target);
          return refs.reference(reader, {
            ...target,
            previewKey,
            confirmed: true,
            requestId: randomUUID(),
          });
        });
      }
      const unbind = ({ bindingId }: Receipt) =>
        runAsTenant(reader, () => refs.unbind(reader, { bindingId, confirmed: true }));
      const resolve = (options: Options = {}, as: Actor = actor) =>
        runAsTenant(as, () =>
          resolveLearningAssets(prisma, {
            ...as,
            purpose: "search",
            query: "dispatch",
            ...options,
          }),
        );
      const recheck = (items: readonly Asset[], as: Actor = actor) =>
        runAsTenant(as, () => revalidateLearningAssets(prisma, as, items));
      return { ...flow, actor, bind, unbind, resolve, recheck };
    }

    it("returns the exact approved pins and only public text for knowledge, experience and memory", async () => {
      const f = await setup();
      const knowledge = await f.bind(await f.publish("knowledge"));
      const experience = await f.bind(await f.publish("experience"), "subscribe");
      const memory = await f.bind(await f.publish("memory"), "subscribe");
      const resolved: Asset[] = [];
      for (const [receipt, options, summary] of [
        [knowledge, { kind: "knowledge" }, /exclude reservations/i],
        [experience, { kind: "experience" }, /holds/i],
        [memory, memoryRecall, /use available stock/i],
      ] as const) {
        const items = await f.resolve(options);
        expect(items).toStrictEqual([expected(receipt)]);
        expect(items[0]!.summary).toMatch(summary);
        resolved.push(...items);
      }
      const text = resolved.map(({ title, summary }) => [title, summary].join(" ")).join("\n");
      const evidence = await fixture.system.learningAssetEvidence.findMany({
        where: { spaceId: f.author.spaceId, revisionId: { in: resolved.map((r) => r.revisionId) } },
        select: { sourceId: true },
      });
      expect(evidence.length).toBeGreaterThan(0);
      for (const value of [
        f.actor.spaceId,
        f.actor.userId,
        f.bot.id,
        f.author.userId,
        f.author.spaceId,
        f.author.address,
        f.author.threadId,
        f.reviewer.userId,
        f.organizationId,
        f.message.id,
        f.partition.connectionId,
        ...evidence.map(({ sourceId }) => sourceId),
        ...resolved.flatMap((item) => [
          item.bindingId,
          item.publicationId,
          item.revisionId,
          item.editionId,
          item.contentDigest,
        ]),
      ])
        expect(text).not.toContain(value);
      expect(text).not.toMatch(
        /East dispatch|West depot|Stock available for dispatch excludes|Verified dispatch practice|Verified the published scope|dispatch-(knowledge|experience|memory)/i,
      );
      expect(text).not.toMatch(
        /\b[a-f0-9]{64}\b|sourceIds|dependencyIds|permissionDigest|evidenceDigest|bindingId|publicationId|organizationId|userId|botId|requestId|previewKey|"body"\s*:/i,
      );
      const limited = await f.resolve({ limit: 1 });
      expect(limited).toHaveLength(1);
      expect(resolved).toContainEqual(limited[0]);
      expect(await f.resolve({ query: "unrelated-geology" })).toEqual([]);
    });

    it("recalls only a triggered subscription and keeps an explicit search reference after unsubscribe", async () => {
      const f = await setup();
      const release = await f.publish("memory");
      const reference = await f.bind(release);
      expect(await f.resolve()).toStrictEqual([expected(reference)]);
      expect(await f.resolve(memoryRecall)).toEqual([]);
      const subscription = await f.bind(release, "subscribe");
      expect(await f.resolve()).toStrictEqual([expected(subscription)]);
      expect(await f.resolve({ ...memoryRecall, query: "Order" })).toEqual([]);
      const recalled = await f.resolve(memoryRecall);
      expect(recalled).toStrictEqual([expected(subscription)]);
      await f.unbind(subscription);
      expect(await f.recheck(recalled)).toEqual([]);
      expect(await f.resolve(memoryRecall)).toEqual([]);
      expect(await f.resolve()).toStrictEqual([expected(reference)]);
    });

    it("never expands personal bookmarks or subscriptions to any bot, including during revalidation", async () => {
      const f = await setup();
      const release = await f.publish("experience");
      const personal = await f.bind(release, "reference", null);
      const subscription = await f.bind(release, "subscribe", null);
      expect(await f.resolve()).toEqual([]);
      expect(await f.resolve({ purpose: "recall" })).toEqual([]);
      const bound = await f.bind(release);
      const hits = await f.resolve();
      expect(hits).toStrictEqual([expected(bound)]);
      const borrowed = [personal, subscription].map(({ bindingId, mode }) => ({
        ...hits[0]!,
        bindingId,
        mode,
      }));
      expect(await f.recheck(borrowed)).toEqual([]);
      const second = { ...f.reader, botId: (await f.botFor(f.reader)).id };
      expect(await f.resolve({}, second)).toEqual([]);
      expect(await f.recheck(hits, second)).toEqual([]);
      await f.unbind(bound);
      expect(await f.resolve()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
      const replacement = await f.bind(release);
      expect(replacement.bindingId).not.toBe(bound.bindingId);
      expect(await f.recheck(hits)).toEqual([]);
      expect(await f.resolve()).toStrictEqual([expected(replacement)]);
    });

    it("does not transfer a valid bot binding to peers, another space, another organization or a forged tenant context", async () => {
      const f = await setup();
      const receipt = await f.bind(await f.publish("knowledge"));
      const hits = await f.resolve();
      expect(hits).toStrictEqual([expected(receipt)]);
      const source = { ...f.reader, spaceId: f.author.spaceId };
      for (const { spaceId, userId } of [f.peer, source, f.otherOrg]) {
        const actor = { spaceId, userId };
        const ownBot = { ...actor, botId: (await f.botFor(actor)).id };
        expect(await f.resolve({}, ownBot)).toEqual([]);
        expect(await f.recheck(hits, ownBot)).toEqual([]);
        const borrowed = { ...actor, botId: f.bot.id };
        expect(await f.resolve({}, borrowed)).toEqual([]);
        expect(await f.recheck(hits, borrowed)).toEqual([]);
      }
      const resolve = () =>
        resolveLearningAssets(fixture.prisma, { ...f.actor, purpose: "search", query: "dispatch" });
      const recheck = () => revalidateLearningAssets(fixture.prisma, f.actor, hits);
      for (const call of [resolve, recheck]) {
        await expect(call()).rejects.toThrow(IsolationError);
        for (const actor of [f.peer, source, f.otherOrg]) {
          await expect(runAsTenant(actor, call)).rejects.toThrow(IsolationError);
        }
        await expect(runAsSystem("test tenant isolation", call)).rejects.toThrow(IsolationError);
      }
    });

    it("reloads the edition instead of trusting cached text and rejects mismatched pins", async () => {
      const f = await setup();
      const receipt = await f.bind(await f.publish("experience"));
      const hits = await f.resolve();
      expect(hits).toStrictEqual([expected(receipt)]);
      const item = hits[0]!;
      const poisoned = {
        ...item,
        title: "Unapproved title",
        summary: "Private unreviewed source",
        userId: f.author.userId,
      };
      expect(await f.recheck([poisoned])).toStrictEqual(hits);
      for (const patch of [
        { publicationId: randomUUID() },
        { revisionId: randomUUID() },
        { editionId: randomUUID() },
        { version: item.version + 1 },
        { contentDigest: "0".repeat(64) },
        { kind: "knowledge" as const },
        { mode: "subscribe" as const },
      ])
        expect(await f.recheck([{ ...item, ...patch }])).toEqual([]);
    });

    it("never exposes an unbound dependency and drops its dependent on withdrawal while retaining independent results", async () => {
      const f = await setup();
      const root = await f.publish("experience");
      const dependent = await f.publish("memory", [root.pin.revisionId]);
      const subscription = await f.bind(dependent, "subscribe");
      const independent = await f.bind(await f.publish("knowledge"));
      const recalled = await f.resolve(memoryRecall);
      expect(recalled).toStrictEqual([expected(subscription)]);
      const serialized = JSON.stringify(recalled);
      for (const value of [
        root.pin.revisionId,
        root.pin.publicationId,
        root.pin.editionId,
        root.pin.contentDigest,
      ]) {
        expect(serialized).not.toContain(value);
      }
      expect(serialized).not.toMatch(/Check holds|short shipment|Deduct outstanding holds/i);
      expect(await f.resolve({ kind: "experience" })).toEqual([]);
      const search = await f.resolve({ kind: "knowledge" });
      expect(search).toStrictEqual([expected(independent)]);
      expect((await root.withdraw()).affectedBindings).toBe(1);
      expect(await f.recheck([...recalled, ...search])).toStrictEqual(search);
      expect(await f.resolve(memoryRecall)).toEqual([]);
      expect(await f.recheck(recalled)).toEqual([]);
    });

    it("blocks fresh searches and cached hits while the bot's learning search tool is disabled", async () => {
      const f = await setup();
      const receipt = await f.bind(await f.publish("knowledge"));
      const hits = await f.resolve();
      expect(hits).toStrictEqual([expected(receipt)]);

      const where = { id: f.bot.id };
      const { disabledBuiltinTools } = f.bot;
      await fixture.system.bot.update({
        where,
        data: { disabledBuiltinTools: [...disabledBuiltinTools, "search_learning_assets"] },
      });
      expect(await f.resolve()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);

      await fixture.system.bot.update({ where, data: { disabledBuiltinTools } });
      expect(await f.resolve()).toStrictEqual(hits);
      expect(await f.recheck(hits)).toStrictEqual(hits);
    });

    it("denies a paused target and an archived bot, then removes a cached subscription after withdrawal", async () => {
      const f = await setup();
      const release = await f.publish("memory");
      const receipt = await f.bind(release, "subscribe");
      const recall = () => f.resolve(memoryRecall);
      const hits = await recall();
      expect(hits).toStrictEqual([expected(receipt)]);
      const { system } = fixture;
      expect(await setSpacePaused(system, f.reader.spaceId, true)).toBe(true);
      expect(await recall()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
      expect(await setSpacePaused(system, f.reader.spaceId, false)).toBe(true);
      expect(await f.recheck(hits)).toStrictEqual(hits);
      const where = { id: f.bot.id };
      await system.bot.update({ where, data: { archivedAt: new Date() } });
      expect(await recall()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
      await system.bot.update({ where, data: { archivedAt: null } });
      expect(await recall()).toStrictEqual(hits);
      await release.withdraw();
      expect(await recall()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
    });

    it("drops a cached experience on loss of membership rights or deletion of its original evidence", async () => {
      const f = await setup();
      const receipt = await f.bind(await f.publish("experience"));
      const hits = await f.resolve();
      expect(hits).toStrictEqual([expected(receipt)]);
      const where = {
        organizationId_userId: { organizationId: f.organizationId, userId: f.reader.userId },
      };
      await fixture.system.member.update({ where, data: { role: "guest" } });
      expect(await f.resolve()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
      await fixture.system.member.update({ where, data: { role: "member" } });
      expect(await f.recheck(hits)).toStrictEqual(hits);
      await runAsTenant(f.author, () =>
        fixture.prisma.message.delete({ where: { id: f.message.id } }),
      );
      expect(await f.resolve()).toEqual([]);
      expect(await f.recheck(hits)).toEqual([]);
    });
  },
);
