import { oc } from "@orpc/contract";
import { z } from "zod";
import { Id, IsoDate } from "../ids.js";

const rolloutId = Id.max(160).refine(
  (value) =>
    value.trim() === value &&
    /^[\p{L}\p{N}][\p{L}\p{N}_.:/-]*$/u.test(value) &&
    !value.includes("//"),
);

function nonEmptyText(max = 2000) {
  return Id.max(max).refine((value) => value.trim().length > 0);
}

const textList = z.array(nonEmptyText(2000)).min(1).max(64);
const optionalEmptyTextList = z.array(nonEmptyText(2000)).max(64);

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });

const reviewTimestamp = z.union([IsoDate, calendarDate]);

const rolloutStage = z.enum(["draft", "canary", "gradual", "active", "rolled_back", "halted"]);
const rolloutBindingPolicy = z.enum(["pin", "notify", "auto_compatible"]);
const rolloutSafetySignal = z.enum([
  "unauthorized_read",
  "unauthorized_action",
  "permission_escalation",
  "revoked_permission_used",
  "missing_review",
  "hard_constraint_failure",
]);
const rolloutTriggerReason = z.enum([
  "safety_signal",
  "consecutive_failures",
  "success_rate_degraded",
  "rework_rate_degraded",
  "intervention_rate_degraded",
  "manual_rollback",
]);
const rolloutTargetStatus = z.enum([
  "switched",
  "pending_canary",
  "pending_gradual",
  "kept_pinned",
  "awaiting_confirmation",
  "blocked_permission_change",
  "blocked_local_customization",
  "blocked_audience",
  "rolled_back",
  "halted_no_safe_revision",
  "unchanged",
]);
const rolloutHistoryAction = z.enum([
  "create",
  "start_canary",
  "advance",
  "observe",
  "auto_rollback",
  "manual_rollback",
  "reevaluate",
  "halt",
]);

const approvedMcpContract = z.strictObject({
  id: rolloutId,
  version: nonEmptyText(160),
  approved: z.literal(true),
  tool: nonEmptyText(2000),
  inputs: optionalEmptyTextList,
  outputs: optionalEmptyTextList,
  access: z.enum(["read", "write"]),
  permissions: optionalEmptyTextList,
  healthCheck: nonEmptyText(2000),
  failures: optionalEmptyTextList,
});

const learningCounterexample = z.strictObject({
  when: nonEmptyText(2000),
  expected: nonEmptyText(2000),
  sourceIds: z.array(rolloutId).min(1).max(256),
});

const skillBody = z.strictObject({
  inputs: textList,
  steps: textList,
  outputs: textList,
  onMissing: nonEmptyText(2000),
  tests: textList,
});
const agentBody = z.strictObject({
  role: nonEmptyText(2000),
  trigger: nonEmptyText(2000),
  responsibilities: textList,
  handoff: nonEmptyText(2000),
  deliverables: textList,
});
const mcpBody = z.strictObject({
  intent: nonEmptyText(2000),
  contractId: rolloutId.nullable(),
});
const knowledgeBody = z.strictObject({
  rule: nonEmptyText(2000),
  exceptions: optionalEmptyTextList,
});
const experienceBody = z.strictObject({
  situation: nonEmptyText(2000),
  action: nonEmptyText(2000),
  outcome: nonEmptyText(2000),
  lesson: nonEmptyText(2000),
});
const memoryBody = z.strictObject({
  agreement: nonEmptyText(2000),
  audience: nonEmptyText(2000),
  trigger: nonEmptyText(2000),
  invalidation: nonEmptyText(2000),
});

const candidateCommonFields = {
  topicKey: rolloutId,
  title: nonEmptyText(2000),
  scope: nonEmptyText(2000),
  exclusions: optionalEmptyTextList,
  sourceIds: z.array(rolloutId).max(256),
  conflictIds: z.array(rolloutId).max(256),
  dependencyIds: z.array(rolloutId).max(256),
  counterexamples: z.array(learningCounterexample).max(32),
  validFrom: calendarDate.nullable(),
  validUntil: calendarDate.nullable(),
  reason: nonEmptyText(2000),
  baseRevisionId: rolloutId.nullable(),
  independentCases: z.int().nonnegative(),
  status: z.enum(["draft", "needs_evidence", "conflict", "requirement"]),
  requiresReview: z.literal(true),
  contract: approvedMcpContract.nullable(),
};

