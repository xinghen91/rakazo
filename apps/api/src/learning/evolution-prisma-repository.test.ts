import type {
  ApprovedMcpContract,
  AssetUsageFeedback,
  LearningRevision,
  LearningSource,
} from "@rakazo/core";
import { buildInventoryCounterexampleCases, ClientError, compileLearning } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type {
  LearningEvolutionPrismaClient,
  PendingEvolutionDraft,
} from "./evolution-prisma-repository.js";
import {
  createPrismaLearningEvolutionRepository,
  hasLearningEvolutionDelegates,
} from "./evolution-prisma-repository.js";
import { learningEvolutionService } from "./evolution-service.js";

interface FakeOutcomeRow {
  id: string;
  organizationId: string;
  spaceId: string;
  eventKey: string;
  assetRevisionId: string;
  sourceKind: string;
  record: unknown;
  createdAt: Date;
}

interface FakeProposalRow {
  id: string;
  organizationId: string;
  spaceId: string;
  assetKey: string;
  baselineRevisionId: string | null;
  candidateRevisionId: string;
  status: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
}

function createFakeEvolutionDatabase() {
  const outcomes = new Map<string, FakeOutcomeRow>();
  const proposals = new Map<string, FakeProposalRow>();

  const outcomeUniqueKey = (spaceId: string, eventKey: string) =>
    JSON.stringify([spaceId, eventKey]);
  const proposalUniqueKey = (spaceId: string, assetKey: string, candidateRevisionId: string) =>
    JSON.stringify([spaceId, assetKey, candidateRevisionId]);

  function makeClient(): LearningEvolutionPrismaClient {
    const buildTx = (
      outcomeStore: Map<string, FakeOutcomeRow>,
      proposalStore: Map<string, FakeProposalRow>,
    ) => ({
      learningEvolutionOutcome: {
        async findMany({
          where,
        }: {
          where: {
            organizationId: string;
            spaceId: string;
            assetRevisionId?: { in: string[] };
          };
        }) {
          const matched: FakeOutcomeRow[] = [];
          for (const row of outcomeStore.values()) {
            if (row.organizationId !== where.organizationId) continue;
            if (row.spaceId !== where.spaceId) continue;
            if (
              where.assetRevisionId?.in &&
              !where.assetRevisionId.in.includes(row.assetRevisionId)
            ) {
              continue;
            }
            matched.push(structuredClone(row));
          }
          return matched.sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.id.localeCompare(right.id),
          );
        },
        async createMany({
          data,
          skipDuplicates,
        }: {
          data: Array<{
            id: string;
            organizationId: string;
            spaceId: string;
            eventKey: string;
            assetRevisionId: string;
            sourceKind: string;
            record: unknown;
            createdAt?: Date;
          }>;
          skipDuplicates?: boolean;
        }) {
          let count = 0;
          for (const item of data) {
            const key = outcomeUniqueKey(item.spaceId, item.eventKey);
            if (outcomeStore.has(key)) {
              if (skipDuplicates) continue;
              throw new Error(`Duplicate outcome (${item.spaceId}, ${item.eventKey})`);
            }
            outcomeStore.set(key, {
              id: item.id,
              organizationId: item.organizationId,
              spaceId: item.spaceId,
              eventKey: item.eventKey,
              assetRevisionId: item.assetRevisionId,
              sourceKind: item.sourceKind,
              record: structuredClone(item.record),
              createdAt: item.createdAt ?? new Date(),
            });
            count += 1;
          }
          return { count };
        },
      },
      learningEvolutionProposal: {
        async findMany({
          where,
        }: {
          where: {
            organizationId: string;
            spaceId: string;
            assetKey?: string;
          };
        }) {
          const matched: FakeProposalRow[] = [];
          for (const row of proposalStore.values()) {
            if (row.organizationId !== where.organizationId) continue;
            if (row.spaceId !== where.spaceId) continue;
            if (where.assetKey && row.assetKey !== where.assetKey) continue;
            matched.push(structuredClone(row));
          }
          return matched.sort(
            (left, right) =>
              right.updatedAt.getTime() - left.updatedAt.getTime() ||
              left.id.localeCompare(right.id),
          );
        },
        async upsert({
          where,
          create,
          update,
        }: {
          where: {
            spaceId_assetKey_candidateRevisionId: {
              spaceId: string;
              assetKey: string;
              candidateRevisionId: string;
            };
          };
          create: {
            id: string;
            organizationId: string;
            spaceId: string;
            assetKey: string;
            baselineRevisionId: string | null;
            candidateRevisionId: string;
            status: string;
            record: unknown;
            createdAt?: Date;
            updatedAt?: Date;
          };
          update: {
            baselineRevisionId: string | null;
            status: string;
            record: unknown;
            updatedAt?: Date;
          };
        }) {
          const key = proposalUniqueKey(
            where.spaceId_assetKey_candidateRevisionId.spaceId,
            where.spaceId_assetKey_candidateRevisionId.assetKey,
            where.spaceId_assetKey_candidateRevisionId.candidateRevisionId,
          );
          const existing = proposalStore.get(key);
          const next: FakeProposalRow = existing
            ? {
                ...existing,
                baselineRevisionId: update.baselineRevisionId,
                status: update.status,
                record: structuredClone(update.record),
                updatedAt: update.updatedAt ?? new Date(),
              }
            : {
                id: create.id,
                organizationId: create.organizationId,
                spaceId: create.spaceId,
                assetKey: create.assetKey,
                baselineRevisionId: create.baselineRevisionId,
                candidateRevisionId: create.candidateRevisionId,
                status: create.status,
                record: structuredClone(create.record),
                createdAt: create.createdAt ?? new Date(),
                updatedAt: create.updatedAt ?? new Date(),
              };
          proposalStore.set(key, next);
          return structuredClone(next);
        },
      },
    });

    const root = buildTx(outcomes, proposals);
    return {
      ...root,
      async $transaction<T>(fn: (tx: typeof root) => Promise<T>): Promise<T> {
        const stagedOutcomes = new Map(
          [...outcomes.entries()].map(([k, v]) => [k, structuredClone(v)] as const),
        );
        const stagedProposals = new Map(
          [...proposals.entries()].map(([k, v]) => [k, structuredClone(v)] as const),
        );
        const result = await fn(buildTx(stagedOutcomes, stagedProposals));
        outcomes.clear();
        for (const [k, v] of stagedOutcomes.entries()) outcomes.set(k, v);
        proposals.clear();
        for (const [k, v] of stagedProposals.entries()) proposals.set(k, v);
        return result;
      },
    };
  }

  return { makeClient, outcomes, proposals };
}

