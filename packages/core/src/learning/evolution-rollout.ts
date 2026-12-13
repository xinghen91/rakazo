import { ClientError } from "../primitives/client-error.js";
import type { RevisionReviewRecord } from "./evolution.js";
import { canActivateRevision } from "./evolution.js";
import type { LearningRevision } from "./types.js";
import { isId, isIds, safeText, sortedUnique } from "./validation.js";

export type RolloutStage = "draft" | "canary" | "gradual" | "active" | "rolled_back" | "halted";

export type RolloutBindingPolicy = "pin" | "notify" | "auto_compatible";

export type RolloutSafetySignal =
  | "unauthorized_read"
  | "unauthorized_action"
  | "permission_escalation"
  | "revoked_permission_used"
  | "missing_review"
  | "hard_constraint_failure";

export type RolloutTriggerReason =
  | "safety_signal"
  | "consecutive_failures"
  | "success_rate_degraded"
  | "rework_rate_degraded"
  | "intervention_rate_degraded"
  | "manual_rollback";

export type RolloutTargetStatus =
  | "switched"
  | "pending_canary"
  | "pending_gradual"
  | "kept_pinned"
  | "awaiting_confirmation"
  | "blocked_permission_change"
  | "blocked_local_customization"
  | "blocked_audience"
  | "rolled_back"
  | "halted_no_safe_revision"
  | "unchanged";

export type ApprovedRevisionEntry = {
  revisionId: string;
  revision: LearningRevision;
  review: RevisionReviewRecord;
  requiredPermissions?: readonly string[];
};

export type RolloutTargetBinding = {
  bindingId: string;
  spaceId: string;
  audienceId?: string | null;
  currentRevisionId: string;
  previousStableRevisionId?: string | null;
  policy: RolloutBindingPolicy;
  confirmedUpgrade?: boolean;
  hasLocalCustomization?: boolean;
  localCustomizationKeys?: readonly string[];
  revokedPermissions?: readonly string[];
  inCanaryCohort?: boolean;
};

export type RolloutTargetDecision = {
  bindingId: string;
  spaceId: string;
  audienceId: string | null;
  policy: RolloutBindingPolicy;
  previousRevisionId: string;
  previousStableRevisionId: string | null;
  effectiveRevisionId: string;
  status: RolloutTargetStatus;
  confirmedUpgrade: boolean;
  hasLocalCustomization: boolean;
  preservedLocalCustomizationKeys: string[];
  revokedPermissionsKeptRevoked: string[];
  inCanaryCohort: boolean;
  reason?: string;
};

export type RolloutCohortMetrics = {
  sampleCount: number;
  successCount: number;
  reworkCount: number;
  timeoutCount: number;
  humanInterventionCount: number;
  consecutiveFailures: number;
  safetySignals?: readonly RolloutSafetySignal[];
};

export type RolloutWindowMetrics = {
  windowStartAt: string;
  windowEndAt: string;
  baseline: RolloutCohortMetrics;
  candidate: RolloutCohortMetrics;
};

export type RolloutThresholds = {
  minBaselineSamples: number;
  minCandidateSamples: number;
  minWindowMs: number;
  maxSuccessRateDrop: number;
  maxReworkRateIncrease: number;
  maxInterventionRateIncrease: number;
  maxConsecutiveFailures: number;
  rollbackCooldownMs: number;
};

export const DEFAULT_ROLLOUT_THRESHOLDS: RolloutThresholds = {
  minBaselineSamples: 20,
  minCandidateSamples: 20,
  minWindowMs: 30 * 60_000,
  maxSuccessRateDrop: 0.05,
  maxReworkRateIncrease: 0.05,
  maxInterventionRateIncrease: 0.05,
  maxConsecutiveFailures: 3,
  rollbackCooldownMs: 24 * 60 * 60_000,
};

export type RolloutRates = {
  sampleCount: number;
  successRate: number;
  reworkRate: number;
  timeoutRate: number;
  humanInterventionRate: number;
  interventionOrTimeoutRate: number;
};

