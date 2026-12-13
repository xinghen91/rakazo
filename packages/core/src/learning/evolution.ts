import { ClientError } from "../primitives/client-error.js";
import { compileLearning } from "./compile.js";
import type { CounterexampleCase, CounterexampleReport, EvaluationPolicy } from "./evaluation.js";
import { evaluateCounterexamples } from "./evaluation.js";
import type {
  AssetUsageFeedback,
  FeedbackSourceKind,
  RevisionFeedbackSummary,
} from "./feedback.js";
import {
  feedbackToLearningSources,
  isRevisionTriggerFeedback,
  normalizeFeedbackEvents,
  participatingRevisionIds,
  summarizeRevisionFeedback,
} from "./feedback.js";
import { prepareLearningInput } from "./sources.js";
import type {
  ApprovedMcpContract,
  LearningCandidate,
  LearningCounterexample,
  LearningKind,
  LearningResult,
  LearningRevision,
  LearningSource,
  RevisionChange,
  RevisionDecision,
} from "./types.js";
import { hasOnly, isId, isIds, sortedUnique } from "./validation.js";

export type AssetBindingImpact = {
  bindingId: string;
  revisionId: string;
  projectId?: string | null;
  policy?: "pin" | "notify" | "auto_compatible";
};

export type ImpactReason = "direct_usage" | "term_match" | "dependency" | "shared_topic";

export type AffectedAsset = {
  revisionId: string;
  kind: LearningKind;
  topicKey: string;
  reasons: ImpactReason[];
  triggerEventIds: string[];
  viaRevisionIds: string[];
  affectedBindingIds: string[];
};

export type RevisionLifecycleState =
  | "draft"
  | "pending_review"
  | "approved"
  | "published"
  | "rejected"
  | "withdrawn";

export type RevisionReviewRecord = {
  revisionId: string;
  authorUserId: string;
  reviewerUserId: string | null;
  decision: "pending" | "approved" | "rejected" | "request_evidence";
  publishedAt: string | null;
  withdrawnAt?: string | null;
  allowedAudienceIds?: readonly string[];
};

export type ActivationBlockReason =
  | "unreviewed"
  | "self_review_forbidden"
  | "unpublished"
  | "withdrawn"
  | "evaluation_blocked"
  | "reauthorization_required"
  | "outside_approved_audience";

export type ActivationCheckResult =
  | { allowed: true; reasons: [] }
  | { allowed: false; reasons: ActivationBlockReason[] };

export type ActiveRevisionResolution = {
  activeRevisionId: string;
  activeRevision: LearningRevision;
  switched: boolean;
  blockedReasons: ActivationBlockReason[];
};

export type EvolutionReviewReport = {
  kind: LearningKind;
  topicKey: string;
  baseRevisionId: string;
  requiresReview: true;
  requiresReauthorization: boolean;
  lifecycleState: "draft" | "pending_review";
  recommendation: "blocked" | "observe" | "ready_for_review" | "no_change";
  why: {
    reason: string;
    trigger: {
      sourceKinds: FeedbackSourceKind[];
      ticketlessConversation: boolean;
      eventIds: string[];
    };
    addedSourceIds: string[];
    feedbackSummary: RevisionFeedbackSummary | null;
  };
  whatChanges: {
    action: RevisionDecision["action"];
    fieldChanges: RevisionChange[];
    addedCounterexamples: LearningCounterexample[];
    removedCounterexamples: LearningCounterexample[];
    permissionImpact: {
      requiresReauthorization: boolean;
      addedDependencies: string[];
      contractChanged: boolean;
    };
  };
  impact: {
    affectedBindings: string[];
    coUsedCombinations: string[][];
  };
  evidenceGaps: {
    status: CounterexampleReport["status"];
    independentCases: number;
    missingScenarios: string[];
    uncertainCaseIds: string[];
    failedCaseIds: string[];
    hardConstraintFailures: { caseId: string; violations: string[] }[];
  };
  replaySummary: {
    total: number;
    baselinePassed: number;
    candidatePassed: number;
    improved: number;
    regressed: number;
    unchanged: number;
    uncertain: number;
  };
  comparisons: CounterexampleReport["comparisons"];
};

