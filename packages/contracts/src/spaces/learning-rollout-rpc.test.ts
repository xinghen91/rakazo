import { describe, expect, it } from "vitest";
import { learningRolloutRpc } from "./learning-rollout-rpc.js";

const { learningRollout } = learningRolloutRpc;
const createdAt = "2026-12-13T00:00:00.000Z";
const evaluatedAt = "2026-12-13T01:00:00.000Z";
const cooldownUntil = "2026-12-14T01:00:00.000Z";

const approvedContract = {
  id: "inventory-query-v1",
  version: "1",
  approved: true as const,
  tool: "query_inventory",
  inputs: ["sku"],
  outputs: ["available_qty"],
  access: "read" as const,
  permissions: ["inventory:read"],
  healthCheck: "Query sample SKU availability",
  failures: ["unknown sku"],
};

function makeSkillCandidate(revisionLabel: string, baseRevisionId: string | null) {
  return {
    kind: "skill" as const,
    topicKey: "inventory.availability",
    title: `Inventory check ${revisionLabel}`,
    scope: "Manufacturing delivery promise",
    exclusions: ["Never commit delivery without manager approval"],
    sourceIds: ["src-alpha", "src-beta"],
    conflictIds: [],
    dependencyIds: ["dep-inventory-v1"],
    counterexamples: [],
    validFrom: null,
    validUntil: null,
    reason: `Approved revision ${revisionLabel}`,
    baseRevisionId,
    independentCases: 3,
    status: "draft" as const,
    requiresReview: true as const,
    contract: null,
    body: {
      inputs: ["available_qty", "frozen_qty"],
      steps: ["Read available stock", "Exclude frozen stock"],
      outputs: ["usable_qty"],
      onMissing: "Ask for inventory report",
      tests: ["480 on-hand minus 60 frozen equals 420 usable"],
    },
  };
}

const baselineEntry = {
  revisionId: "rev-skill-v1",
  requiredPermissions: ["inventory:read"],
  revision: {
    revisionId: "rev-skill-v1",
    state: "published" as const,
    candidate: makeSkillCandidate("v1", null),
  },
  review: {
    revisionId: "rev-skill-v1",
    authorUserId: "author-1",
    reviewerUserId: "reviewer-1",
    decision: "approved" as const,
    publishedAt: "2026-12-10T00:00:00.000Z",
    withdrawnAt: null,
  },
};

const candidateEntry = {
  revisionId: "rev-skill-v2",
  requiredPermissions: ["inventory:read"],
  revision: {
    revisionId: "rev-skill-v2",
    state: "published" as const,
    candidate: makeSkillCandidate("v2", "rev-skill-v1"),
  },
  review: {
    revisionId: "rev-skill-v2",
    authorUserId: "author-1",
    reviewerUserId: "reviewer-2",
    decision: "approved" as const,
    publishedAt: "2026-12-12T00:00:00.000Z",
    withdrawnAt: null,
  },
};

const validMetrics = {
  windowStartAt: createdAt,
  windowEndAt: evaluatedAt,
  baseline: {
    sampleCount: 30,
    successCount: 27,
    reworkCount: 3,
    timeoutCount: 1,
    humanInterventionCount: 1,
    consecutiveFailures: 0,
  },
  candidate: {
    sampleCount: 30,
    successCount: 28,
    reworkCount: 2,
    timeoutCount: 1,
    humanInterventionCount: 1,
    consecutiveFailures: 0,
  },
};

const validInputs = {
  createPlan: {
    rolloutId: "rollout-inv-1",
    baseline: baselineEntry,
    candidate: candidateEntry,
    targets: [
      {
        bindingId: "bind-pilot",
        spaceId: "space-pilot",
        currentRevisionId: "rev-skill-v1",
        policy: "auto_compatible" as const,
      },
      {
        bindingId: "bind-pinned",
        spaceId: "space-prod",
        currentRevisionId: "rev-skill-v1",
        policy: "pin" as const,
      },
    ],
    canarySpaceIds: ["space-pilot"],
    canaryRatio: 0.25,
    gradualRatio: 0.5,
    thresholds: {
      minBaselineSamples: 20,
      minCandidateSamples: 20,
      minWindowMs: 1_800_000,
    },
    requestKey: "req-create-1",
    now: createdAt,
  },
  startCanary: {
    rolloutId: "rollout-inv-1",
    expectedRevision: 1,
    requestKey: "req-canary-1",
    now: createdAt,
  },
  advance: {
    rolloutId: "rollout-inv-1",
    expectedRevision: 2,
    metrics: validMetrics,
    requestKey: "req-advance-1",
    now: evaluatedAt,
  },
  rollback: {
    rolloutId: "rollout-inv-1",
    expectedRevision: 2,
    targetRevisionId: "rev-skill-v1",
    reason: "Operator detected unexpected downstream errors",
    requestKey: "req-rollback-1",
    now: evaluatedAt,
  },
  reevaluateTarget: {
    rolloutId: "rollout-inv-1",
    expectedRevision: 2,
    bindingId: "bind-pinned",
    updatedBinding: {
      policy: "notify" as const,
      confirmedUpgrade: true,
    },
    requestKey: "req-reeval-1",
    now: evaluatedAt,
  },
  listPlans: {
    assetKey: "skill:inventory.availability",
    stage: "canary" as const,
    now: evaluatedAt,
  },
};