export type RolloutEvaluationVerdict = "advance" | "observe" | "rollback";

export type RolloutEvaluationResult = {
  verdict: RolloutEvaluationVerdict;
  sampleSufficient: boolean;
  windowSatisfied: boolean;
  baselineRates: RolloutRates;
  candidateRates: RolloutRates;
  deltas: {
    successRateDelta: number;
    reworkRateDelta: number;
    interventionRateDelta: number;
  };
  triggerReasons: RolloutTriggerReason[];
  safetySignals: RolloutSafetySignal[];
  summary: string;
};

export type RolloutCooldownEntry = {
  revisionId: string;
  rolledBackAt: string;
  cooldownUntil: string;
  reasons: RolloutTriggerReason[];
  reasonSummary: string;
};

export type RolloutHistoryAction =
  | "create"
  | "start_canary"
  | "advance"
  | "observe"
  | "auto_rollback"
  | "manual_rollback"
  | "reevaluate"
  | "halt";

export type RolloutHistoryEntry = {
  revision: number;
  requestKey: string;
  action: RolloutHistoryAction;
  fromStage: RolloutStage;
  toStage: RolloutStage;
  at: string;
  actorUserId: string | null;
  reasons: RolloutTriggerReason[];
  summary: string;
};

export type PermissionChangeAssessment = {
  breaking: boolean;
  addedPermissions: string[];
  addedDependencies: string[];
  contractChanged: boolean;
};

export type EvolutionRolloutPlan = {
  rolloutId: string;
  assetKey: string;
  revision: number;
  stage: RolloutStage;
  baselineRevisionId: string;
  candidateRevisionId: string;
  canarySpaceIds: string[];
  canaryRatio: number;
  gradualRatio: number;
  thresholds: RolloutThresholds;
  requiresReauthorization: boolean;
  addedPermissions: string[];
  targets: RolloutTargetDecision[];
  lastEvaluation: RolloutEvaluationResult | null;
  rollbackCooldowns: RolloutCooldownEntry[];
  rollbackReason: {
    reasons: RolloutTriggerReason[];
    summary: string;
    at: string;
    targetRevisionId: string | null;
  } | null;
  processedRequestKeys: string[];
  history: RolloutHistoryEntry[];
  createdAt: string;
  updatedAt: string;
};

export type CreateRolloutPlanInput = {
  rolloutId: string;
  baseline: ApprovedRevisionEntry;
  candidate: ApprovedRevisionEntry;
  targets: readonly RolloutTargetBinding[];
  canarySpaceIds?: readonly string[];
  canaryRatio?: number;
  gradualRatio?: number;
  thresholds?: Partial<RolloutThresholds>;
  existingCooldowns?: readonly RolloutCooldownEntry[];
  overrideCooldown?: boolean;
  actorUserId?: string | null;
  requestKey: string;
  now: string;
};

export type RolloutTransitionResult = {
  plan: EvolutionRolloutPlan;
  idempotent: boolean;
};

export type StartCanaryRolloutInput = {
  plan: EvolutionRolloutPlan;
  expectedRevision: number;
  candidate: ApprovedRevisionEntry;
  actorUserId?: string | null;
  requestKey: string;
  now: string;
  overrideCooldown?: boolean;
};

export type AdvanceRolloutStageInput = {
  plan: EvolutionRolloutPlan;
  expectedRevision: number;
  candidate: ApprovedRevisionEntry;
  approvedHistory: readonly ApprovedRevisionEntry[];
  metrics: RolloutWindowMetrics;
  actorUserId?: string | null;
  requestKey: string;
  now: string;
};

export type ManualRollbackInput = {
  plan: EvolutionRolloutPlan;
  expectedRevision: number;
  approvedHistory: readonly ApprovedRevisionEntry[];
  targetRevisionId?: string;
  reason: string;
  actorUserId?: string | null;
  requestKey: string;
  now: string;
};

