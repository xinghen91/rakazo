import type {
  ApprovedMcpContract,
  AssetBindingImpact,
  AssetUsageFeedback,
  EvaluationPolicy,
  InventoryPlanningInput,
  LearningInput,
  LearningKind,
  LearningRevision,
  LearningSource,
  RevisionReviewRecord,
} from "@rakazo/core";
import {
  buildInventoryCounterexampleCases,
  compileLearning,
  evaluateInventoryPlanV1,
  evaluateInventoryPlanV2,
  INVENTORY_REGRESSION_FIXTURES,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  buildEvolutionProposal,
  evaluateActivationGate,
  getEvolutionComparison,
  learningEvolutionService,
  recordFeedbackOutcomes,
} from "./evolution-service.js";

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
  const revisionIds: Record<LearningKind, string> = {
    knowledge: "rev-knowledge-v1",
    mcp: "rev-mcp-v1",
    skill: "rev-skill-v1",
    agent: "rev-agent-v1",
    experience: "rev-experience-v1",
    memory: "rev-memory-v1",
  };
  const compiled = compileLearning(baseInput, {
    candidates: [
      v1DraftSpecs.knowledge,
      v1DraftSpecs.mcp,
      v1DraftSpecs.skill,
      v1DraftSpecs.agent,
      v1DraftSpecs.experience,
      v1DraftSpecs.memory,
    ],
  });
  expect(compiled.issues).toEqual([]);
  expect(compiled.candidates).toHaveLength(6);
  return compiled.candidates.map((candidate) => ({
    revisionId: revisionIds[candidate.kind],
    state: "published",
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

describe("recordFeedbackOutcomes", () => {
  it("accepts ticketless ordinary conversation corrections and deduplicates repeated eventKeys idempotently", () => {
    const ticketlessCorrection: AssetUsageFeedback = {
      id: "conv-corr-1",
      eventKey: "evt-conv-corr-1",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "chat-session-1",
      usedRevisionId: "rev-skill-v1",
      ticketId: null,
      projectId: null,
      occurredAt: "2026-12-12T09:00:00Z",
      summary: "On-hand stock includes frozen inventory and must not be treated as available.",
    };

    const firstPass = recordFeedbackOutcomes({
      caller: { kind: "self_feedback", actorUserId: "planner-1", subjectUserId: "planner-1" },
      authorizedSourceKinds: ["conversation", "knowledge"],
      events: [ticketlessCorrection, ticketlessCorrection],
    });

    expect(firstPass.acceptedEvents).toHaveLength(1);
    expect(firstPass.acceptedEvents[0]?.ticketId).toBeNull();
    expect(firstPass.deduplicatedEventKeys).toEqual(["evt-conv-corr-1"]);
    expect(firstPass.allEvents).toHaveLength(1);
    expect(firstPass.ticketlessConversationCorrections).toHaveLength(1);
    expect(firstPass.learningSources).toEqual([
      expect.objectContaining({
        id: "conv-corr-1",
        kind: "conversation",
        signal: "correction",
        usedRevisionId: "rev-skill-v1",
      }),
    ]);
    expect(firstPass.summariesByRevision["rev-skill-v1"]).toMatchObject({
      conversationCorrections: 1,
      correctionInstances: 1,
      triggerEventIds: ["conv-corr-1"],
    });

    const replayPass = recordFeedbackOutcomes({
      caller: { kind: "self_feedback", actorUserId: "planner-1" },
      authorizedSourceKinds: ["conversation"],
      existingEvents: firstPass.allEvents,
      events: [ticketlessCorrection],
    });

    expect(replayPass.acceptedEvents).toEqual([]);
    expect(replayPass.deduplicatedEventKeys).toEqual(["evt-conv-corr-1"]);
    expect(replayPass.allEvents).toEqual(firstPass.allEvents);

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "self_feedback", actorUserId: "planner-1" },
        authorizedSourceKinds: ["conversation"],
        existingEvents: firstPass.allEvents,
        events: [{ ...ticketlessCorrection, summary: "Mutated payload for same eventKey" }],
      }),
    ).toThrow("Conflicting feedback event");
  });

  it("rejects untrusted clients, unauthorized sources, impersonated self feedback, and forged synthetic events", () => {
    const baseEvent: AssetUsageFeedback = {
      id: "ev-1",
      eventKey: "key-1",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "case-1",
      usedRevisionId: "rev-skill-v1",
      ticketId: null,
      occurredAt: "2026-12-12T09:10:00Z",
      summary: "Clarified inventory basis",
    };

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "client", actorUserId: "planner-1" },
        authorizedSourceKinds: ["conversation"],
        events: [baseEvent],
      }),
    ).toThrow("Untrusted clients cannot record feedback outcomes directly.");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "authorized_service", serviceId: "   " },
        authorizedSourceKinds: ["conversation"],
        events: [baseEvent],
      }),
    ).toThrow("Authorized service identity is required");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "self_feedback", actorUserId: "planner-1", subjectUserId: "planner-2" },
        authorizedSourceKinds: ["conversation"],
        events: [baseEvent],
      }),
    ).toThrow("Self feedback can only be submitted for the acting user.");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "self_feedback", actorUserId: "planner-1" },
        authorizedSourceKinds: ["conversation", "acceptance"],
        events: [{ ...baseEvent, sourceKind: "acceptance", eventType: "accepted" }],
      }),
    ).toThrow("Self feedback is only permitted for conversation or knowledge sources.");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "authorized_service", serviceId: "erp-acceptance-svc" },
        authorizedSourceKinds: ["conversation"],
        events: [{ ...baseEvent, sourceKind: "acceptance", eventType: "accepted" }],
      }),
    ).toThrow("Feedback source kind is outside current authorization.");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "authorized_service", serviceId: "erp-acceptance-svc" },
        authorizedSourceKinds: ["acceptance"],
        events: [
          { ...baseEvent, sourceKind: "acceptance", eventType: "accepted", origin: "synthetic" },
        ],
      }),
    ).toThrow("Synthetic feedback events cannot be recorded.");

    expect(() =>
      recordFeedbackOutcomes({
        caller: { kind: "authorized_service", serviceId: "erp-acceptance-svc" },
        authorizedSourceKinds: ["conversation"],
        events: [{ ...baseEvent, origin: "generated" }],
      }),
    ).toThrow("Only original feedback events can be recorded.");
  });

  it("accepts authorized service outcomes and summarizes acceptance metrics while excluding external faults from learning sources", () => {
    const recorded = recordFeedbackOutcomes({
      caller: { kind: "authorized_service", serviceId: "order-acceptance-service" },
      authorizedSourceKinds: ["acceptance", "inspection", "conversation"],
      events: [
        {
          id: "ev-exp",
          eventKey: "k-exp",
          sourceKind: "conversation",
          eventType: "exposure",
          caseKey: "case-exp",
          usedRevisionId: "rev-skill-v1",
          occurredAt: "2026-12-12T08:00:00Z",
          summary: "Recommended in list",
        },
        {
          id: "ev-accept",
          eventKey: "k-accept",
          sourceKind: "acceptance",
          eventType: "accepted",
          caseKey: "case-accept",
          usedRevisionId: "rev-skill-v1",
          coUsedRevisionIds: ["rev-knowledge-v1", "rev-mcp-v1"],
          projectId: "proj-1",
          occurredAt: "2026-12-12T08:30:00Z",
          summary: "First-pass accepted delivery plan",
        },
        {
          id: "ev-timeout",
          eventKey: "k-timeout",
          sourceKind: "inspection",
          eventType: "rejected",
          caseKey: "case-timeout",
          usedRevisionId: "rev-skill-v1",
          attribution: "interface_fault",
          occurredAt: "2026-12-12T08:45:00Z",
          summary: "Upstream ERP timeout",
        },
      ],
    });

    expect(recorded.acceptedEvents).toHaveLength(3);
    expect(recorded.learningSources.some((source) => source.id === "ev-timeout")).toBe(false);
    expect(recorded.summariesByRevision["rev-skill-v1"]).toMatchObject({
      exposureOnlyInstances: 1,
      concludedInstances: 2,
      firstPassAcceptedInstances: 1,
      firstPassAcceptanceRate: { numerator: 1, denominator: 2, rate: 0.5 },
      coUsedCombinations: [["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"]],
    });
  });
});

