export { compileLearning } from "./compile.js";
export type {
  CounterexampleCase,
  CounterexampleReport,
  EvaluationPolicy,
  ReplayAssessment,
  ReplayOutcome,
} from "./evaluation.js";
export { evaluateCounterexamples } from "./evaluation.js";
export type {
  ActivationBlockReason,
  ActivationCheckResult,
  ActiveRevisionResolution,
  AffectedAsset,
  AssetBindingImpact,
  EvolutionReviewReport,
  FeedbackEvolutionInput,
  FeedbackEvolutionProposal,
  FeedbackEvolutionResult,
  ImpactReason,
  RevisionLifecycleState,
  RevisionReviewRecord,
} from "./evolution.js";
export {
  buildEvolutionReviewReport,
  canActivateRevision,
  locateAffectedAssets,
  proposeFeedbackEvolution,
  resolveActiveRevision,
} from "./evolution.js";
export type {
  AdvanceRolloutStageInput,
  ApprovedRevisionEntry,
  CreateRolloutPlanInput,
  EvolutionRolloutPlan,
  ManualRollbackInput,
  PermissionChangeAssessment,
  ReevaluateRolloutTargetInput,
  RolloutBindingPolicy,
  RolloutCohortMetrics,
  RolloutCooldownEntry,
  RolloutEvaluationResult,
  RolloutEvaluationVerdict,
  RolloutHistoryAction,
  RolloutHistoryEntry,
  RolloutRates,
  RolloutSafetySignal,
  RolloutStage,
  RolloutTargetBinding,
  RolloutTargetDecision,
  RolloutTargetStatus,
  RolloutThresholds,
  RolloutTransitionResult,
  RolloutTriggerReason,
  RolloutWindowMetrics,
  StartCanaryRolloutInput,
} from "./evolution-rollout.js";
export {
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
export { buildLearningPrompt } from "./extraction.prompt.js";
export type {
  AssetUsageFeedback,
  FeedbackAttribution,
  FeedbackEventType,
  FeedbackSourceKind,
  FirstPassAcceptanceMetric,
  RevisionFeedbackSummary,
} from "./feedback.js";
export {
  feedbackToLearningSources,
  isRevisionTriggerFeedback,
  normalizeFeedbackEvents,
  participatingRevisionIds,
  summarizeRevisionFeedback,
} from "./feedback.js";
export type {
  InventoryBasis,
  InventoryFormula,
  InventoryPlanningInput,
  InventoryPlanningOutcome,
  InventoryRegressionCaseResult,
  InventoryRegressionReport,
} from "./inventory-regression.js";
export {
  buildInventoryCounterexampleCases,
  evaluateInventoryPlanV1,
  evaluateInventoryPlanV2,
  INVENTORY_REGRESSION_FIXTURES,
  runInventoryRegressionSuite,
} from "./inventory-regression.js";
export type { LearningJudgment } from "./judge.prompt.js";
export {
  buildLearningJudgePrompt,
  LEARNING_RUBRIC,
  parseLearningJudgment,
} from "./judge.prompt.js";
export { parseLearningResponse } from "./response.js";
export { decideRevision } from "./revision.js";
export { deduplicateSources } from "./sources.js";
export type {
  ApprovedMcpContract,
  LearningCandidate,
  LearningCounterexample,
  LearningInput,
  LearningIssue,
  LearningKind,
  LearningProposal,
  LearningResult,
  LearningRevision,
  LearningSource,
  RevisionChange,
  RevisionDecision,
} from "./types.js";
