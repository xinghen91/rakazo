import { randomUUID } from "node:crypto";
import type { Prisma } from "@rakazo/db";
import { runAsTenant, setSpacePaused, withTransactionRetry } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { bindingFixture } from "./bindings-fixture.test-support.js";
import { learningFixture } from "./learning-fixture.test-support.js";

type Actor = { spaceId: string; userId: string };
type Data = Prisma.LearningAssetBindingUncheckedCreateInput;
type Pin = Pick<
  Data,
  "publicationId" | "revisionId" | "editionId" | "kind" | "contentDigest" | "version"
>;
const url = process.env.DATABASE_URL;

describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "published asset bindings (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);

    async function setup() {
      const flow = await bindingFixture(fixture);
      const { prisma, system } = fixture;
      const { reader, reviewer, organizationId } = flow;
      function data(pin: Pin, overrides: Partial<Data> = {}): Data {
        return {
          ...pin,
          ...reader,
          organizationId,
          requestId: randomUUID(),
          mode: ["agent", "skill", "mcp"].includes(pin.kind) ? "install" : "reference",
          ...overrides,
        };
      }
      const bind = (input: Data, actor: Actor = reader) =>
        runAsTenant(actor, () => prisma.learningAssetBinding.create({ data: input }));
      const read = (id: string, actor: Actor = reader) =>
        runAsTenant(actor, () => prisma.learningAssetBinding.findFirst({ where: { id } }));
      const receipt = (id: string) => system.learningAssetBinding.findFirst({ where: { id } });
      const unbind = (id: string, actor: Actor = reader) =>
        runAsTenant(actor, () => prisma.$executeRaw`SELECT public.learning_unbind(${id})`);
      const count = (pin: Pin, actor: Actor = reviewer) =>
        runAsTenant(actor, async () => {
          const [row] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT public.learning_binding_count(${pin.publicationId}) AS n`;
          return row!.n;
        });
      const install = (kind: "skill" | "mcp", actor: Actor = reader) =>
        system.capabilityInstall.create({
          data: {
            spaceId: actor.spaceId,
            userId: actor.userId,
            kind,
            name: "Stock",
            source: "fixture",
          },
        });
      return { ...flow, data, bind, read, receipt, unbind, count, install };
    }

    it("pins six real publications to the destination tenant without granting source access", async () => {
      const { publish, bind, data, read, reader, reviewer, bot, install } = await setup();
      const { prisma } = fixture;
      for (const kind of ["agent", "skill", "mcp", "knowledge", "experience", "memory"] as const) {
        const { pin } = await publish(kind);
        const input = data(pin, {
          botId: kind === "experience" ? null : bot.id,
          installId: kind === "skill" || kind === "mcp" ? (await install(kind)).id : null,
          ...(kind === "memory" ? { mode: "subscribe" } : {}),
        });
        const row = await bind(input);
        expect(await read(row.id)).toMatchObject({ ...input, invalidatedAt: null });
        expect(await read(row.id, reviewer)).toBeNull();
        await runAsTenant(reader, async () => {
          expect(await prisma.learningPublication.count({ where: { id: pin.publicationId } })).toBe(
            0,
          );
          const bound = await prisma.learningAssetBinding.findFirstOrThrow({
            where: { id: row.id },
            select: { edition: { select: { id: true, contentDigest: true, content: true } } },
          });
          expect(bound.edition).toMatchObject({
            id: pin.editionId,
            contentDigest: pin.contentDigest,
          });
          expect(JSON.parse(bound.edition.content)).toMatchObject({ kind });
          expect(bound.edition.content).not.toContain("Verified dispatch practice");
        });
      }
    });

    it("keeps manager previews and space-only releases out of cross-space bindings", async () => {
      const { approve, data, bind, reviewer, reader, count } = await setup();
      const draft = await approve("experience", [], "space");
      const preview = await runAsTenant(reviewer, () =>
        fixture.prisma.learningAssetEdition.findFirst({ where: { id: draft.pin.editionId } }),
      );
      expect(preview?.id).toBe(draft.pin.editionId);
      await expect(
        bind(data({ ...draft.pin, publicationId: randomUUID() }, reviewer), reviewer),
      ).rejects.toThrow(/Learning binding unavailable|42501/);
      const { pin } = await draft.publish();
      await expect(bind(data(pin), reader)).rejects.toThrow(/Learning binding unavailable|42501/);
      expect(await count(pin)).toBe(0);
      expect(await bind(data(pin, reviewer), reviewer)).toMatchObject({ ...reviewer, ...pin });
      expect(await count(pin)).toBe(1);
    });

    it("rejects forged pins, cross-tenant writes, foreign bots, guest access and synthesized receipts", async () => {
      const { publish, data, bind, peer, reader, botFor, otherOrg, organizationId, count } =
        await setup();
      const { system } = fixture;
      const { pin } = await publish("experience");
      const second = await publish("memory");
      const peerBot = await botFor(peer);
      const foreignBot = await botFor(otherOrg);
      for (const patch of [
        { organizationId: randomUUID() },
        { userId: peer.userId },
        { spaceId: otherOrg.spaceId },
        { botId: peerBot.id },
        { botId: foreignBot.id },
        { version: pin.version + 1 },
        { publicationId: second.pin.publicationId },
        { revisionId: second.pin.revisionId },
        { editionId: second.pin.editionId },
        { contentDigest: "0".repeat(64) },
        { kind: "memory" },
        { invalidatedAt: new Date(), invalidationReason: "removed" },
      ]) {
        await expect(bind(data(pin, patch))).rejects.toThrow(/Learning binding unavailable|42501/);
      }
      const other = await system.space.findUniqueOrThrow({ where: { id: otherOrg.spaceId } });
      await expect(
        bind(data(pin, { spaceId: other.id, organizationId: other.organizationId }), otherOrg),
      ).rejects.toThrow(/Learning binding unavailable|42501/);
      const member = { organizationId_userId: { organizationId, userId: reader.userId } };
      await expect(bind(data(pin, { mode: "install" }))).rejects.toThrow(/check constraint|23514/i);
      await expect(system.learningAssetBinding.create({ data: data(pin) })).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );
      const { id } = await bind(data(pin));
      await system.member.update({ where: member, data: { role: "guest" } });
      await runAsTenant(reader, async () => {
        expect(await fixture.prisma.learningAssetBinding.count({ where: { id } })).toBe(0);
      });
      await expect(bind(data(pin, { mode: "subscribe" }))).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );
      expect(await count(pin)).toBe(1);
    });

    it("refuses direct mutation even when provisioning grants table DML, and rolls back unbinding", async () => {
      const { publish, data, bind, reader, read } = await setup();
      const { prisma } = fixture;
      const { pin } = await publish("memory");
      const row = await bind(data(pin, { mode: "subscribe" }));
      await runAsTenant(reader, async () => {
        // A fresh migration revokes these privileges. Re-provisioned roles can have
        // them again, but the absence of UPDATE/DELETE policies still hides every row.
        for (const mutate of [
          () =>
            prisma.$executeRaw`UPDATE public.learning_asset_bindings SET version = version + 1 WHERE id = ${row.id}`,
          () => prisma.$executeRaw`DELETE FROM public.learning_asset_bindings WHERE id = ${row.id}`,
        ]) {
          const changed = await mutate().catch((error: unknown) => {
            expect(String(error)).toMatch(/permission denied|42501/i);
            return 0;
          });
          expect(changed).toBe(0);
        }
        const rollback = new Error("Discard removal");
        await expect(
          prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT public.learning_unbind(${row.id})`;
            expect(await tx.learningAssetBinding.count({ where: { id: row.id } })).toBe(0);
            throw rollback;
          }),
        ).rejects.toBe(rollback);
      });
      expect(await read(row.id)).toEqual(row);
    });

    it("checks local installation ownership, tool policy and bot availability at read and creation", async () => {
      const { publish, data, bind, read, reader, bot, peer, install } = await setup();
      const { system } = fixture;
      const { pin } = await publish("skill");
      const local = await install("skill");
      const foreign = await install("skill", peer);
      const connector = await install("mcp");
      for (const installId of [foreign.id, connector.id])
        await expect(bind(data(pin, { installId }))).rejects.toThrow(
          /Learning binding unavailable|42501/,
        );
      const selected = data(pin, { botId: bot.id, installId: local.id });
      const { id } = await bind(selected);
      await system.capabilityInstall.update({ where: { id: local.id }, data: { allSpaces: true } });
      expect(await read(id)).toBeNull();
      await expect(bind(data(pin, { installId: local.id }))).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );
      await system.capabilityInstall.update({
        where: { id: local.id },
        data: { allSpaces: false },
      });
      expect(await read(id)).toMatchObject(selected);
      await system.bot.update({
        where: { id: bot.id },
        data: { disabledBuiltinTools: ["skill_read"] },
      });
      expect(await read(id)).toBeNull();
      await expect(bind(data(pin, { botId: bot.id }))).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );
      await system.bot.update({
        where: { id: bot.id },
        data: { disabledBuiltinTools: [], archivedAt: new Date() },
      });
      expect(await read(id)).toBeNull();
      await expect(bind(data(pin, { botId: bot.id }))).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );

      const agent = await publish("agent");
      const mcp = await publish("mcp");
      const where = { spaceId: reader.spaceId };
      await system.spacePolicy.create({
        data: { ...where, membersCreateBots: false, restrictTools: true },
      });
      await expect(bind(data(agent.pin))).rejects.toThrow(/Learning binding unavailable|42501/);
      const request = data(mcp.pin, { installId: connector.id });
      await expect(bind(request)).rejects.toThrow(/Learning binding unavailable|42501/);
      await system.spacePolicy.update({
        where,
        data: { allowedTools: [`capability:${connector.id}`] },
      });
      const connected = await bind(request);
      await system.spacePolicy.update({ where, data: { allowedTools: [] } });
      expect(await read(connected.id)).toBeNull();
    });

    it("serializes duplicate targets, preserves used request keys and allows only owner unbinding", async () => {
      const {
        publish,
        data,
        bind,
        read,
        unbind,
        receipt,
        count,
        reader,
        reviewer,
        peer,
        otherOrg,
        bot,
      } = await setup();
      const { pin } = await publish("experience");
      const request = data(pin);
      const insert = () =>
        runAsTenant(reader, () =>
          fixture.prisma.learningAssetBinding.createMany({ data: [request], skipDuplicates: true }),
        );
      const results = await Promise.all([insert(), insert()]);
      expect(results.map((result) => result.count).sort()).toEqual([0, 1]);
      const row = await runAsTenant(reader, () =>
        fixture.prisma.learningAssetBinding.findFirstOrThrow({
          where: { requestId: request.requestId },
        }),
      );
      await expect(bind(data(pin))).rejects.toMatchObject({ code: "P2002" });
      await expect(bind({ ...request, botId: bot.id })).rejects.toMatchObject({ code: "P2002" });
      expect(await count(pin)).toBe(1);
      const sameUserInSource = { ...reader, spaceId: reviewer.spaceId };
      for (const actor of [peer, sameUserInSource, otherOrg]) {
        expect(await read(row.id, actor)).toBeNull();
        await unbind(row.id, actor);
      }
      expect(await read(row.id)).toMatchObject(request);
      await unbind(row.id);
      await unbind(row.id);
      expect(await read(row.id)).toBeNull();
      expect(await receipt(row.id)).toMatchObject({
        invalidationReason: "removed",
        invalidatedAt: expect.any(Date),
        invalidatedByPublicationId: null,
      });
      expect(await count(pin)).toBe(0);
      await expect(bind(request)).rejects.toMatchObject({ code: "P2002" });
      expect((await bind(data(pin))).id).not.toBe(row.id);
    });

    it("cascades withdrawal through pinned dependencies and counts each affected binding once", async () => {
      const { publish, bind, data, count, read, receipt, unbind, peer, reader, otherOrg, bot } =
        await setup();
      const root = await publish("experience");
      const child = await publish("memory", [root.pin.revisionId]);
      const leaf = await publish("skill", [child.pin.revisionId]);
      const independent = await publish("agent");
      const direct = await bind(data(root.pin));
      const dependent = await bind(data(child.pin, { mode: "subscribe" }));
      const transitive = await bind(data(leaf.pin, peer), peer);
      const unaffected = await bind(data(independent.pin, { botId: bot.id }));
      const removed = await bind(data(child.pin, { botId: bot.id }));
      await unbind(removed.id);
      expect(await count(root.pin)).toBe(3);
      expect(await count(child.pin)).toBe(2);
      expect(await count(leaf.pin)).toBe(1);
      for (const actor of [peer, reader, otherOrg]) expect(await count(root.pin, actor)).toBe(0);
      const dependencies = (pin: Pin) =>
        runAsTenant(reader, async () => {
          const [row] = await fixture.prisma.$queryRaw<
            { n: number | null }[]
          >`SELECT public.learning_reference_dependencies(${pin.editionId}) AS n`;
          return row!.n;
        });
      expect(await dependencies(child.pin)).toBe(1);
      // The deferred dependency constraint still protects a single pinned target.
      await expect(
        fixture.system.learningAssetRevision.delete({ where: { id: root.pin.revisionId } }),
      ).rejects.toThrow(/learning_dependency_target_fk|ForeignKeyConstraintViolation|foreign key/i);
      const result = await root.withdraw();
      expect(result.publicationId).toBe(root.pin.publicationId);
      expect(result.affectedBindings).toBe(3);
      expect(await dependencies(child.pin)).toBeNull();
      expect(await root.withdraw()).toEqual(result);
      expect(await count(root.pin)).toBe(3);
      expect(await count(child.pin)).toBe(0);
      expect(await count(leaf.pin)).toBe(0);
      for (const row of [direct, dependent, transitive]) {
        expect(await read(row.id, row)).toBeNull();
        expect(await receipt(row.id)).toMatchObject({
          invalidationReason: row.id === direct.id ? "withdrawn" : "dependency",
          invalidatedByPublicationId: root.pin.publicationId,
          invalidatedAt: expect.any(Date),
        });
      }
      expect(await receipt(removed.id)).toMatchObject({ invalidationReason: "removed" });
      expect(await read(unaffected.id)).toEqual(unaffected);
      for (const { pin } of [root, child, leaf])
        await expect(bind(data(pin))).rejects.toThrow(/Learning binding unavailable|42501/);
    });

    it("retries a stale withdrawal snapshot when a dependent binding committed in another tenant", async () => {
      const { publish, bind, data, read, reviewer, count, receipt } = await setup();
      const root = await publish("experience");
      const child = await publish("memory", [root.pin.revisionId]);
      const { publicationId } = root.pin;
      const withdrawRequestId = randomUUID();
      const id = randomUUID();
      let attempts = 0;
      await runAsTenant(reviewer, () =>
        withTransactionRetry(() =>
          fixture.prisma.$transaction(
            async (tx) => {
              const [before] = await tx.$queryRaw<{ n: number }[]>`
            SELECT public.learning_binding_count(${publicationId}) AS n`;
              if (++attempts === 1) {
                expect(before?.n).toBe(0);
                // Commit the binding after the withdrawal snapshot without timers or sleep.
                await bind(data(child.pin, { id }));
              } else {
                expect(before?.n).toBe(1);
              }
              await tx.learningPublication.update({
                where: { id: publicationId },
                data: {
                  withdrawnAt: new Date(),
                  withdrawnByUserId: reviewer.userId,
                  withdrawRequestId,
                },
              });
            },
            { isolationLevel: "RepeatableRead" },
          ),
        ),
      );
      expect(attempts).toBe(2);
      expect(await read(id)).toBeNull();
      expect(await count(root.pin)).toBe(1);
      expect(await receipt(id)).toMatchObject({
        invalidationReason: "dependency",
        invalidatedByPublicationId: publicationId,
      });
    });

    it("hides a live receipt immediately on a target pause or source deletion", async () => {
      const { publish, data, bind, read, receipt, reader, message, author } = await setup();
      const { pin, withdraw } = await publish("experience");
      const { id } = await bind(data(pin));
      expect(await setSpacePaused(fixture.system, reader.spaceId, true)).toBe(true);
      expect(await read(id)).toBeNull();
      expect(await setSpacePaused(fixture.system, reader.spaceId, false)).toBe(true);
      expect(await read(id)).toMatchObject(pin);
      await runAsTenant(author, () => fixture.prisma.message.delete({ where: { id: message.id } }));
      expect(await read(id)).toBeNull();
      await expect(bind(data(pin, { mode: "subscribe" }))).rejects.toThrow(
        /Learning binding unavailable|42501/,
      );
      expect(await receipt(id)).toMatchObject({ invalidatedAt: null });
      await withdraw();
      expect(await receipt(id)).toMatchObject({ invalidationReason: "withdrawn" });
    });

    it("cascades deletion of only the selected target and keeps the shared publication intact", async () => {
      const { publish, data, bind, read, receipt, reader, peer, count, bot, install } =
        await setup();
      const { system } = fixture;
      const { pin } = await publish("skill");
      const { id: installId } = await install("skill");
      const selected = await bind(data(pin, { botId: bot.id }));
      const installed = await bind(data(pin, { installId }));
      const personal = await bind(data(pin));
      const kept = await bind(data(pin, peer), peer);
      expect(await count(pin)).toBe(4);
      await system.bot.delete({ where: { id: bot.id } });
      expect(await receipt(selected.id)).toBeNull();
      expect(await count(pin)).toBe(3);
      await system.capabilityInstall.delete({ where: { id: installId } });
      expect(await receipt(installed.id)).toBeNull();
      expect(await count(pin)).toBe(2);
      await system.spaceMember.delete({ where: { spaceId_userId: reader } });
      expect(await receipt(personal.id)).toBeNull();
      expect(await read(kept.id, peer)).toEqual(kept);
      expect(await count(pin)).toBe(1);
      await system.space.delete({ where: { id: reader.spaceId } });
      expect(await receipt(kept.id)).toBeNull();
      expect(await system.learningPublication.count({ where: { id: pin.publicationId } })).toBe(1);
    });

    it("deletes source-side bindings without deleting a target bot or installation", async () => {
      const { publish, data, bind, receipt, bot, install } = await setup();
      const { system } = fixture;
      const { pin } = await publish("skill");
      const { id: installId } = await install("skill");
      const { id } = await bind(data(pin, { botId: bot.id, installId }));
      const { assetId } = await system.learningAssetRevision.findUniqueOrThrow({
        where: { id: pin.revisionId },
        select: { assetId: true },
      });
      await system.learningAsset.delete({ where: { id: assetId } });
      expect(await receipt(id)).toBeNull();
      expect(await system.learningPublication.count({ where: { id: pin.publicationId } })).toBe(0);
      expect(await system.bot.count({ where: { id: bot.id } })).toBe(1);
      expect(await system.capabilityInstall.count({ where: { id: installId } })).toBe(1);
    });
  },
);
