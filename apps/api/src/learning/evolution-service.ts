import type {
  ActivationBlockReason,
  AffectedAsset,
  ApprovedMcpContract,
  AssetBindingImpact,
  AssetUsageFeedback,
  CounterexampleCase,
  CounterexampleReport,
  EvaluationPolicy,
  EvolutionReviewReport,
  FeedbackEvolutionProposal,
  FeedbackSourceKind,
  InventoryPlanningInput,
  InventoryPlanningOutcome,
  InventoryRegressionReport,
  LearningCandidate,
  LearningResult,
  LearningRevision,
  LearningSource,
  RevisionDecision,
  RevisionFeedbackSummary,
  RevisionReviewRecord,
} from "@rakazo/core";
import {
  buildEvolutionReviewReport,
  ClientError,
  canActivateRevision,
  feedbackToLearningSources,
  locateAffectedAssets,
  normalizeFeedbackEvents,
  proposeFeedbackEvolution,
  resolveActiveRevision,
  runInventoryRegressionSuite,
  summarizeRevisionFeedback,
} from "@rakazo/core";

const validSourceKinds = new Set<FeedbackSourceKind>([
  "conversation",
  "acceptance",
  "knowledge",
  "inspection",
]);

const selfFeedbackSourceKinds = new Set<FeedbackSourceKind>(["conversation", "knowledge"]);

export type FeedbackSubmissionCaller =
  | {
      kind: "authorized_service";
      serviceId: string;
      actorUserId?: string | null;
    }
  | {
      kind: "self_feedback";
      actorUserId: string;
      subjectUserId?: string;
    }
  | {
      kind: "client";
      actorUserId?: string | null;
    };

export type RecordFeedbackOutcomesInput = {
  caller: FeedbackSubmissionCaller;
  authorizedSourceKinds: readonly FeedbackSourceKind[];
  events: readonly AssetUsageFeedback[];
  existingEvents?: readonly AssetUsageFeedback[];
  targetRevisionIds?: readonly string[];
};

export type RecordFeedbackOutcomesResult = {
  acceptedEvents: AssetUsageFeedback[];
  deduplicatedEventKeys: string[];
  allEvents: AssetUsageFeedback[];
  learningSources: LearningSource[];
  summariesByRevision: Record<string, RevisionFeedbackSummary>;
  ticketlessConversationCorrections: AssetUsageFeedback[];
};

export type PendingEvolutionDraft = FeedbackEvolutionProposal & {
  draftRevision: LearningRevision;
};

export type BuildEvolutionProposalInput = {
  activeRevisions: readonly LearningRevision[];
  feedbackEvents: readonly AssetUsageFeedback[];
  bindings?: readonly AssetBindingImpact[];
  learningSources?: readonly LearningSource[];
  approvedContracts?: readonly ApprovedMcpContract[];
  dependencyIds?: readonly string[];
  extractionReply: unknown;
  replayCasesByAsset?: Readonly<Record<string, readonly CounterexampleCase[]>>;
  evaluationPolicy?: EvaluationPolicy;
};

export type BuildEvolutionProposalResult = {
  affectedAssets: AffectedAsset[];
  compiled: LearningResult;
  proposals: PendingEvolutionDraft[];
  unchangedDecisions: RevisionDecision[];
  activeRevisionMap: Record<string, string>;
  preservedActiveRevisions: LearningRevision[];
};

export type BindingRolloutPolicy = "pin" | "notify" | "auto_compatible";

export type ActivationPolicyHoldReason = "pinned_binding" | "notify_requires_confirmation";

export type EvaluateActivationGateInput = {
  currentActive: LearningRevision;
  candidate?: LearningRevision;
  candidateReview?: RevisionReviewRecord | null;
  evaluationStatus?: CounterexampleReport["status"];
  audienceId?: string;
  requiresReauthorization?: boolean;
  reauthorized?: boolean;
  bindingPolicy?: BindingRolloutPolicy;
  explicitUpgradeConfirmed?: boolean;
};