const samplePlan = {
  rolloutId: "rollout-inv-1",
  assetKey: "skill:inventory.availability",
  revision: 2,
  stage: "canary" as const,
  baselineRevisionId: "rev-skill-v1",
  candidateRevisionId: "rev-skill-v2",
  canarySpaceIds: ["space-pilot"],
  canaryRatio: 0.25,
  gradualRatio: 0.5,
  thresholds: {
    minBaselineSamples: 20,
    minCandidateSamples: 20,
    minWindowMs: 1_800_000,
    maxSuccessRateDrop: 0.05,
    maxReworkRateIncrease: 0.05,
    maxInterventionRateIncrease: 0.05,
    maxConsecutiveFailures: 3,
    rollbackCooldownMs: 86_400_000,
  },
  requiresReauthorization: false,
  addedPermissions: [],
  targets: [
    {
      bindingId: "bind-pilot",
      spaceId: "space-pilot",
      audienceId: null,
      policy: "auto_compatible" as const,
      previousRevisionId: "rev-skill-v1",
      previousStableRevisionId: "rev-skill-v1",
      effectiveRevisionId: "rev-skill-v2",
      status: "switched" as const,
      confirmedUpgrade: false,
      hasLocalCustomization: false,
      preservedLocalCustomizationKeys: [],
      revokedPermissionsKeptRevoked: [],
      inCanaryCohort: true,
    },
    {
      bindingId: "bind-pinned",
      spaceId: "space-prod",
      audienceId: null,
      policy: "pin" as const,
      previousRevisionId: "rev-skill-v1",
      previousStableRevisionId: "rev-skill-v1",
      effectiveRevisionId: "rev-skill-v1",
      status: "kept_pinned" as const,
      confirmedUpgrade: false,
      hasLocalCustomization: false,
      preservedLocalCustomizationKeys: [],
      revokedPermissionsKeptRevoked: [],
      inCanaryCohort: false,
    },
  ],
  lastEvaluation: null,
  rollbackCooldowns: [],
  rollbackReason: null,
  processedRequestKeys: ["req-create-1", "req-canary-1"],
  history: [
    {
      revision: 1,
      requestKey: "req-create-1",
      action: "create" as const,
      fromStage: "draft" as const,
      toStage: "draft" as const,
      at: createdAt,
      actorUserId: "user-owner",
      reasons: [],
      summary: "Created rollout plan",
    },
    {
      revision: 2,
      requestKey: "req-canary-1",
      action: "start_canary" as const,
      fromStage: "draft" as const,
      toStage: "canary" as const,
      at: createdAt,
      actorUserId: "user-owner",
      reasons: [],
      summary: "Started canary rollout",
    },
  ],
  createdAt,
  updatedAt: createdAt,
};

