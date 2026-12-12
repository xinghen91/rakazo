import { randomUUID } from "node:crypto";
import type { CompilationDependencies } from "@rakazo/adapters/learning";
import {
  authorizeLearningEvents,
  captureLearningChanges,
  compileAuthorizedLearning,
  compileLearningAssets,
} from "@rakazo/adapters/learning";
import type { ApprovedMcpContract, LearningKind } from "@rakazo/core";
import { createThreadMessage, runAsTenant } from "@rakazo/db";
import { expect } from "vitest";
import { createDocumentItem, createDocumentLibrary } from "../content/document-library.js";
import { learningAssetActions } from "./asset-actions.js";
import { createAssetQueries } from "./asset-queries.js";
import type { learningFixture } from "./learning-fixture.test-support.js";

type Actor = { spaceId: string; userId: string };
type Fixture = ReturnType<typeof learningFixture>;
const contract: ApprovedMcpContract = {
  id: "stock-lookup",
  approved: true,
  version: "v1",
  tool: "stock.read",
  inputs: ["Item"],
  outputs: ["Available units"],
  permissions: ["stock.read"],
  healthCheck: "Verify units",
  access: "read",
  failures: ["Unknown item"],
};
const bodies = {
  experience: {
    situation: "Stock was reserved",
    action: "Check holds",
    outcome: "Avoided a short shipment",
    lesson: "Deduct outstanding holds before confirming delivery",
  },
  memory: {
    agreement: "Use available stock",
    audience: "Planners",
    trigger: "Order review",
    invalidation: "Stock policy changes",
  },
  knowledge: { rule: "Exclude reservations from available stock", exceptions: [] },
  skill: {
    inputs: ["Stock", "Holds"],
    steps: ["Subtract holds"],
    outputs: ["Available units"],
    onMissing: "Ask the planner",
    tests: ["Ten units less two held leaves eight"],
  },
  agent: {
    role: "Planner",
    trigger: "New order",
    responsibilities: ["Verify availability"],
    handoff: "Send to supervisor",
    deliverables: ["Draft schedule"],
  },
  mcp: { intent: "Check available units", contractId: contract.id },
} satisfies Record<LearningKind, unknown>;

