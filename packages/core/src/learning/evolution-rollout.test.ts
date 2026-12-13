import { describe, expect, it } from "vitest";
import type {
  ApprovedRevisionEntry,
  RolloutTargetBinding,
  RolloutWindowMetrics,
} from "./evolution-rollout.js";
import {
  advanceRolloutStage,
  createRolloutPlan,
  DEFAULT_ROLLOUT_THRESHOLDS,
  detectBreakingPermissionChanges,
  evaluateRolloutWindow,
  isRevisionInRollbackCooldown,
  reevaluateRolloutTarget,
  rollbackRollout,
  startCanaryRollout,
} from "./evolution-rollout.js";
import type { LearningRevision } from "./types.js";

function makeRevision(
  revisionId: string,
  options: {
    topicKey?: string;
    state?: LearningRevision["state"];
    dependencyIds?: string[];
    requiredPermissions?: string[];
    withdrawnAt?: string | null;
    reviewerUserId?: string | null;
    authorUserId?: string;
    allowedAudienceIds?: string[];
  } = {},
): ApprovedRevisionEntry {
  const topicKey = options.topicKey ?? "inventory-availability";
  return {
    revisionId,
    requiredPermissions: options.requiredPermissions ?? ["inventory:read"],
    revision: {
      revisionId,
      state: options.state ?? "published",
      candidate: {
        kind: "skill",
        topicKey,
        title: `Inventory check ${revisionId}`,
        scope: "manufacturing",
        exclusions: [],
        sourceIds: ["src-1"],
        conflictIds: [],
        dependencyIds: options.dependencyIds ?? ["dep-inventory"],
        counterexamples: [],
        validFrom: null,
        validUntil: null,
        reason: `Revision ${revisionId}`,
        baseRevisionId: null,
        independentCases: 3,
        status: "draft",
        requiresReview: true,
        contract: null,
        body: {
          inputs: ["order_qty"],
          steps: ["Read available stock"],
          outputs: ["max_units"],
          onMissing: "Ask for inventory basis",
          tests: ["frozen stock excluded"],
        },
      },
    },
    review: {
      revisionId,
      authorUserId: options.authorUserId ?? "author-1",
      reviewerUserId: options.reviewerUserId === undefined ? "reviewer-1" : options.reviewerUserId,
      decision: "approved",
      publishedAt: "2026-12-10T00:00:00.000Z",
      withdrawnAt: options.withdrawnAt ?? null,
      ...(options.allowedAudienceIds !== undefined
        ? { allowedAudienceIds: options.allowedAudienceIds }
        : {}),
    },
  };
}

function makeMetrics(
  overrides: {
    windowStartAt?: string;
    windowEndAt?: string;
    baseline?: Partial<RolloutWindowMetrics["baseline"]>;
    candidate?: Partial<RolloutWindowMetrics["candidate"]>;
  } = {},
): RolloutWindowMetrics {
  return {
    windowStartAt: overrides.windowStartAt ?? "2026-12-13T00:00:00.000Z",
    windowEndAt: overrides.windowEndAt ?? "2026-12-13T01:00:00.000Z",
    baseline: {
      sampleCount: 30,
      successCount: 27,
      reworkCount: 3,
      timeoutCount: 1,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
      ...overrides.baseline,
    },
    candidate: {
      sampleCount: 30,
      successCount: 28,
      reworkCount: 2,
      timeoutCount: 1,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
      ...overrides.candidate,
    },
  };
}