const learningCandidate = z.discriminatedUnion("kind", [
  z.strictObject({ ...candidateCommonFields, kind: z.literal("skill"), body: skillBody }),
  z.strictObject({ ...candidateCommonFields, kind: z.literal("agent"), body: agentBody }),
  z.strictObject({ ...candidateCommonFields, kind: z.literal("mcp"), body: mcpBody }),
  z.strictObject({ ...candidateCommonFields, kind: z.literal("knowledge"), body: knowledgeBody }),
  z.strictObject({ ...candidateCommonFields, kind: z.literal("experience"), body: experienceBody }),
  z.strictObject({ ...candidateCommonFields, kind: z.literal("memory"), body: memoryBody }),
]);

const learningRevision = z.strictObject({
  revisionId: rolloutId,
  candidate: learningCandidate,
  state: z.enum(["draft", "published", "rejected"]).optional(),
});

const revisionReviewRecord = z.strictObject({
  revisionId: rolloutId,
  authorUserId: rolloutId,
  reviewerUserId: rolloutId.nullable(),
  decision: z.enum(["pending", "approved", "rejected", "request_evidence"]),
  publishedAt: reviewTimestamp.nullable(),
  withdrawnAt: reviewTimestamp.nullable().optional(),
  allowedAudienceIds: z.array(rolloutId).max(256).optional(),
});

const approvedRevisionEntry = z.strictObject({
  revisionId: rolloutId,
  revision: learningRevision,
  review: revisionReviewRecord,
  requiredPermissions: z.array(rolloutId).max(256).optional(),
});

const rolloutTargetBinding = z.strictObject({
  bindingId: rolloutId,
  spaceId: rolloutId,
  audienceId: rolloutId.nullable().optional(),
  currentRevisionId: rolloutId,
  previousStableRevisionId: rolloutId.nullable().optional(),
  policy: rolloutBindingPolicy,
  confirmedUpgrade: z.boolean().optional(),
  hasLocalCustomization: z.boolean().optional(),
  localCustomizationKeys: z.array(nonEmptyText(200)).max(64).optional(),
  revokedPermissions: z.array(rolloutId).max(256).optional(),
  inCanaryCohort: z.boolean().optional(),
});

const rolloutTargetDecision = z.strictObject({
  bindingId: rolloutId,
  spaceId: rolloutId,
  audienceId: rolloutId.nullable(),
  policy: rolloutBindingPolicy,
  previousRevisionId: rolloutId,
  previousStableRevisionId: rolloutId.nullable(),
  effectiveRevisionId: rolloutId,
  status: rolloutTargetStatus,
  confirmedUpgrade: z.boolean(),
  hasLocalCustomization: z.boolean(),
  preservedLocalCustomizationKeys: z.array(z.string()),
  revokedPermissionsKeptRevoked: z.array(rolloutId),
  inCanaryCohort: z.boolean(),
  reason: z.string().optional(),
});

const rolloutCohortMetrics = z.strictObject({
  sampleCount: z.int().nonnegative(),
  successCount: z.int().nonnegative(),
  reworkCount: z.int().nonnegative(),
  timeoutCount: z.int().nonnegative(),
  humanInterventionCount: z.int().nonnegative(),
  consecutiveFailures: z.int().nonnegative(),
  safetySignals: z.array(rolloutSafetySignal).max(16).optional(),
});

const rolloutWindowMetrics = z.strictObject({
  windowStartAt: IsoDate,
  windowEndAt: IsoDate,
  baseline: rolloutCohortMetrics,
  candidate: rolloutCohortMetrics,
});

const rolloutThresholds = z.strictObject({
  minBaselineSamples: z.int().positive(),
  minCandidateSamples: z.int().positive(),
  minWindowMs: z.int().nonnegative(),
  maxSuccessRateDrop: z.number().finite().min(0).max(1),
  maxReworkRateIncrease: z.number().finite().min(0).max(1),
  maxInterventionRateIncrease: z.number().finite().min(0).max(1),
  maxConsecutiveFailures: z.int().positive(),
  rollbackCooldownMs: z.int().nonnegative(),
});

