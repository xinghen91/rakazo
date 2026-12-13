import { ClientError } from "../primitives/client-error.js";
import type { LearningSource } from "./types.js";
import { hasOnly, isId, isIds, isList, safeText, sortedUnique } from "./validation.js";

export type FeedbackSourceKind = "conversation" | "acceptance" | "knowledge" | "inspection";

export type FeedbackEventType =
  | "exposure"
  | "selected"
  | "installed"
  | "executed"
  | "adopted"
  | "accepted"
  | "rejected"
  | "correction"
  | "withdrawn";

export type FeedbackAttribution =
  | "asset"
  | "model"
  | "input_quality"
  | "interface_fault"
  | "rule_change"
  | "permission_denied";

export type AssetUsageFeedback = {
  id: string;
  eventKey: string;
  sourceKind: FeedbackSourceKind;
  eventType: FeedbackEventType;
  caseKey: string;
  lineageKey?: string;
  usedRevisionId?: string | null;
  coUsedRevisionIds?: readonly string[];
  ticketId?: string | null;
  projectId?: string | null;
  bindingId?: string | null;
  attribution?: FeedbackAttribution;
  origin?: "original" | "derived" | "generated" | "synthetic";
  occurredAt: string;
  summary: string;
  rework?: boolean;
  affectedTerms?: readonly string[];
  counterexample?: {
    when: string;
    expected: string;
  };
};

export type FirstPassAcceptanceMetric = {
  numerator: number;
  denominator: number;
  rate: number | null;
};

export type RevisionFeedbackSummary = {
  revisionId: string;
  totalEvents: number;
  exposureOnlyInstances: number;
  concludedInstances: number;
  firstPassAcceptedInstances: number;
  firstPassAcceptanceRate: FirstPassAcceptanceMetric;
  reworkInstances: number;
  pendingInstances: number;
  withdrawnInstances: number;
  correctionInstances: number;
  conversationCorrections: number;
  attributionBreakdown: Record<FeedbackAttribution, number>;
  coUsedCombinations: string[][];
  triggerEventIds: string[];
};

const feedbackKeys = [
  "id",
  "eventKey",
  "sourceKind",
  "eventType",
  "caseKey",
  "lineageKey",
  "usedRevisionId",
  "coUsedRevisionIds",
  "ticketId",
  "projectId",
  "bindingId",
  "attribution",
  "origin",
  "occurredAt",
  "summary",
  "rework",
  "affectedTerms",
  "counterexample",
] satisfies (keyof AssetUsageFeedback)[];

const sourceKinds = new Set<FeedbackSourceKind>([
  "conversation",
  "acceptance",
  "knowledge",
  "inspection",
]);