export type FeedbackEvolutionProposal = {
  baseRevisionId: string;
  kind: LearningKind;
  topicKey: string;
  candidate: LearningCandidate;
  decision: RevisionDecision;
  evaluation: CounterexampleReport;
  reviewReport: EvolutionReviewReport;
  activeRevisionId: string;
  pendingReview: true;
};

export type FeedbackEvolutionInput = {
  activeRevisions: readonly LearningRevision[];
  feedbackEvents: readonly AssetUsageFeedback[];
  learningSources?: readonly LearningSource[];
  approvedContracts?: readonly ApprovedMcpContract[];
  dependencyIds?: readonly string[];
  extractionReply: unknown;
  replayCasesByAsset?: Readonly<Record<string, readonly CounterexampleCase[]>>;
  evaluationPolicy?: EvaluationPolicy;
  bindings?: readonly AssetBindingImpact[];
};

export type FeedbackEvolutionResult = {
  affectedAssets: AffectedAsset[];
  compiled: LearningResult;
  proposals: FeedbackEvolutionProposal[];
  unchangedDecisions: RevisionDecision[];
  activeRevisionMap: Record<string, string>;
};

const bindingKeys = [
  "bindingId",
  "revisionId",
  "projectId",
  "policy",
] satisfies (keyof AssetBindingImpact)[];

function validateBindings(bindings: readonly AssetBindingImpact[] = []): AssetBindingImpact[] {
  const seen = new Set<string>();
  const validated: AssetBindingImpact[] = [];
  for (const binding of bindings) {
    if (
      !hasOnly(binding, bindingKeys) ||
      !isId(binding.bindingId) ||
      seen.has(binding.bindingId) ||
      !isId(binding.revisionId) ||
      (binding.projectId !== undefined && binding.projectId !== null && !isId(binding.projectId)) ||
      (binding.policy !== undefined &&
        !["pin", "notify", "auto_compatible"].includes(binding.policy))
    ) {
      throw new ClientError("BAD_REQUEST", "Invalid asset binding.", "INVALID_ASSET_BINDING");
    }
    seen.add(binding.bindingId);
    validated.push({ ...binding });
  }
  return validated;
}

function collectSearchableText(revision: LearningRevision): string {
  const { candidate } = revision;
  const parts: string[] = [
    candidate.topicKey,
    candidate.title,
    candidate.scope,
    ...candidate.exclusions,
    ...candidate.counterexamples.flatMap((example) => [example.when, example.expected]),
  ];
  for (const value of Object.values(candidate.body)) {
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) parts.push(...value);
  }
  if (candidate.contract) {
    parts.push(
      candidate.contract.id,
      candidate.contract.tool,
      ...candidate.contract.inputs,
      ...candidate.contract.outputs,
    );
  }
  return parts.join("\n").toLowerCase();
}

function matchesAffectedTerms(corpus: string, terms: readonly string[] | undefined): boolean {
  if (!terms?.length) return false;
  return terms.some((term) => corpus.includes(term.trim().toLowerCase()));
}