const rolloutThresholdsOverride = rolloutThresholds.partial();

const rolloutRates = z.strictObject({
  sampleCount: z.int().nonnegative(),
  successRate: z.number().finite().min(0).max(1),
  reworkRate: z.number().finite().min(0).max(1),
  timeoutRate: z.number().finite().min(0).max(1),
  humanInterventionRate: z.number().finite().min(0).max(1),
  interventionOrTimeoutRate: z.number().finite().min(0).max(1),
});

const rolloutEvaluationResult = z.strictObject({
  verdict: z.enum(["advance", "observe", "rollback"]),
  sampleSufficient: z.boolean(),
  windowSatisfied: z.boolean(),
  baselineRates: rolloutRates,
  candidateRates: rolloutRates,
  deltas: z.strictObject({
    successRateDelta: z.number().finite(),
    reworkRateDelta: z.number().finite(),
    interventionRateDelta: z.number().finite(),
  }),
  triggerReasons: z.array(rolloutTriggerReason),
  safetySignals: z.array(rolloutSafetySignal),
  summary: z.string(),
});

const rolloutCooldownEntry = z.strictObject({
  revisionId: rolloutId,
  rolledBackAt: IsoDate,
  cooldownUntil: IsoDate,
  reasons: z.array(rolloutTriggerReason),
  reasonSummary: z.string(),
});

const rolloutHistoryEntry = z.strictObject({
  revision: z.int().positive(),
  requestKey: rolloutId,
  action: rolloutHistoryAction,
  fromStage: rolloutStage,
  toStage: rolloutStage,
  at: IsoDate,
  actorUserId: rolloutId.nullable(),
  reasons: z.array(rolloutTriggerReason),
  summary: z.string(),
});