describe("evolution rollout engine", () => {
  it("progresses cleanly from draft -> canary -> gradual -> active while respecting canary spaces and ratios", () => {
    const baseline = makeRevision("rev-v1");
    const candidate = makeRevision("rev-v2");
    const targets: RolloutTargetBinding[] = [
      {
        bindingId: "b-1",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "b-2",
        spaceId: "space-prod-a",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "b-3",
        spaceId: "space-prod-b",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "b-4",
        spaceId: "space-prod-c",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
    ];

    const draft = createRolloutPlan({
      rolloutId: "rollout-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      canaryRatio: 0.25,
      gradualRatio: 0.5,
      requestKey: "req-create-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    expect(draft.stage).toBe("draft");
    expect(draft.revision).toBe(1);
    expect(draft.targets.every((target) => target.effectiveRevisionId === "rev-v1")).toBe(true);

    const canary = startCanaryRollout({
      plan: draft,
      expectedRevision: 1,
      candidate,
      requestKey: "req-canary-1",
      now: "2026-12-13T00:10:00.000Z",
    });
    expect(canary.idempotent).toBe(false);
    expect(canary.plan.stage).toBe("canary");
    expect(canary.plan.revision).toBe(2);
    expect(
      canary.plan.targets.map((target) => [
        target.bindingId,
        target.status,
        target.effectiveRevisionId,
      ]),
    ).toEqual([
      ["b-1", "switched", "rev-v2"],
      ["b-2", "pending_gradual", "rev-v1"],
      ["b-3", "pending_gradual", "rev-v1"],
      ["b-4", "pending_gradual", "rev-v1"],
    ]);

    const gradual = advanceRolloutStage({
      plan: canary.plan,
      expectedRevision: 2,
      candidate,
      approvedHistory: [baseline, candidate],
      metrics: makeMetrics(),
      requestKey: "req-gradual-1",
      now: "2026-12-13T01:10:00.000Z",
    });
    expect(gradual.plan.stage).toBe("gradual");
    expect(gradual.plan.revision).toBe(3);
    expect(gradual.plan.targets.filter((target) => target.status === "switched")).toHaveLength(2);
    expect(
      gradual.plan.targets.filter((target) => target.status === "pending_gradual"),
    ).toHaveLength(2);

    const active = advanceRolloutStage({
      plan: gradual.plan,
      expectedRevision: 3,
      candidate,
      approvedHistory: [baseline, candidate],
      metrics: makeMetrics({
        windowStartAt: "2026-12-13T01:10:00.000Z",
        windowEndAt: "2026-12-13T02:10:00.000Z",
      }),
      requestKey: "req-active-1",
      now: "2026-12-13T02:15:00.000Z",
    });
    expect(active.plan.stage).toBe("active");
    expect(active.plan.revision).toBe(4);
    expect(active.plan.targets.every((target) => target.effectiveRevisionId === "rev-v2")).toBe(
      true,
    );
    expect(active.plan.history.map((entry) => entry.action)).toEqual([
      "create",
      "start_canary",
      "advance",
      "advance",
    ]);
  });

  it("stays in observe mode when samples or observation window are insufficient without false advance or false rollback", () => {
    const lowSampleDegraded = evaluateRolloutWindow(
      makeMetrics({
        baseline: { sampleCount: 25, successCount: 24 },
        // Low sample count (5 < 20) with poor statistical rate must NOT trigger statistical rollback.
        candidate: { sampleCount: 5, successCount: 2, reworkCount: 3, consecutiveFailures: 1 },
      }),
    );
    expect(lowSampleDegraded.verdict).toBe("observe");
    expect(lowSampleDegraded.sampleSufficient).toBe(false);
    expect(lowSampleDegraded.triggerReasons).toEqual([]);

    const shortWindow = evaluateRolloutWindow(
      makeMetrics({
        windowStartAt: "2026-12-13T00:00:00.000Z",
        windowEndAt: "2026-12-13T00:10:00.000Z",
      }),
    );
    expect(shortWindow.verdict).toBe("observe");
    expect(shortWindow.sampleSufficient).toBe(true);
    expect(shortWindow.windowSatisfied).toBe(false);

    const baseline = makeRevision("rev-v1");
    const candidate = makeRevision("rev-v2");
    const draft = createRolloutPlan({
      rolloutId: "rollout-observe",
      baseline,
      candidate,
      targets: [
        {
          bindingId: "b-1",
          spaceId: "space-1",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
        },
      ],
      canarySpaceIds: ["space-1"],
      requestKey: "req-obs-create",
      now: "2026-12-13T00:00:00.000Z",
    });
    const canary = startCanaryRollout({
      plan: draft,
      expectedRevision: 1,
      candidate,
      requestKey: "req-obs-start",
      now: "2026-12-13T00:05:00.000Z",
    });
    const observed = advanceRolloutStage({
      plan: canary.plan,
      expectedRevision: 2,
      candidate,
      approvedHistory: [baseline, candidate],
      metrics: makeMetrics({ candidate: { sampleCount: 8, successCount: 8, reworkCount: 0 } }),
      requestKey: "req-obs-eval",
      now: "2026-12-13T01:05:00.000Z",
    });
    expect(observed.plan.stage).toBe("canary");
    expect(observed.plan.revision).toBe(3);
    expect(observed.plan.lastEvaluation?.verdict).toBe("observe");
  });

  it("enforces pin, notify, auto_compatible policies, breaking permission gates, and local customization protection", () => {
    const baseline = makeRevision("rev-v1", { requiredPermissions: ["inventory:read"] });
    const compatibleCandidate = makeRevision("rev-v2", { requiredPermissions: ["inventory:read"] });
    const breakingCandidate = makeRevision("rev-v3", {
      requiredPermissions: ["inventory:read", "orders:write"],
      dependencyIds: ["dep-inventory", "dep-orders"],
    });

    expect(detectBreakingPermissionChanges(baseline, compatibleCandidate).breaking).toBe(false);
    expect(detectBreakingPermissionChanges(baseline, breakingCandidate)).toMatchObject({
      breaking: true,
      addedPermissions: ["orders:write"],
      addedDependencies: ["dep-orders"],
    });

    const compatibleDraft = createRolloutPlan({
      rolloutId: "rollout-policy-compat",
      baseline,
      candidate: compatibleCandidate,
      targets: [
        { bindingId: "b-pin", spaceId: "space-pilot", currentRevisionId: "rev-v1", policy: "pin" },
        {
          bindingId: "b-notify",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "notify",
        },
        {
          bindingId: "b-auto",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
        },
        {
          bindingId: "b-custom",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
          hasLocalCustomization: true,
          localCustomizationKeys: ["prompt.override", "approval.threshold"],
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-pol-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    const started = startCanaryRollout({
      plan: compatibleDraft,
      expectedRevision: 1,
      candidate: compatibleCandidate,
      requestKey: "req-pol-2",
      now: "2026-12-13T00:05:00.000Z",
    });
    const byId = new Map(started.plan.targets.map((target) => [target.bindingId, target]));
    expect(byId.get("b-pin")).toMatchObject({
      status: "kept_pinned",
      effectiveRevisionId: "rev-v1",
    });
    expect(byId.get("b-notify")).toMatchObject({
      status: "awaiting_confirmation",
      effectiveRevisionId: "rev-v1",
    });
    expect(byId.get("b-auto")).toMatchObject({ status: "switched", effectiveRevisionId: "rev-v2" });
    expect(byId.get("b-custom")).toMatchObject({
      status: "blocked_local_customization",
      effectiveRevisionId: "rev-v1",
      preservedLocalCustomizationKeys: ["approval.threshold", "prompt.override"],
    });

    // Explicit user confirmation unlocks `notify` target inside the canary wave.
    const confirmedNotify = reevaluateRolloutTarget({
      plan: started.plan,
      expectedRevision: 2,
      candidate: compatibleCandidate,
      bindingId: "b-notify",
      updatedBinding: { confirmedUpgrade: true },
      requestKey: "req-pol-confirm-notify",
      now: "2026-12-13T00:10:00.000Z",
    });
    expect(
      confirmedNotify.plan.targets.find((target) => target.bindingId === "b-notify"),
    ).toMatchObject({ status: "switched", effectiveRevisionId: "rev-v2" });

    // Breaking permission expansion blocks even `auto_compatible` targets until explicitly reauthorized.
    const breakingDraft = createRolloutPlan({
      rolloutId: "rollout-policy-breaking",
      baseline,
      candidate: breakingCandidate,
      targets: [
        {
          bindingId: "b-auto-unauth",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
        },
        {
          bindingId: "b-auto-reauth",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
          confirmedUpgrade: true,
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-brk-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    expect(breakingDraft.requiresReauthorization).toBe(true);
    const breakingStarted = startCanaryRollout({
      plan: breakingDraft,
      expectedRevision: 1,
      candidate: breakingCandidate,
      requestKey: "req-brk-2",
      now: "2026-12-13T00:05:00.000Z",
    });
    const brkById = new Map(
      breakingStarted.plan.targets.map((target) => [target.bindingId, target]),
    );
    expect(brkById.get("b-auto-unauth")).toMatchObject({
      status: "blocked_permission_change",
      effectiveRevisionId: "rev-v1",
    });
    expect(brkById.get("b-auto-reauth")).toMatchObject({
      status: "switched",
      effectiveRevisionId: "rev-v3",
    });
  });

  it("automatically rolls back on metric degradation, writes cooldown, and blocks flapping back to degraded revision", () => {
    const baseline = makeRevision("rev-v1");
    const degraded = makeRevision("rev-v2");
    const fixed = makeRevision("rev-v3");

    const draft = createRolloutPlan({
      rolloutId: "rollout-auto-rb",
      baseline,
      candidate: degraded,
      targets: [
        {
          bindingId: "b-pilot",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
          confirmedUpgrade: true,
          hasLocalCustomization: true,
          localCustomizationKeys: ["tone.custom"],
          revokedPermissions: ["orders:delete"],
        },
        { bindingId: "b-pin", spaceId: "space-pilot", currentRevisionId: "rev-v1", policy: "pin" },
      ],
      canarySpaceIds: ["space-pilot"],
      thresholds: { rollbackCooldownMs: 6 * 60 * 60_000 },
      requestKey: "req-rb-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    const canary = startCanaryRollout({
      plan: draft,
      expectedRevision: 1,
      candidate: degraded,
      requestKey: "req-rb-2",
      now: "2026-12-13T00:05:00.000Z",
    });

    const rolledBack = advanceRolloutStage({
      plan: canary.plan,
      expectedRevision: 2,
      candidate: degraded,
      approvedHistory: [baseline, degraded],
      metrics: makeMetrics({
        baseline: {
          sampleCount: 40,
          successCount: 38,
          reworkCount: 2,
          timeoutCount: 0,
          humanInterventionCount: 1,
        },
        candidate: {
          sampleCount: 40,
          successCount: 30,
          reworkCount: 8,
          timeoutCount: 4,
          humanInterventionCount: 3,
        },
      }),
      requestKey: "req-rb-3",
      now: "2026-12-13T01:05:00.000Z",
    });

    expect(rolledBack.plan.stage).toBe("rolled_back");
    expect(rolledBack.plan.rollbackReason?.reasons).toEqual([
      "success_rate_degraded",
      "rework_rate_degraded",
      "intervention_rate_degraded",
    ]);
    expect(rolledBack.plan.rollbackReason?.targetRevisionId).toBe("rev-v1");

    const pilotAfter = rolledBack.plan.targets.find((target) => target.bindingId === "b-pilot")!;
    expect(pilotAfter.effectiveRevisionId).toBe("rev-v1");
    expect(pilotAfter.status).toBe("rolled_back");
    expect(pilotAfter.preservedLocalCustomizationKeys).toEqual(["tone.custom"]);
    expect(pilotAfter.revokedPermissionsKeptRevoked).toEqual(["orders:delete"]);

    // Cooldown prevents re-rolling out the same degraded revision inside the cooldown window.
    const cooldown = isRevisionInRollbackCooldown(
      rolledBack.plan.rollbackCooldowns,
      "rev-v2",
      "2026-12-13T03:00:00.000Z",
    );
    expect(cooldown.active).toBe(true);
    expect(() =>
      createRolloutPlan({
        rolloutId: "rollout-retry-too-soon",
        baseline,
        candidate: degraded,
        targets: [
          {
            bindingId: "b-pilot",
            spaceId: "space-pilot",
            currentRevisionId: "rev-v1",
            policy: "auto_compatible",
          },
        ],
        existingCooldowns: rolledBack.plan.rollbackCooldowns,
        requestKey: "req-rb-retry-1",
        now: "2026-12-13T03:00:00.000Z",
      }),
    ).toThrow(/cooldown/i);

    // A new fixed revision is NOT blocked by rev-v2's cooldown.
    const fixedPlan = createRolloutPlan({
      rolloutId: "rollout-fixed-v3",
      baseline,
      candidate: fixed,
      targets: [
        {
          bindingId: "b-pilot",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
        },
      ],
      existingCooldowns: rolledBack.plan.rollbackCooldowns,
      requestKey: "req-rb-v3",
      now: "2026-12-13T03:00:00.000Z",
    });
    expect(fixedPlan.stage).toBe("draft");

    // After cooldown expires, rev-v2 is no longer blocked.
    expect(
      isRevisionInRollbackCooldown(
        rolledBack.plan.rollbackCooldowns,
        "rev-v2",
        "2026-12-13T08:00:00.000Z",
      ).active,
    ).toBe(false);
  });

  it("triggers immediate rollback on safety signals or consecutive failures and halts if fallback would restore revoked permissions", () => {
    const baselineWithRevokedPerm = makeRevision("rev-v1", {
      requiredPermissions: ["inventory:read", "warehouse:export"],
    });
    const candidate = makeRevision("rev-v2", {
      requiredPermissions: ["inventory:read"],
    });

    const draft = createRolloutPlan({
      rolloutId: "rollout-safety-halt",
      baseline: baselineWithRevokedPerm,
      candidate,
      targets: [
        {
          bindingId: "b-revoked",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
          revokedPermissions: ["warehouse:export"],
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-safe-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    const canary = startCanaryRollout({
      plan: draft,
      expectedRevision: 1,
      candidate,
      requestKey: "req-safe-2",
      now: "2026-12-13T00:05:00.000Z",
    });
    expect(canary.plan.targets[0]?.status).toBe("switched");

    // Even with only 2 samples (< 20), a safety signal + consecutive failure burst triggers immediate rollback/halt.
    const halted = advanceRolloutStage({
      plan: canary.plan,
      expectedRevision: 2,
      candidate,
      approvedHistory: [baselineWithRevokedPerm, candidate],
      metrics: makeMetrics({
        baseline: {
          sampleCount: 2,
          successCount: 2,
          reworkCount: 0,
          timeoutCount: 0,
          humanInterventionCount: 0,
        },
        candidate: {
          sampleCount: 2,
          successCount: 0,
          reworkCount: 0,
          timeoutCount: 0,
          humanInterventionCount: 0,
          consecutiveFailures: DEFAULT_ROLLOUT_THRESHOLDS.maxConsecutiveFailures,
          safetySignals: ["unauthorized_action"],
        },
      }),
      requestKey: "req-safe-3",
      now: "2026-12-13T00:06:00.000Z",
    });

    expect(halted.plan.stage).toBe("halted");
    expect(halted.plan.rollbackReason?.reasons).toEqual(["safety_signal", "consecutive_failures"]);
    expect(halted.plan.targets[0]).toMatchObject({
      status: "halted_no_safe_revision",
      revokedPermissionsKeptRevoked: ["warehouse:export"],
    });
  });

  it("supports idempotent manual rollback, rejects withdrawn targets, and blocks stale expectedRevision", () => {
    const v1 = makeRevision("rev-v1");
    const v2 = makeRevision("rev-v2");
    const withdrawn = makeRevision("rev-v0", { withdrawnAt: "2026-12-09T00:00:00.000Z" });

    const draft = createRolloutPlan({
      rolloutId: "rollout-manual",
      baseline: v1,
      candidate: v2,
      targets: [
        {
          bindingId: "b-1",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible",
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-m-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    const canary = startCanaryRollout({
      plan: draft,
      expectedRevision: 1,
      candidate: v2,
      requestKey: "req-m-2",
      now: "2026-12-13T00:05:00.000Z",
    });

    // Stale expectedRevision is rejected.
    expect(() =>
      rollbackRollout({
        plan: canary.plan,
        expectedRevision: 1,
        approvedHistory: [v1, v2],
        reason: "Operator detected issue",
        requestKey: "req-m-stale",
        now: "2026-12-13T00:10:00.000Z",
      }),
    ).toThrow(/Stale rollout revision/);

    // Withdrawn revision cannot be used as rollback target.
    expect(() =>
      rollbackRollout({
        plan: canary.plan,
        expectedRevision: 2,
        approvedHistory: [withdrawn, v1, v2],
        targetRevisionId: "rev-v0",
        reason: "Try withdrawn target",
        requestKey: "req-m-withdrawn",
        now: "2026-12-13T00:10:00.000Z",
      }),
    ).toThrow(/active, approved, and published/i);

    const manual = rollbackRollout({
      plan: canary.plan,
      expectedRevision: 2,
      approvedHistory: [v1, v2],
      targetRevisionId: "rev-v1",
      reason: "Manual operator stop",
      actorUserId: "ops-user-1",
      requestKey: "req-m-rb-1",
      now: "2026-12-13T00:15:00.000Z",
    });
    expect(manual.idempotent).toBe(false);
    expect(manual.plan.stage).toBe("rolled_back");
    expect(manual.plan.revision).toBe(3);
    expect(manual.plan.targets[0]).toMatchObject({
      status: "rolled_back",
      effectiveRevisionId: "rev-v1",
    });

    // Replaying the same requestKey is idempotent even after restart without incrementing revision.
    const replay = rollbackRollout({
      plan: manual.plan,
      expectedRevision: 2,
      approvedHistory: [v1, v2],
      targetRevisionId: "rev-v1",
      reason: "Manual operator stop",
      actorUserId: "ops-user-1",
      requestKey: "req-m-rb-1",
      now: "2026-12-13T00:16:00.000Z",
    });
    expect(replay.idempotent).toBe(true);
    expect(replay.plan.revision).toBe(3);
    expect(replay.plan.history).toHaveLength(manual.plan.history.length);
  });

  it("accepts real 32-char mixed-case Better Auth user IDs in rollout approved entries while preserving self-review and withdrawn guards", () => {
    const authorUserId = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY";
    const reviewerUserId = "25mV0UIX5NlRnDRkfUoArQZGzXG3kXxo";
    const v1 = makeRevision("rev-real-uid-v1", { authorUserId, reviewerUserId });
    const v2 = makeRevision("rev-real-uid-v2", { authorUserId, reviewerUserId });
    const selfReviewedV2 = makeRevision("rev-real-uid-self", {
      authorUserId,
      reviewerUserId: authorUserId,
    });

    const plan = createRolloutPlan({
      rolloutId: "rollout-real-uid-1",
      baseline: v1,
      candidate: v2,
      targets: [
        {
          bindingId: "bind-real-uid-1",
          spaceId: "space-pilot",
          currentRevisionId: "rev-real-uid-v1",
          policy: "auto_compatible",
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-real-uid-create",
      now: "2026-12-13T00:00:00.000Z",
    });
    expect(plan.stage).toBe("draft");
    expect(plan.baselineRevisionId).toBe("rev-real-uid-v1");
    expect(plan.candidateRevisionId).toBe("rev-real-uid-v2");

    expect(() =>
      createRolloutPlan({
        rolloutId: "rollout-real-uid-self",
        baseline: v1,
        candidate: selfReviewedV2,
        targets: [
          {
            bindingId: "bind-real-uid-2",
            spaceId: "space-pilot",
            currentRevisionId: "rev-real-uid-v1",
            policy: "auto_compatible",
          },
        ],
        requestKey: "req-real-uid-self",
        now: "2026-12-13T00:00:00.000Z",
      }),
    ).toThrow(/self_review_forbidden/);
  });
});
