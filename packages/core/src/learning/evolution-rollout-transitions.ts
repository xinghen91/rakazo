import { ClientError } from "../primitives/client-error.js";
import { canActivateRevision } from "./evolution.js";
import type {
  AdvanceRolloutStageInput,
  ApprovedRevisionEntry,
  CreateRolloutPlanInput,
  EvolutionRolloutPlan,
  ManualRollbackInput,
  ReevaluateRolloutTargetInput,
  RolloutCooldownEntry,
  RolloutEvaluationResult,
  RolloutStage,
  RolloutTargetDecision,
  RolloutTransitionResult,
  RolloutTriggerReason,
  StartCanaryRolloutInput,
} from "./evolution-rollout-evaluation.js";
import {
  assertCandidateMatchesPlan,
  assertExpectedRevision,
  assertRequestKey,
  assertValidApprovedEntry,
  checkIdempotentReplay,
  detectBreakingPermissionChanges,
  evaluateRolloutWindow,
  evaluateSingleTargetForCandidate,
  isApprovedUsableRevision,
  isRevisionInRollbackCooldown,
  normalizePermissions,
  parseIsoTimestamp,
  selectCanaryBindingIds,
  selectGradualBindingIds,
  VALID_POLICIES,
  validateTargets,
  validateThresholds,
} from "./evolution-rollout-evaluation.js";
import { isId, isIds, safeText, sortedUnique } from "./validation.js";