const eventTypes = new Set<FeedbackEventType>([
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

const attributions = new Set<FeedbackAttribution>([
  "asset",
  "model",
  "input_quality",
  "interface_fault",
  "rule_change",
  "permission_denied",
]);

const externalAttributions = new Set<FeedbackAttribution>([
  "model",
  "input_quality",
  "interface_fault",
  "permission_denied",
]);

const outcomeTypes = new Set<FeedbackEventType>(["accepted", "adopted", "rejected", "correction"]);
const executionTypes = new Set<FeedbackEventType>(["selected", "installed", "executed"]);

function invalidFeedback(): never {
  throw new ClientError("BAD_REQUEST", "Invalid usage feedback event.", "INVALID_FEEDBACK_EVENT");
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function normalizeSingleEvent(event: AssetUsageFeedback): AssetUsageFeedback {
  if (
    !hasOnly(event, feedbackKeys) ||
    !isId(event.id) ||
    !isId(event.eventKey) ||
    !sourceKinds.has(event.sourceKind) ||
    !eventTypes.has(event.eventType) ||
    !isId(event.caseKey) ||
    (event.lineageKey !== undefined && !isId(event.lineageKey)) ||
    (event.usedRevisionId !== undefined &&
      event.usedRevisionId !== null &&
      !isId(event.usedRevisionId)) ||
    (event.coUsedRevisionIds !== undefined &&
      (!isIds(event.coUsedRevisionIds) || !event.coUsedRevisionIds.length)) ||
    (event.ticketId !== undefined && event.ticketId !== null && !isId(event.ticketId)) ||
    (event.projectId !== undefined && event.projectId !== null && !isId(event.projectId)) ||
    (event.bindingId !== undefined && event.bindingId !== null && !isId(event.bindingId)) ||
    (event.attribution !== undefined && !attributions.has(event.attribution)) ||
    (event.origin !== undefined &&
      !["original", "derived", "generated", "synthetic"].includes(event.origin)) ||
    !isTimestamp(event.occurredAt) ||
    !safeText(event.summary, 4000) ||
    (event.rework !== undefined && typeof event.rework !== "boolean") ||
    (event.affectedTerms !== undefined && !isList(event.affectedTerms, true)) ||
    (event.counterexample !== undefined &&
      (!hasOnly(event.counterexample, ["when", "expected"]) ||
        !safeText(event.counterexample.when) ||
        !safeText(event.counterexample.expected)))
  ) {
    invalidFeedback();
  }
  return {
    id: event.id,
    eventKey: event.eventKey,
    sourceKind: event.sourceKind,
    eventType: event.eventType,
    caseKey: event.caseKey,
    lineageKey: event.lineageKey,
    usedRevisionId: event.usedRevisionId ?? null,
    coUsedRevisionIds: event.coUsedRevisionIds ? sortedUnique(event.coUsedRevisionIds) : undefined,
    ticketId: event.ticketId ?? null,
    projectId: event.projectId ?? null,
    bindingId: event.bindingId ?? null,
    attribution: event.attribution,
    origin: event.origin ?? "original",
    occurredAt: event.occurredAt,
    summary: event.summary,
    rework: event.rework,
    affectedTerms: event.affectedTerms ? sortedUnique(event.affectedTerms) : undefined,
    counterexample: event.counterexample
      ? { when: event.counterexample.when, expected: event.counterexample.expected }
      : undefined,
  };
}

export function participatingRevisionIds(event: AssetUsageFeedback): string[] {
  const ids: string[] = [];
  if (event.usedRevisionId) ids.push(event.usedRevisionId);
  if (event.coUsedRevisionIds) ids.push(...event.coUsedRevisionIds);
  return sortedUnique(ids);
}

export function normalizeFeedbackEvents(
  events: readonly AssetUsageFeedback[],
): AssetUsageFeedback[] {
  const byEventKey = new Map<string, AssetUsageFeedback>();
  const byId = new Map<string, string>();
  for (const raw of events) {
    const normalized = normalizeSingleEvent(raw);
    const existing = byEventKey.get(normalized.eventKey);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(normalized)) {
        throw new ClientError(
          "CONFLICT",
          "Conflicting feedback event for the same event key.",
          "CONFLICTING_FEEDBACK_EVENT",
        );
      }
      continue;
    }
    const existingKeyForId = byId.get(normalized.id);
    if (existingKeyForId && existingKeyForId !== normalized.eventKey) {
      throw new ClientError(
        "CONFLICT",
        "Conflicting feedback event identifier.",
        "CONFLICTING_FEEDBACK_EVENT",
      );
    }
    byEventKey.set(normalized.eventKey, normalized);
    byId.set(normalized.id, normalized.eventKey);
  }
  return [...byEventKey.values()].sort(
    (left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id),
  );
}

export function isRevisionTriggerFeedback(event: AssetUsageFeedback): boolean {
  if (event.origin && event.origin !== "original") return false;
  if (event.attribution && externalAttributions.has(event.attribution)) return false;
  if (event.eventType === "correction" || event.eventType === "rejected") return true;
  if (
    event.sourceKind === "knowledge" &&
    (event.eventType === "accepted" || event.eventType === "adopted")
  ) {
    return true;
  }
  return false;
}

function emptyAttributionCounts(): Record<FeedbackAttribution, number> {
  return {
    asset: 0,
    model: 0,
    input_quality: 0,
    interface_fault: 0,
    rule_change: 0,
    permission_denied: 0,
  };
}

export function summarizeRevisionFeedback(
  events: readonly AssetUsageFeedback[],
  revisionId: string,
): RevisionFeedbackSummary {
  if (!isId(revisionId)) invalidFeedback();
  const normalized = normalizeFeedbackEvents(events);
  const relevant = normalized.filter(
    (event) =>
      (!event.origin || event.origin === "original") &&
      participatingRevisionIds(event).includes(revisionId),
  );

  const roots = new Map<string, string>();
  function root(key: string): string {
    let current = key;
    while (roots.has(current)) current = roots.get(current)!;
    if (current !== key) roots.set(key, current);
    return current;
  }
  for (const event of relevant) {
    const family = root(`lineage:${event.lineageKey ?? event.id}`);
    const instance = root(`case:${event.caseKey}`);
    if (family !== instance) roots.set(family, instance);
  }

  const instances = new Map<string, AssetUsageFeedback[]>();
  const attributionBreakdown = emptyAttributionCounts();
  const comboMap = new Map<string, string[]>();
  const triggerEventIds: string[] = [];
  let conversationCorrections = 0;

  for (const event of relevant) {
    const groupKey = root(`case:${event.caseKey}`);
    const group = instances.get(groupKey) ?? [];
    group.push(event);
    instances.set(groupKey, group);

    if (event.attribution) {
      attributionBreakdown[event.attribution]++;
    } else if (outcomeTypes.has(event.eventType)) {
      attributionBreakdown.asset++;
    }

    const participants = participatingRevisionIds(event);
    if (participants.length > 1) {
      comboMap.set(participants.join(","), participants);
    }

    if (
      event.sourceKind === "conversation" &&
      event.eventType === "correction" &&
      !event.ticketId
    ) {
      conversationCorrections++;
    }

    if (isRevisionTriggerFeedback(event)) {
      triggerEventIds.push(event.id);
    }
  }

  let exposureOnlyInstances = 0;
  let concludedInstances = 0;
  let firstPassAcceptedInstances = 0;
  let reworkInstances = 0;
  let pendingInstances = 0;
  let withdrawnInstances = 0;
  let correctionInstances = 0;

  for (const group of instances.values()) {
    const types = new Set(group.map((item) => item.eventType));
    const hasOutcome = group.some((item) => outcomeTypes.has(item.eventType));
    const hasExecution = group.some((item) => executionTypes.has(item.eventType));
    const hasExposure = types.has("exposure");
    const hasWithdrawn = types.has("withdrawn");
    const hasPositive = types.has("accepted") || types.has("adopted");
    const hasNegative = types.has("rejected") || types.has("correction");
    const hasRework = group.some((item) => item.rework === true) || (hasPositive && hasNegative);

    if (!hasOutcome && !hasExecution && !hasWithdrawn && hasExposure) {
      exposureOnlyInstances++;
      continue;
    }
    if (hasWithdrawn && !hasOutcome) {
      withdrawnInstances++;
      continue;
    }
    if (hasOutcome) {
      concludedInstances++;
      if (hasRework) reworkInstances++;
      if (types.has("correction")) correctionInstances++;
      if (hasPositive && !hasNegative && !hasRework) firstPassAcceptedInstances++;
      continue;
    }
    if (hasExecution) pendingInstances++;
  }

  return {
    revisionId,
    totalEvents: relevant.length,
    exposureOnlyInstances,
    concludedInstances,
    firstPassAcceptedInstances,
    firstPassAcceptanceRate: {
      numerator: firstPassAcceptedInstances,
      denominator: concludedInstances,
      rate: concludedInstances > 0 ? firstPassAcceptedInstances / concludedInstances : null,
    },
    reworkInstances,
    pendingInstances,
    withdrawnInstances,
    correctionInstances,
    conversationCorrections,
    attributionBreakdown,
    coUsedCombinations: [...comboMap.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, combo]) => combo),
    triggerEventIds: sortedUnique(triggerEventIds),
  };
}