describe("buildEvolutionProposal across all six asset kinds", () => {
  it("revises each of the six asset kinds independently from ticketless conversation corrections while keeping v1 active and immutable", () => {
    const suite = buildPublishedV1Suite();
    const originalSuiteCopy = structuredClone(suite);

    const updatedBodies: Record<LearningKind, Record<string, unknown>> = {
      knowledge: {
        rule: "Calculate shortage and max units from verified available stock; deduct frozen only under approved on-hand semantics.",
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
          "Verify inventory field semantics before calculation",
          "Use available quantity directly or deduct frozen under approved on-hand formula",
          "Pause material conclusion and ask semantics when unknown while computing capacity",
        ],
        outputs: ["draft_plan"],
        onMissing: "Pause material conclusion, ask inventory semantics, continue capacity check",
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
          "Request clarification before promising when inventory basis is unknown",
        ],
        handoff: "Operations manager approves customer commitment",
        deliverables: ["draft_plan", "clarification_request"],
      },
      experience: {
        situation: "New ERP exposes on-hand quantity including frozen stock",
        action: "Check source semantics before deducting frozen stock and pause on unknown fields",
        outcome: "Avoided false 120-unit release and produced accurate 105-unit draft",
        lesson: "Never infer availability from field name alone or double-deduct frozen stock",
      },
      memory: {
        agreement: "Distinguish available inventory from on-hand inventory containing frozen stock",
        audience: "Planning team",
        trigger: "Checking inventory before delivery commitment",
        invalidation: "Superseded when ERP inventory formula changes",
      },
    };

    const bindings: AssetBindingImpact[] = suite.map((revision) => ({
      bindingId: `bind-${revision.candidate.kind}`,
      revisionId: revision.revisionId,
      projectId: "project-alpha",
      policy: "pin",
    }));

    for (const target of suite) {
      const recorded = recordFeedbackOutcomes({
        caller: { kind: "self_feedback", actorUserId: "planner-gamma" },
        authorizedSourceKinds: ["conversation"],
        events: [
          {
            id: `corr-${target.candidate.kind}`,
            eventKey: `evt-corr-${target.candidate.kind}`,
            sourceKind: "conversation",
            eventType: "correction",
            caseKey: `chat-${target.candidate.kind}`,
            usedRevisionId: target.revisionId,
            ticketId: null,
            projectId: null,
            occurredAt: "2026-12-12T10:00:00Z",
            summary: "New ERP on-hand field includes frozen stock and needs explicit semantics.",
          },
        ],
      });

      const proposalResult = buildEvolutionProposal({
        activeRevisions: suite,
        feedbackEvents: recorded.allEvents,
        bindings,
        approvedContracts: [inventoryContractV2],
        dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
        extractionReply: {
          candidates: [
            {
              ...toProposalBase(target),
              sourceIds: [`corr-${target.candidate.kind}`],
              reason: `Ticketless conversation correction revised ${target.candidate.kind}`,
              counterexamples: [
                {
                  when: "ERP returns on-hand 480 with 60 frozen",
                  expected: "Available 420, shortage 60, max 105 units draft",
                  sourceIds: [`corr-${target.candidate.kind}`],
                },
              ],
              body: updatedBodies[target.candidate.kind],
            },
          ],
        },
        replayCasesByAsset: {
          [target.revisionId]: buildInventoryCounterexampleCases(),
        },
      });

      expect(proposalResult.compiled.issues).toEqual([]);
      expect(proposalResult.proposals).toHaveLength(1);
      const draft = proposalResult.proposals[0]!;
      expect(draft.kind).toBe(target.candidate.kind);
      expect(draft.baseRevisionId).toBe(target.revisionId);
      expect(draft.activeRevisionId).toBe(target.revisionId);
      expect(draft.pendingReview).toBe(true);
      expect(draft.draftRevision.state).toBe("draft");
      expect(draft.draftRevision.revisionId).toBe(`${target.revisionId}-candidate`);
      expect(draft.reviewReport.why.trigger.ticketlessConversation).toBe(true);
      expect(draft.reviewReport.whatChanges.fieldChanges.length).toBeGreaterThan(0);
      expect(draft.reviewReport.whatChanges.addedCounterexamples).toHaveLength(1);
      expect(draft.reviewReport.impact.affectedBindings).toEqual([`bind-${target.candidate.kind}`]);
      expect(
        proposalResult.activeRevisionMap[`${target.candidate.kind}:${target.candidate.topicKey}`],
      ).toBe(target.revisionId);
      if (target.candidate.kind === "mcp") {
        expect(draft.decision.requiresReauthorization).toBe(true);
        expect(draft.reviewReport.whatChanges.permissionImpact.contractChanged).toBe(true);
      }
    }

    expect(suite).toEqual(originalSuiteCopy);
  });

  it("keeps unchanged assets out of v2 proposals and rejects unpublished base snapshots", () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const agentV1 = suite.find((item) => item.candidate.kind === "agent")!;

    const correction: AssetUsageFeedback = {
      id: "corr-on-hand-only",
      eventKey: "evt-corr-on-hand-only",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "chat-on-hand-only",
      usedRevisionId: skillV1.revisionId,
      ticketId: null,
      occurredAt: "2026-12-12T10:20:00Z",
      summary: "Clarify inventory basis when on-hand includes frozen stock.",
    };

    const result = buildEvolutionProposal({
      activeRevisions: suite,
      feedbackEvents: [correction],
      learningSources: [projectAlpha, projectBeta],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["proj-alpha", "proj-beta", "corr-on-hand-only"],
            reason: "Material skill update for on-hand semantics",
            body: {
              ...skillV1.candidate.body,
              onMissing: "Ask inventory semantics and continue capacity calculation",
            },
          },
          {
            ...toProposalBase(agentV1),
            sourceIds: ["proj-alpha", "proj-beta", "corr-on-hand-only"],
            reason: "Evidence supplemented without material change",
          },
        ],
      },
    });

    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]?.kind).toBe("skill");
    expect(result.unchangedDecisions).toMatchObject([
      { kind: "agent", action: "evidence", addedSourceIds: ["corr-on-hand-only"] },
    ]);

    expect(() =>
      buildEvolutionProposal({
        activeRevisions: [],
        feedbackEvents: [correction],
        extractionReply: { candidates: [] },
      }),
    ).toThrow("At least one published active revision is required.");

    expect(() =>
      buildEvolutionProposal({
        activeRevisions: [{ ...skillV1, state: "draft" }],
        feedbackEvents: [correction],
        extractionReply: { candidates: [] },
      }),
    ).toThrow("Evolution proposals require published active revisions.");

    expect(() =>
      buildEvolutionProposal({
        activeRevisions: [skillV1, skillV1],
        feedbackEvents: [correction],
        extractionReply: { candidates: [] },
      }),
    ).toThrow("Duplicate active revision identifier");

    const staleFeedback: AssetUsageFeedback = {
      id: "corr-stale-v0",
      eventKey: "evt-stale-v0",
      sourceKind: "conversation",
      eventType: "correction",
      caseKey: "chat-stale-v0",
      usedRevisionId: "rev-skill-v0",
      ticketId: null,
      occurredAt: "2026-12-12T10:25:00Z",
      summary: "Feedback against superseded v0 must not revise active v1.",
    };
    const staleResult = buildEvolutionProposal({
      activeRevisions: suite,
      feedbackEvents: [staleFeedback],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["corr-stale-v0"],
            reason: "Attempt to apply stale v0 feedback to v1",
            body: { ...skillV1.candidate.body, onMissing: "Should be rejected as stale" },
          },
        ],
      },
    });
    expect(staleResult.proposals).toEqual([]);
    expect(staleResult.compiled.issues).toEqual([{ index: 0, code: "stale_revision" }]);
  });
});

