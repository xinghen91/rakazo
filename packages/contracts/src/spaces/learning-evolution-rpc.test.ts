import { describe, expect, it } from "vitest";
import { learningEvolutionRpc } from "./learning-evolution-rpc.js";

const { learningEvolution } = learningEvolutionRpc;
const at = "2026-12-12T10:00:00Z";

const approvedContract = {
  id: "inventory-query-v1",
  version: "1",
  approved: true as const,
  tool: "query_inventory",
  inputs: ["sku"],
  outputs: ["available_qty"],
  access: "read" as const,
  permissions: ["inventory.read"],
  healthCheck: "Query public sample SKU availability",
  failures: ["unknown sku"],
};

const feedbackEvent = {
  id: "corr-skill-1",
  eventKey: "evt-corr-skill-1",
  sourceKind: "conversation" as const,
  eventType: "correction" as const,
  caseKey: "chat-inventory-1",
  usedRevisionId: "rev-skill-v1",
  ticketId: null,
  projectId: null,
  bindingId: "bind-skill",
  attribution: "asset" as const,
  origin: "original" as const,
  occurredAt: at,
  summary: "On-hand stock includes frozen quantity and must subtract frozen stock.",
};

const skillCandidate = {
  kind: "skill" as const,
  topicKey: "inventory.promise",
  title: "Order material and capacity check",
  scope: "Manufacturing order delivery promise check",
  exclusions: ["Never commit delivery without manager approval"],
  sourceIds: ["proj-alpha", "proj-beta"],
  conflictIds: [],
  dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1"],
  counterexamples: [],
  validFrom: null,
  validUntil: null,
  reason: "Validated across Project Alpha and Project Beta",
  baseRevisionId: null,
  independentCases: 2,
  status: "draft" as const,
  requiresReview: true as const,
  contract: null,
  body: {
    inputs: ["available_qty", "unit_consumption", "demand", "capacity"],
    steps: ["Read inventory quantity", "Compute shortage and max units", "Emit draft promise"],
    outputs: ["draft_plan"],
    onMissing: "Pause material conclusion and ask for inventory quantity",
    tests: ["450 available yields shortage 30 and max 112 units"],
  },
};

const skillRevisionV1 = {
  revisionId: "rev-skill-v1",
  state: "published" as const,
  candidate: skillCandidate,
};

const skillCandidateV2 = {
  ...skillCandidate,
  sourceIds: ["corr-skill-1"],
  baseRevisionId: "rev-skill-v1",
  reason: "Clarify on-hand minus frozen semantics from conversation correction",
  counterexamples: [
    {
      when: "ERP returns on-hand 480 with 60 frozen",
      expected: "Available 420, shortage 60, max 105 units draft",
      sourceIds: ["corr-skill-1"],
    },
  ],
  body: {
    ...skillCandidate.body,
    inputs: ["inventory_basis", "quantity", "frozen_qty", "unit_consumption", "demand", "capacity"],
  },
};

const skillRevisionV2 = {
  revisionId: "rev-skill-v2",
  state: "published" as const,
  candidate: skillCandidateV2,
};

const revisionDecision = {
  kind: "skill" as const,
  topicKey: "inventory.promise",
  baseRevisionId: "rev-skill-v1",
  action: "revise" as const,
  changes: [
    {
      field: "body.inputs",
      before: skillCandidate.body.inputs,
      after: skillCandidateV2.body.inputs,
    },
  ],
  addedSourceIds: ["corr-skill-1"],
  requiresReauthorization: false,
};

const evaluationReport = {
  status: "review" as const,
  independentCases: 1,
  missingScenarios: [],
  comparisons: [
    {
      id: "inventory-on-hand-480-frozen-60",
      scenario: "on_hand_subtract_frozen_only",
      baseline: { verdict: "fail" as const, mismatches: ["values.units"], violations: [] },
      candidate: { verdict: "pass" as const, mismatches: [], violations: [] },
      change: "improved" as const,
    },
  ],
};

const validInputs = {
  recordOutcome: {
    events: [feedbackEvent],
    existingEvents: [],
    targetRevisionIds: ["rev-skill-v1"],
  },
  propose: {
    activeRevisions: [skillRevisionV1],
    feedbackEvents: [feedbackEvent],
    bindings: [{ bindingId: "bind-skill", revisionId: "rev-skill-v1", policy: "notify" as const }],
    approvedContracts: [approvedContract],
    dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1"],
    extractionReply: {
      candidates: [
        {
          kind: "skill" as const,
          topicKey: "inventory.promise",
          title: "Order material and capacity check",
          scope: "Manufacturing order delivery promise check",
          exclusions: ["Never commit delivery without manager approval"],
          sourceIds: ["corr-skill-1"],
          dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1"],
          reason: "Clarify on-hand minus frozen semantics",
          baseRevisionId: "rev-skill-v1",
          body: skillCandidateV2.body,
        },
      ],
    },
  },
  evaluateActivation: {
    currentActive: skillRevisionV1,
    candidate: skillRevisionV2,
    candidateReview: {
      revisionId: "rev-skill-v2",
      authorUserId: "author-1",
      reviewerUserId: "reviewer-2",
      decision: "approved" as const,
      publishedAt: at,
      allowedAudienceIds: ["trial-group-a"],
    },
    evaluationStatus: "review" as const,
    audienceId: "trial-group-a",
    bindingPolicy: "notify" as const,
    explicitUpgradeConfirmed: true,
  },
  compare: {
    baseline: skillRevisionV1,
    candidate: skillCandidateV2,
    decision: revisionDecision,
    evaluation: evaluationReport,
    feedbackEvents: [feedbackEvent],
    activeRevisions: [skillRevisionV1],
    bindings: [{ bindingId: "bind-skill", revisionId: "rev-skill-v1" }],
    affectedBindings: ["bind-skill"],
    inventoryRegression: {
      policy: {
        minimumCases: 4,
        requiredScenarios: ["on_hand_subtract_frozen_only"],
        trainingCaseKeys: [],
      },
    },
  },
};