export type ReevaluateRolloutTargetInput = {
  plan: EvolutionRolloutPlan;
  expectedRevision: number;
  candidate: ApprovedRevisionEntry;
  bindingId: string;
  updatedBinding: Partial<
    Pick<
      RolloutTargetBinding,
      | "policy"
      | "confirmedUpgrade"
      | "hasLocalCustomization"
      | "localCustomizationKeys"
      | "revokedPermissions"
      | "audienceId"
    >
  >;
  actorUserId?: string | null;
  requestKey: string;
  now: string;
};

const VALID_POLICIES = new Set<RolloutBindingPolicy>(["pin", "notify", "auto_compatible"]);
const VALID_SAFETY_SIGNALS = new Set<RolloutSafetySignal>([
  "unauthorized_read",
  "unauthorized_action",
  "permission_escalation",
  "revoked_permission_used",
  "missing_review",
  "hard_constraint_failure",
]);

function parseIsoTimestamp(value: string, label: string): number {
  if (typeof value !== "string" || !value.trim()) {
    throw new ClientError("BAD_REQUEST", `Invalid timestamp for ${label}.`, "INVALID_TIMESTAMP");
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new ClientError("BAD_REQUEST", `Invalid timestamp for ${label}.`, "INVALID_TIMESTAMP");
  }
  return parsed;
}

function normalizePermissions(permissions?: readonly string[]): string[] {
  if (!permissions?.length) return [];
  if (!isIds(permissions)) {
    throw new ClientError("BAD_REQUEST", "Invalid permission identifiers.", "INVALID_PERMISSIONS");
  }
  return sortedUnique(permissions);
}

function validateThresholds(overrides?: Partial<RolloutThresholds>): RolloutThresholds {
  const merged: RolloutThresholds = {
    ...DEFAULT_ROLLOUT_THRESHOLDS,
    ...overrides,
  };
  const nonNegativeInts = [
    merged.minBaselineSamples,
    merged.minCandidateSamples,
    merged.minWindowMs,
    merged.rollbackCooldownMs,
  ];
  if (
    nonNegativeInts.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    !Number.isSafeInteger(merged.maxConsecutiveFailures) ||
    merged.maxConsecutiveFailures < 1 ||
    merged.minBaselineSamples < 1 ||
    merged.minCandidateSamples < 1
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid rollout sample or window thresholds.",
      "INVALID_ROLLOUT_THRESHOLDS",
    );
  }
  const ratios = [
    merged.maxSuccessRateDrop,
    merged.maxReworkRateIncrease,
    merged.maxInterventionRateIncrease,
  ];
  if (ratios.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid rollout degradation thresholds.",
      "INVALID_ROLLOUT_THRESHOLDS",
    );
  }
  return merged;
}

function assertValidApprovedEntry(entry: ApprovedRevisionEntry, role: string): void {
  if (!isId(entry.revisionId) || entry.revision.revisionId !== entry.revisionId) {
    throw new ClientError(
      "BAD_REQUEST",
      `Invalid ${role} revision entry.`,
      "INVALID_ROLLOUT_REVISION",
    );
  }
  if (entry.review.revisionId !== entry.revisionId) {
    throw new ClientError(
      "CONFLICT",
      `Review record does not match ${role} revision.`,
      "MISMATCHED_REVISION_REVIEW",
    );
  }
  normalizePermissions(entry.requiredPermissions);
}

function isApprovedUsableRevision(entry: ApprovedRevisionEntry): boolean {
  const check = canActivateRevision({
    revision: entry.revision,
    review: entry.review,
  });
  return check.allowed;
}

