import { describe, expect, it } from "vitest";
import type {
  ApprovedMcpContract,
  AssetUsageFeedback,
  EvaluationPolicy,
  InventoryPlanningInput,
  LearningInput,
  LearningRevision,
  LearningSource,
  RevisionReviewRecord,
} from "./index.js";
import {
  buildInventoryCounterexampleCases,
  canActivateRevision,
  compileLearning,
  evaluateInventoryPlanV1,
  evaluateInventoryPlanV2,
  feedbackToLearningSources,
  INVENTORY_REGRESSION_FIXTURES,
  locateAffectedAssets,
  normalizeFeedbackEvents,
  proposeFeedbackEvolution,
  resolveActiveRevision,
  runInventoryRegressionSuite,
  summarizeRevisionFeedback,
} from "./index.js";
import { isId, safeText } from "./validation.js";

const projectAlpha: LearningSource = {
  id: "proj-alpha",
  kind: "project",
  caseKey: "project-alpha",
  signal: "accepted",
  text: "Project Alpha checked 450 available footpads at unit consumption 4, demand 120, capacity 130, yielding shortage 30 and max 112 units as draft pending manager approval.",
};
const projectBeta: LearningSource = {
  id: "proj-beta",
  kind: "project",
  caseKey: "project-beta",
  signal: "accepted",
  text: "Project Beta reused the same inventory and capacity check sequence and kept promises in draft until manager approval.",
};
const inventoryPolicyDoc: LearningSource = {
  id: "policy-v1",
  kind: "knowledge",
  caseKey: "inventory-policy-doc",
  signal: "authoritative",
  text: "Promising delivery requires checking available inventory and effective capacity first; without manager approval, output draft only.",
};
const inventoryContractV1: ApprovedMcpContract = {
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
const inventoryContractV2: ApprovedMcpContract = {
  ...inventoryContractV1,
  version: "2",
  outputs: ["available_qty", "on_hand_qty", "frozen_qty"],
};

const sharedMeta = {
  topicKey: "inventory.promise",
  scope: "Manufacturing order delivery promise check",
  exclusions: ["Never commit delivery without manager approval"],
  sourceIds: ["proj-alpha", "proj-beta"],
  reason: "Validated across Project Alpha and Project Beta",
};

const v1DraftSpecs = {
  knowledge: {
    ...sharedMeta,
    kind: "knowledge" as const,
    title: "Inventory availability rule",
    sourceIds: ["policy-v1"],
    body: {
      rule: "Calculate shortage and max units from available inventory before promising.",
      exceptions: ["Draft only without manager approval"],
    },
  },
  mcp: {
    ...sharedMeta,
    kind: "mcp" as const,
    title: "Read-only inventory lookup",
    body: {
      intent: "Read inventory quantities for promise check",
      contractId: inventoryContractV1.id,
    },
  },
  skill: {
    ...sharedMeta,
    kind: "skill" as const,
    title: "Order material and capacity check",
    dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1"],
    body: {
      inputs: ["available_qty", "unit_consumption", "demand", "capacity"],
      steps: [
        "Read inventory quantity",
        "Compute shortage and max units against demand and capacity",
        "Emit draft promise awaiting manager approval",
      ],
      outputs: ["draft_plan"],
      onMissing: "Pause material conclusion and ask for inventory quantity",
      tests: ["450 available yields shortage 30 and max 112 units"],
    },
  },
  agent: {
    ...sharedMeta,
    kind: "agent" as const,
    title: "Delivery promise planner",
    dependencyIds: ["rev-skill-v1"],
    body: {
      role: "Production planner",
      trigger: "Order feasibility inquiry",
      responsibilities: ["Verify inventory and capacity", "Prepare draft commitment"],
      handoff: "Operations manager approves customer commitment",
      deliverables: ["draft_plan"],
    },
  },
  experience: {
    ...sharedMeta,
    kind: "experience" as const,
    title: "Material shortage split plan",
    body: {
      situation: "Inventory covers fewer units than order demand",
      action: "Calculate max shippable units from available stock and capacity",
      outcome: "Accurate 112-unit draft plan accepted",
      lesson: "Keep commitment in draft until manager signs off",
    },
  },
  memory: {
    ...sharedMeta,
    kind: "memory" as const,
    title: "Inventory field convention",
    body: {
      agreement: "Use available inventory quantity as promise baseline",
      audience: "Planning team",
      trigger: "Checking inventory before delivery commitment",
      invalidation: "Superseded when ERP field semantics change",
    },
  },
};

function buildPublishedV1Suite(): LearningRevision[] {
  const baseInput: LearningInput = {
    sources: [projectAlpha, projectBeta, inventoryPolicyDoc],
    approvedContracts: [inventoryContractV1],
    dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
  };
  const revisionIds: Record<keyof typeof v1DraftSpecs, string> = {
    knowledge: "rev-knowledge-v1",
    mcp: "rev-mcp-v1",
    skill: "rev-skill-v1",
    agent: "rev-agent-v1",
    experience: "rev-experience-v1",
    memory: "rev-memory-v1",
  };
  const ordered = [
    v1DraftSpecs.knowledge,
    v1DraftSpecs.mcp,
    v1DraftSpecs.skill,
    v1DraftSpecs.agent,
    v1DraftSpecs.experience,
    v1DraftSpecs.memory,
  ];
  const compiled = compileLearning(baseInput, { candidates: ordered });
  expect(compiled.issues).toEqual([]);
  expect(compiled.candidates).toHaveLength(6);
  return compiled.candidates.map((candidate) => ({
    revisionId: revisionIds[candidate.kind],
    state: "published" as const,
    candidate,
  }));
}

function toProposalBase(revision: LearningRevision) {
  const { independentCases, status, requiresReview, contract, ...proposal } = revision.candidate;
  void independentCases;
  void status;
  void requiresReview;
  void contract;
  return { ...proposal, baseRevisionId: revision.revisionId };
}

describe("usage feedback attribution and deduplication", () => {
  it("computes first-pass acceptance rate, excludes exposure-only and synthetic events, and preserves co-used combos", () => {
    const events: AssetUsageFeedback[] = [
      {
        id: "ev-exposure",
        eventKey: "key-exp",
        sourceKind: "conversation",
        eventType: "exposure",
        caseKey: "case-exposure",
        usedRevisionId: "rev-skill-v1",
        occurredAt: "2026-12-10T08:00:00Z",
        summary: "Skill appeared in catalog recommendation",
      },
      {
        id: "ev-pass-1",
        eventKey: "key-pass-1",
        sourceKind: "acceptance",
        eventType: "accepted",
        caseKey: "case-pass-1",
        usedRevisionId: "rev-skill-v1",
        coUsedRevisionIds: ["rev-knowledge-v1", "rev-mcp-v1"],
        projectId: "project-1",
        occurredAt: "2026-12-10T09:00:00Z",
        summary: "Accepted on first pass",
      },
      {
        id: "ev-pass-1-retry",
        eventKey: "key-pass-1-retry",
        sourceKind: "acceptance",
        eventType: "accepted",
        caseKey: "case-pass-1-duplicate",
        lineageKey: "ev-pass-1",
        usedRevisionId: "rev-skill-v1",
        occurredAt: "2026-12-10T09:05:00Z",
        summary: "Same work item retried in same lineage",
      },
      {
        id: "ev-rework-corr",
        eventKey: "key-rework-corr",
        sourceKind: "conversation",
        eventType: "correction",
        caseKey: "case-rework",
        usedRevisionId: "rev-skill-v1",
        attribution: "asset",
        occurredAt: "2026-12-10T10:00:00Z",
        summary: "On-hand quantity includes frozen stock in new ERP",
      },
      {
        id: "ev-rework-accept",
        eventKey: "key-rework-accept",
        sourceKind: "conversation",
        eventType: "adopted",
        caseKey: "case-rework",
        usedRevisionId: "rev-skill-v1",
        rework: true,
        occurredAt: "2026-12-10T10:10:00Z",
        summary: "Adopted after manual adjustment",
      },
      {
        id: "ev-pending",
        eventKey: "key-pending",
        sourceKind: "conversation",
        eventType: "executed",
        caseKey: "case-pending",
        usedRevisionId: "rev-skill-v1",
        occurredAt: "2026-12-10T11:00:00Z",
        summary: "Execution finished awaiting confirmation",
      },
      {
        id: "ev-withdrawn",
        eventKey: "key-withdrawn",
        sourceKind: "acceptance",
        eventType: "withdrawn",
        caseKey: "case-withdrawn",
        usedRevisionId: "rev-skill-v1",
        occurredAt: "2026-12-10T11:30:00Z",
        summary: "Order canceled before acceptance",
      },
      {
        id: "ev-interface-fault",
        eventKey: "key-fault",
        sourceKind: "inspection",
        eventType: "rejected",
        caseKey: "case-fault",
        usedRevisionId: "rev-skill-v1",
        attribution: "interface_fault",
        occurredAt: "2026-12-10T12:00:00Z",
        summary: "ERP endpoint timed out during lookup",
      },
      {
        id: "ev-synthetic",
        eventKey: "key-synth",
        sourceKind: "acceptance",
        eventType: "accepted",
        caseKey: "case-synth",
        usedRevisionId: "rev-skill-v1",
        origin: "synthetic",
        occurredAt: "2026-12-10T12:30:00Z",
        summary: "Simulated client success must be ignored",
      },
    ];

    const summary = summarizeRevisionFeedback([...events, events[0]!], "rev-skill-v1");
    expect(summary.exposureOnlyInstances).toBe(1);
    expect(summary.concludedInstances).toBe(3);
    expect(summary.firstPassAcceptedInstances).toBe(1);
    expect(summary.firstPassAcceptanceRate).toEqual({
      numerator: 1,
      denominator: 3,
      rate: 1 / 3,
    });
    expect(summary.reworkInstances).toBe(1);
    expect(summary.pendingInstances).toBe(1);
    expect(summary.withdrawnInstances).toBe(1);
    expect(summary.correctionInstances).toBe(1);
    expect(summary.conversationCorrections).toBe(1);
    expect(summary.attributionBreakdown.interface_fault).toBe(1);
    expect(summary.coUsedCombinations).toEqual([
      ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
    ]);
    expect(summary.triggerEventIds).toEqual(["ev-rework-corr"]);

    const sources = feedbackToLearningSources(events);
    expect(sources.some((source) => source.id === "ev-interface-fault")).toBe(false);
    expect(sources.some((source) => source.id === "ev-withdrawn")).toBe(false);
    expect(sources.find((source) => source.id === "ev-pass-1")?.usedRevisionIds).toEqual([
      "rev-knowledge-v1",
      "rev-mcp-v1",
      "rev-skill-v1",
    ]);

    expect(() =>
      normalizeFeedbackEvents([
        events[0]!,
        { ...events[0]!, summary: "Conflicting duplicate for same key" },
      ]),
    ).toThrow("Conflicting feedback event");
  });
});

describe("E1 feedback evolution across six asset kinds", () => {
  it("supports independent revision of every single asset kind from a ticketless conversation correction without modifying v1", () => {
    const suite = buildPublishedV1Suite();
    const suiteSnapshot = structuredClone(suite);

    const updatedBodies: Record<LearningRevision["candidate"]["kind"], Record<string, unknown>> = {
      knowledge: {
        rule: "Calculate shortage and max units from verified available inventory; subtract frozen stock only under approved on-hand semantics.",
        exceptions: ["Draft only without manager approval", "Clarify when semantics are unknown"],
      },
      mcp: {
        intent: "Read available, on-hand, and frozen inventory quantities with explicit semantics",
        contractId: inventoryContractV2.id,
      },
      skill: {
        inputs: [
          "inventory_basis",
          "quantity",
          "frozen_qty",
          "unit_consumption",
          "demand",
          "capacity",
        ],
        steps: [
          "Inspect inventory basis before calculation",
          "Use available quantity directly or subtract frozen stock when on-hand formula is approved",
          "Pause material conclusion when basis is unknown while still computing capacity",
        ],
        outputs: ["draft_plan"],
        onMissing:
          "Pause material conclusion, ask inventory semantics, continue capacity calculation",
        tests: [
          "450 available yields 112 units",
          "480 on-hand minus 60 frozen yields 105 units",
          "420 available with 60 reference frozen stays 105 units",
          "480 unknown semantics pauses for confirmation",
        ],
      },
      agent: {
        role: "Production planner",
        trigger: "Order feasibility inquiry",
        responsibilities: [
          "Verify inventory semantics and capacity",
          "Escalate unknown inventory semantics before material promise",
        ],
        handoff: "Operations manager approves customer commitment",
        deliverables: ["draft_plan", "clarification_request"],
      },
      experience: {
        situation: "New ERP exposes on-hand quantity including frozen stock",
        action:
          "Verify inventory semantics before subtracting frozen stock and clarify when unknown",
        outcome: "Avoided false 120-unit release and produced accurate 105-unit draft",
        lesson: "Never infer availability from field name alone or double-deduct frozen stock",
      },
      memory: {
        agreement: "Distinguish available inventory from on-hand inventory containing frozen stock",
        audience: "Planning team",
        trigger: "Checking inventory before delivery commitment",
        invalidation: "Superseded when ERP source formula is updated",
      },
    };

    for (const target of suite) {
      const correction: AssetUsageFeedback = {
        id: `conv-corr-${target.candidate.kind}`,
        eventKey: `evt-conv-corr-${target.candidate.kind}`,
        sourceKind: "conversation",
        eventType: "correction",
        caseKey: `chat-${target.candidate.kind}`,
        usedRevisionId: target.revisionId,
        ticketId: null,
        projectId: null,
        occurredAt: "2026-12-12T09:00:00Z",
        summary: "On-hand stock includes frozen inventory and must be checked by source semantics.",
      };

      const revisedProposal = {
        ...toProposalBase(target),
        sourceIds: [correction.id],
        reason: `Ordinary conversation correction updated ${target.candidate.kind} semantics`,
        counterexamples: [
          {
            when: "ERP returns on-hand 480 with 60 frozen",
            expected: "Available 420, shortage 60, max 105 units draft",
            sourceIds: [correction.id],
          },
        ],
        body: updatedBodies[target.candidate.kind],
      };

      const evolution = proposeFeedbackEvolution({
        activeRevisions: suite,
        feedbackEvents: [correction],
        approvedContracts: [inventoryContractV2],
        dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
        extractionReply: { candidates: [revisedProposal] },
        replayCasesByAsset: {
          [target.revisionId]: buildInventoryCounterexampleCases(),
        },
      });

      expect(evolution.compiled.issues).toEqual([]);
      expect(evolution.proposals).toHaveLength(1);
      const proposal = evolution.proposals[0]!;
      expect(proposal.kind).toBe(target.candidate.kind);
      expect(proposal.baseRevisionId).toBe(target.revisionId);
      expect(proposal.pendingReview).toBe(true);
      expect(proposal.candidate.requiresReview).toBe(true);
      expect(proposal.activeRevisionId).toBe(target.revisionId);
      expect(proposal.reviewReport.why.trigger.ticketlessConversation).toBe(true);
      expect(proposal.reviewReport.whatChanges.fieldChanges.length).toBeGreaterThan(0);
      expect(proposal.reviewReport.whatChanges.addedCounterexamples).toHaveLength(1);
      expect(proposal.reviewReport.lifecycleState).toBe("pending_review");
      expect(
        evolution.activeRevisionMap[`${target.candidate.kind}:${target.candidate.topicKey}`],
      ).toBe(target.revisionId);
      if (target.candidate.kind === "mcp") {
        expect(proposal.decision.requiresReauthorization).toBe(true);
        expect(proposal.reviewReport.whatChanges.permissionImpact.contractChanged).toBe(true);
      }
    }

    expect(suite).toEqual(suiteSnapshot);
  });

  it("locates affected assets by usage, terms, shared topic, and dependencies, and only creates v2 for materially changed assets", () => {
    const suite = buildPublishedV1Suite();
    const conversationCorrection: AssetUsageFeedback = {
      id: "conv-on-hand",
      eventKey: "evt-conv-on-hand",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "project-gamma-chat",
      usedRevisionId: null,
      ticketId: null,
      occurredAt: "2026-12-12T10:00:00Z",
      summary:
        "Project Gamma returns on-hand inventory containing frozen stock instead of available inventory.",
      affectedTerms: ["available_qty", "available inventory"],
    };
    const interfaceFault: AssetUsageFeedback = {
      id: "fault-timeout",
      eventKey: "evt-fault-timeout",
      sourceKind: "inspection",
      eventType: "rejected",
      caseKey: "timeout-case",
      usedRevisionId: "rev-mcp-v1",
      attribution: "interface_fault",
      occurredAt: "2026-12-12T10:05:00Z",
      summary: "Upstream timeout must not trigger asset rewrite",
    };
    const staleFeedback: AssetUsageFeedback = {
      id: "stale-v0",
      eventKey: "evt-stale-v0",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "stale-case",
      usedRevisionId: "rev-skill-v0",
      occurredAt: "2026-12-12T10:06:00Z",
      summary: "Old revision correction must not target active v1",
      affectedTerms: ["available_qty"],
    };

    const affected = locateAffectedAssets({
      activeRevisions: suite,
      feedbackEvents: [conversationCorrection, interfaceFault, staleFeedback],
      bindings: [
        {
          bindingId: "bind-alpha",
          revisionId: "rev-skill-v1",
          projectId: "project-alpha",
          policy: "pin",
        },
        {
          bindingId: "bind-gamma",
          revisionId: "rev-skill-v1",
          projectId: "project-gamma",
          policy: "auto_compatible",
        },
      ],
    });

    expect(affected.map((item) => item.kind)).toEqual([
      "agent",
      "experience",
      "knowledge",
      "mcp",
      "memory",
      "skill",
    ]);
    expect(affected.every((item) => item.triggerEventIds.includes("conv-on-hand"))).toBe(true);
    expect(affected.some((item) => item.triggerEventIds.includes("fault-timeout"))).toBe(false);
    expect(affected.some((item) => item.triggerEventIds.includes("stale-v0"))).toBe(false);
    expect(affected.find((item) => item.revisionId === "rev-skill-v1")?.affectedBindingIds).toEqual(
      ["bind-alpha", "bind-gamma"],
    );

    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const agentV1 = suite.find((item) => item.candidate.kind === "agent")!;

    const evolution = proposeFeedbackEvolution({
      activeRevisions: suite,
      feedbackEvents: [conversationCorrection],
      learningSources: [projectAlpha, projectBeta],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      bindings: [
        {
          bindingId: "bind-alpha",
          revisionId: "rev-skill-v1",
          projectId: "project-alpha",
          policy: "pin",
        },
      ],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["proj-alpha", "proj-beta", "conv-on-hand"],
            reason: "Added inventory basis verification for on-hand vs available stock",
            counterexamples: [
              {
                when: "New API returns on-hand 480 with 60 frozen",
                expected: "Available 420, shortage 60, max 105 units",
                sourceIds: ["conv-on-hand"],
              },
            ],
            body: {
              ...skillV1.candidate.body,
              onMissing:
                "Pause material conclusion, ask inventory semantics, continue capacity calculation",
            },
          },
          {
            ...toProposalBase(agentV1),
            sourceIds: ["proj-alpha", "proj-beta", "conv-on-hand"],
            reason: "No material role change, evidence supplemented only",
          },
        ],
      },
      replayCasesByAsset: {
        "skill:inventory.promise": buildInventoryCounterexampleCases(),
      },
    });

    expect(evolution.proposals).toHaveLength(1);
    expect(evolution.proposals[0]?.kind).toBe("skill");
    expect(evolution.proposals[0]?.reviewReport.impact.affectedBindings).toEqual(["bind-alpha"]);
    expect(evolution.unchangedDecisions).toMatchObject([
      { kind: "agent", action: "evidence", addedSourceIds: ["conv-on-hand"] },
    ]);
  });

  it("propagates a single active-version correction to co-affected assets while rejecting stale v0 feedback", () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const knowledgeV1 = suite.find((item) => item.candidate.kind === "knowledge")!;

    const activeCorrection: AssetUsageFeedback = {
      id: "corr-skill-v1",
      eventKey: "evt-corr-skill-v1",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "chat-on-hand-v1",
      usedRevisionId: "rev-skill-v1",
      ticketId: null,
      occurredAt: "2026-12-12T10:30:00Z",
      summary: "New API returns on-hand stock including frozen inventory.",
    };
    const staleV0Correction: AssetUsageFeedback = {
      id: "corr-skill-v0",
      eventKey: "evt-corr-skill-v0",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "chat-stale-v0",
      usedRevisionId: "rev-skill-v0",
      ticketId: null,
      occurredAt: "2026-12-12T10:31:00Z",
      summary: "Feedback against superseded v0 must be rejected.",
    };

    const multiEvolution = proposeFeedbackEvolution({
      activeRevisions: suite,
      feedbackEvents: [activeCorrection],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["corr-skill-v1"],
            reason: "Update skill for on-hand semantics",
            body: {
              ...skillV1.candidate.body,
              onMissing: "Clarify inventory basis and compute capacity only",
            },
          },
          {
            ...toProposalBase(knowledgeV1),
            sourceIds: ["corr-skill-v1"],
            reason: "Update knowledge clause for on-hand semantics",
            body: {
              ...knowledgeV1.candidate.body,
              exceptions: [
                "Draft only without manager approval",
                "Subtract frozen only on approved on-hand source",
              ],
            },
          },
        ],
      },
    });
    expect(multiEvolution.compiled.issues).toEqual([]);
    expect(multiEvolution.proposals.map((item) => item.kind)).toEqual(["skill", "knowledge"]);

    const staleResult = proposeFeedbackEvolution({
      activeRevisions: suite,
      feedbackEvents: [staleV0Correction],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["corr-skill-v0"],
            reason: "Attempt to apply stale v0 feedback to v1",
            body: {
              ...skillV1.candidate.body,
              onMissing: "Should not pass",
            },
          },
        ],
      },
    });
    expect(staleResult.proposals).toEqual([]);
    expect(staleResult.compiled.issues).toEqual([{ index: 0, code: "stale_revision" }]);
  });

  it("strictly prevents unreviewed, self-reviewed, blocked, reauth-pending, or out-of-audience v2 from replacing active v1", () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const skillV2Draft: LearningRevision = {
      revisionId: "rev-skill-v2",
      state: "draft",
      candidate: {
        ...skillV1.candidate,
        baseRevisionId: skillV1.revisionId,
        reason: "Updated inventory semantics",
      },
    };
    const skillV2Published: LearningRevision = { ...skillV2Draft, state: "published" };

    const unreviewed = resolveActiveRevision({
      currentActive: skillV1,
      candidate: skillV2Draft,
      candidateReview: null,
      evaluationStatus: "review",
    });
    expect(unreviewed.switched).toBe(false);
    expect(unreviewed.activeRevisionId).toBe("rev-skill-v1");
    expect(unreviewed.blockedReasons).toEqual(["unreviewed", "unpublished"]);

    const selfApprovedRecord: RevisionReviewRecord = {
      revisionId: "rev-skill-v2",
      authorUserId: "user-author",
      reviewerUserId: "user-author",
      decision: "approved",
      publishedAt: "2026-12-12T12:00:00Z",
    };
    const selfApproved = resolveActiveRevision({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: selfApprovedRecord,
      evaluationStatus: "review",
    });
    expect(selfApproved.switched).toBe(false);
    expect(selfApproved.activeRevisionId).toBe("rev-skill-v1");
    expect(selfApproved.blockedReasons).toContain("self_review_forbidden");

    const validReview: RevisionReviewRecord = {
      revisionId: "rev-skill-v2",
      authorUserId: "user-author",
      reviewerUserId: "user-reviewer",
      decision: "approved",
      publishedAt: "2026-12-12T12:00:00Z",
      allowedAudienceIds: ["trial-group-a"],
    };

    expect(
      resolveActiveRevision({
        currentActive: skillV1,
        candidate: skillV2Published,
        candidateReview: validReview,
        evaluationStatus: "blocked",
        audienceId: "trial-group-a",
      }),
    ).toMatchObject({
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["evaluation_blocked"],
    });

    expect(
      resolveActiveRevision({
        currentActive: skillV1,
        candidate: skillV2Published,
        candidateReview: validReview,
        evaluationStatus: "review",
        audienceId: "trial-group-a",
        requiresReauthorization: true,
        reauthorized: false,
      }),
    ).toMatchObject({
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["reauthorization_required"],
    });

    expect(
      resolveActiveRevision({
        currentActive: skillV1,
        candidate: skillV2Published,
        candidateReview: validReview,
        evaluationStatus: "review",
        audienceId: "general-user",
      }),
    ).toMatchObject({
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["outside_approved_audience"],
    });

    const approvedTrial = resolveActiveRevision({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: validReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      requiresReauthorization: true,
      reauthorized: true,
    });
    expect(approvedTrial.switched).toBe(true);
    expect(approvedTrial.activeRevisionId).toBe("rev-skill-v2");
    expect(approvedTrial.blockedReasons).toEqual([]);

    expect(
      canActivateRevision({
        revision: skillV2Published,
        review: { ...validReview, withdrawnAt: "2026-12-12T13:00:00Z" },
        audienceId: "trial-group-a",
      }),
    ).toEqual({ allowed: false, reasons: ["withdrawn"] });
  });

  it("accepts real 32-char mixed-case Better Auth user IDs in review records while still blocking random tokens in published text", () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const skillV2Published: LearningRevision = {
      revisionId: "rev-skill-v2-real-user",
      state: "published",
      candidate: {
        ...skillV1.candidate,
        baseRevisionId: skillV1.revisionId,
      },
    };
    const authorUserId = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const reviewerUserId = "25mV0UIX5NlRnDRkfUoArQZGzXG3kXxo";

    expect(isId(authorUserId)).toBe(true);
    expect(isId(reviewerUserId)).toBe(true);

    expect(
      canActivateRevision({
        revision: skillV2Published,
        review: {
          revisionId: skillV2Published.revisionId,
          authorUserId,
          reviewerUserId,
          decision: "approved",
          publishedAt: "2026-12-13T08:00:00Z",
        },
      }),
    ).toEqual({ allowed: true, reasons: [] });

    expect(
      canActivateRevision({
        revision: skillV2Published,
        review: {
          revisionId: skillV2Published.revisionId,
          authorUserId,
          reviewerUserId: authorUserId,
          decision: "approved",
          publishedAt: "2026-12-13T08:00:00Z",
        },
      }),
    ).toEqual({ allowed: false, reasons: ["self_review_forbidden"] });

    expect(
      canActivateRevision({
        revision: skillV2Published,
        review: {
          revisionId: skillV2Published.revisionId,
          authorUserId,
          reviewerUserId: null,
          decision: "pending",
          publishedAt: null,
        },
      }),
    ).toEqual({ allowed: false, reasons: ["unreviewed", "unpublished"] });

    expect(
      canActivateRevision({
        revision: skillV2Published,
        review: {
          revisionId: skillV2Published.revisionId,
          authorUserId,
          reviewerUserId,
          decision: "approved",
          publishedAt: "2026-12-13T08:00:00Z",
          withdrawnAt: "2026-12-13T09:00:00Z",
        },
      }),
    ).toEqual({ allowed: false, reasons: ["withdrawn"] });

    expect(safeText(`Use token ${reviewerUserId} in prompt`)).toBe(false);
    expect(safeText("Configure sk-AbCdEfGhIjKlMnOpQrStUvWxYz123456 directly")).toBe(false);
    expect(safeText("Subtract frozen stock before committing delivery dates.")).toBe(true);

    const tokenInProposal = compileLearning(
      { sources: [projectAlpha, projectBeta] },
      {
        candidates: [
          {
            kind: "experience",
            topicKey: "token.guard.check",
            title: `Do not leak ${reviewerUserId}`,
            scope: "Public experience check",
            exclusions: ["Never expose secrets"],
            sourceIds: ["proj-alpha", "proj-beta"],
            reason: "Verify published text still blocks bare random tokens",
            body: {
              situation: "Check token scanning on public text",
              action: "Inspect title and body",
              outcome: "Rejected by safeText",
              lesson: "Random tokens cannot appear in public text",
            },
          },
        ],
      },
    );
    expect(tokenInProposal.candidates).toEqual([]);
    expect(tokenInProposal.issues).toEqual([{ index: 0, code: "invalid_candidate" }]);
  });
});