export function locateAffectedAssets(input: {
  activeRevisions: readonly LearningRevision[];
  feedbackEvents: readonly AssetUsageFeedback[];
  bindings?: readonly AssetBindingImpact[];
}): AffectedAsset[] {
  const { previous } = prepareLearningInput({
    sources: [],
    previous: input.activeRevisions,
  });
  const events = normalizeFeedbackEvents(input.feedbackEvents);
  const bindings = validateBindings(input.bindings);

  const activeById = new Map<string, LearningRevision>();
  const byTopic = new Map<string, LearningRevision[]>();
  const dependents = new Map<string, LearningRevision[]>();
  const corpusById = new Map<string, string>();

  for (const revision of previous.values()) {
    activeById.set(revision.revisionId, revision);
    corpusById.set(revision.revisionId, collectSearchableText(revision));

    const siblings = byTopic.get(revision.candidate.topicKey) ?? [];
    siblings.push(revision);
    byTopic.set(revision.candidate.topicKey, siblings);

    for (const dependencyId of revision.candidate.dependencyIds) {
      const list = dependents.get(dependencyId) ?? [];
      list.push(revision);
      dependents.set(dependencyId, list);
    }
  }

  const bindingsByRevision = new Map<string, string[]>();
  for (const binding of bindings) {
    const list = bindingsByRevision.get(binding.revisionId) ?? [];
    list.push(binding.bindingId);
    bindingsByRevision.set(binding.revisionId, list);
  }

  type ImpactRecord = {
    revision: LearningRevision;
    reasons: Set<ImpactReason>;
    triggerEventIds: Set<string>;
    viaRevisionIds: Set<string>;
  };
  const impacts = new Map<string, ImpactRecord>();

  function recordImpact(
    revision: LearningRevision,
    reason: ImpactReason,
    eventId: string,
    viaRevisionId?: string,
  ) {
    let entry = impacts.get(revision.revisionId);
    if (!entry) {
      entry = {
        revision,
        reasons: new Set<ImpactReason>(),
        triggerEventIds: new Set<string>(),
        viaRevisionIds: new Set<string>(),
      };
      impacts.set(revision.revisionId, entry);
    }
    entry.reasons.add(reason);
    entry.triggerEventIds.add(eventId);
    if (viaRevisionId && viaRevisionId !== revision.revisionId) {
      entry.viaRevisionIds.add(viaRevisionId);
    }
  }

  for (const event of events) {
    if (!isRevisionTriggerFeedback(event)) continue;
    const participants = participatingRevisionIds(event);
    const seeds: LearningRevision[] = [];

    if (participants.length > 0) {
      for (const revisionId of participants) {
        const active = activeById.get(revisionId);
        if (!active) continue;
        recordImpact(active, "direct_usage", event.id);
        seeds.push(active);
      }
    } else if (event.affectedTerms?.length) {
      for (const revision of activeById.values()) {
        if (matchesAffectedTerms(corpusById.get(revision.revisionId) ?? "", event.affectedTerms)) {
          recordImpact(revision, "term_match", event.id);
          seeds.push(revision);
        }
      }
    }

    if (!seeds.length) continue;

    const visited = new Set<string>(seeds.map((item) => item.revisionId));
    const queue: LearningRevision[] = [...seeds];

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const sibling of byTopic.get(current.candidate.topicKey) ?? []) {
        if (sibling.revisionId === current.revisionId) continue;
        recordImpact(sibling, "shared_topic", event.id, current.revisionId);
        if (!visited.has(sibling.revisionId)) {
          visited.add(sibling.revisionId);
          queue.push(sibling);
        }
      }
      for (const dependent of dependents.get(current.revisionId) ?? []) {
        recordImpact(dependent, "dependency", event.id, current.revisionId);
        if (!visited.has(dependent.revisionId)) {
          visited.add(dependent.revisionId);
          queue.push(dependent);
        }
      }
    }
  }

  return [...impacts.values()]
    .map((entry) => ({
      revisionId: entry.revision.revisionId,
      kind: entry.revision.candidate.kind,
      topicKey: entry.revision.candidate.topicKey,
      reasons: sortedUnique([...entry.reasons]) as ImpactReason[],
      triggerEventIds: sortedUnique([...entry.triggerEventIds]),
      viaRevisionIds: sortedUnique([...entry.viaRevisionIds]),
      affectedBindingIds: sortedUnique(bindingsByRevision.get(entry.revision.revisionId) ?? []),
    }))
    .sort(
      (left, right) =>
        left.kind.localeCompare(right.kind) ||
        left.topicKey.localeCompare(right.topicKey) ||
        left.revisionId.localeCompare(right.revisionId),
    );
}