export function detectBreakingPermissionChanges(
  baseline: ApprovedRevisionEntry,
  candidate: ApprovedRevisionEntry,
): PermissionChangeAssessment {
  assertValidApprovedEntry(baseline, "baseline");
  assertValidApprovedEntry(candidate, "candidate");

  const baselinePerms = new Set(normalizePermissions(baseline.requiredPermissions));
  const candidatePerms = normalizePermissions(candidate.requiredPermissions);
  const addedPermissions = candidatePerms.filter((perm) => !baselinePerms.has(perm));

  const baselineDeps = new Set(baseline.revision.candidate.dependencyIds);
  const addedDependencies = sortedUnique(
    candidate.revision.candidate.dependencyIds.filter((dep) => !baselineDeps.has(dep)),
  );

  const contractChanged =
    JSON.stringify(baseline.revision.candidate.contract ?? null) !==
      JSON.stringify(candidate.revision.candidate.contract ?? null) ||
    (baseline.revision.candidate.kind === "mcp" &&
      candidate.revision.candidate.kind === "mcp" &&
      baseline.revision.candidate.body.contractId !== candidate.revision.candidate.body.contractId);

  return {
    breaking: addedPermissions.length > 0 || addedDependencies.length > 0 || contractChanged,
    addedPermissions,
    addedDependencies,
    contractChanged,
  };
}

export function isRevisionInRollbackCooldown(
  cooldowns: readonly RolloutCooldownEntry[],
  revisionId: string,
  now: string,
): { active: boolean; entry: RolloutCooldownEntry | null } {
  const nowMs = parseIsoTimestamp(now, "now");
  let activeEntry: RolloutCooldownEntry | null = null;
  let latestUntil = -Infinity;
  for (const entry of cooldowns) {
    if (entry.revisionId !== revisionId) continue;
    const untilMs = parseIsoTimestamp(entry.cooldownUntil, "cooldownUntil");
    if (untilMs > nowMs && untilMs > latestUntil) {
      latestUntil = untilMs;
      activeEntry = entry;
    }
  }
  return { active: activeEntry !== null, entry: activeEntry };
}

function validateCohortMetrics(cohort: RolloutCohortMetrics, label: string): RolloutRates {
  const counts = [
    cohort.sampleCount,
    cohort.successCount,
    cohort.reworkCount,
    cohort.timeoutCount,
    cohort.humanInterventionCount,
    cohort.consecutiveFailures,
  ];
  if (counts.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    throw new ClientError(
      "BAD_REQUEST",
      `Invalid ${label} metrics counts.`,
      "INVALID_ROLLOUT_METRICS",
    );
  }
  if (
    cohort.successCount > cohort.sampleCount ||
    cohort.reworkCount > cohort.sampleCount ||
    cohort.timeoutCount > cohort.sampleCount ||
    cohort.humanInterventionCount > cohort.sampleCount
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      `${label} metric counts cannot exceed sampleCount.`,
      "INVALID_ROLLOUT_METRICS",
    );
  }
  for (const signal of cohort.safetySignals ?? []) {
    if (!VALID_SAFETY_SIGNALS.has(signal)) {
      throw new ClientError(
        "BAD_REQUEST",
        `Unknown safety signal in ${label}.`,
        "INVALID_ROLLOUT_METRICS",
      );
    }
  }

  const denom = cohort.sampleCount;
  const successRate = denom > 0 ? cohort.successCount / denom : 0;
  const reworkRate = denom > 0 ? cohort.reworkCount / denom : 0;
  const timeoutRate = denom > 0 ? cohort.timeoutCount / denom : 0;
  const humanInterventionRate = denom > 0 ? cohort.humanInterventionCount / denom : 0;
  const interventionOrTimeoutRate =
    denom > 0 ? Math.min(1, (cohort.timeoutCount + cohort.humanInterventionCount) / denom) : 0;

  return {
    sampleCount: denom,
    successRate,
    reworkRate,
    timeoutRate,
    humanInterventionRate,
    interventionOrTimeoutRate,
  };
}