describe("learning rollout RPC contract", () => {
  it.each(Object.keys(validInputs) as (keyof typeof validInputs)[])(
    "%s accepts valid input and rejects injected identity, scope, or internal fields",
    (name) => {
      const schema = learningRollout[name]["~orpc"].inputSchema!;
      const input = validInputs[name];
      expect(schema.parse(input)).toEqual(input);

      for (const forbiddenKey of [
        "spaceId",
        "organizationId",
        "userId",
        "actorUserId",
        "role",
        "existingCooldowns",
        "apiKey",
        "credentials",
      ]) {
        expect(schema.safeParse({ ...input, [forbiddenKey]: "injected" }).success).toBe(false);
      }
    },
  );

  it("enforces createPlan boundaries for policies, ratios, identifiers, and asset kinds", () => {
    const { inputSchema } = learningRollout.createPlan["~orpc"];

    for (const badInput of [
      { ...validInputs.createPlan, rolloutId: "bad//rollout" },
      { ...validInputs.createPlan, rolloutId: "bad\u0000id" },
      { ...validInputs.createPlan, targets: [] },
      {
        ...validInputs.createPlan,
        targets: [{ ...validInputs.createPlan.targets[0], policy: "force_all" }],
      },
      { ...validInputs.createPlan, canaryRatio: 0 },
      { ...validInputs.createPlan, gradualRatio: 1.2 },
      {
        ...validInputs.createPlan,
        thresholds: { maxSuccessRateDrop: 1.5 },
      },
      {
        ...validInputs.createPlan,
        candidate: {
          ...candidateEntry,
          revision: {
            ...candidateEntry.revision,
            candidate: { ...candidateEntry.revision.candidate, requiresReview: false },
          },
        },
      },
    ]) {
      expect(inputSchema!.safeParse(badInput).success).toBe(false);
    }

    const mcpBaseline = {
      ...baselineEntry,
      revisionId: "rev-mcp-v1",
      revision: {
        revisionId: "rev-mcp-v1",
        state: "published" as const,
        candidate: {
          ...baselineEntry.revision.candidate,
          kind: "mcp" as const,
          contract: approvedContract,
          body: { intent: "Read inventory", contractId: approvedContract.id },
        },
      },
      review: { ...baselineEntry.review, revisionId: "rev-mcp-v1" },
    };
    const mcpCandidate = {
      ...mcpBaseline,
      revisionId: "rev-mcp-v2",
      revision: { ...mcpBaseline.revision, revisionId: "rev-mcp-v2" },
      review: { ...mcpBaseline.review, revisionId: "rev-mcp-v2" },
    };
    expect(
      inputSchema!.safeParse({
        ...validInputs.createPlan,
        baseline: mcpBaseline,
        candidate: mcpCandidate,
        targets: [
          {
            bindingId: "bind-mcp",
            spaceId: "space-pilot",
            currentRevisionId: "rev-mcp-v1",
            policy: "notify" as const,
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("validates advance, rollback, reevaluateTarget, and listPlans constraints", () => {
    const advanceSchema = learningRollout.advance["~orpc"].inputSchema!;
    const rollbackSchema = learningRollout.rollback["~orpc"].inputSchema!;
    const listSchema = learningRollout.listPlans["~orpc"].inputSchema!;

    expect(listSchema.parse({})).toEqual({});

    for (const badAdvance of [
      { ...validInputs.advance, expectedRevision: 0 },
      {
        ...validInputs.advance,
        metrics: {
          ...validMetrics,
          candidate: { ...validMetrics.candidate, sampleCount: -1 },
        },
      },
      {
        ...validInputs.advance,
        metrics: {
          ...validMetrics,
          candidate: { ...validMetrics.candidate, safetySignals: ["unknown_signal"] },
        },
      },
    ]) {
      expect(advanceSchema.safeParse(badAdvance).success).toBe(false);
    }

    for (const badRollback of [
      { ...validInputs.rollback, reason: "   " },
      { ...validInputs.rollback, expectedRevision: -2 },
    ]) {
      expect(rollbackSchema.safeParse(badRollback).success).toBe(false);
    }

    expect(listSchema.safeParse({ stage: "unknown_stage" }).success).toBe(false);
  });

  it("validates strict transition and listPlans output schemas", () => {
    const transitionOutput = learningRollout.startCanary["~orpc"].outputSchema!;
    const listOutput = learningRollout.listPlans["~orpc"].outputSchema!;

    const validTransition = { plan: samplePlan, idempotent: false };
    expect(transitionOutput.parse(validTransition)).toEqual(validTransition);
    expect(transitionOutput.safeParse({ ...validTransition, leaked: true }).success).toBe(false);

    const validList = {
      organizationId: "org-1",
      spaceId: "space-pilot",
      plans: [samplePlan],
      activeCooldowns: [
        {
          revisionId: "rev-skill-v2",
          rolledBackAt: evaluatedAt,
          cooldownUntil,
          reasons: ["success_rate_degraded" as const],
          reasonSummary: "Success rate dropped below threshold",
        },
      ],
    };
    expect(listOutput.parse(validList)).toEqual(validList);
    expect(listOutput.safeParse({ ...validList, extra: 1 }).success).toBe(false);
    expect(
      listOutput.safeParse({
        ...validList,
        plans: [{ ...samplePlan, stage: "invalid_stage" }],
      }).success,
    ).toBe(false);
  });
});