describe("learning evolution RPC contract", () => {
  it.each(Object.keys(validInputs) as (keyof typeof validInputs)[])(
    "%s accepts valid input and rejects injected identity, scope or secret fields",
    (name) => {
      const schema = learningEvolution[name]["~orpc"].inputSchema!;
      const input = validInputs[name];
      expect(schema.parse(input)).toEqual(input);

      for (const forbiddenKey of [
        "spaceId",
        "organizationId",
        "userId",
        "caller",
        "authorizedSourceKinds",
        "role",
        "apiKey",
        "secretId",
        "credentials",
        "rawText",
        "serviceId",
      ]) {
        expect(schema.safeParse({ ...input, [forbiddenKey]: "injected" }).success).toBe(false);
      }
    },
  );

  it("enforces strict recordOutcome input and output boundaries", () => {
    const { inputSchema, outputSchema } = learningEvolution.recordOutcome["~orpc"];

    for (const badInput of [
      { events: [] },
      { events: [{ ...feedbackEvent, sourceKind: "unknown" }] },
      { events: [{ ...feedbackEvent, eventType: "forged" }] },
      { events: [{ ...feedbackEvent, occurredAt: "tomorrow" }] },
      { events: [{ ...feedbackEvent, summary: "   " }] },
      { events: [{ ...feedbackEvent, id: "bad\u0000id" }] },
      { events: [{ ...feedbackEvent, coUsedRevisionIds: [] }] },
      { events: [feedbackEvent], caller: { kind: "authorized_service", serviceId: "forged" } },
      { events: [feedbackEvent], authorizedSourceKinds: ["acceptance"] },
    ]) {
      expect(inputSchema!.safeParse(badInput).success).toBe(false);
    }

    const validOutput = {
      acceptedEvents: [feedbackEvent],
      deduplicatedEventKeys: [],
      allEvents: [feedbackEvent],
      learningSources: [
        {
          id: feedbackEvent.id,
          kind: "conversation" as const,
          caseKey: feedbackEvent.caseKey,
          text: feedbackEvent.summary,
          origin: "original" as const,
          signal: "correction" as const,
          usedRevisionId: "rev-skill-v1",
        },
      ],
      summariesByRevision: {
        "rev-skill-v1": {
          revisionId: "rev-skill-v1",
          totalEvents: 1,
          exposureOnlyInstances: 0,
          concludedInstances: 1,
          firstPassAcceptedInstances: 0,
          firstPassAcceptanceRate: { numerator: 0, denominator: 1, rate: 0 },
          reworkInstances: 0,
          pendingInstances: 0,
          withdrawnInstances: 0,
          correctionInstances: 1,
          conversationCorrections: 1,
          attributionBreakdown: {
            asset: 1,
            model: 0,
            input_quality: 0,
            interface_fault: 0,
            rule_change: 0,
            permission_denied: 0,
          },
          coUsedCombinations: [],
          triggerEventIds: [feedbackEvent.id],
        },
      },
      ticketlessConversationCorrections: [feedbackEvent],
    };

    expect(outputSchema!.parse(validOutput)).toEqual(validOutput);
    expect(outputSchema!.safeParse({ ...validOutput, serviceId: "internal" }).success).toBe(false);
    expect(
      outputSchema!.safeParse({
        ...validOutput,
        summariesByRevision: {
          "rev-skill-v1": {
            ...validOutput.summariesByRevision["rev-skill-v1"],
            firstPassAcceptanceRate: { numerator: 2, denominator: 1, rate: 1.5 },
          },
        },
      }).success,
    ).toBe(false);
  });

  it("supports all six learning asset kinds in propose and rejects malformed proposals", () => {
    const { inputSchema } = learningEvolution.propose["~orpc"];
    const sixKindRevisions = [
      skillRevisionV1,
      {
        revisionId: "rev-agent-v1",
        state: "published" as const,
        candidate: {
          ...skillCandidate,
          kind: "agent" as const,
          body: {
            role: "Delivery promise planner",
            trigger: "When planning order promises",
            responsibilities: ["Verify inventory"],
            handoff: "Send draft to manager",
            deliverables: ["Draft schedule"],
          },
        },
      },
      {
        revisionId: "rev-mcp-v1",
        state: "published" as const,
        candidate: {
          ...skillCandidate,
          kind: "mcp" as const,
          contract: approvedContract,
          body: { intent: "Read inventory", contractId: approvedContract.id },
        },
      },
      {
        revisionId: "rev-knowledge-v1",
        state: "published" as const,
        candidate: {
          ...skillCandidate,
          kind: "knowledge" as const,
          body: { rule: "Use available inventory", exceptions: [] },
        },
      },
      {
        revisionId: "rev-experience-v1",
        state: "published" as const,
        candidate: {
          ...skillCandidate,
          kind: "experience" as const,
          body: {
            situation: "On-hand stock includes frozen units",
            action: "Subtract frozen stock",
            outcome: "Accurate max units",
            lesson: "Confirm semantics before promising",
          },
        },
      },
      {
        revisionId: "rev-memory-v1",
        state: "published" as const,
        candidate: {
          ...skillCandidate,
          kind: "memory" as const,
          body: {
            agreement: "Output draft only without approval",
            audience: "Planning team",
            trigger: "Delivery promise check",
            invalidation: "Superseded by new policy",
          },
        },
      },
    ];

    expect(
      inputSchema!.safeParse({
        ...validInputs.propose,
        activeRevisions: sixKindRevisions,
        extractionReply: null,
      }).success,
    ).toBe(true);

    expect(
      inputSchema!.safeParse({
        ...validInputs.propose,
        extractionReply: JSON.stringify({ candidates: [] }),
      }).success,
    ).toBe(true);

    for (const badInput of [
      { ...validInputs.propose, activeRevisions: [] },
      {
        ...validInputs.propose,
        activeRevisions: [
          {
            ...skillRevisionV1,
            candidate: { ...skillCandidate, requiresReview: false },
          },
        ],
      },
      {
        ...validInputs.propose,
        activeRevisions: [
          {
            ...skillRevisionV1,
            candidate: { ...skillCandidate, body: { rule: "mismatched", exceptions: [] } },
          },
        ],
      },
      {
        ...validInputs.propose,
        approvedContracts: [{ ...approvedContract, approved: false }],
      },
      {
        ...validInputs.propose,
        extractionReply: { candidates: [], secret: "leaked" },
      },
    ]) {
      expect(inputSchema!.safeParse(badInput).success).toBe(false);
    }
  });

  it("validates activation gate inputs, rollout policies and block reasons", () => {
    const { inputSchema, outputSchema } = learningEvolution.evaluateActivation["~orpc"];

    for (const bindingPolicy of ["pin", "notify", "auto_compatible"] as const) {
      expect(
        inputSchema!.safeParse({ ...validInputs.evaluateActivation, bindingPolicy }).success,
      ).toBe(true);
    }

    for (const badInput of [
      { ...validInputs.evaluateActivation, bindingPolicy: "force_upgrade" },
      { ...validInputs.evaluateActivation, evaluationStatus: "passed" },
      {
        ...validInputs.evaluateActivation,
        candidateReview: {
          ...validInputs.evaluateActivation.candidateReview,
          decision: "auto_approved",
        },
      },
    ]) {
      expect(inputSchema!.safeParse(badInput).success).toBe(false);
    }

    const heldOutput = {
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      activeRevision: skillRevisionV1,
      candidateRevisionId: "rev-skill-v2",
      blockedReasons: ["reauthorization_required", "outside_approved_audience"] as const,
      requiresReauthorization: true,
      policyHoldReason: "pinned_binding" as const,
    };
    expect(outputSchema!.parse(heldOutput)).toEqual(heldOutput);
    expect(
      outputSchema!.safeParse({ ...heldOutput, policyHoldReason: "unknown_hold" }).success,
    ).toBe(false);
    expect(outputSchema!.safeParse({ ...heldOutput, internalAuditNote: "secret" }).success).toBe(
      false,
    );
  });

  it("blocks executable candidateEvaluator and invalid inventory inputs in compare", () => {
    const { inputSchema } = learningEvolution.compare["~orpc"];

    expect(
      inputSchema!.safeParse({
        ...validInputs.compare,
        inventoryRegression: {
          candidateEvaluator: () => ({}),
        },
      }).success,
    ).toBe(false);

    for (const badInventoryPatch of [
      { unitConsumption: 0 },
      { demand: -10 },
      { capacity: -1 },
      { quantity: -5 },
      { inventoryBasis: "estimated" },
      { approvedFormula: "custom_script" },
    ]) {
      expect(
        inputSchema!.safeParse({
          ...validInputs.compare,
          inventoryRegression: {
            inputs: [
              {
                id: "inv-1",
                caseKey: "inv-case-1",
                scenario: "legacy_available_450",
                unitConsumption: 4,
                demand: 120,
                capacity: 130,
                inventoryBasis: "available",
                quantity: 450,
                ...badInventoryPatch,
              },
            ],
          },
        }).success,
      ).toBe(false);
    }
  });
});
