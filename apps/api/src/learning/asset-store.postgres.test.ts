import type { Partition } from "@rakazo/adapters/learning";
import { authorizeLearningEvents, captureLearningChanges } from "@rakazo/adapters/learning";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { compileLearningAssets } from "./asset-store.js";
import { compileAuthorizedLearning } from "./compile.js";
import { learningFixture } from "./learning-fixture.test-support.js";
import type { CompilationDependencies } from "./preview-compilation.js";
import { previewLearningCompilation } from "./preview-compilation.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "learning candidates (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);
    async function batch(partition: Partition) {
      const { prisma } = fixture;
      const { links } = await captureLearningChanges(prisma, partition);
      const ids = links.map((link) => link.id);
      const state = { rule: "Use available stock", calls: 0, after: async () => {} };
      const execute: CompilationDependencies["execute"] = async (batch) => {
        state.calls++;
        const result = await compileAuthorizedLearning(prisma, {
          authorize: authorizeLearningEvents(batch, batch.events),
          loadContext: batch.loadContext,
          execute: async () => ({
            candidates: [
              {
                kind: "knowledge",
                topicKey: "stock-rule",
                title: "Inventory calculation",
                scope: "Warehouse",
                exclusions: ["Damaged goods"],
                sourceIds: [links[0]!.fragmentId],
                reason: "Private rationale",
                body: { rule: state.rule, exceptions: [] },
              },
              {
                kind: "knowledge",
                topicKey: "unsafe-topic",
                title: "Contact private@example.invalid",
                scope: "Warehouse",
                exclusions: ["Damaged goods"],
                sourceIds: [links[0]!.fragmentId],
                reason: "Private rationale",
                body: { rule: state.rule, exceptions: [] },
              },
            ],
          }),
        });
        await state.after();
        return result;
      };
      return {
        state,
        links,
        preview: () => previewLearningCompilation({ prisma, execute }, partition, ids),
        run: () => compileLearningAssets({ prisma, execute }, partition, ids, "space"),
      };
    }
    it("keeps previews read only and serializes concurrent replay without re-running extraction", async () => {
      const { actor, enable, send } = await fixture.provision();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        const partition = await enable();
        await send("Use stock after outstanding reservations.");
        const { run, preview, state, links } = await batch(partition);
        expect((await preview()).candidates).toHaveLength(2);
        expect(await prisma.learningAsset.count()).toBe(0);
        const receipts = await Promise.all([run(), run()]);
        expect(receipts.map((r) => r.created).sort()).toEqual([0, 1]);
        expect(receipts.every((r) => r.restricted === 1)).toBe(true);
        expect(state.calls).toBe(3);
        expect(await prisma.learningAsset.count()).toBe(1);
        const row = await prisma.learningAssetRevision.findFirstOrThrow({
          omit: { content: false },
          include: { edition: { select: { content: true } }, evidence: true },
        });
        expect(row).toMatchObject({
          version: 1,
          manifestVersion: 2,
          submittedAt: null,
          status: "needs_evidence",
          evidence: [{ role: "support", sourceId: links[0]!.id }],
        });
        expect(row.content).toContain("Private rationale");
        expect(row.edition!.content).toContain(state.rule);
        expect(row.edition!.content).not.toContain("Private rationale");
        expect(row.edition!.content).not.toContain(links[0]!.fragmentId);
        const [stored] = await prisma.$queryRaw<{ encrypted: boolean }[]>`
       SELECT r.content LIKE 'rkz1:%' AND e.content LIKE 'rkz1:%' AS encrypted
       FROM learning_asset_revisions r JOIN learning_asset_editions e ON r.id=e."revisionId" WHERE r.id=${row.id}`;
        expect(stored?.encrypted).toBe(true);
        expect(await prisma.learningPublication.count()).toBe(0);
        state.rule = "Deduct reservations and holds";
        expect(await run()).toMatchObject({ created: 1 });
        expect(
          await prisma.learningAssetRevision.findFirst({ where: { version: 2 } }),
        ).toMatchObject({ parentRevisionId: row.id });
        state.rule = "Use available stock";
        expect(await run()).toMatchObject({ unchanged: 1 });
        expect(await prisma.learningAssetRevision.count()).toBe(2);
      });
    });
    it("continues the revision chain from corrected evidence without exposing the old version", async () => {
      const { actor, enable, send } = await fixture.provision();
      const { prisma } = fixture;
      await runAsTenant(actor, async () => {
        const partition = await enable();
        const message = await send("Original business rule");
        const prior = await batch(partition);
        await prior.run();
        const first = await prisma.learningAssetRevision.findFirstOrThrow();
        await prisma.message.update({
          where: { id: message.id },
          data: { blocks: [{ kind: "text", text: "Revised business rule" }] },
        });
        expect(await prisma.learningAssetRevision.count()).toBe(0);
        await expect(prior.run()).rejects.toThrow(IsolationError);
        const fresh = await batch(partition);
        fresh.state.rule = "Only count confirmed inventory";
        expect(await fresh.run()).toMatchObject({ created: 1 });
        const rows = await prisma.learningAssetRevision.findMany({
          select: { assetId: true, version: true, parentRevisionId: true },
        });
        expect(rows).toEqual([{ assetId: first.assetId, version: 2, parentRevisionId: first.id }]);
      });
    });
    it("adds new evidence once without changing a frozen digest and drops a late revoked batch", async () => {
      const { actor, enable, send } = await fixture.provision();
      const { prisma, policies } = fixture;
      await runAsTenant(actor, async () => {
        const scope = await enable();
        await send("Available stock excludes reservations");
        expect(await (await batch(scope)).run()).toMatchObject({ created: 1 });
        const first = await prisma.learningAssetRevision.findFirstOrThrow();
        await send("Check the available quantity only");
        const more = await batch(scope);
        expect(await more.run()).toMatchObject({ supplemented: 1 });
        expect(await more.run()).toMatchObject({ unchanged: 1 });
        expect(await prisma.learningAssetEvidence.count()).toBe(2);
        expect(await prisma.learningAssetRevision.findFirstOrThrow()).toEqual(first);
        more.state.after = async () => {
          await policies.pause(actor, scope.revision);
        };
        more.state.rule = "No longer authorized";
        await expect(more.run()).rejects.toThrow(IsolationError);
        expect(await prisma.learningAssetRevision.count()).toBe(0);
        expect(
          await fixture.system.learningAssetRevision.count({ where: { spaceId: actor.spaceId } }),
        ).toBe(1);
      });
    });
  },
);