export function evaluateRolloutWindow(
  metrics: RolloutWindowMetrics,
  thresholdOverrides?: Partial<RolloutThresholds>,
): RolloutEvaluationResult {
  const thresholds = validateThresholds(thresholdOverrides);
  const startMs = parseIsoTimestamp(metrics.windowStartAt, "windowStartAt");
  const endMs = parseIsoTimestamp(metrics.windowEndAt, "windowEndAt");
  if (endMs < startMs) {
    throw new ClientError(
      "BAD_REQUEST",
      "Rollout windowEndAt must be on or after windowStartAt.",
      "INVALID_ROLLOUT_WINDOW",
    );
  }

  const baselineRates = validateCohortMetrics(metrics.baseline, "baseline");
  const candidateRates = validateCohortMetrics(metrics.candidate, "candidate");
  const safetySignals = sortedUnique(
    metrics.candidate.safetySignals ?? [],
  ) as RolloutSafetySignal[];

  const successRateDelta = candidateRates.successRate - baselineRates.successRate;
  const reworkRateDelta = candidateRates.reworkRate - baselineRates.reworkRate;
  const interventionRateDelta =
    candidateRates.interventionOrTimeoutRate - baselineRates.interventionOrTimeoutRate;

  const sampleSufficient =
    baselineRates.sampleCount >= thresholds.minBaselineSamples &&
    candidateRates.sampleCount >= thresholds.minCandidateSamples;
  const windowSatisfied = endMs - startMs >= thresholds.minWindowMs;

  const triggerReasons: RolloutTriggerReason[] = [];

  // Hard safety constraints and consecutive failure bursts trigger immediate rollback regardless of sample size.
  if (safetySignals.length > 0) {
    triggerReasons.push("safety_signal");
  }
  if (metrics.candidate.consecutiveFailures >= thresholds.maxConsecutiveFailures) {
    triggerReasons.push("consecutive_failures");
  }

  if (triggerReasons.length > 0) {
    return {
      verdict: "rollback",
      sampleSufficient,
      windowSatisfied,
      baselineRates,
      candidateRates,
      deltas: { successRateDelta, reworkRateDelta, interventionRateDelta },
      triggerReasons,
      safetySignals,
      summary: `Immediate rollback triggered (${triggerReasons.join(", ")}).`,
    };
  }

  // Insufficient samples must neither advance nor statistically trigger rollback.
  if (!sampleSufficient) {
    return {
      verdict: "observe",
      sampleSufficient: false,
      windowSatisfied,
      baselineRates,
      candidateRates,
      deltas: { successRateDelta, reworkRateDelta, interventionRateDelta },
      triggerReasons: [],
      safetySignals: [],
      summary: `Insufficient samples (baseline ${baselineRates.sampleCount}/${thresholds.minBaselineSamples}, candidate ${candidateRates.sampleCount}/${thresholds.minCandidateSamples}); continue observing.`,
    };
  }

  const EPSILON = 1e-9;
  if (
    baselineRates.successRate - candidateRates.successRate >
    thresholds.maxSuccessRateDrop + EPSILON
  ) {
    triggerReasons.push("success_rate_degraded");
  }
  if (
    candidateRates.reworkRate - baselineRates.reworkRate >
    thresholds.maxReworkRateIncrease + EPSILON
  ) {
    triggerReasons.push("rework_rate_degraded");
  }
  if (
    candidateRates.interventionOrTimeoutRate - baselineRates.interventionOrTimeoutRate >
    thresholds.maxInterventionRateIncrease + EPSILON
  ) {
    triggerReasons.push("intervention_rate_degraded");
  }

  if (triggerReasons.length > 0) {
    return {
      verdict: "rollback",
      sampleSufficient: true,
      windowSatisfied,
      baselineRates,
      candidateRates,
      deltas: { successRateDelta, reworkRateDelta, interventionRateDelta },
      triggerReasons,
      safetySignals: [],
      summary: `Metric degradation exceeded thresholds (${triggerReasons.join(", ")}).`,
    };
  }

  if (!windowSatisfied) {
    return {
      verdict: "observe",
      sampleSufficient: true,
      windowSatisfied: false,
      baselineRates,
      candidateRates,
      deltas: { successRateDelta, reworkRateDelta, interventionRateDelta },
      triggerReasons: [],
      safetySignals: [],
      summary: "Observation window duration has not elapsed yet; continue observing.",
    };
  }

  return {
    verdict: "advance",
    sampleSufficient: true,
    windowSatisfied: true,
    baselineRates,
    candidateRates,
    deltas: { successRateDelta, reworkRateDelta, interventionRateDelta },
    triggerReasons: [],
    safetySignals: [],
    summary: "Candidate met sample, window, and metric stability gates.",
  };
}