function mapFeedbackSignal(event: AssetUsageFeedback): LearningSource["signal"] | null {
  if (event.eventType === "withdrawn") return null;
  if (
    event.sourceKind === "knowledge" &&
    event.attribution === "rule_change" &&
    (event.eventType === "accepted" || event.eventType === "adopted")
  ) {
    return "authoritative";
  }
  switch (event.eventType) {
    case "accepted":
      return "accepted";
    case "adopted":
      return "adopted";
    case "correction":
      return "correction";
    case "rejected":
      return "rejected";
    case "exposure":
      return "exposure";
    case "selected":
    case "installed":
    case "executed":
      return "executed";
  }
}

function mapFeedbackKind(event: AssetUsageFeedback): LearningSource["kind"] {
  switch (event.sourceKind) {
    case "conversation":
      return "conversation";
    case "knowledge":
      return "knowledge";
    case "acceptance":
      return event.ticketId || event.projectId ? "project" : "feedback";
    case "inspection":
      return "feedback";
  }
}

export function feedbackToLearningSources(events: readonly AssetUsageFeedback[]): LearningSource[] {
  const normalized = normalizeFeedbackEvents(events);
  const sources: LearningSource[] = [];
  for (const event of normalized) {
    if (event.attribution && externalAttributions.has(event.attribution)) continue;
    const signal = mapFeedbackSignal(event);
    if (!signal) continue;
    const participants = participatingRevisionIds(event);
    const source: LearningSource = {
      id: event.id,
      kind: mapFeedbackKind(event),
      caseKey: event.caseKey,
      text: event.summary,
      origin: event.origin,
      signal,
    };
    if (event.lineageKey !== undefined) source.lineageKey = event.lineageKey;
    if (participants.length === 1) {
      source.usedRevisionId = participants[0];
    } else if (participants.length > 1) {
      source.usedRevisionIds = participants;
      if (event.usedRevisionId && participants.includes(event.usedRevisionId)) {
        source.usedRevisionId = event.usedRevisionId;
      }
    }
    sources.push(source);
  }
  return sources;
}