export async function bindingFixture(fixture: Fixture) {
  const { prisma, system, policies } = fixture;
  const source = await fixture.provision();
  const author = source.actor;
  const { actor: manager } = await fixture.provision();
  const { actor: otherOrg } = await fixture.provision();
  const { organizationId } = await system.space.findUniqueOrThrow({
    where: { id: author.spaceId },
  });
  const target = await system.space.create({
    data: { id: randomUUID(), organizationId, name: "Dispatch" },
  });
  async function join(userId: string, role: "member" | "admin") {
    const member = { organizationId, userId, createdAt: new Date() };
    await system.member.create({ data: { ...member, id: randomUUID(), role } });
    await system.spaceMember.createMany({
      data: [target.id, author.spaceId].map((spaceId) => ({
        ...member,
        id: randomUUID(),
        spaceId,
      })),
      skipDuplicates: true,
    });
    return { spaceId: target.id, userId };
  }
  const peer = await join(manager.userId, "admin");
  const reviewer = { ...peer, spaceId: author.spaceId };
  const reader = await join(otherOrg.userId, "member");
  const botFor = (actor: Actor) =>
    system.bot.create({
      data: { spaceId: actor.spaceId, userId: actor.userId, name: "Planner", color: "blue" },
    });
  const bot = await botFor(reader);
  const { partition, message, links } = await runAsTenant(author, async () => {
    const { connectionId } = await source.enable();
    const selection = {
      purpose: "learning" as const,
      connectionId,
      conversations: true,
      documents: true,
      memories: false,
      retentionDays: 30,
      startsAt: "2020-01-01T00:00:00.000Z",
    };
    const { revision, previewKey } = await policies.preview(author, selection);
    const { policy } = await policies.enable(author, {
      ...selection,
      expectedRevision: revision,
      previewKey,
    });
    const partition = { kind: "conversation" as const, connectionId, revision: policy.revision };
    const { spaceId, userId } = author;
    const group = await system.chatGroup.create({ data: { spaceId, userId, name: "West depot" } });
    const thread = await system.thread.create({ data: { spaceId, userId, groupId: group.id } });
    const message = await source.send(
      "East dispatch deducted outstanding reservations before confirming the order.",
    );
    await createThreadMessage(prisma, {
      threadId: thread.id,
      role: "user",
      authorUserId: userId,
      blocks: [{ kind: "text", text: "West depot checked holds and avoided a short shipment." }],
    });
    const { links } = await captureLearningChanges(prisma, partition);
    expect(links).toHaveLength(2);
    return { partition, message, links };
  });

  async function manual() {
    const library = await createDocumentLibrary(prisma, author, {
      name: "Dispatch manual",
      scope: "shared",
      access: "managers",
    });
    await createDocumentItem(prisma, author, {
      name: "Available stock",
      libraryId: library.id,
      content: {
        kind: "markdown",
        text: "Stock available for dispatch excludes outstanding holds.",
      },
    });
    const docs = { ...partition, kind: "document" as const };
    const captured = await captureLearningChanges(prisma, docs);
    expect(captured.links).toHaveLength(1);
    return { partition: docs, links: captured.links };
  }

  const actions = learningAssetActions(prisma);
  async function approve(
    kind: LearningKind,
    dependencyIds: string[] = [],
    audience: "space" | "organization" = "organization",
  ) {
    const draft = await runAsTenant(author, async () => {
      const batch = kind === "knowledge" ? await manual() : { partition, links };
      const sourceIds = batch.links.map((link) => link.fragmentId);
      // Only the provider response, accepted outcomes and handbook designation are synthetic.
      // Resolve the actual ledger events again on every compiler authorization check.
      const execute: CompilationDependencies["execute"] = async (request) => {
        const authorize = authorizeLearningEvents(request, request.events);
        return compileAuthorizedLearning(prisma, {
          authorize: async (principal, tx) => {
            const grant = await authorize(principal, tx);
            if (kind === "knowledge" && grant?.documents?.[0])
              grant.documents[0].authoritative = true;
            return grant;
          },
          loadContext: async (principal, tx) => ({
            ...(await request.loadContext?.(principal, tx)),
            dependencyIds,
            approvedContracts: kind === "mcp" ? [contract] : [],
            outcomes:
              kind === "knowledge"
                ? []
                : sourceIds.map((sourceId) => ({ sourceId, signal: "accepted" as const })),
          }),
          execute: async () => ({
            candidates: [
              {
                kind,
                dependencyIds,
                sourceIds,
                body: bodies[kind],
                topicKey: `dispatch-${kind}`,
                title: "Available units before dispatch",
                scope: "Warehouse",
                exclusions: ["Damaged items"],
                reason: "Verified dispatch practice",
              },
            ],
          }),
        });
      };
      const compiled = await compileLearningAssets(
        { prisma, execute },
        batch.partition,
        batch.links.map((link) => link.id),
        audience,
      );
      expect(compiled).toMatchObject({ status: "compiled", created: 1, restricted: 0 });
      const { items } = await createAssetQueries(prisma).candidates(author, {
        kind,
        status: "draft",
      });
      expect(items).toHaveLength(1);
      const row = items[0]!;
      const {
        revisionId,
        contentDigest,
        version,
        manifestVersion,
        evidenceDigest,
        permissionDigest,
      } = row;
      const { id: editionId } = await prisma.learningAssetEdition.findFirstOrThrow({
        where: { revisionId },
        select: { id: true },
      });
      const write = () => ({
        revisionId,
        expectedVersion: version,
        expectedManifestVersion: manifestVersion,
        audience,
        contentDigest,
        evidenceDigest,
        permissionDigest,
        requestId: randomUUID(),
        confirmed: true as const,
      });
      await actions.submit(author, write());
      return { write, pin: { revisionId, editionId, contentDigest, kind, version } };
    });
    const { reviewId } = await runAsTenant(reviewer, () =>
      actions.review(reviewer, {
        ...draft.write(),
        decision: "approve",
        reason: "Verified the published scope",
        redistributionConfirmed: audience === "organization",
      }),
    );
    async function publish() {
      const { publicationId } = await runAsTenant(reviewer, () =>
        actions.publish(reviewer, { ...draft.write(), reviewId }),
      );
      const removal = { ...draft.write(), publicationId };
      const withdraw = () => runAsTenant(reviewer, () => actions.withdraw(reviewer, removal));
      return { pin: { ...draft.pin, publicationId }, withdraw };
    }
    return { pin: draft.pin, publish };
  }
  const publish = async (...args: Parameters<typeof approve>) => (await approve(...args)).publish();
  return {
    author,
    reviewer,
    reader,
    peer,
    otherOrg,
    bot,
    botFor,
    organizationId,
    approve,
    publish,
    message,
    partition,
  };
}