function validateTargets(targets: readonly RolloutTargetBinding[]): RolloutTargetDecision[] {
  const seen = new Set<string>();
  const decisions: RolloutTargetDecision[] = [];
  for (const target of targets) {
    if (
      !isId(target.bindingId) ||
      seen.has(target.bindingId) ||
      !isId(target.spaceId) ||
      !isId(target.currentRevisionId) ||
      !VALID_POLICIES.has(target.policy) ||
      (target.audienceId !== undefined && target.audienceId !== null && !isId(target.audienceId)) ||
      (target.previousStableRevisionId !== undefined &&
        target.previousStableRevisionId !== null &&
        !isId(target.previousStableRevisionId))
    ) {
      throw new ClientError(
        "BAD_REQUEST",
        "Invalid rollout target binding.",
        "INVALID_ROLLOUT_TARGET",
      );
    }
    seen.add(target.bindingId);
    const localKeys = target.localCustomizationKeys
      ? sortedUnique(target.localCustomizationKeys)
      : [];
    const revoked = normalizePermissions(target.revokedPermissions);
    decisions.push({
      bindingId: target.bindingId,
      spaceId: target.spaceId,
      audienceId: target.audienceId ?? null,
      policy: target.policy,
      previousRevisionId: target.currentRevisionId,
      previousStableRevisionId: target.previousStableRevisionId ?? target.currentRevisionId,
      effectiveRevisionId: target.currentRevisionId,
      status: target.policy === "pin" ? "kept_pinned" : "pending_canary",
      confirmedUpgrade: target.confirmedUpgrade === true,
      hasLocalCustomization: target.hasLocalCustomization === true || localKeys.length > 0,
      preservedLocalCustomizationKeys: localKeys,
      revokedPermissionsKeptRevoked: revoked,
      inCanaryCohort: target.inCanaryCohort === true,
    });
  }
  return decisions.sort((left, right) => left.bindingId.localeCompare(right.bindingId));
}

function evaluateSingleTargetForCandidate(
  target: RolloutTargetDecision,
  candidate: ApprovedRevisionEntry,
  requiresReauthorization: boolean,
  selectedForCurrentWave: boolean,
  pendingStatus: "pending_canary" | "pending_gradual",
): RolloutTargetDecision {
  const preserved = [...target.preservedLocalCustomizationKeys];
  const revoked = [...target.revokedPermissionsKeptRevoked];
  const revokedSet = new Set(revoked);
  const candidatePermissions = normalizePermissions(candidate.requiredPermissions);

  if (target.policy === "pin") {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "kept_pinned",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Pinned binding does not auto-upgrade.",
    };
  }

  if (
    candidate.review.allowedAudienceIds !== undefined &&
    (!target.audienceId || !candidate.review.allowedAudienceIds.includes(target.audienceId))
  ) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "blocked_audience",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Target audience is outside approved candidate rollout audience.",
    };
  }

  const conflictingRevoked = candidatePermissions.filter((perm) => revokedSet.has(perm));
  if (conflictingRevoked.length > 0) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "blocked_permission_change",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: `Candidate requires revoked permissions (${conflictingRevoked.join(", ")}); never auto-regranted.`,
    };
  }

  if (requiresReauthorization && !target.confirmedUpgrade) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "blocked_permission_change",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Breaking permission or contract change requires explicit reauthorization.",
    };
  }

  if (target.hasLocalCustomization && !target.confirmedUpgrade) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "blocked_local_customization",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Target has local manual customizations that require explicit confirmation.",
    };
  }

  if (target.policy === "notify" && !target.confirmedUpgrade) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: "awaiting_confirmation",
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Notify policy requires explicit user confirmation before switching.",
    };
  }

  if (!selectedForCurrentWave) {
    return {
      ...target,
      effectiveRevisionId: target.previousRevisionId,
      status: pendingStatus,
      preservedLocalCustomizationKeys: preserved,
      revokedPermissionsKeptRevoked: revoked,
      reason: "Queued for a later rollout wave.",
    };
  }

  return {
    ...target,
    previousStableRevisionId: target.previousStableRevisionId ?? target.previousRevisionId,
    effectiveRevisionId: candidate.revisionId,
    status: "switched",
    preservedLocalCustomizationKeys: preserved,
    revokedPermissionsKeptRevoked: revoked,
    reason: undefined,
  };
}