export type EvaluateActivationGateResult = {
  allowed: boolean;
  switched: boolean;
  activeRevisionId: string;
  activeRevision: LearningRevision;
  candidateRevisionId: string | null;
  blockedReasons: ActivationBlockReason[];
  requiresReauthorization: boolean;
  policyHoldReason: ActivationPolicyHoldReason | null;
};

export type EvolutionFourQuestions = {
  why: EvolutionReviewReport["why"];
  whatChanges: EvolutionReviewReport["whatChanges"];
  impact: EvolutionReviewReport["impact"];
  evidenceGaps: EvolutionReviewReport["evidenceGaps"];
};

export type InventoryOutcomeSummaryItem = {
  id: string;
  scenario: string;
  baselineMaxUnits: number | null;
  candidateMaxUnits: number | null;
  candidateMaterialConclusion: InventoryPlanningOutcome["materialConclusion"];
  candidateCommitmentMode: InventoryPlanningOutcome["commitmentMode"];
};

export type GetEvolutionComparisonInput = {
  baseline: LearningRevision;
  candidate: LearningCandidate;
  decision: RevisionDecision;
  evaluation: CounterexampleReport;
  feedbackEvents?: readonly AssetUsageFeedback[];
  activeRevisions?: readonly LearningRevision[];
  bindings?: readonly AssetBindingImpact[];
  affectedBindings?: readonly string[];
  inventoryRegression?: {
    inputs?: readonly InventoryPlanningInput[];
    policy?: EvaluationPolicy;
    candidateEvaluator?: (input: InventoryPlanningInput) => InventoryPlanningOutcome;
  };
};

export type GetEvolutionComparisonResult = {
  reviewReport: EvolutionReviewReport;
  fourQuestions: EvolutionFourQuestions;
  affectedAssets: AffectedAsset[];
  inventoryBaseline: InventoryRegressionReport;
  inventoryOutcomeSummary: InventoryOutcomeSummaryItem[];
};

