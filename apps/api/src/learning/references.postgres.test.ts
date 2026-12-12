import { randomUUID } from "node:crypto";
import { appContract } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { bindingFixture } from "./bindings-fixture.test-support.js";
import { learningFixture } from "./learning-fixture.test-support.js";
import { learningReferences } from "./references.js";

type Flow = Awaited<ReturnType<typeof bindingFixture>>;
type Release = Awaited<ReturnType<Flow["publish"]>>;
type Actor = Flow["reader"];
const url = process.env.DATABASE_URL;
const empty = { items: [], nextCursor: null };
const title = "Available units before dispatch";

function target(
  release: Release,
  mode: "reference" | "subscribe" = "reference",
  botId: string | null = null,
) {
  const { kind: _, ...pin } = release.pin;
  return { pin, mode, botId };
}
type Target = ReturnType<typeof target>;

function confirmation(input: Target, previewKey: string) {
  return { ...input, previewKey, requestId: randomUUID(), confirmed: true as const };
}

// An internal or database failure must not make a negative authorization test pass.
async function refused(result: Promise<unknown>) {
  await expect(result).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof IsolationError ||
      (error instanceof ClientError &&
        ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT", "BAD_REQUEST"].includes(error.kind)),
  );
}

describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "fixed learning references (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);

    async function setup() {
      const flow = await bindingFixture(fixture);
      const refs = learningReferences(fixture.prisma, randomUUID());
      function as(actor: Actor) {
        const preview = (input: Target) =>
          runAsTenant(actor, () => refs.previewReference(actor, input));
        const confirm = (input: ReturnType<typeof confirmation>) =>
          runAsTenant(actor, () => refs.reference(actor, input));
        async function prepare(input: Target) {
          const { previewKey } = await preview(input);
          return confirmation(input, previewKey);
        }
        return {
          preview,
          prepare,
          confirm,
          bind: async (input: Target) => confirm(await prepare(input)),
          list: (input: { cursor?: string; limit?: number; botId?: string } = {}) =>
            runAsTenant(actor, () => refs.references(actor, input)),
          unbind: (bindingId: string) =>
            runAsTenant(actor, () => refs.unbind(actor, { bindingId, confirmed: true })),
        };
      }
      const sourceReader = { ...flow.reader, spaceId: flow.author.spaceId };
      return { ...flow, refs, as, destination: as(flow.reader), source: as(sourceReader) };
    }

    it("previews without writing and pins a personal bookmark and an owned bot subscription across spaces", async () => {
      const { publish, destination, source, bot } = await setup();
      const knowledge = await publish("knowledge");
      const memory = await publish("memory", [knowledge.pin.revisionId]);
      const personal = target(knowledge);
      const subscription = target(memory, "subscribe", bot.id);
      const preview = await destination.preview(subscription);
      expect(preview).toEqual({
        ...subscription,
        kind: "memory",
        title,
        dependencyCount: 1,
        previewKey: expect.any(String),
        expiresAt: expect.any(String),
      });
      expect(appContract.assets.previewReference["~orpc"].outputSchema!.parse(preview)).toEqual(
        preview,
      );
      expect(Date.parse(preview.expiresAt)).toBeGreaterThan(Date.now());
      expect(await destination.list()).toEqual(empty);
      const saved = await destination.bind(personal);
      const subscribed = await destination.confirm(confirmation(subscription, preview.previewKey));
      for (const [receipt, input, kind] of [
        [saved, personal, "knowledge"],
        [subscribed, subscription, "memory"],
      ] as const) {
        expect(receipt).toEqual({
          ...input,
          kind,
          title,
          bindingId: expect.any(String),
          createdAt: expect.any(String),
        });
        expect(appContract.assets.reference["~orpc"].outputSchema!.parse(receipt)).toEqual(receipt);
      }
      expect((await destination.list()).items).toEqual(expect.arrayContaining([saved, subscribed]));
      expect(await destination.list({ botId: bot.id })).toEqual({
        items: [subscribed],
        nextCursor: null,
      });
      expect(await destination.list({ botId: randomUUID() })).toEqual(empty);
      expect(await source.list()).toEqual(empty);
    });

    it("binds consent to the exact actor, space, edition, mode and bot even for another eligible reader", async () => {
      const { publish, destination, source, reader, peer, otherOrg, bot, botFor, as, refs } =
        await setup();
      const release = await publish("experience");
      const personal = target(release);
      const request = await destination.prepare(personal);
      // Each of these principals can preview this release on their own.
      await as(peer).preview(personal);
      await source.preview(personal);
      await refused(as(peer).confirm(request));
      await refused(source.confirm(request));
      await refused(as(otherOrg).preview(personal));
      await refused(as(otherOrg).confirm(request));
      await refused(runAsTenant(reader, () => refs.previewReference(peer, personal)));
      await refused(runAsTenant(peer, () => refs.reference(reader, request)));
      const different = await publish("memory");
      for (const changed of [
        { mode: "subscribe" as const },
        { botId: bot.id },
        { pin: target(different).pin },
        { previewKey: `${request.previewKey}x` },
      ])
        await refused(destination.confirm({ ...request, ...changed }));
      const wrongDigest = { ...personal, pin: { ...personal.pin, contentDigest: "0".repeat(64) } };
      await refused(destination.preview(wrongDigest));
      for (const owner of [peer, otherOrg]) {
        const foreign = await botFor(owner);
        await refused(destination.preview({ ...personal, botId: foreign.id }));
      }
      expect(await destination.list()).toEqual(empty);
      expect(await source.list()).toEqual(empty);
      expect(await as(peer).list()).toEqual(empty);
      expect(await destination.confirm(request)).toMatchObject(personal);
    });

    it("limits space releases to their source and excludes installable kinds from reference previews", async () => {
      const { publish, source, destination } = await setup();
      const local = target(await publish("experience", [], "space"));
      const request = await source.prepare(local);
      await refused(destination.preview(local));
      await refused(destination.confirm(request));
      expect(await source.confirm(request)).toMatchObject({ ...local, kind: "experience" });
      for (const kind of ["agent", "skill", "mcp"] as const) {
        const release = await publish(kind);
        await refused(destination.preview(target(release)));
        await refused(destination.preview(target(release, "subscribe")));
      }
      expect(await destination.list()).toEqual(empty);
    });

    it("revokes confirmation and receipt access when the reader becomes a guest", async () => {
      const { publish, destination, reader, organizationId, bot } = await setup();
      const release = await publish("experience");
      const bookmark = target(release);
      const receipt = await destination.bind(bookmark);
      expect(await destination.list()).toEqual({ items: [receipt], nextCursor: null });
      const pending = await destination.prepare(target(release, "subscribe", bot.id));
      await fixture.system.member.update({
        where: { organizationId_userId: { organizationId, userId: reader.userId } },
        data: { role: "guest" },
      });
      await refused(destination.preview(bookmark));
      await refused(destination.confirm(pending));
      await refused(destination.list());
    });

    it("checks expiration and reauthorizes a bot archived after preview", async () => {
      const { publish, destination, bot } = await setup();
      const release = await publish("experience");
      const personal = target(release);
      const preview = await destination.preview(personal);
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(preview.expiresAt) + 1);
      try {
        await refused(destination.confirm(confirmation(personal, preview.previewKey)));
      } finally {
        clock.mockRestore();
      }
      const request = await destination.prepare(target(release, "subscribe", bot.id));
      await fixture.system.bot.update({ where: { id: bot.id }, data: { archivedAt: new Date() } });
      await refused(destination.confirm(request));
      expect(await destination.list()).toEqual(empty);
      expect(await destination.bind(personal)).toMatchObject(personal);
    });

    it("returns one receipt for concurrent retries, rejects request substitution and never resurrects an unbound retry", async () => {
      const { publish, destination, bot, as, peer, otherOrg } = await setup();
      const release = await publish("experience");
      const personal = target(release);
      const request = await destination.prepare(personal);
      const save = () => destination.confirm(request);
      const [first, second] = await Promise.all([save(), save()]);
      expect(second).toEqual(first);
      expect(await save()).toEqual(first);
      const changed = await destination.prepare(target(release, "reference", bot.id));
      await refused(destination.confirm({ ...changed, requestId: request.requestId }));
      const { bindingId } = first;
      for (const actor of [peer, otherOrg]) {
        expect(await as(actor).unbind(bindingId)).toEqual({ removed: true });
      }
      expect(await destination.list()).toEqual({ items: [first], nextCursor: null });
      for (const id of [bindingId, bindingId, randomUUID()]) {
        expect(await destination.unbind(id)).toEqual({ removed: true });
      }
      await refused(save());
      expect(await destination.list()).toEqual(empty);
      expect((await destination.bind(personal)).bindingId).not.toBe(bindingId);
    });

    it("pages the caller's fixed receipts without duplicates after the page anchor is unbound", async () => {
      const { publish, bot, as, peer, destination, source } = await setup();
      const release = await publish("experience");
      const saved = await destination.bind(target(release));
      const own = await destination.bind(target(release, "reference", bot.id));
      const subscription = await destination.bind(target(release, "subscribe"));
      await as(peer).bind(target(release));
      const all = await destination.list();
      expect(all.items).toHaveLength(3);
      expect(all.items).toEqual(expect.arrayContaining([saved, own, subscription]));
      const first = await destination.list({ limit: 1 });
      expect(first.items).toEqual(all.items.slice(0, 1));
      expect(first.nextCursor).toEqual(expect.any(String));
      const cursor = first.nextCursor!;
      await refused(destination.list({ cursor, botId: bot.id }));
      await refused(as(peer).list({ cursor }));
      await refused(source.list({ cursor }));
      await destination.unbind(first.items[0]!.bindingId);
      const rest = await destination.list({ cursor, limit: 2 });
      expect(rest).toEqual({ items: all.items.slice(1), nextCursor: null });
    });

    it("withdraws direct and dependent references once and blocks confirmation of an outstanding preview", async () => {
      const { publish, bot, destination, as, peer } = await setup();
      const root = await publish("experience");
      const dependent = await publish("memory", [root.pin.revisionId]);
      const personal = target(root);
      await destination.bind(personal);
      await as(peer).bind(target(dependent, "subscribe"));
      const pending = await destination.prepare(target(dependent, "reference", bot.id));
      const receipt = await root.withdraw();
      expect(receipt.affectedBindings).toBe(2);
      expect(await root.withdraw()).toEqual(receipt);
      await refused(destination.confirm(pending));
      await refused(destination.preview(personal));
      expect(await destination.list()).toEqual(empty);
      expect(await as(peer).list()).toEqual(empty);
    });
  },
);