describe("evaluateActivationGate", () => {
  it("blocks unreviewed, self-reviewed, evaluation-blocked, reauth-pending, withdrawn, out-of-audience, and pinned activations", () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const mcpV1 = suite.find((item) => item.candidate.kind === "mcp")!;

    const skillV2Draft: LearningRevision = {
      revisionId: "rev-skill-v2",
      state: "draft",
      candidate: {
        ...skillV1.candidate,
        baseRevisionId: skillV1.revisionId,
        reason: "Updated inventory calculation",
      },
    };
    const skillV2Published: LearningRevision = { ...skillV2Draft, state: "published" };

    const unreviewed = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Draft,
      candidateReview: null,
      evaluationStatus: "review",
    });
    expect(unreviewed).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["unreviewed", "unpublished"],
      policyHoldReason: null,
    });

    const selfReview: RevisionReviewRecord = {
      revisionId: "rev-skill-v2",
      authorUserId: "user-author",
      reviewerUserId: "user-author",
      decision: "approved",
      publishedAt: "2026-12-12T12:00:00Z",
    };
    const selfReviewed = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: selfReview,
      evaluationStatus: "review",
    });
    expect(selfReviewed.allowed).toBe(false);
    expect(selfReviewed.switched).toBe(false);
    expect(selfReviewed.activeRevisionId).toBe("rev-skill-v1");
    expect(selfReviewed.blockedReasons).toContain("self_review_forbidden");

    const trialReview: RevisionReviewRecord = {
      revisionId: "rev-skill-v2",
      authorUserId: "user-author",
      reviewerUserId: "user-reviewer",
      decision: "approved",
      publishedAt: "2026-12-12T12:00:00Z",
      allowedAudienceIds: ["trial-group-a"],
    };

    const evalBlocked = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "blocked",
      audienceId: "trial-group-a",
    });
    expect(evalBlocked).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["evaluation_blocked"],
    });

    const outsideAudience = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "general-org-member",
    });
    expect(outsideAudience).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["outside_approved_audience"],
    });

    const pinnedTrialMember = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "pin",
    });
    expect(pinnedTrialMember).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: [],
      policyHoldReason: "pinned_binding",
    });

    const notifyTrialMember = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "notify",
    });
    expect(notifyTrialMember).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      policyHoldReason: "notify_requires_confirmation",
    });

    const trialActivated = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "auto_compatible",
    });
    expect(trialActivated).toMatchObject({
      allowed: true,
      switched: true,
      activeRevisionId: "rev-skill-v2",
      blockedReasons: [],
      policyHoldReason: null,
    });

    const withdrawnCheck = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: { ...trialReview, withdrawnAt: "2026-12-12T13:00:00Z" },
      evaluationStatus: "review",
      audienceId: "trial-group-a",
    });
    expect(withdrawnCheck).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["withdrawn"],
    });

    const mcpV2Published: LearningRevision = {
      revisionId: "rev-mcp-v2",
      state: "published",
      candidate: {
        ...mcpV1.candidate,
        baseRevisionId: mcpV1.revisionId,
        contract: inventoryContractV2,
      },
    };
    const mcpReview: RevisionReviewRecord = {
      revisionId: "rev-mcp-v2",
      authorUserId: "user-author",
      reviewerUserId: "user-reviewer",
      decision: "approved",
      publishedAt: "2026-12-12T12:30:00Z",
      allowedAudienceIds: ["trial-group-a"],
    };

    const contractUnreauthorized = evaluateActivationGate({
      currentActive: mcpV1,
      candidate: mcpV2Published,
      candidateReview: mcpReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
    });
    expect(contractUnreauthorized).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-mcp-v1",
      requiresReauthorization: true,
      blockedReasons: ["reauthorization_required"],
    });

    const contractReauthorized = evaluateActivationGate({
      currentActive: mcpV1,
      candidate: mcpV2Published,
      candidateReview: mcpReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      reauthorized: true,
    });
    expect(contractReauthorized).toMatchObject({
      allowed: true,
      switched: true,
      activeRevisionId: "rev-mcp-v2",
      requiresReauthorization: true,
      blockedReasons: [],
    });

    const missingAudience = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
    });
    expect(missingAudience).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      blockedReasons: ["outside_approved_audience"],
    });

    const pinnedConfirmed = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "pin",
      explicitUpgradeConfirmed: true,
    });
    expect(pinnedConfirmed).toMatchObject({
      allowed: true,
      switched: true,
      activeRevisionId: "rev-skill-v2",
      policyHoldReason: null,
    });

    const skillWithAddedDependency: LearningRevision = {
      ...skillV2Published,
      candidate: {
        ...skillV2Published.candidate,
        dependencyIds: [...skillV1.candidate.dependencyIds, "rev-memory-v1"],
      },
    };
    const addedDependencyBlocked = evaluateActivationGate({
      currentActive: skillV1,
      candidate: skillWithAddedDependency,
      candidateReview: trialReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
    });
    expect(addedDependencyBlocked).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      requiresReauthorization: true,
      blockedReasons: ["reauthorization_required"],
    });

    const noCandidate = evaluateActivationGate({ currentActive: skillV1 });
    expect(noCandidate).toMatchObject({
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      candidateRevisionId: null,
      blockedReasons: [],
    });

    expect(() =>
      evaluateActivationGate({
        currentActive: { ...skillV1, state: "draft" },
        candidate: skillV2Published,
      }),
    ).toThrow("Current active revision must be published");
  });
});