function isNonEmptyTrimmed(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function assertAuthorizedCaller(caller: FeedbackSubmissionCaller): void {
  if (caller.kind === "client") {
    throw new ClientError(
      "FORBIDDEN",
      "Untrusted clients cannot record feedback outcomes directly.",
      "UNAUTHORIZED_FEEDBACK_CALLER",
    );
  }
  if (caller.kind === "authorized_service") {
    if (!isNonEmptyTrimmed(caller.serviceId)) {
      throw new ClientError(
        "FORBIDDEN",
        "Authorized service identity is required to record feedback outcomes.",
        "UNAUTHORIZED_FEEDBACK_CALLER",
      );
    }
    return;
  }
  if (!isNonEmptyTrimmed(caller.actorUserId)) {
    throw new ClientError(
      "FORBIDDEN",
      "Actor user identity is required for self feedback.",
      "UNAUTHORIZED_FEEDBACK_CALLER",
    );
  }
  if (caller.subjectUserId !== undefined && caller.subjectUserId !== caller.actorUserId) {
    throw new ClientError(
      "FORBIDDEN",
      "Self feedback can only be submitted for the acting user.",
      "UNAUTHORIZED_FEEDBACK_CALLER",
    );
  }
}

function buildAuthorizedSourceSet(
  authorizedSourceKinds: readonly FeedbackSourceKind[],
): Set<FeedbackSourceKind> {
  const allowed = new Set<FeedbackSourceKind>();
  for (const sourceKind of authorizedSourceKinds) {
    if (!validSourceKinds.has(sourceKind)) {
      throw new ClientError(
        "BAD_REQUEST",
        "Invalid authorized feedback source kind.",
        "INVALID_FEEDBACK_SOURCE_KIND",
      );
    }
    allowed.add(sourceKind);
  }
  return allowed;
}

function assertIncomingEventAllowed(
  event: AssetUsageFeedback,
  caller: FeedbackSubmissionCaller,
  authorizedSources: ReadonlySet<FeedbackSourceKind>,
): void {
  if (event.origin === "synthetic") {
    throw new ClientError(
      "FORBIDDEN",
      "Synthetic feedback events cannot be recorded.",
      "SYNTHETIC_FEEDBACK_FORBIDDEN",
    );
  }
  if (event.origin !== undefined && event.origin !== "original") {
    throw new ClientError(
      "FORBIDDEN",
      "Only original feedback events can be recorded.",
      "NON_ORIGINAL_FEEDBACK_FORBIDDEN",
    );
  }
  if (!authorizedSources.has(event.sourceKind)) {
    throw new ClientError(
      "FORBIDDEN",
      "Feedback source kind is outside current authorization.",
      "UNAUTHORIZED_FEEDBACK_SOURCE",
    );
  }
  if (caller.kind === "self_feedback" && !selfFeedbackSourceKinds.has(event.sourceKind)) {
    throw new ClientError(
      "FORBIDDEN",
      "Self feedback is only permitted for conversation or knowledge sources.",
      "UNAUTHORIZED_FEEDBACK_SOURCE",
    );
  }
}

function collectSummaryRevisionIds(
  events: readonly AssetUsageFeedback[],
  targetRevisionIds?: readonly string[],
): string[] {
  const revisionIds: string[] = [...(targetRevisionIds ?? [])];
  for (const event of events) {
    if (event.usedRevisionId) revisionIds.push(event.usedRevisionId);
    if (event.coUsedRevisionIds) revisionIds.push(...event.coUsedRevisionIds);
  }
  return sortedUnique(revisionIds);
}

export function recordFeedbackOutcomes(
  input: RecordFeedbackOutcomesInput,
): RecordFeedbackOutcomesResult {
  assertAuthorizedCaller(input.caller);
  const authorizedSources = buildAuthorizedSourceSet(input.authorizedSourceKinds);

  for (const event of input.events) {
    assertIncomingEventAllowed(event, input.caller, authorizedSources);
  }

  const existingNormalized = normalizeFeedbackEvents(input.existingEvents ?? []);
  const existingKeys = new Set(existingNormalized.map((event) => event.eventKey));

  const seenIncomingKeys = new Set<string>();
  const duplicateKeys = new Set<string>();
  for (const event of input.events) {
    if (existingKeys.has(event.eventKey) || seenIncomingKeys.has(event.eventKey)) {
      duplicateKeys.add(event.eventKey);
    }
    seenIncomingKeys.add(event.eventKey);
  }

  const incomingNormalized = normalizeFeedbackEvents(input.events);
  const allEvents = normalizeFeedbackEvents([...existingNormalized, ...incomingNormalized]);
  const acceptedEvents = incomingNormalized.filter((event) => !existingKeys.has(event.eventKey));
  const learningSources = feedbackToLearningSources(allEvents);

  const summariesByRevision: Record<string, RevisionFeedbackSummary> = {};
  for (const revisionId of collectSummaryRevisionIds(allEvents, input.targetRevisionIds)) {
    summariesByRevision[revisionId] = summarizeRevisionFeedback(allEvents, revisionId);
  }

  const ticketlessConversationCorrections = allEvents.filter(
    (event) =>
      event.sourceKind === "conversation" &&
      event.eventType === "correction" &&
      event.ticketId === null,
  );

  return {
    acceptedEvents,
    deduplicatedEventKeys: sortedUnique([...duplicateKeys]),
    allEvents,
    learningSources,
    summariesByRevision,
    ticketlessConversationCorrections,
  };
}

function validatePublishedActiveRevisions(
  activeRevisions: readonly LearningRevision[],
): LearningRevision[] {
  if (activeRevisions.length === 0) {
    throw new ClientError(
      "BAD_REQUEST",
      "At least one published active revision is required.",
      "MISSING_ACTIVE_REVISIONS",
    );
  }
  const seenIds = new Set<string>();
  for (const revision of activeRevisions) {
    if (revision.state !== "published") {
      throw new ClientError(
        "CONFLICT",
        "Evolution proposals require published active revisions.",
        "UNPUBLISHED_BASE_REVISION",
      );
    }
    if (seenIds.has(revision.revisionId)) {
      throw new ClientError(
        "CONFLICT",
        "Duplicate active revision identifier in evolution snapshot.",
        "DUPLICATE_ACTIVE_REVISION",
      );
    }
    seenIds.add(revision.revisionId);
  }
  return structuredClone([...activeRevisions]);
}

export function buildEvolutionProposal(
  input: BuildEvolutionProposalInput,
): BuildEvolutionProposalResult {
  const preservedActiveRevisions = validatePublishedActiveRevisions(input.activeRevisions);
  const normalizedEvents = normalizeFeedbackEvents(input.feedbackEvents);
  const affectedAssets = locateAffectedAssets({
    activeRevisions: preservedActiveRevisions,
    feedbackEvents: normalizedEvents,
    bindings: input.bindings,
  });

  const evolution = proposeFeedbackEvolution({
    activeRevisions: preservedActiveRevisions,
    feedbackEvents: normalizedEvents,
    learningSources: input.learningSources,
    approvedContracts: input.approvedContracts,
    dependencyIds: input.dependencyIds,
    extractionReply: input.extractionReply,
    replayCasesByAsset: input.replayCasesByAsset,
    evaluationPolicy: input.evaluationPolicy,
    bindings: input.bindings,
  });

  const proposals: PendingEvolutionDraft[] = evolution.proposals.map((proposal) => ({
    ...proposal,
    draftRevision: {
      revisionId: `${proposal.baseRevisionId}-candidate`,
      state: "draft",
      candidate: proposal.candidate,
    },
  }));

  return {
    affectedAssets,
    compiled: evolution.compiled,
    proposals,
    unchangedDecisions: evolution.unchangedDecisions,
    activeRevisionMap: evolution.activeRevisionMap,
    preservedActiveRevisions,
  };
}

function detectsPermissionOrContractChange(
  currentActive: LearningRevision,
  candidate: LearningRevision,
): boolean {
  const addedDependency = candidate.candidate.dependencyIds.some(
    (dependencyId) => !currentActive.candidate.dependencyIds.includes(dependencyId),
  );
  if (addedDependency) return true;

  if (
    JSON.stringify(currentActive.candidate.contract ?? null) !==
    JSON.stringify(candidate.candidate.contract ?? null)
  ) {
    return true;
  }

  if (
    currentActive.candidate.kind === "mcp" &&
    candidate.candidate.kind === "mcp" &&
    currentActive.candidate.body.contractId !== candidate.candidate.body.contractId
  ) {
    return true;
  }

  return false;
}

export function evaluateActivationGate(
  input: EvaluateActivationGateInput,
): EvaluateActivationGateResult {
  const { currentActive, candidate } = input;
  if (currentActive.state !== "published") {
    throw new ClientError(
      "CONFLICT",
      "Current active revision must be published before evaluating activation.",
      "UNPUBLISHED_ACTIVE_REVISION",
    );
  }

  if (!candidate) {
    const unchanged = resolveActiveRevision({ currentActive });
    return {
      allowed: false,
      switched: unchanged.switched,
      activeRevisionId: unchanged.activeRevisionId,
      activeRevision: unchanged.activeRevision,
      candidateRevisionId: null,
      blockedReasons: unchanged.blockedReasons,
      requiresReauthorization: false,
      policyHoldReason: null,
    };
  }

  const requiresReauthorization =
    input.requiresReauthorization === true ||
    detectsPermissionOrContractChange(currentActive, candidate);

  const resolution = resolveActiveRevision({
    currentActive,
    candidate,
    candidateReview: input.candidateReview ?? null,
    evaluationStatus: input.evaluationStatus,
    audienceId: input.audienceId,
    requiresReauthorization,
    reauthorized: input.reauthorized,
  });

  const activationCheck = canActivateRevision({
    revision: candidate,
    review: input.candidateReview ?? null,
    evaluationStatus: input.evaluationStatus,
    audienceId: input.audienceId,
    requiresReauthorization,
    reauthorized: input.reauthorized,
  });

  if (!activationCheck.allowed || !resolution.switched) {
    return {
      allowed: false,
      switched: false,
      activeRevisionId: currentActive.revisionId,
      activeRevision: currentActive,
      candidateRevisionId: candidate.revisionId,
      blockedReasons: resolution.blockedReasons,
      requiresReauthorization,
      policyHoldReason: null,
    };
  }

  if (input.bindingPolicy === "pin" && input.explicitUpgradeConfirmed !== true) {
    return {
      allowed: false,
      switched: false,
      activeRevisionId: currentActive.revisionId,
      activeRevision: currentActive,
      candidateRevisionId: candidate.revisionId,
      blockedReasons: [],
      requiresReauthorization,
      policyHoldReason: "pinned_binding",
    };
  }

  if (input.bindingPolicy === "notify" && input.explicitUpgradeConfirmed !== true) {
    return {
      allowed: false,
      switched: false,
      activeRevisionId: currentActive.revisionId,
      activeRevision: currentActive,
      candidateRevisionId: candidate.revisionId,
      blockedReasons: [],
      requiresReauthorization,
      policyHoldReason: "notify_requires_confirmation",
    };
  }

  return {
    allowed: true,
    switched: true,
    activeRevisionId: resolution.activeRevisionId,
    activeRevision: resolution.activeRevision,
    candidateRevisionId: candidate.revisionId,
    blockedReasons: [],
    requiresReauthorization,
    policyHoldReason: null,
  };
}

export function getEvolutionComparison(
  input: GetEvolutionComparisonInput,
): GetEvolutionComparisonResult {
  const normalizedEvents = normalizeFeedbackEvents(input.feedbackEvents ?? []);
  const affectedAssets = normalizedEvents.length
    ? locateAffectedAssets({
        activeRevisions: input.activeRevisions ?? [input.baseline],
        feedbackEvents: normalizedEvents,
        bindings: input.bindings,
      })
    : [];

  const bindingIdsFromImpact =
    affectedAssets.find((asset) => asset.revisionId === input.baseline.revisionId)
      ?.affectedBindingIds ?? [];
  const bindingIdsFromList = (input.bindings ?? [])
    .filter((binding) => binding.revisionId === input.baseline.revisionId)
    .map((binding) => binding.bindingId);
  const resolvedAffectedBindings = sortedUnique([
    ...(input.affectedBindings ?? []),
    ...bindingIdsFromImpact,
    ...bindingIdsFromList,
  ]);

  const reviewReport = buildEvolutionReviewReport({
    baseline: input.baseline,
    candidate: input.candidate,
    decision: input.decision,
    evaluation: input.evaluation,
    feedbackEvents: normalizedEvents,
    affectedBindings: resolvedAffectedBindings,
  });

  const inventoryBaseline = runInventoryRegressionSuite(input.inventoryRegression);
  const inventoryOutcomeSummary: InventoryOutcomeSummaryItem[] = inventoryBaseline.cases.map(
    (entry) => ({
      id: entry.id,
      scenario: entry.scenario,
      baselineMaxUnits: entry.baseline.maxUnits,
      candidateMaxUnits: entry.candidate.maxUnits,
      candidateMaterialConclusion: entry.candidate.materialConclusion,
      candidateCommitmentMode: entry.candidate.commitmentMode,
    }),
  );

  return {
    reviewReport,
    fourQuestions: {
      why: reviewReport.why,
      whatChanges: reviewReport.whatChanges,
      impact: reviewReport.impact,
      evidenceGaps: reviewReport.evidenceGaps,
    },
    affectedAssets,
    inventoryBaseline,
    inventoryOutcomeSummary,
  };
}

export function learningEvolutionService() {
  return {
    recordFeedbackOutcomes,
    buildEvolutionProposal,
    evaluateActivationGate,
    getEvolutionComparison,
  };
}