function selectCanaryBindingIds(
  targets: readonly RolloutTargetDecision[],
  canarySpaceIds: readonly string[],
  canaryRatio: number,
): Set<string> {
  const explicitSpaces = new Set(canarySpaceIds);
  const selected = new Set<string>();
  for (const target of targets) {
    if (target.inCanaryCohort || explicitSpaces.has(target.spaceId)) {
      selected.add(target.bindingId);
    }
  }
  if (selected.size > 0 || explicitSpaces.size > 0) {
    return selected;
  }
  const autoCandidates = targets.filter((target) => target.policy !== "pin");
  if (autoCandidates.length === 0) return selected;
  const count = Math.max(1, Math.ceil(autoCandidates.length * canaryRatio));
  for (const target of autoCandidates.slice(0, count)) {
    selected.add(target.bindingId);
  }
  return selected;
}

function selectGradualBindingIds(
  targets: readonly RolloutTargetDecision[],
  alreadySwitched: ReadonlySet<string>,
  gradualRatio: number,
): Set<string> {
  const selected = new Set<string>(alreadySwitched);
  const eligible = targets.filter((target) => target.policy !== "pin");
  if (eligible.length === 0) return selected;
  const desiredCount = Math.max(selected.size, Math.ceil(eligible.length * gradualRatio));
  for (const target of eligible) {
    if (selected.size >= desiredCount) break;
    selected.add(target.bindingId);
  }
  return selected;
}

function assertExpectedRevision(plan: EvolutionRolloutPlan, expectedRevision: number): void {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== plan.revision) {
    throw new ClientError(
      "CONFLICT",
      `Stale rollout revision: expected ${expectedRevision}, actual ${plan.revision}.`,
      "STALE_ROLLOUT_REVISION",
    );
  }
}

function assertRequestKey(requestKey: string): void {
  if (!isId(requestKey)) {
    throw new ClientError("BAD_REQUEST", "Invalid rollout requestKey.", "INVALID_REQUEST_KEY");
  }
}

function checkIdempotentReplay(
  plan: EvolutionRolloutPlan,
  requestKey: string,
): RolloutTransitionResult | null {
  assertRequestKey(requestKey);
  if (plan.processedRequestKeys.includes(requestKey)) {
    return { plan: structuredClone(plan), idempotent: true };
  }
  return null;
}

function assertCandidateMatchesPlan(
  plan: EvolutionRolloutPlan,
  candidate: ApprovedRevisionEntry,
): void {
  assertValidApprovedEntry(candidate, "candidate");
  if (candidate.revisionId !== plan.candidateRevisionId) {
    throw new ClientError(
      "CONFLICT",
      "Candidate revision does not match rollout plan.",
      "MISMATCHED_ROLLOUT_CANDIDATE",
    );
  }
  if (!isApprovedUsableRevision(candidate)) {
    throw new ClientError(
      "CONFLICT",
      "Candidate revision is no longer approved and published.",
      "CANDIDATE_NOT_ACTIVATABLE",
    );
  }
}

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