export function createRolloutPlan(input: CreateRolloutPlanInput): EvolutionRolloutPlan {
  if (!isId(input.rolloutId)) {
    throw new ClientError("BAD_REQUEST", "Invalid rolloutId.", "INVALID_ROLLOUT_ID");
  }
  assertRequestKey(input.requestKey);
  parseIsoTimestamp(input.now, "now");
  assertValidApprovedEntry(input.baseline, "baseline");
  assertValidApprovedEntry(input.candidate, "candidate");

  if (
    input.baseline.revision.candidate.kind !== input.candidate.revision.candidate.kind ||
    input.baseline.revision.candidate.topicKey !== input.candidate.revision.candidate.topicKey
  ) {
    throw new ClientError(
      "CONFLICT",
      "Baseline and candidate revisions belong to different assets.",
      "MISMATCHED_ASSET_REVISION",
    );
  }
  if (input.baseline.revisionId === input.candidate.revisionId) {
    throw new ClientError(
      "BAD_REQUEST",
      "Candidate revision must differ from baseline revision.",
      "IDENTICAL_ROLLOUT_REVISION",
    );
  }

  const activation = canActivateRevision({
    revision: input.candidate.revision,
    review: input.candidate.review,
    audienceId: input.candidate.review.allowedAudienceIds?.[0],
  });
  if (!activation.allowed) {
    throw new ClientError(
      "CONFLICT",
      `Candidate revision cannot be rolled out (${activation.reasons.join(", ")}).`,
      "CANDIDATE_NOT_ACTIVATABLE",
    );
  }

  const existingCooldowns = [...(input.existingCooldowns ?? [])];
  const cooldownCheck = isRevisionInRollbackCooldown(
    existingCooldowns,
    input.candidate.revisionId,
    input.now,
  );
  if (cooldownCheck.active && !input.overrideCooldown) {
    throw new ClientError(
      "CONFLICT",
      `Candidate revision ${input.candidate.revisionId} is in rollback cooldown until ${cooldownCheck.entry!.cooldownUntil}.`,
      "ROLLOUT_COOLDOWN_ACTIVE",
    );
  }

  const canarySpaceIds = input.canarySpaceIds ? sortedUnique(input.canarySpaceIds) : [];
  if (canarySpaceIds.length > 0 && !isIds(canarySpaceIds)) {
    throw new ClientError("BAD_REQUEST", "Invalid canarySpaceIds.", "INVALID_CANARY_SPACES");
  }

  const canaryRatio = input.canaryRatio ?? 0.2;
  const gradualRatio = input.gradualRatio ?? 0.5;
  if (
    !Number.isFinite(canaryRatio) ||
    canaryRatio <= 0 ||
    canaryRatio > 1 ||
    !Number.isFinite(gradualRatio) ||
    gradualRatio < canaryRatio ||
    gradualRatio > 1
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid canary or gradual ratios.",
      "INVALID_ROLLOUT_RATIOS",
    );
  }

  const thresholds = validateThresholds(input.thresholds);
  const permissionDiff = detectBreakingPermissionChanges(input.baseline, input.candidate);
  const targets = validateTargets(input.targets);
  const assetKey = `${input.candidate.revision.candidate.kind}:${input.candidate.revision.candidate.topicKey}`;

  return {
    rolloutId: input.rolloutId,
    assetKey,
    revision: 1,
    stage: "draft",
    baselineRevisionId: input.baseline.revisionId,
    candidateRevisionId: input.candidate.revisionId,
    canarySpaceIds,
    canaryRatio,
    gradualRatio,
    thresholds,
    requiresReauthorization: permissionDiff.breaking,
    addedPermissions: permissionDiff.addedPermissions,
    targets,
    lastEvaluation: null,
    rollbackCooldowns: existingCooldowns,
    rollbackReason: null,
    processedRequestKeys: [input.requestKey],
    history: [
      {
        revision: 1,
        requestKey: input.requestKey,
        action: "create",
        fromStage: "draft",
        toStage: "draft",
        at: input.now,
        actorUserId: input.actorUserId ?? null,
        reasons: [],
        summary: `Created rollout plan for ${input.candidate.revisionId} from ${input.baseline.revisionId}.`,
      },
    ],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function startCanaryRollout(input: StartCanaryRolloutInput): RolloutTransitionResult {
  const replay = checkIdempotentReplay(input.plan, input.requestKey);
  if (replay) return replay;

  assertExpectedRevision(input.plan, input.expectedRevision);
  parseIsoTimestamp(input.now, "now");
  assertCandidateMatchesPlan(input.plan, input.candidate);

  if (input.plan.stage !== "draft") {
    throw new ClientError(
      "CONFLICT",
      `Cannot start canary from stage ${input.plan.stage}.`,
      "INVALID_ROLLOUT_STAGE_TRANSITION",
    );
  }

  const cooldownCheck = isRevisionInRollbackCooldown(
    input.plan.rollbackCooldowns,
    input.plan.candidateRevisionId,
    input.now,
  );
  if (cooldownCheck.active && !input.overrideCooldown) {
    throw new ClientError(
      "CONFLICT",
      `Candidate revision ${input.plan.candidateRevisionId} is in rollback cooldown until ${cooldownCheck.entry!.cooldownUntil}.`,
      "ROLLOUT_COOLDOWN_ACTIVE",
    );
  }

  const canaryIds = selectCanaryBindingIds(
    input.plan.targets,
    input.plan.canarySpaceIds,
    input.plan.canaryRatio,
  );

  const nextTargets = input.plan.targets.map((target) =>
    evaluateSingleTargetForCandidate(
      target,
      input.candidate,
      input.plan.requiresReauthorization,
      canaryIds.has(target.bindingId),
      "pending_gradual",
    ),
  );

  const nextRevision = input.plan.revision + 1;
  const switchedCount = nextTargets.filter((target) => target.status === "switched").length;
  const nextPlan: EvolutionRolloutPlan = {
    ...input.plan,
    revision: nextRevision,
    stage: "canary",
    targets: nextTargets,
    processedRequestKeys: [...input.plan.processedRequestKeys, input.requestKey],
    history: [
      ...input.plan.history,
      {
        revision: nextRevision,
        requestKey: input.requestKey,
        action: "start_canary",
        fromStage: "draft",
        toStage: "canary",
        at: input.now,
        actorUserId: input.actorUserId ?? null,
        reasons: [],
        summary: `Started canary rollout (${switchedCount}/${nextTargets.length} targets switched).`,
      },
    ],
    updatedAt: input.now,
  };

  return { plan: nextPlan, idempotent: false };
}

function executeRollback(input: {
  plan: EvolutionRolloutPlan;
  approvedHistory: readonly ApprovedRevisionEntry[];
  explicitTargetRevisionId?: string;
  reasons: RolloutTriggerReason[];
  summary: string;
  action: "auto_rollback" | "manual_rollback";
  actorUserId: string | null;
  requestKey: string;
  now: string;
  lastEvaluation: RolloutEvaluationResult | null;
}): EvolutionRolloutPlan {
  const nowMs = parseIsoTimestamp(input.now, "now");
  const approvedMap = new Map<string, ApprovedRevisionEntry>();
  for (const entry of input.approvedHistory) {
    assertValidApprovedEntry(entry, "approvedHistory");
    approvedMap.set(entry.revisionId, entry);
  }

  const isSafeTargetRevision = (
    entry: ApprovedRevisionEntry | undefined,
    revokedPermissions: readonly string[],
  ): entry is ApprovedRevisionEntry => {
    if (!entry) return false;
    if (entry.revisionId === input.plan.candidateRevisionId) return false;
    if (!isApprovedUsableRevision(entry)) return false;
    const revokedSet = new Set(revokedPermissions);
    const required = normalizePermissions(entry.requiredPermissions);
    if (required.some((perm) => revokedSet.has(perm))) return false;
    return true;
  };

  if (input.explicitTargetRevisionId !== undefined) {
    if (!isId(input.explicitTargetRevisionId)) {
      throw new ClientError("BAD_REQUEST", "Invalid targetRevisionId.", "INVALID_ROLLBACK_TARGET");
    }
    const explicit = approvedMap.get(input.explicitTargetRevisionId);
    if (!explicit || !isApprovedUsableRevision(explicit)) {
      throw new ClientError(
        "CONFLICT",
        "Rollback target must be an active, approved, and published revision.",
        "INVALID_ROLLBACK_TARGET",
      );
    }
  }

  let haltedCount = 0;
  let resolvedRollbackTarget: string | null = input.explicitTargetRevisionId ?? null;

  const nextTargets: RolloutTargetDecision[] = input.plan.targets.map((target) => {
    const preserved = [...target.preservedLocalCustomizationKeys];
    const revoked = [...target.revokedPermissionsKeptRevoked];
    const wasOnCandidate = target.effectiveRevisionId === input.plan.candidateRevisionId;

    if (!wasOnCandidate) {
      return {
        ...target,
        status: target.policy === "pin" ? "kept_pinned" : "unchanged",
        preservedLocalCustomizationKeys: preserved,
        revokedPermissionsKeptRevoked: revoked,
      };
    }

    const preferredIds = [
      ...(input.explicitTargetRevisionId ? [input.explicitTargetRevisionId] : []),
      ...(target.previousStableRevisionId ? [target.previousStableRevisionId] : []),
      input.plan.baselineRevisionId,
    ];
    const chosen = preferredIds
      .map((id) => approvedMap.get(id))
      .find((entry) => isSafeTargetRevision(entry, revoked));

    if (!chosen) {
      haltedCount += 1;
      return {
        ...target,
        effectiveRevisionId: target.previousStableRevisionId ?? target.previousRevisionId,
        status: "halted_no_safe_revision",
        preservedLocalCustomizationKeys: preserved,
        revokedPermissionsKeptRevoked: revoked,
        reason:
          "No approved, non-withdrawn revision satisfies this target's revoked permissions; halted for manual intervention.",
      };
    }

    if (!resolvedRollbackTarget) resolvedRollbackTarget = chosen.revisionId;
    return {
      ...target,
      effectiveRevisionId: chosen.revisionId,
      status: "rolled_back",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: `Rolled back to approved revision ${chosen.revisionId}.`,
    };
  });

  const cooldownUntil = new Date(nowMs + input.plan.thresholds.rollbackCooldownMs).toISOString();
  const cooldownEntry: RolloutCooldownEntry = {
    revisionId: input.plan.candidateRevisionId,
    rolledBackAt: input.now,
    cooldownUntil,
    reasons: [...input.reasons],
    reasonSummary: input.summary,
  };
  const nextStage: RolloutStage = haltedCount > 0 ? "halted" : "rolled_back";
  const nextRevision = input.plan.revision + 1;

  return {
    ...input.plan,
    revision: nextRevision,
    stage: nextStage,
    targets: nextTargets,
    lastEvaluation: input.lastEvaluation,
    rollbackCooldowns: [
      ...input.plan.rollbackCooldowns.filter(
        (entry) => entry.revisionId !== input.plan.candidateRevisionId,
      ),
      cooldownEntry,
    ],
    rollbackReason: {
      reasons: [...input.reasons],
      summary: input.summary,
      at: input.now,
      targetRevisionId: resolvedRollbackTarget,
    },
    processedRequestKeys: [...input.plan.processedRequestKeys, input.requestKey],
    history: [
      ...input.plan.history,
      {
        revision: nextRevision,
        requestKey: input.requestKey,
        action: haltedCount > 0 ? "halt" : input.action,
        fromStage: input.plan.stage,
        toStage: nextStage,
        at: input.now,
        actorUserId: input.actorUserId,
        reasons: [...input.reasons],
        summary:
          haltedCount > 0
            ? `${input.summary} Halted because ${haltedCount} target(s) had no safe approved fallback.`
            : input.summary,
      },
    ],
    updatedAt: input.now,
  };
}

export function advanceRolloutStage(input: AdvanceRolloutStageInput): RolloutTransitionResult {
  const replay = checkIdempotentReplay(input.plan, input.requestKey);
  if (replay) return replay;

  assertExpectedRevision(input.plan, input.expectedRevision);
  parseIsoTimestamp(input.now, "now");
  assertCandidateMatchesPlan(input.plan, input.candidate);

  if (input.plan.stage !== "canary" && input.plan.stage !== "gradual") {
    throw new ClientError(
      "CONFLICT",
      `Cannot advance rollout from stage ${input.plan.stage}.`,
      "INVALID_ROLLOUT_STAGE_TRANSITION",
    );
  }

  const evaluation = evaluateRolloutWindow(input.metrics, input.plan.thresholds);

  if (evaluation.verdict === "observe") {
    const nextRevision = input.plan.revision + 1;
    return {
      idempotent: false,
      plan: {
        ...input.plan,
        revision: nextRevision,
        lastEvaluation: evaluation,
        processedRequestKeys: [...input.plan.processedRequestKeys, input.requestKey],
        history: [
          ...input.plan.history,
          {
            revision: nextRevision,
            requestKey: input.requestKey,
            action: "observe",
            fromStage: input.plan.stage,
            toStage: input.plan.stage,
            at: input.now,
            actorUserId: input.actorUserId ?? null,
            reasons: [],
            summary: evaluation.summary,
          },
        ],
        updatedAt: input.now,
      },
    };
  }

  if (evaluation.verdict === "rollback") {
    return {
      idempotent: false,
      plan: executeRollback({
        plan: input.plan,
        approvedHistory: input.approvedHistory,
        reasons: evaluation.triggerReasons,
        summary: evaluation.summary,
        action: "auto_rollback",
        actorUserId: input.actorUserId ?? null,
        requestKey: input.requestKey,
        now: input.now,
        lastEvaluation: evaluation,
      }),
    };
  }

  const nextStage: RolloutStage =
    input.plan.stage === "canary" && input.plan.gradualRatio < 1 ? "gradual" : "active";
  const alreadySwitched = new Set(
    input.plan.targets
      .filter((target) => target.effectiveRevisionId === input.plan.candidateRevisionId)
      .map((target) => target.bindingId),
  );
  const waveIds =
    nextStage === "gradual"
      ? selectGradualBindingIds(input.plan.targets, alreadySwitched, input.plan.gradualRatio)
      : new Set(input.plan.targets.map((target) => target.bindingId));

  const nextTargets = input.plan.targets.map((target) =>
    evaluateSingleTargetForCandidate(
      target,
      input.candidate,
      input.plan.requiresReauthorization,
      waveIds.has(target.bindingId),
      "pending_gradual",
    ),
  );

  const nextRevision = input.plan.revision + 1;
  const switchedCount = nextTargets.filter((target) => target.status === "switched").length;

  return {
    idempotent: false,
    plan: {
      ...input.plan,
      revision: nextRevision,
      stage: nextStage,
      targets: nextTargets,
      lastEvaluation: evaluation,
      processedRequestKeys: [...input.plan.processedRequestKeys, input.requestKey],
      history: [
        ...input.plan.history,
        {
          revision: nextRevision,
          requestKey: input.requestKey,
          action: "advance",
          fromStage: input.plan.stage,
          toStage: nextStage,
          at: input.now,
          actorUserId: input.actorUserId ?? null,
          reasons: [],
          summary: `Advanced rollout from ${input.plan.stage} to ${nextStage} (${switchedCount}/${nextTargets.length} targets switched).`,
        },
      ],
      updatedAt: input.now,
    },
  };
}

export function rollbackRollout(input: ManualRollbackInput): RolloutTransitionResult {
  const replay = checkIdempotentReplay(input.plan, input.requestKey);
  if (replay) return replay;

  assertExpectedRevision(input.plan, input.expectedRevision);
  parseIsoTimestamp(input.now, "now");
  if (!safeText(input.reason, 500)) {
    throw new ClientError(
      "BAD_REQUEST",
      "Manual rollback requires a valid reason.",
      "INVALID_ROLLBACK_REASON",
    );
  }
  if (
    input.plan.stage !== "canary" &&
    input.plan.stage !== "gradual" &&
    input.plan.stage !== "active"
  ) {
    throw new ClientError(
      "CONFLICT",
      `Cannot roll back rollout from stage ${input.plan.stage}.`,
      "INVALID_ROLLOUT_STAGE_TRANSITION",
    );
  }

  return {
    idempotent: false,
    plan: executeRollback({
      plan: input.plan,
      approvedHistory: input.approvedHistory,
      explicitTargetRevisionId: input.targetRevisionId,
      reasons: ["manual_rollback"],
      summary: `Manual rollback: ${input.reason.trim()}`,
      action: "manual_rollback",
      actorUserId: input.actorUserId ?? null,
      requestKey: input.requestKey,
      now: input.now,
      lastEvaluation: input.plan.lastEvaluation,
    }),
  };
}

export function reevaluateRolloutTarget(
  input: ReevaluateRolloutTargetInput,
): RolloutTransitionResult {
  const replay = checkIdempotentReplay(input.plan, input.requestKey);
  if (replay) return replay;

  assertExpectedRevision(input.plan, input.expectedRevision);
  parseIsoTimestamp(input.now, "now");
  assertCandidateMatchesPlan(input.plan, input.candidate);

  if (
    input.plan.stage !== "canary" &&
    input.plan.stage !== "gradual" &&
    input.plan.stage !== "active"
  ) {
    throw new ClientError(
      "CONFLICT",
      `Cannot reevaluate target during stage ${input.plan.stage}.`,
      "INVALID_ROLLOUT_STAGE_TRANSITION",
    );
  }

  const index = input.plan.targets.findIndex((target) => target.bindingId === input.bindingId);
  if (index < 0) {
    throw new ClientError(
      "NOT_FOUND",
      "Rollout target binding not found.",
      "ROLLOUT_TARGET_NOT_FOUND",
    );
  }

  const current = input.plan.targets[index]!;
  const nextPolicy = input.updatedBinding.policy ?? current.policy;
  if (!VALID_POLICIES.has(nextPolicy)) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid rollout target policy.",
      "INVALID_ROLLOUT_TARGET",
    );
  }
  const nextLocalKeys =
    input.updatedBinding.localCustomizationKeys !== undefined
      ? sortedUnique(input.updatedBinding.localCustomizationKeys)
      : current.preservedLocalCustomizationKeys;
  const nextRevoked =
    input.updatedBinding.revokedPermissions !== undefined
      ? normalizePermissions(input.updatedBinding.revokedPermissions)
      : current.revokedPermissionsKeptRevoked;

  const updatedTarget: RolloutTargetDecision = {
    ...current,
    policy: nextPolicy,
    confirmedUpgrade: input.updatedBinding.confirmedUpgrade ?? current.confirmedUpgrade,
    hasLocalCustomization:
      input.updatedBinding.hasLocalCustomization ??
      (current.hasLocalCustomization || nextLocalKeys.length > 0),
    preservedLocalCustomizationKeys: nextLocalKeys,
    revokedPermissionsKeptRevoked: nextRevoked,
    audienceId:
      input.updatedBinding.audienceId !== undefined
        ? input.updatedBinding.audienceId
        : current.audienceId,
  };

  const inCurrentWave =
    input.plan.stage === "active" ||
    current.status === "switched" ||
    current.inCanaryCohort ||
    input.plan.canarySpaceIds.includes(current.spaceId);

  const evaluated = evaluateSingleTargetForCandidate(
    updatedTarget,
    input.candidate,
    input.plan.requiresReauthorization,
    inCurrentWave,
    "pending_gradual",
  );

  const nextTargets = [...input.plan.targets];
  nextTargets[index] = evaluated;
  const nextRevision = input.plan.revision + 1;

  return {
    idempotent: false,
    plan: {
      ...input.plan,
      revision: nextRevision,
      targets: nextTargets,
      processedRequestKeys: [...input.plan.processedRequestKeys, input.requestKey],
      history: [
        ...input.plan.history,
        {
          revision: nextRevision,
          requestKey: input.requestKey,
          action: "reevaluate",
          fromStage: input.plan.stage,
          toStage: input.plan.stage,
          at: input.now,
          actorUserId: input.actorUserId ?? null,
          reasons: [],
          summary: `Reevaluated target ${input.bindingId} -> ${evaluated.status}.`,
        },
      ],
      updatedAt: input.now,
    },
  };
}
