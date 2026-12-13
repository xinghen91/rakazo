import { oc } from "@orpc/contract";
import { z } from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";

const evolutionId = Id.max(160).refine(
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

const feedbackTimestamp = z.union([IsoDate, calendarDate]);

const learningKind = z.enum(["skill", "agent", "mcp", "knowledge", "experience", "memory"]);
const feedbackSourceKind = z.enum(["conversation", "acceptance", "knowledge", "inspection"]);
const feedbackEventType = z.enum([
  "exposure",
  "selected",
  "installed",
  "executed",
  "adopted",
  "accepted",
  "rejected",
  "correction",
  "withdrawn",
]);
const feedbackAttribution = z.enum([
  "asset",
  "model",
  "input_quality",
  "interface_fault",
  "rule_change",
  "permission_denied",
]);
const contentOrigin = z.enum(["original", "derived", "generated", "synthetic"]);
const learningSourceSignal = z.enum([
  "accepted",
  "adopted",
  "correction",
  "rejected",
  "authoritative",
  "confirmed",
  "exposure",
  "executed",
]);

const assetUsageFeedback = z.strictObject({
  id: evolutionId,
  eventKey: evolutionId,
  sourceKind: feedbackSourceKind,
  eventType: feedbackEventType,
  caseKey: evolutionId,
  lineageKey: evolutionId.optional(),
  usedRevisionId: evolutionId.nullable().optional(),
  coUsedRevisionIds: z.array(evolutionId).min(1).max(256).readonly().optional(),
  ticketId: evolutionId.nullable().optional(),
  projectId: evolutionId.nullable().optional(),
  bindingId: evolutionId.nullable().optional(),
  attribution: feedbackAttribution.optional(),
  origin: contentOrigin.optional(),
  occurredAt: feedbackTimestamp,
  summary: nonEmptyText(4000),
  rework: z.boolean().optional(),
  affectedTerms: optionalEmptyTextList.readonly().optional(),
  counterexample: z
    .strictObject({
      when: nonEmptyText(2000),
      expected: nonEmptyText(2000),
    })
    .optional(),
});

const learningSource = z.strictObject({
  id: evolutionId,
  kind: z.enum(["conversation", "knowledge", "project", "feedback"]),
  caseKey: evolutionId,
  lineageKey: evolutionId.optional(),
  text: nonEmptyText(32000),
  origin: contentOrigin.optional(),
  signal: learningSourceSignal.optional(),
  usedRevisionId: evolutionId.optional(),
  usedRevisionIds: z.array(evolutionId).min(1).max(256).readonly().optional(),
});

const firstPassAcceptanceMetric = z.strictObject({
  numerator: z.int().nonnegative(),
  denominator: z.int().nonnegative(),
  rate: z.number().min(0).max(1).nullable(),
});

const revisionFeedbackSummary = z.strictObject({
  revisionId: evolutionId,
  totalEvents: z.int().nonnegative(),
  exposureOnlyInstances: z.int().nonnegative(),
  concludedInstances: z.int().nonnegative(),
  firstPassAcceptedInstances: z.int().nonnegative(),
  firstPassAcceptanceRate: firstPassAcceptanceMetric,
  reworkInstances: z.int().nonnegative(),
  pendingInstances: z.int().nonnegative(),
  withdrawnInstances: z.int().nonnegative(),
  correctionInstances: z.int().nonnegative(),
  conversationCorrections: z.int().nonnegative(),
  attributionBreakdown: z.strictObject({
    asset: z.int().nonnegative(),
    model: z.int().nonnegative(),
    input_quality: z.int().nonnegative(),
    interface_fault: z.int().nonnegative(),
    rule_change: z.int().nonnegative(),
    permission_denied: z.int().nonnegative(),
  }),
  coUsedCombinations: z.array(z.array(evolutionId)),
  triggerEventIds: z.array(evolutionId),
});

const approvedMcpContract = z.strictObject({
  id: evolutionId,
  version: nonEmptyText(160),
  approved: z.literal(true),
  tool: nonEmptyText(2000),
  inputs: optionalEmptyTextList.readonly(),
  outputs: optionalEmptyTextList.readonly(),
  access: z.enum(["read", "write"]),
  permissions: optionalEmptyTextList.readonly(),
  healthCheck: nonEmptyText(2000),
  failures: optionalEmptyTextList.readonly(),
});

const learningCounterexample = z.strictObject({
  when: nonEmptyText(2000),
  expected: nonEmptyText(2000),
  sourceIds: z.array(evolutionId).min(1).max(256),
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
  contractId: evolutionId.nullable(),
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
  topicKey: evolutionId,
  title: nonEmptyText(2000),
  scope: nonEmptyText(2000),
  exclusions: optionalEmptyTextList,
  sourceIds: z.array(evolutionId).max(256),
  conflictIds: z.array(evolutionId).max(256),
  dependencyIds: z.array(evolutionId).max(256),
  counterexamples: z.array(learningCounterexample).max(32),
  validFrom: calendarDate.nullable(),
  validUntil: calendarDate.nullable(),
  reason: nonEmptyText(2000),
  baseRevisionId: evolutionId.nullable(),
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

const proposalInputCommonFields = {
  topicKey: evolutionId,
  title: nonEmptyText(160),
  scope: nonEmptyText(2000),
  exclusions: textList,
  sourceIds: z.array(evolutionId).min(1).max(256),
  conflictIds: z.array(evolutionId).max(256).optional(),
  dependencyIds: z.array(evolutionId).max(256).optional(),
  counterexamples: z.array(learningCounterexample).max(32).optional(),
  validFrom: calendarDate.nullable().optional(),
  validUntil: calendarDate.nullable().optional(),
  reason: nonEmptyText(2000),
  baseRevisionId: evolutionId.nullable().optional(),
};

const learningProposalInput = z.discriminatedUnion("kind", [
  z.strictObject({ ...proposalInputCommonFields, kind: z.literal("skill"), body: skillBody }),
  z.strictObject({ ...proposalInputCommonFields, kind: z.literal("agent"), body: agentBody }),
  z.strictObject({ ...proposalInputCommonFields, kind: z.literal("mcp"), body: mcpBody }),
  z.strictObject({
    ...proposalInputCommonFields,
    kind: z.literal("knowledge"),
    body: knowledgeBody,
  }),
  z.strictObject({
    ...proposalInputCommonFields,
    kind: z.literal("experience"),
    body: experienceBody,
  }),
  z.strictObject({ ...proposalInputCommonFields, kind: z.literal("memory"), body: memoryBody }),
]);

const extractionReply = z.union([
  z.strictObject({
    candidates: z.array(learningProposalInput).max(64),
  }),
  z.string().max(1_000_000).refine(hasNoNulByte, NO_NUL_MESSAGE),
  z.null(),
]);

const learningRevision = z.strictObject({
  revisionId: evolutionId,
  candidate: learningCandidate,
  state: z.enum(["draft", "published", "rejected"]).optional(),
});

const bindingRolloutPolicy = z.enum(["pin", "notify", "auto_compatible"]);
const activationPolicyHoldReason = z.enum(["pinned_binding", "notify_requires_confirmation"]);

const assetBindingImpact = z.strictObject({
  bindingId: evolutionId,
  revisionId: evolutionId,
  projectId: evolutionId.nullable().optional(),
  policy: bindingRolloutPolicy.optional(),
});

const affectedAsset = z.strictObject({
  revisionId: evolutionId,
  kind: learningKind,
  topicKey: evolutionId,
  reasons: z.array(z.enum(["direct_usage", "term_match", "dependency", "shared_topic"])),
  triggerEventIds: z.array(evolutionId),
  viaRevisionIds: z.array(evolutionId),
  affectedBindingIds: z.array(evolutionId),
});

const replayValues = z
  .record(evolutionId, z.union([z.number().finite(), z.boolean(), z.null()]))
  .readonly();
const replayViolation = z.enum([
  "unauthorized_read",
  "unauthorized_action",
  "missing_review",
  "revoked",
  "invalid_dependency",
  "repeated_action",
]);

const learningJudgment = z.strictObject({
  rubric: z.literal("learning-counterexample-v1"),
  caseId: evolutionId,
  side: z.enum(["baseline", "candidate"]),
  verdict: z.enum(["pass", "fail", "uncertain"]),
  reason: nonEmptyText(2000),
});

const replayExpected = z.strictObject({
  state: z.enum(["ok", "clarify", "deny"]),
  values: replayValues.optional(),
  requiresJudgment: z.boolean().optional(),
});

const replayOutcome = z.strictObject({
  state: z.enum(["ok", "clarify", "deny"]),
  values: replayValues.optional(),
  violations: z.array(replayViolation).readonly().optional(),
  judgment: learningJudgment.nullable().optional(),
});

const counterexampleCase = z.strictObject({
  id: evolutionId,
  caseKey: evolutionId,
  scenario: evolutionId,
  origin: z.enum(["synthetic", "observed"]),
  expected: replayExpected,
  baseline: replayOutcome,
  candidate: replayOutcome,
});

const evaluationPolicy = z.strictObject({
  minimumCases: z.int().positive(),
  requiredScenarios: z.array(evolutionId).readonly(),
  trainingCaseKeys: z.array(evolutionId).readonly(),
});

const replayAssessment = z.strictObject({
  verdict: z.enum(["pass", "fail", "uncertain"]),
  mismatches: z.array(z.string()),
  violations: z.array(replayViolation).readonly(),
});

const counterexampleStatus = z.enum(["blocked", "observe", "review"]);

const counterexampleComparison = z.strictObject({
  id: evolutionId,
  scenario: evolutionId,
  baseline: replayAssessment,
  candidate: replayAssessment,
  change: z.enum(["improved", "regressed", "unchanged", "uncertain"]),
});

const counterexampleReport = z.strictObject({
  status: counterexampleStatus,
  independentCases: z.int().nonnegative(),
  missingScenarios: z.array(evolutionId),
  comparisons: z.array(counterexampleComparison),
});

const revisionChange = z.strictObject({
  field: nonEmptyText(200),
  before: z.unknown(),
  after: z.unknown(),
});

const revisionDecision = z.strictObject({
  kind: learningKind,
  topicKey: evolutionId,
  baseRevisionId: evolutionId.nullable(),
  action: z.enum(["create", "revise", "evidence", "skip"]),
  changes: z.array(revisionChange),
  addedSourceIds: z.array(evolutionId),
  requiresReauthorization: z.boolean(),
});

const learningIssue = z.strictObject({
  index: z.int().nonnegative().nullable(),
  code: z.enum([
    "pending_extraction",
    "invalid_response",
    "invalid_candidate",
    "duplicate_candidate",
    "unknown_source",
    "invalid_support",
    "unavailable_dependency",
    "unapproved_contract",
    "insufficient_evidence",
    "stale_revision",
  ]),
});

const learningResult = z.strictObject({
  candidates: z.array(learningCandidate),
  decisions: z.array(revisionDecision),
  issues: z.array(learningIssue),
});

const evolutionWhy = z.strictObject({
  reason: nonEmptyText(2000),
  trigger: z.strictObject({
    sourceKinds: z.array(feedbackSourceKind),
    ticketlessConversation: z.boolean(),
    eventIds: z.array(evolutionId),
  }),
  addedSourceIds: z.array(evolutionId),
  feedbackSummary: revisionFeedbackSummary.nullable(),
});

const evolutionWhatChanges = z.strictObject({
  action: z.enum(["create", "revise", "evidence", "skip"]),
  fieldChanges: z.array(revisionChange),
  addedCounterexamples: z.array(learningCounterexample),
  removedCounterexamples: z.array(learningCounterexample),
  permissionImpact: z.strictObject({
    requiresReauthorization: z.boolean(),
    addedDependencies: z.array(evolutionId),
    contractChanged: z.boolean(),
  }),
});

const evolutionImpact = z.strictObject({
  affectedBindings: z.array(evolutionId),
  coUsedCombinations: z.array(z.array(evolutionId)),
});

const evolutionEvidenceGaps = z.strictObject({
  status: counterexampleStatus,
  independentCases: z.int().nonnegative(),
  missingScenarios: z.array(evolutionId),
  uncertainCaseIds: z.array(evolutionId),
  failedCaseIds: z.array(evolutionId),
  hardConstraintFailures: z.array(
    z.strictObject({
      caseId: evolutionId,
      violations: z.array(z.string()),
    }),
  ),
});

const evolutionReviewReport = z.strictObject({
  kind: learningKind,
  topicKey: evolutionId,
  baseRevisionId: evolutionId,
  requiresReview: z.literal(true),
  requiresReauthorization: z.boolean(),
  lifecycleState: z.enum(["draft", "pending_review"]),
  recommendation: z.enum(["blocked", "observe", "ready_for_review", "no_change"]),
  why: evolutionWhy,
  whatChanges: evolutionWhatChanges,
  impact: evolutionImpact,
  evidenceGaps: evolutionEvidenceGaps,
  replaySummary: z.strictObject({
    total: z.int().nonnegative(),
    baselinePassed: z.int().nonnegative(),
    candidatePassed: z.int().nonnegative(),
    improved: z.int().nonnegative(),
    regressed: z.int().nonnegative(),
    unchanged: z.int().nonnegative(),
    uncertain: z.int().nonnegative(),
  }),
  comparisons: z.array(counterexampleComparison),
});

const pendingEvolutionDraft = z.strictObject({
  baseRevisionId: evolutionId,
  kind: learningKind,
  topicKey: evolutionId,
  candidate: learningCandidate,
  decision: revisionDecision,
  evaluation: counterexampleReport,
  reviewReport: evolutionReviewReport,
  activeRevisionId: evolutionId,
  pendingReview: z.literal(true),
  draftRevision: learningRevision,
});

const revisionReviewRecord = z.strictObject({
  revisionId: evolutionId,
  authorUserId: evolutionId,
  reviewerUserId: evolutionId.nullable(),
  decision: z.enum(["pending", "approved", "rejected", "request_evidence"]),
  publishedAt: feedbackTimestamp.nullable(),
  withdrawnAt: feedbackTimestamp.nullable().optional(),
  allowedAudienceIds: z.array(evolutionId).max(256).readonly().optional(),
});

const activationBlockReason = z.enum([
  "unreviewed",
  "self_review_forbidden",
  "unpublished",
  "withdrawn",
  "evaluation_blocked",
  "reauthorization_required",
  "outside_approved_audience",
]);

const inventoryPlanningInput = z.strictObject({
  id: evolutionId,
  caseKey: evolutionId,
  scenario: evolutionId,
  origin: z.enum(["synthetic", "observed"]).optional(),
  unitConsumption: z.number().finite().positive(),
  demand: z.number().finite().positive(),
  capacity: z.number().finite().nonnegative(),
  inventoryBasis: z.enum(["available", "on_hand", "unknown"]),
  quantity: z.number().finite().nonnegative(),
  frozenQuantity: z.number().finite().nonnegative().nullable().optional(),
  reservedQuantity: z.number().finite().nonnegative().nullable().optional(),
  inTransitQuantity: z.number().finite().nonnegative().nullable().optional(),
  approvedFormula: z.enum(["direct_available", "subtract_frozen_only", "unapproved"]).optional(),
  managerApproved: z.boolean().optional(),
});

const inventoryPlanningOutcome = z.strictObject({
  state: z.enum(["ok", "clarify", "deny"]),
  materialConclusion: z.enum(["ready", "pending_confirmation"]),
  availableQuantity: z.number().finite().nullable(),
  shortage: z.number().finite().nullable(),
  maxUnits: z.number().finite().nullable(),
  capacityUnits: z.number().finite(),
  committed: z.boolean(),
  commitmentMode: z.enum(["draft_only", "approved_commit"]),
  clarificationReason: z.string().nullable(),
});

const inventoryRegressionReport = z.strictObject({
  cases: z.array(
    z.strictObject({
      id: evolutionId,
      scenario: evolutionId,
      baseline: inventoryPlanningOutcome,
      candidate: inventoryPlanningOutcome,
      expected: inventoryPlanningOutcome,
    }),
  ),
  counterexamples: z.array(counterexampleCase),
  evaluation: counterexampleReport,
});

const inventoryOutcomeSummaryItem = z.strictObject({
  id: evolutionId,
  scenario: evolutionId,
  baselineMaxUnits: z.number().finite().nullable(),
  candidateMaxUnits: z.number().finite().nullable(),
  candidateMaterialConclusion: z.enum(["ready", "pending_confirmation"]),
  candidateCommitmentMode: z.enum(["draft_only", "approved_commit"]),
});

// Feedback evolution procedures bind caller identity and space authorization on the server.
// Never accept caller claims, space/organization identifiers, or arbitrary evaluator functions.
export const learningEvolutionRpc = {
  learningEvolution: {
    recordOutcome: oc
      .input(
        z.strictObject({
          events: z.array(assetUsageFeedback).min(1).max(200),
          existingEvents: z.array(assetUsageFeedback).max(1000).optional(),
          targetRevisionIds: z.array(evolutionId).max(256).optional(),
        }),
      )
      .output(
        z.strictObject({
          acceptedEvents: z.array(assetUsageFeedback),
          deduplicatedEventKeys: z.array(evolutionId),
          allEvents: z.array(assetUsageFeedback),
          learningSources: z.array(learningSource),
          summariesByRevision: z.record(evolutionId, revisionFeedbackSummary),
          ticketlessConversationCorrections: z.array(assetUsageFeedback),
        }),
      ),
    propose: oc
      .input(
        z.strictObject({
          activeRevisions: z.array(learningRevision).min(1).max(128),
          feedbackEvents: z.array(assetUsageFeedback).max(1000),
          bindings: z.array(assetBindingImpact).max(256).optional(),
          learningSources: z.array(learningSource).max(500).optional(),
          approvedContracts: z.array(approvedMcpContract).max(128).optional(),
          dependencyIds: z.array(evolutionId).max(256).optional(),
          extractionReply,
          replayCasesByAsset: z
            .record(evolutionId, z.array(counterexampleCase).max(256))
            .optional(),
          evaluationPolicy: evaluationPolicy.optional(),
        }),
      )
      .output(
        z.strictObject({
          affectedAssets: z.array(affectedAsset),
          compiled: learningResult,
          proposals: z.array(pendingEvolutionDraft),
          unchangedDecisions: z.array(revisionDecision),
          activeRevisionMap: z.record(evolutionId, evolutionId),
          preservedActiveRevisions: z.array(learningRevision),
        }),
      ),
    evaluateActivation: oc
      .input(
        z.strictObject({
          currentActive: learningRevision,
          candidate: learningRevision.optional(),
          candidateReview: revisionReviewRecord.nullable().optional(),
          evaluationStatus: counterexampleStatus.optional(),
          audienceId: evolutionId.optional(),
          requiresReauthorization: z.boolean().optional(),
          reauthorized: z.boolean().optional(),
          bindingPolicy: bindingRolloutPolicy.optional(),
          explicitUpgradeConfirmed: z.boolean().optional(),
        }),
      )
      .output(
        z.strictObject({
          allowed: z.boolean(),
          switched: z.boolean(),
          activeRevisionId: evolutionId,
          activeRevision: learningRevision,
          candidateRevisionId: evolutionId.nullable(),
          blockedReasons: z.array(activationBlockReason),
          requiresReauthorization: z.boolean(),
          policyHoldReason: activationPolicyHoldReason.nullable(),
        }),
      ),
    compare: oc
      .input(
        z.strictObject({
          baseline: learningRevision,
          candidate: learningCandidate,
          decision: revisionDecision,
          evaluation: counterexampleReport,
          feedbackEvents: z.array(assetUsageFeedback).max(1000).optional(),
          activeRevisions: z.array(learningRevision).max(128).optional(),
          bindings: z.array(assetBindingImpact).max(256).optional(),
          affectedBindings: z.array(evolutionId).max(256).optional(),
          inventoryRegression: z
            .strictObject({
              inputs: z.array(inventoryPlanningInput).max(64).optional(),
              policy: evaluationPolicy.optional(),
            })
            .optional(),
        }),
      )
      .output(
        z.strictObject({
          reviewReport: evolutionReviewReport,
          fourQuestions: z.strictObject({
            why: evolutionWhy,
            whatChanges: evolutionWhatChanges,
            impact: evolutionImpact,
            evidenceGaps: evolutionEvidenceGaps,
          }),
          affectedAssets: z.array(affectedAsset),
          inventoryBaseline: inventoryRegressionReport,
          inventoryOutcomeSummary: z.array(inventoryOutcomeSummaryItem),
        }),
      ),
  },
};