describe("getEvolutionComparison and four-case inventory baseline regression", () => {
  it("outputs four-question review report and deterministic 112 / 105 / 105 / pending_confirmation inventory baseline", () => {
    const service = learningEvolutionService();
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const bindings: AssetBindingImpact[] = [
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
    ];

    const recorded = service.recordFeedbackOutcomes({
      caller: { kind: "self_feedback", actorUserId: "planner-gamma" },
      authorizedSourceKinds: ["conversation"],
      events: [
        {
          id: "conv-gamma-1",
          eventKey: "evt-gamma-1",
          sourceKind: "conversation",
          eventType: "correction",
          caseKey: "project-gamma-chat",
          usedRevisionId: "rev-skill-v1",
          ticketId: null,
          projectId: null,
          occurredAt: "2026-12-12T11:00:00Z",
          summary: "Project Gamma returns on-hand 480 with 60 frozen instead of available stock.",
        },
      ],
    });

    const built = service.buildEvolutionProposal({
      activeRevisions: suite,
      feedbackEvents: recorded.allEvents,
      bindings,
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            ...toProposalBase(skillV1),
            sourceIds: ["conv-gamma-1"],
            reason: "Distinguish available stock from on-hand stock containing frozen inventory",
            counterexamples: [
              {
                when: "New ERP returns on-hand 480 with 60 frozen",
                expected: "Available 420, shortage 60, max 105 units draft",
                sourceIds: ["conv-gamma-1"],
              },
            ],
            body: {
              ...skillV1.candidate.body,
              onMissing: "Pause material conclusion, ask semantics, continue capacity calculation",
            },
          },
        ],
      },
      replayCasesByAsset: {
        "rev-skill-v1": buildInventoryCounterexampleCases(),
      },
    });

    const proposal = built.proposals[0]!;
    const comparison = service.getEvolutionComparison({
      baseline: skillV1,
      candidate: proposal.candidate,
      decision: proposal.decision,
      evaluation: proposal.evaluation,
      feedbackEvents: recorded.allEvents,
      activeRevisions: suite,
      bindings,
    });

    expect(comparison.fourQuestions.why.trigger.ticketlessConversation).toBe(true);
    expect(comparison.fourQuestions.why.trigger.eventIds).toEqual(["conv-gamma-1"]);
    expect(comparison.fourQuestions.whatChanges.action).toBe("revise");
    expect(comparison.fourQuestions.whatChanges.addedCounterexamples).toHaveLength(1);
    expect(comparison.fourQuestions.impact.affectedBindings).toEqual(["bind-alpha", "bind-gamma"]);
    expect(comparison.fourQuestions.evidenceGaps.status).toBe("observe");
    expect(comparison.reviewReport.recommendation).toBe("observe");

    expect(comparison.inventoryOutcomeSummary).toEqual([
      {
        id: "inventory-available-450",
        scenario: "legacy_available_450",
        baselineMaxUnits: 112,
        candidateMaxUnits: 112,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-on-hand-480-frozen-60",
        scenario: "on_hand_subtract_frozen_only",
        baselineMaxUnits: 120,
        candidateMaxUnits: 105,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-available-420-ref-frozen-60",
        scenario: "available_with_reference_frozen",
        baselineMaxUnits: 105,
        candidateMaxUnits: 105,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-unknown-480",
        scenario: "unknown_inventory_semantics",
        baselineMaxUnits: 120,
        candidateMaxUnits: null,
        candidateMaterialConclusion: "pending_confirmation",
        candidateCommitmentMode: "draft_only",
      },
    ]);
    expect(comparison.inventoryBaseline.cases[3]?.candidate.capacityUnits).toBe(130);
    expect(comparison.inventoryBaseline.evaluation.comparisons.map(({ change }) => change)).toEqual(
      ["unchanged", "improved", "unchanged", "improved"],
    );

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

    const observedComparison = getEvolutionComparison({
      baseline: skillV1,
      candidate: proposal.candidate,
      decision: proposal.decision,
      evaluation: proposal.evaluation,
      inventoryRegression: { inputs: observedInputs, policy },
    });
    expect(observedComparison.inventoryBaseline.evaluation.status).toBe("review");
    expect(observedComparison.inventoryBaseline.evaluation.independentCases).toBe(4);

    const doubleDeductingEvaluator = (input: InventoryPlanningInput) => {
      if (input.inventoryBasis === "available" && input.frozenQuantity) {
        return evaluateInventoryPlanV1({
          ...input,
          quantity: input.quantity - input.frozenQuantity,
        });
      }
      return evaluateInventoryPlanV2(input);
    };
    const regressedComparison = getEvolutionComparison({
      baseline: skillV1,
      candidate: proposal.candidate,
      decision: proposal.decision,
      evaluation: proposal.evaluation,
      inventoryRegression: {
        inputs: observedInputs,
        policy,
        candidateEvaluator: doubleDeductingEvaluator,
      },
    });
    expect(regressedComparison.inventoryBaseline.evaluation.status).toBe("blocked");
    expect(regressedComparison.inventoryBaseline.evaluation.comparisons[2]?.change).toBe(
      "regressed",
    );
  });
});