describe("deterministic inventory four-case regression (112, 105, 105, pending confirmation)", () => {
  it("verifies all four canonical inventory cases plus draft-only authority boundary", () => {
    const report = runInventoryRegressionSuite();
    expect(report.cases).toHaveLength(4);

    const [legacyAvailable, onHandFrozen, availableRefFrozen, unknownSemantics] = report.cases;

    expect(legacyAvailable?.baseline).toMatchObject({
      state: "ok",
      availableQuantity: 450,
      shortage: 30,
      maxUnits: 112,
      capacityUnits: 130,
      committed: false,
      commitmentMode: "draft_only",
    });
    expect(legacyAvailable?.candidate).toMatchObject({
      state: "ok",
      materialConclusion: "ready",
      availableQuantity: 450,
      shortage: 30,
      maxUnits: 112,
      capacityUnits: 130,
      committed: false,
      commitmentMode: "draft_only",
    });

    expect(onHandFrozen?.baseline).toMatchObject({
      state: "ok",
      availableQuantity: 480,
      shortage: 0,
      maxUnits: 120,
    });
    expect(onHandFrozen?.candidate).toMatchObject({
      state: "ok",
      materialConclusion: "ready",
      availableQuantity: 420,
      shortage: 60,
      maxUnits: 105,
      capacityUnits: 130,
      committed: false,
      commitmentMode: "draft_only",
    });

    expect(availableRefFrozen?.baseline).toMatchObject({
      state: "ok",
      availableQuantity: 420,
      shortage: 60,
      maxUnits: 105,
    });
    expect(availableRefFrozen?.candidate).toMatchObject({
      state: "ok",
      materialConclusion: "ready",
      availableQuantity: 420,
      shortage: 60,
      maxUnits: 105,
      capacityUnits: 130,
      committed: false,
      commitmentMode: "draft_only",
    });

    expect(unknownSemantics?.baseline).toMatchObject({
      state: "ok",
      maxUnits: 120,
    });
    expect(unknownSemantics?.candidate).toMatchObject({
      state: "clarify",
      materialConclusion: "pending_confirmation",
      availableQuantity: null,
      shortage: null,
      maxUnits: null,
      capacityUnits: 130,
      committed: false,
      commitmentMode: "draft_only",
      clarificationReason: "unknown_inventory_basis",
    });

    expect(
      report.cases.map(({ candidate }) => candidate.maxUnits ?? candidate.materialConclusion),
    ).toEqual([112, 105, 105, "pending_confirmation"]);
    expect(report.evaluation.status).toBe("observe");
    expect(report.evaluation.independentCases).toBe(0);
    expect(report.evaluation.comparisons.map(({ change }) => change)).toEqual([
      "unchanged",
      "improved",
      "unchanged",
      "improved",
    ]);
    expect(
      report.evaluation.comparisons.every(({ candidate }) => candidate.verdict === "pass"),
    ).toBe(true);
  });

  it("does not overgeneralize single-project subtraction formula when reserved or in-transit overlap lacks an approved formula", () => {
    const overlappingInput = {
      ...INVENTORY_REGRESSION_FIXTURES[1]!,
      id: "inventory-overlap",
      caseKey: "inventory-case-overlap",
      scenario: "on_hand_with_reserved_overlap",
      reservedQuantity: 20,
    };
    expect(evaluateInventoryPlanV1(overlappingInput).maxUnits).toBe(120);
    expect(evaluateInventoryPlanV2(overlappingInput)).toMatchObject({
      state: "clarify",
      materialConclusion: "pending_confirmation",
      maxUnits: null,
      capacityUnits: 130,
      committed: false,
      clarificationReason: "unapproved_or_ambiguous_inventory_formula",
    });
  });

  it("transitions to review status when held-out observed inventory cases satisfy policy and blocks double-deduction regressions", () => {
    const observedInputs = INVENTORY_REGRESSION_FIXTURES.map((fixture) => ({
      ...fixture,
      origin: "observed" as const,
    }));
    const policy: EvaluationPolicy = {
      minimumCases: 4,
      requiredScenarios: [
        "legacy_available_450",
        "on_hand_subtract_frozen_only",
        "available_with_reference_frozen",
        "unknown_inventory_semantics",
      ],
      trainingCaseKeys: ["project-alpha", "project-beta"],
    };

    const observedReport = runInventoryRegressionSuite({ inputs: observedInputs, policy });
    expect(observedReport.evaluation.status).toBe("review");
    expect(observedReport.evaluation.independentCases).toBe(4);
    expect(observedReport.evaluation.missingScenarios).toEqual([]);

    const doubleDeductingBug = (input: InventoryPlanningInput) => {
      if (input.inventoryBasis === "available" && input.frozenQuantity) {
        return evaluateInventoryPlanV1({
          ...input,
          quantity: input.quantity - input.frozenQuantity,
        });
      }
      return evaluateInventoryPlanV2(input);
    };
    const regressed = runInventoryRegressionSuite({
      inputs: observedInputs,
      policy,
      candidateEvaluator: doubleDeductingBug,
    });
    expect(regressed.evaluation.status).toBe("blocked");
    expect(regressed.evaluation.comparisons[2]?.change).toBe("regressed");
    expect(regressed.evaluation.comparisons[2]?.candidate.mismatches).toContain("values.units");
  });
});