export function canActivateRevision(input: {
  revision: LearningRevision;
  review: RevisionReviewRecord | null;
  evaluationStatus?: CounterexampleReport["status"];
  audienceId?: string;
  requiresReauthorization?: boolean;
  reauthorized?: boolean;
}): ActivationCheckResult {
  const { revision, review, evaluationStatus, audienceId, requiresReauthorization, reauthorized } =
    input;
  if (review && review.revisionId !== revision.revisionId) {
    throw new ClientError(
      "CONFLICT",
      "Review record does not match candidate revision.",
      "MISMATCHED_REVISION_REVIEW",
    );
  }
  if (
    review &&
    (!isId(review.revisionId) ||
      !isId(review.authorUserId) ||
      (review.reviewerUserId !== null && !isId(review.reviewerUserId)) ||
      (review.allowedAudienceIds !== undefined && !isIds(review.allowedAudienceIds)))
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid revision review record.",
      "INVALID_REVIEW_RECORD",
    );
  }

  const reasons: ActivationBlockReason[] = [];
  if (review?.decision !== "approved" || !review.reviewerUserId) {
    reasons.push("unreviewed");
  }
  if (review?.reviewerUserId && review.reviewerUserId === review.authorUserId) {
    reasons.push("self_review_forbidden");
  }
  if (!review?.publishedAt || revision.state !== "published") {
    reasons.push("unpublished");
  }
  if (review?.withdrawnAt) {
    reasons.push("withdrawn");
  }
  if (evaluationStatus === "blocked") {
    reasons.push("evaluation_blocked");
  }
  if (requiresReauthorization && !reauthorized) {
    reasons.push("reauthorization_required");
  }
  if (
    review?.allowedAudienceIds !== undefined &&
    (!audienceId || !review.allowedAudienceIds.includes(audienceId))
  ) {
    reasons.push("outside_approved_audience");
  }

  if (reasons.length === 0) return { allowed: true, reasons: [] };
  return { allowed: false, reasons };
}

export function resolveActiveRevision(input: {
  currentActive: LearningRevision;
  candidate?: LearningRevision;
  candidateReview?: RevisionReviewRecord | null;
  evaluationStatus?: CounterexampleReport["status"];
  audienceId?: string;
  requiresReauthorization?: boolean;
  reauthorized?: boolean;
}): ActiveRevisionResolution {
  const {
    currentActive,
    candidate,
    candidateReview = null,
    evaluationStatus,
    audienceId,
    requiresReauthorization,
    reauthorized,
  } = input;

  if (!candidate) {
    return {
      activeRevisionId: currentActive.revisionId,
      activeRevision: currentActive,
      switched: false,
      blockedReasons: [],
    };
  }

  if (
    candidate.candidate.kind !== currentActive.candidate.kind ||
    candidate.candidate.topicKey !== currentActive.candidate.topicKey
  ) {
    throw new ClientError(
      "CONFLICT",
      "Candidate revision belongs to a different asset.",
      "MISMATCHED_ASSET_REVISION",
    );
  }

  const check = canActivateRevision({
    revision: candidate,
    review: candidateReview,
    evaluationStatus,
    audienceId,
    requiresReauthorization,
    reauthorized,
  });
  if (!check.allowed) {
    return {
      activeRevisionId: currentActive.revisionId,
      activeRevision: currentActive,
      switched: false,
      blockedReasons: check.reasons,
    };
  }

  return {
    activeRevisionId: candidate.revisionId,
    activeRevision: candidate,
    switched: true,
    blockedReasons: [],
  };
}

function counterexampleKey(example: LearningCounterexample): string {
  return `${example.when}\0${example.expected}`;
}

