import { randomUUID } from "node:crypto";
import { authorizeLearningEvents, captureLearningChanges } from "@rakazo/adapters/learning";
import { createThreadMessage, IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { learningAssetActions } from "./asset-actions.js";
import { learningAssetCatalog } from "./asset-catalog.js";
import { createAssetQueries } from "./asset-queries.js";
import { compileLearningAssets } from "./asset-store.js";
import { compileAuthorizedLearning } from "./compile.js";
import { learningFixture } from "./learning-fixture.test-support.js";
import type { CompilationDependencies } from "./preview-compilation.js";

type User = { spaceId: string; userId: string };
type Audience = "space" | "organization";
const url = process.env.DATABASE_URL;
const firstCase = "The east depot avoided a short shipment by deducting reserved units.";
const secondCase = "The west depot checked outstanding holds before promising the next delivery.";
const rationale = "Private extraction rationale";
const reviewNote = "Checked both private depot records";
const lesson = "Check available stock before making a delivery commitment.";

describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "learning asset lifecycle (PostgreSQL)",
  () => {
    const fixture = learningFixture(url!);

    async function participants() {
      const source = await fixture.provision();
      const author = source.actor;
      const { actor: manager } = await fixture.provision();
      const { actor: otherOrg } = await fixture.provision();
      const { system } = fixture;
      const { organizationId } = await system.space.findUniqueOrThrow({
        where: { id: author.spaceId },
      });
      const sibling = await system.space.create({
        data: { id: randomUUID(), organizationId, name: "Fulfilment" },
      });
      async function join(userId: string, spaceId: string, role: "admin" | "member") {
        const member = { organizationId, userId, createdAt: new Date() };
        await system.member.create({ data: { ...member, id: randomUUID(), role } });
        await system.spaceMember.createMany({
          data: [{ ...member, id: randomUUID(), spaceId }],
          skipDuplicates: true,
        });
        return { userId, spaceId };
      }
      const reviewer = await join(manager.userId, author.spaceId, "admin");
      // Switch the same reader between a sibling space and their own unrelated organization.
      const reader = await join(otherOrg.userId, sibling.id, "member");
      return { source, author, reviewer, reader, otherOrg };
    }

    function catalog(actor: User) {
      return runAsTenant(actor, () =>
        learningAssetCatalog(fixture.prisma)(actor, { kind: "experience" }),
      );
    }

    async function hidden(...actors: User[]) {
      for (const actor of actors) {
        expect(await catalog(actor)).toEqual({ items: [], nextCursor: null });
      }
    }

    async function draft(
      source: Awaited<ReturnType<typeof fixture.provision>>,
      audience: Audience,
    ) {
      const { actor, enable, send } = source;
      const { spaceId, userId } = actor;
      const { prisma, system } = fixture;
      const group = await system.chatGroup.create({
        data: { spaceId, userId, name: "West depot" },
      });
      const thread = await system.thread.create({ data: { spaceId, userId, groupId: group.id } });
      return runAsTenant(actor, async () => {
        const partition = await enable();
        const message = await send(firstCase);
        const second = await createThreadMessage(prisma, {
          threadId: thread.id,
          role: "user",
          authorUserId: userId,
          blocks: [{ kind: "text", text: secondCase }],
        });
        const { links } = await captureLearningChanges(prisma, partition);
        expect(links).toHaveLength(2);
        const ids = links.map((link) => link.id);
        // Only the model reply is fixed. The compiler resolves both citations from the ledger.
        const execute: CompilationDependencies["execute"] = (batch) =>
          compileAuthorizedLearning(prisma, {
            authorize: authorizeLearningEvents(batch, batch.events),
            loadContext: batch.loadContext,
            execute: async () => ({
              candidates: [
                {
                  kind: "experience",
                  topicKey: "available-stock",
                  title: "Check stock before dispatch",
                  scope: "Warehouse",
                  exclusions: ["Damaged goods"],
                  sourceIds: links.map((link) => link.fragmentId),
                  reason: rationale,
                  body: {
                    situation: "A customer requests a delivery date",
                    action: "Deduct outstanding reservations",
                    outcome: "Avoid promising unavailable stock",
                    lesson,
                  },
                },
              ],
            }),
          });
        expect(
          await compileLearningAssets({ prisma, execute }, partition, ids, audience),
        ).toMatchObject({ status: "compiled", created: 1, restricted: 0 });
        const { items } = await createAssetQueries(prisma).candidates(actor, {
          kind: "experience",
          status: "draft",
        });
        expect(items).toMatchObject([
          {
            audience,
            version: 1,
            submittedAt: null,
            reviewId: null,
            publicationId: null,
          },
        ]);
        const row = items[0]!;
        const write = () => ({
          revisionId: row.revisionId,
          expectedVersion: row.version,
          expectedManifestVersion: row.manifestVersion,
          contentDigest: row.contentDigest,
          evidenceDigest: row.evidenceDigest,
          permissionDigest: row.permissionDigest,
          audience: row.audience,
          requestId: randomUUID(),
          confirmed: true as const,
        });
        const privateValues = [
          firstCase,
          secondCase,
          rationale,
          reviewNote,
          userId,
          message.id,
          second.id,
          ...links.flatMap((link) => [link.id, link.changeId, link.fragmentId]),
        ];
        return { row, write, ids, privateValues, message, partition };
      });
    }

    async function approved(audience: Audience) {
      const { source, author, reviewer, reader, otherOrg } = await participants();
      const { prisma } = fixture;
      const actions = learningAssetActions(prisma);
      const queries = createAssetQueries(prisma);
      const { row, write, ids, privateValues, message, partition } = await draft(source, audience);
      const { revisionId } = row;
      const approval = () => ({
        ...write(),
        decision: "approve" as const,
        reason: reviewNote,
        redistributionConfirmed: audience === "organization",
      });
      const submission = await runAsTenant(author, () => actions.submit(author, write()));
      await runAsTenant(author, async () => {
        await expect(actions.review(author, approval())).rejects.toThrow(IsolationError);
      });
      const { reviewId, redactedEdition } = await runAsTenant(reviewer, async () => {
        const preview = await queries.compare(reviewer, { revisionId });
        expect(preview.candidate).toEqual({ ...row, submittedAt: submission.submittedAt });
        expect(preview.redactedEdition).toContain(lesson);
        const evidence = await queries.evidence(reviewer, { revisionId });
        expect(evidence.items).toMatchObject(
          ids.toSorted().map((sourceId) => ({
            sourceId,
            revisionId,
            role: "support",
            kind: "conversation",
          })),
        );
        if (audience === "organization") {
          await expect(
            actions.review(reviewer, { ...approval(), redistributionConfirmed: false }),
          ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
        }
        const review = await actions.review(reviewer, approval());
        return { reviewId: review.reviewId, redactedEdition: preview.redactedEdition };
      });
      const current = () => runAsTenant(author, () => queries.compare(author, { revisionId }));
      expect((await current()).candidate).toMatchObject({
        reviewId,
        decision: "approve",
        publicationId: null,
      });
      await hidden(author, reviewer, reader);
      const request = { ...write(), reviewId };
      const publish = () => runAsTenant(reviewer, () => actions.publish(reviewer, request));
      const withdraw = (publicationId: string) =>
        runAsTenant(reviewer, () => actions.withdraw(reviewer, { ...write(), publicationId }));
      return {
        author,
        reviewer,
        reader,
        otherOrg,
        revisionId,
        redactedEdition,
        privateValues,
        message,
        partition,
        publish,
        withdraw,
        current,
      };
    }

    it("shares only the approved edition after explicit organization publication and removes it on withdrawal", async () => {
      const flow = await approved("organization");
      const { author, reviewer, reader, otherOrg, revisionId, redactedEdition } = flow;
      const { prisma } = fixture;
      const [publication, concurrent] = await Promise.all([flow.publish(), flow.publish()]);
      expect(concurrent).toEqual(publication);
      expect(await flow.publish()).toEqual(publication);
      const { publicationId, publishedAt } = publication;
      const page = await catalog(reader);
      expect(page.items).toMatchObject([
        {
          publicationId,
          revisionId,
          publishedAt,
          redactedEdition,
          audience: "organization",
          version: 1,
          decision: "approve",
          status: "published",
          withdrawnAt: null,
        },
      ]);
      expect(await catalog(author)).toEqual(page);
      await hidden(otherOrg);
      const serialized = JSON.stringify(page);
      for (const value of [...flow.privateValues, reviewer.userId, publication.reviewId]) {
        expect(serialized).not.toContain(value);
      }
      await runAsTenant(reader, async () => {
        const queries = createAssetQueries(prisma);
        await expect(queries.compare(reader, { revisionId })).rejects.toThrow(IsolationError);
        await expect(queries.evidence(reader, { revisionId })).rejects.toThrow(IsolationError);
        expect(await prisma.learningAssetRevision.count({ where: { id: revisionId } })).toBe(0);
        expect(await prisma.learningAssetEvidence.count({ where: { revisionId } })).toBe(0);
        expect(await prisma.learningAssetReview.count({ where: { revisionId } })).toBe(0);
        expect(await prisma.learningPublication.count({ where: { id: publicationId } })).toBe(0);
      });
      const { withdrawnAt } = await flow.withdraw(publicationId);
      expect((await flow.current()).candidate).toMatchObject({ publicationId, withdrawnAt });
      await expect(flow.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
      await hidden(author, reviewer, reader);
      await runAsTenant(reader, async () => {
        expect(await prisma.learningAssetEdition.count({ where: { revisionId } })).toBe(0);
      });
    });

    it("revokes a pending approval before publication and hides a published edition on pause", async () => {
      for (const published of [false, true]) {
        const { author, reviewer, reader, partition, publish } = await approved("organization");
        if (published) {
          await publish();
          expect((await catalog(reader)).items).toHaveLength(1);
        }
        await runAsTenant(author, () => fixture.policies.pause(author, partition.revision));
        await hidden(author, reviewer, reader);
        await expect(publish()).rejects.toThrow(IsolationError);
      }
    });

    it("keeps a space publication local and refuses a stale approval after a source edit", async () => {
      const flow = await approved("space");
      const { author, reader, otherOrg, message, partition, revisionId } = flow;
      const { prisma } = fixture;
      const { publicationId } = await flow.publish();
      expect((await catalog(author)).items).toMatchObject([{ publicationId, audience: "space" }]);
      await hidden(reader, otherOrg);
      await runAsTenant(author, () =>
        prisma.message.update({
          where: { id: message.id },
          data: {
            blocks: [{ kind: "text", text: "The east depot has revised its reservation rule." }],
          },
        }),
      );
      await hidden(author);
      await expect(flow.current()).rejects.toThrow(IsolationError);
      await runAsTenant(author, async () => {
        await expect(createAssetQueries(prisma).evidence(author, { revisionId })).rejects.toThrow(
          IsolationError,
        );
        expect((await captureLearningChanges(prisma, partition)).links).toHaveLength(1);
      });
      await expect(flow.publish()).rejects.toThrow(IsolationError);
      await hidden(author, reader);
      expect(await flow.withdraw(publicationId)).toMatchObject({
        publicationId,
        withdrawnAt: expect.any(String),
      });
    });

    it("hides an organization edition in both spaces as soon as a required source is deleted", async () => {
      const { author, reader, message, publish, withdraw } = await approved("organization");
      const { publicationId } = await publish();
      expect((await catalog(reader)).items).toMatchObject([{ publicationId }]);
      await runAsTenant(author, () => fixture.prisma.message.delete({ where: { id: message.id } }));
      await hidden(author, reader);
      expect(await withdraw(publicationId)).toMatchObject({
        publicationId,
        withdrawnAt: expect.any(String),
      });
    });
  },
);