function buildSampleProposal(): PendingEvolutionDraft {
  const contract: ApprovedMcpContract = {
    id: "inventory-query-v1",
    version: "1",
    approved: true,
    tool: "query_inventory",
    inputs: ["sku"],
    outputs: ["available_qty"],
    access: "read",
    permissions: ["inventory.read"],
    healthCheck: "Query public sample SKU availability",
    failures: ["unknown sku"],
  };
  const sourceA: LearningSource = {
    id: "proj-alpha",
    kind: "project",
    caseKey: "project-alpha",
    signal: "accepted",
    text: "Project Alpha checked 450 available footpads and emitted draft pending manager approval.",
  };
  const sourceB: LearningSource = {
    id: "proj-beta",
    kind: "project",
    caseKey: "project-beta",
    signal: "accepted",
    text: "Project Beta reused the same inventory check and kept promises in draft.",
  };
  const compiled = compileLearning(
    { sources: [sourceA, sourceB], approvedContracts: [contract] },
    {
      candidates: [
        {
          kind: "skill",
          topicKey: "inventory.promise",
          title: "Order material and capacity check",
          scope: "Manufacturing order delivery promise check",
          exclusions: ["Never commit delivery without manager approval"],
          sourceIds: ["proj-alpha", "proj-beta"],
          reason: "Validated across two projects",
          body: {
            inputs: ["available_qty", "unit_consumption", "demand", "capacity"],
            steps: ["Read inventory", "Compute max units", "Emit draft"],
            outputs: ["draft_plan"],
            onMissing: "Pause material conclusion",
            tests: ["450 available yields max 112 units"],
          },
        },
      ],
    },
  );
  const baseline: LearningRevision = {
    revisionId: "rev-skill-v1",
    state: "published",
    candidate: compiled.candidates[0]!,
  };
  const correction: AssetUsageFeedback = {
    id: "corr-1",
    eventKey: "evt-corr-1",
    sourceKind: "conversation",
    eventType: "correction",
    caseKey: "chat-1",
    usedRevisionId: baseline.revisionId,
    ticketId: null,
    projectId: null,
    bindingId: "bind-skill-1",
    occurredAt: "2026-12-12T10:00:00.000Z",
    summary: "New ERP on-hand stock includes 60 frozen footpads; subtract frozen stock first.",
  };
  const built = learningEvolutionService().buildEvolutionProposal({
    activeRevisions: [baseline],
    feedbackEvents: [correction],
    learningSources: [sourceA, sourceB],
    bindings: [{ bindingId: "bind-skill-1", revisionId: baseline.revisionId, policy: "notify" }],
    extractionReply: {
      candidates: [
        {
          kind: "skill",
          topicKey: baseline.candidate.topicKey,
          title: baseline.candidate.title,
          scope: baseline.candidate.scope,
          exclusions: baseline.candidate.exclusions,
          sourceIds: ["proj-alpha", "proj-beta", correction.id],
          counterexamples: [
            {
              when: "ERP returns on-hand 480 with 60 frozen",
              expected: "Available 420, max 105 units draft",
              sourceIds: [correction.id],
            },
          ],
          reason: "Subtract frozen stock when ERP reports on-hand quantity",
          baseRevisionId: baseline.revisionId,
          body: {
            ...baseline.candidate.body,
            inputs: ["inventory_basis", "quantity", "frozen_qty", "unit_consumption"],
          },
        },
      ],
    },
    replayCasesByAsset: {
      [baseline.revisionId]: buildInventoryCounterexampleCases(),
    },
  });
  return built.proposals[0]!;
}