export function buildEvolutionReviewReport(input: {
  baseline: LearningRevision;
  candidate: LearningCandidate;
  decision: RevisionDecision;
  evaluation: CounterexampleReport;
  feedbackEvents?: readonly AssetUsageFeedback[];
  affectedBindings?: readonly string[];
}): EvolutionReviewReport {
  const { baseline, candidate, decision, evaluation, affectedBindings = [] } = input;
  if (
    decision.baseRevisionId !== baseline.revisionId ||
    decision.kind !== candidate.kind ||
    decision.topicKey !== candidate.topicKey
  ) {
    throw new ClientError(
      "CONFLICT",
      "Revision decision does not match baseline and candidate.",
      "MISMATCHED_EVOLUTION_REPORT",
    );
  }

  const normalizedEvents = input.feedbackEvents
    ? normalizeFeedbackEvents(input.feedbackEvents)
    : [];
  const feedbackSummary = normalizedEvents.length
    ? summarizeRevisionFeedback(normalizedEvents, baseline.revisionId)
    : null;

  const citedSet = new Set([
    ...candidate.sourceIds,
    ...candidate.conflictIds,
    ...candidate.counterexamples.flatMap((item) => item.sourceIds),
  ]);
  const triggerEvents = normalizedEvents.filter(
    (event) => citedSet.has(event.id) || feedbackSummary?.triggerEventIds.includes(event.id),
  );
  const sourceKinds = sortedUnique(
    triggerEvents.map((event) => event.sourceKind),
  ) as FeedbackSourceKind[];
  const ticketlessConversation = triggerEvents.some(
    (event) =>
      event.sourceKind === "conversation" && event.eventType === "correction" && !event.ticketId,
  );

  const baselineCounterexamples = new Map(
    baseline.candidate.counterexamples.map((item) => [counterexampleKey(item), item]),
  );
  const candidateCounterexamples = new Map(
    candidate.counterexamples.map((item) => [counterexampleKey(item), item]),
  );
  const addedCounterexamples = [...candidateCounterexamples.entries()]
    .filter(([key]) => !baselineCounterexamples.has(key))
    .map(([, item]) => item);
  const removedCounterexamples = [...baselineCounterexamples.entries()]
    .filter(([key]) => !candidateCounterexamples.has(key))
    .map(([, item]) => item);

  const addedDependencies = candidate.dependencyIds.filter(
    (id) => !baseline.candidate.dependencyIds.includes(id),
  );
  const contractChanged = decision.changes.some(({ field }) => field.startsWith("contract."));

  let baselinePassed = 0;
  let candidatePassed = 0;
  let improved = 0;
  let regressed = 0;
  let unchanged = 0;
  let uncertain = 0;
  const uncertainCaseIds: string[] = [];
  const failedCaseIds: string[] = [];
  const hardConstraintFailures: { caseId: string; violations: string[] }[] = [];

  for (const comparison of evaluation.comparisons) {
    if (comparison.baseline.verdict === "pass") baselinePassed++;
    if (comparison.candidate.verdict === "pass") candidatePassed++;
    if (comparison.change === "improved") improved++;
    else if (comparison.change === "regressed") regressed++;
    else if (comparison.change === "unchanged") unchanged++;
    else {
      uncertain++;
      uncertainCaseIds.push(comparison.id);
    }
    if (comparison.candidate.verdict === "fail") {
      failedCaseIds.push(comparison.id);
    }
    if (comparison.candidate.violations.length > 0) {
      hardConstraintFailures.push({
        caseId: comparison.id,
        violations: [...comparison.candidate.violations],
      });
    }
  }

  let recommendation: EvolutionReviewReport["recommendation"];
  if (decision.action === "skip" || decision.action === "evidence") {
    recommendation = "no_change";
  } else if (evaluation.status === "blocked") {
    recommendation = "blocked";
  } else if (evaluation.status === "review") {
    recommendation = "ready_for_review";
  } else {
    recommendation = "observe";
  }

  return {
    kind: candidate.kind,
    topicKey: candidate.topicKey,
    baseRevisionId: baseline.revisionId,
    requiresReview: true,
    requiresReauthorization: decision.requiresReauthorization,
    lifecycleState:
      decision.action === "revise" && evaluation.status !== "blocked" ? "pending_review" : "draft",
    recommendation,
    why: {
      reason: candidate.reason,
      trigger: {
        sourceKinds,
        ticketlessConversation,
        eventIds: sortedUnique(triggerEvents.map((event) => event.id)),
      },
      addedSourceIds: [...decision.addedSourceIds],
      feedbackSummary,
    },
    whatChanges: {
      action: decision.action,
      fieldChanges: decision.changes.map((change) => ({ ...change })),
      addedCounterexamples,
      removedCounterexamples,
      permissionImpact: {
        requiresReauthorization: decision.requiresReauthorization,
        addedDependencies,
        contractChanged,
      },
    },
    impact: {
      affectedBindings: sortedUnique(affectedBindings),
      coUsedCombinations: feedbackSummary?.coUsedCombinations ?? [],
    },
    evidenceGaps: {
      status: evaluation.status,
      independentCases: evaluation.independentCases,
      missingScenarios: [...evaluation.missingScenarios],
      uncertainCaseIds,
      failedCaseIds,
      hardConstraintFailures,
    },
    replaySummary: {
      total: evaluation.comparisons.length,
      baselinePassed,
      candidatePassed,
      improved,
      regressed,
      unchanged,
      uncertain,
    },
    comparisons: evaluation.comparisons,
  };
}