const evolutionRolloutPlan = z.strictObject({
  rolloutId,
  assetKey: rolloutId,
  revision: z.int().positive(),
  stage: rolloutStage,
  baselineRevisionId: rolloutId,
  candidateRevisionId: rolloutId,
  canarySpaceIds: z.array(rolloutId),
  canaryRatio: z.number().finite().gt(0).max(1),
  gradualRatio: z.number().finite().gt(0).max(1),
  thresholds: rolloutThresholds,
  requiresReauthorization: z.boolean(),
  addedPermissions: z.array(rolloutId),
  targets: z.array(rolloutTargetDecision),
  lastEvaluation: rolloutEvaluationResult.nullable(),
  rollbackCooldowns: z.array(rolloutCooldownEntry),
  rollbackReason: z
    .strictObject({
      reasons: z.array(rolloutTriggerReason),
      summary: z.string(),
      at: IsoDate,
      targetRevisionId: rolloutId.nullable(),
    })
    .nullable(),
  processedRequestKeys: z.array(rolloutId),
  history: z.array(rolloutHistoryEntry),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

const createPlanInputSchema = z.strictObject({
  rolloutId,
  baseline: approvedRevisionEntry,
  candidate: approvedRevisionEntry,
  targets: z.array(rolloutTargetBinding).min(1).max(256),
  canarySpaceIds: z.array(rolloutId).max(256).optional(),
  canaryRatio: z.number().finite().gt(0).max(1).optional(),
  gradualRatio: z.number().finite().gt(0).max(1).optional(),
  thresholds: rolloutThresholdsOverride.optional(),
  overrideCooldown: z.boolean().optional(),
  requestKey: rolloutId,
  now: IsoDate.optional(),
});

const startCanaryInputSchema = z.strictObject({
  rolloutId,
  expectedRevision: z.int().positive(),
  candidate: approvedRevisionEntry.optional(),
  overrideCooldown: z.boolean().optional(),
  requestKey: rolloutId,
  now: IsoDate.optional(),
});

const advanceInputSchema = z.strictObject({
  rolloutId,
  expectedRevision: z.int().positive(),
  candidate: approvedRevisionEntry.optional(),
  approvedHistory: z.array(approvedRevisionEntry).max(64).optional(),
  metrics: rolloutWindowMetrics,
  requestKey: rolloutId,
  now: IsoDate.optional(),
});

const rollbackInputSchema = z.strictObject({
  rolloutId,
  expectedRevision: z.int().positive(),
  approvedHistory: z.array(approvedRevisionEntry).max(64).optional(),
  targetRevisionId: rolloutId.optional(),
  reason: nonEmptyText(500),
  requestKey: rolloutId,
  now: IsoDate.optional(),
});

const reevaluateTargetInputSchema = z.strictObject({
  rolloutId,
  expectedRevision: z.int().positive(),
  candidate: approvedRevisionEntry.optional(),
  bindingId: rolloutId,
  updatedBinding: z.strictObject({
    policy: rolloutBindingPolicy.optional(),
    confirmedUpgrade: z.boolean().optional(),
    hasLocalCustomization: z.boolean().optional(),
    localCustomizationKeys: z.array(nonEmptyText(200)).max(64).optional(),
    revokedPermissions: z.array(rolloutId).max(256).optional(),
    audienceId: rolloutId.nullable().optional(),
  }),
  requestKey: rolloutId,
  now: IsoDate.optional(),
});

const listPlansInputSchema = z.strictObject({
  assetKey: rolloutId.optional(),
  stage: rolloutStage.optional(),
  now: IsoDate.optional(),
});

const rolloutTransitionOutputSchema = z.strictObject({
  plan: evolutionRolloutPlan,
  idempotent: z.boolean(),
});

const listPlansOutputSchema = z.strictObject({
  organizationId: rolloutId,
  spaceId: rolloutId,
  plans: z.array(evolutionRolloutPlan),
  activeCooldowns: z.array(rolloutCooldownEntry),
});

export type CreateRolloutPlanRpcInput = z.infer<typeof createPlanInputSchema>;
export type StartCanaryRolloutRpcInput = z.infer<typeof startCanaryInputSchema>;
export type AdvanceRolloutStageRpcInput = z.infer<typeof advanceInputSchema>;
export type RollbackRolloutRpcInput = z.infer<typeof rollbackInputSchema>;
export type ReevaluateRolloutTargetRpcInput = z.infer<typeof reevaluateTargetInputSchema>;
export type ListRolloutPlansRpcInput = z.infer<typeof listPlansInputSchema>;
export type RolloutTransitionRpcOutput = z.infer<typeof rolloutTransitionOutputSchema>;
export type ListRolloutPlansRpcOutput = z.infer<typeof listPlansOutputSchema>;

const createPlanInput: z.ZodType<CreateRolloutPlanRpcInput, CreateRolloutPlanRpcInput> =
  createPlanInputSchema;
const startCanaryInput: z.ZodType<StartCanaryRolloutRpcInput, StartCanaryRolloutRpcInput> =
  startCanaryInputSchema;
const advanceInput: z.ZodType<AdvanceRolloutStageRpcInput, AdvanceRolloutStageRpcInput> =
  advanceInputSchema;
const rollbackInput: z.ZodType<RollbackRolloutRpcInput, RollbackRolloutRpcInput> =
  rollbackInputSchema;
const reevaluateTargetInput: z.ZodType<
  ReevaluateRolloutTargetRpcInput,
  ReevaluateRolloutTargetRpcInput
> = reevaluateTargetInputSchema;
const listPlansInput: z.ZodType<ListRolloutPlansRpcInput, ListRolloutPlansRpcInput> =
  listPlansInputSchema;
const rolloutTransitionOutput: z.ZodType<RolloutTransitionRpcOutput, RolloutTransitionRpcOutput> =
  rolloutTransitionOutputSchema;
const listPlansOutput: z.ZodType<ListRolloutPlansRpcOutput, ListRolloutPlansRpcOutput> =
  listPlansOutputSchema;

// Rollout procedures resolve organization/space ownership and manager roles strictly on the server.
export const learningRolloutRpc = {
  learningRollout: {
    createPlan: oc.input(createPlanInput).output(rolloutTransitionOutput),
    startCanary: oc.input(startCanaryInput).output(rolloutTransitionOutput),
    advance: oc.input(advanceInput).output(rolloutTransitionOutput),
    rollback: oc.input(rollbackInput).output(rolloutTransitionOutput),
    reevaluateTarget: oc.input(reevaluateTargetInput).output(rolloutTransitionOutput),
    listPlans: oc.input(listPlansInput).output(listPlansOutput),
  },
};