describe("createPrismaLearningEvolutionRepository", () => {
  it("persists outcomes idempotently across restarts, filters by assetRevisionIds, and isolates spaces", async () => {
    const db = createFakeEvolutionDatabase();
    const repoA = createPrismaLearningEvolutionRepository(db.makeClient());

    const event1: AssetUsageFeedback = {
      id: "corr-1",
      eventKey: "evt-corr-1",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "case-1",
      usedRevisionId: "rev-skill-v1",
      ticketId: null,
      projectId: null,
      occurredAt: "2026-12-12T10:00:00.000Z",
      summary: "First correction event.",
    };
    const event2: AssetUsageFeedback = {
      id: "acc-2",
      eventKey: "evt-acc-2",
      sourceKind: "acceptance",
      eventType: "accepted",
      caseKey: "case-2",
      usedRevisionId: "rev-agent-v1",
      ticketId: "t-2",
      projectId: "p-2",
      occurredAt: "2026-12-12T11:00:00.000Z",
      summary: "Accepted agent output.",
    };

    await repoA.saveOutcomes({
      organizationId: "org-1",
      spaceId: "space-alpha",
      events: [event2, event1, event1],
    });
    // Replaying same eventKey in same space skips duplicates cleanly.
    await repoA.saveOutcomes({
      organizationId: "org-1",
      spaceId: "space-alpha",
      events: [event1],
    });
    // Same eventKey in another space is stored independently without PK/unique collision.
    await repoA.saveOutcomes({
      organizationId: "org-1",
      spaceId: "space-beta",
      events: [event1],
    });

    // Recreate repository instance to simulate process restart.
    const repoAfterRestart = createPrismaLearningEvolutionRepository(db.makeClient());
    const alphaAll = await repoAfterRestart.listOutcomes({
      organizationId: "org-1",
      spaceId: "space-alpha",
    });
    expect(alphaAll.map((item) => item.eventKey)).toEqual(["evt-corr-1", "evt-acc-2"]);

    const filtered = await repoAfterRestart.listOutcomes({
      organizationId: "org-1",
      spaceId: "space-alpha",
      assetRevisionIds: ["rev-skill-v1"],
    });
    expect(filtered.map((item) => item.eventKey)).toEqual(["evt-corr-1"]);

    const betaAll = await repoAfterRestart.listOutcomes({
      organizationId: "org-1",
      spaceId: "space-beta",
    });
    expect(betaAll.map((item) => item.eventKey)).toEqual(["evt-corr-1"]);
    expect(db.outcomes.size).toBe(3);
  });

  it("idempotently upserts proposals by (spaceId, assetKey, candidateRevisionId), reads them back across restarts, and isolates spaces", async () => {
    const db = createFakeEvolutionDatabase();
    const repoBeforeRestart = createPrismaLearningEvolutionRepository(db.makeClient());
    const proposal = buildSampleProposal();

    await repoBeforeRestart.saveProposals({
      organizationId: "org-1",
      spaceId: "space-alpha",
      proposals: [proposal],
    });
    // Re-saving same proposal updates in place instead of creating duplicate rows.
    const updatedProposal: PendingEvolutionDraft = {
      ...proposal,
      reviewReport: {
        ...proposal.reviewReport,
        lifecycleState: "pending_review",
      },
    };
    await repoBeforeRestart.saveProposals({
      organizationId: "org-1",
      spaceId: "space-alpha",
      proposals: [updatedProposal],
    });
    expect(db.proposals.size).toBe(1);

    const repoAfterRestart = createPrismaLearningEvolutionRepository(db.makeClient());
    const alphaList = await repoAfterRestart.listProposals({
      organizationId: "org-1",
      spaceId: "space-alpha",
      assetKey: "skill:inventory.promise",
    });
    expect(alphaList).toHaveLength(1);
    expect(alphaList[0]?.draftRevision.revisionId).toBe(proposal.draftRevision.revisionId);
    expect(alphaList[0]?.reviewReport.lifecycleState).toBe("pending_review");

    const betaList = await repoAfterRestart.listProposals({
      organizationId: "org-1",
      spaceId: "space-beta",
    });
    expect(betaList).toEqual([]);
  });

  it("detects missing Prisma delegates and rejects storage operations when unavailable", async () => {
    const minimalPrisma = {
      spaceMember: { findFirst: vi.fn() },
    } as unknown as LearningEvolutionPrismaClient;
    expect(hasLearningEvolutionDelegates(minimalPrisma)).toBe(false);

    const repo = createPrismaLearningEvolutionRepository(minimalPrisma);
    await expect(
      repo.listOutcomes({ organizationId: "org-1", spaceId: "space-alpha" }),
    ).rejects.toBeInstanceOf(ClientError);
  });
});