export function proposeFeedbackEvolution(input: FeedbackEvolutionInput): FeedbackEvolutionResult {
  const normalizedEvents = normalizeFeedbackEvents(input.feedbackEvents);
  const affectedAssets = locateAffectedAssets({
    activeRevisions: input.activeRevisions,
    feedbackEvents: normalizedEvents,
    bindings: input.bindings,
  });

  const affectedByEvent = new Map<string, string[]>();
  const affectedByRevision = new Map<string, AffectedAsset>();
  for (const asset of affectedAssets) {
    affectedByRevision.set(asset.revisionId, asset);
    for (const eventId of asset.triggerEventIds) {
      const list = affectedByEvent.get(eventId) ?? [];
      list.push(asset.revisionId);
      affectedByEvent.set(eventId, list);
    }
  }

  const activeRevisionIds = new Set(input.activeRevisions.map((item) => item.revisionId));
  const derivedSources = feedbackToLearningSources(normalizedEvents).map((source) => {
    const impacted = affectedByEvent.get(source.id);
    if (!impacted?.length) return source;
    const hasActiveSingle = source.usedRevisionId && activeRevisionIds.has(source.usedRevisionId);
    const hasActiveGroup =
      source.usedRevisionIds?.some((revisionId) => activeRevisionIds.has(revisionId)) ?? false;
    if (!hasActiveSingle && !hasActiveGroup) return source;
    const mergedIds = sortedUnique([
      ...(source.usedRevisionId ? [source.usedRevisionId] : []),
      ...(source.usedRevisionIds ?? []),
      ...impacted,
    ]);
    return mergedIds.length > 1
      ? { ...source, usedRevisionIds: mergedIds }
      : { ...source, usedRevisionId: mergedIds[0] };
  });

  const mergedSources: LearningSource[] = [...(input.learningSources ?? []), ...derivedSources];
  const compiled = compileLearning(
    {
      sources: mergedSources,
      approvedContracts: input.approvedContracts,
      dependencyIds: input.dependencyIds,
      previous: input.activeRevisions,
    },
    input.extractionReply,
  );

  const activeByKey = new Map<string, LearningRevision>();
  const activeRevisionMap: Record<string, string> = {};
  for (const revision of input.activeRevisions) {
    const key = `${revision.candidate.kind}:${revision.candidate.topicKey}`;
    activeByKey.set(key, revision);
    activeRevisionMap[key] = revision.revisionId;
  }

  const candidateByKey = new Map<string, LearningCandidate>();
  for (const candidate of compiled.candidates) {
    candidateByKey.set(`${candidate.kind}:${candidate.topicKey}`, candidate);
  }

  const proposals: FeedbackEvolutionProposal[] = [];
  const unchangedDecisions: RevisionDecision[] = [];

  for (const decision of compiled.decisions) {
    const key = `${decision.kind}:${decision.topicKey}`;
    if (decision.action === "evidence" || decision.action === "skip") {
      unchangedDecisions.push(decision);
      continue;
    }
    if (decision.action !== "revise") continue;
    const baseline = activeByKey.get(key);
    const candidate = candidateByKey.get(key);
    if (!baseline || !candidate) continue;

    const replayCases =
      input.replayCasesByAsset?.[key] ?? input.replayCasesByAsset?.[baseline.revisionId] ?? [];
    const evaluation = evaluateCounterexamples(replayCases, input.evaluationPolicy);
    const affected = affectedByRevision.get(baseline.revisionId);
    const reviewReport = buildEvolutionReviewReport({
      baseline,
      candidate,
      decision,
      evaluation,
      feedbackEvents: normalizedEvents,
      affectedBindings: affected?.affectedBindingIds ?? [],
    });

    const pendingDraftRevision: LearningRevision = {
      revisionId: `${baseline.revisionId}-candidate`,
      state: "draft",
      candidate,
    };
    const resolution = resolveActiveRevision({
      currentActive: baseline,
      candidate: pendingDraftRevision,
      candidateReview: null,
      evaluationStatus: evaluation.status,
      requiresReauthorization: decision.requiresReauthorization,
    });

    proposals.push({
      baseRevisionId: baseline.revisionId,
      kind: candidate.kind,
      topicKey: candidate.topicKey,
      candidate,
      decision,
      evaluation,
      reviewReport,
      activeRevisionId: resolution.activeRevisionId,
      pendingReview: true,
    });
  }

  return {
    affectedAssets,
    compiled,
    proposals,
    unchangedDecisions,
    activeRevisionMap,
  };
}
