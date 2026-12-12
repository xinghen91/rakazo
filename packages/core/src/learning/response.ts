import { isPlainObject } from "../primitives/records.js";
import type {
  LearningCounterexample,
  LearningIssue,
  LearningKind,
  LearningProposal,
} from "./types.js";
import { learningBodyFields } from "./types.js";
import { hasOnly, isDate, isId, isIds, isList, safeText, sortedUnique } from "./validation.js";

const proposalKeys = [
  "kind",
  "topicKey",
  "title",
  "scope",
  "exclusions",
  "sourceIds",
  "conflictIds",
  "dependencyIds",
  "counterexamples",
  "validFrom",
  "validUntil",
  "reason",
  "baseRevisionId",
  "body",
] satisfies (keyof LearningProposal)[];

function validBody(kind: LearningKind, body: unknown): boolean {
  const fields = learningBodyFields[kind];
  if (!hasOnly(body, Object.keys(fields))) return false;
  return Object.entries(fields).every(([field, type]) => {
    const value = body[field];
    if (type === "id|null") return value === null || isId(value);
    if (type === "text") return safeText(value);
    return isList(value, type === "list|empty");
  });
}

function isCounterexample(value: unknown): value is LearningCounterexample {
  return (
    hasOnly(value, ["when", "expected", "sourceIds"]) &&
    safeText(value.when) &&
    safeText(value.expected) &&
    isIds(value.sourceIds) &&
    value.sourceIds.length > 0
  );
}

export function readProposal(value: unknown): LearningProposal | null {
  if (!hasOnly(value, proposalKeys)) return null;
  const {
    kind,
    topicKey,
    title,
    scope,
    exclusions,
    sourceIds,
    conflictIds = [],
    dependencyIds = [],
    counterexamples = [],
    validFrom = null,
    validUntil = null,
    reason,
    baseRevisionId = null,
    body,
  } = value;
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(learningBodyFields, kind) ||
    !isId(topicKey) ||
    !safeText(title, 160) ||
    !safeText(scope) ||
    !isList(exclusions) ||
    !isIds(sourceIds) ||
    !sourceIds.length ||
    !isIds(conflictIds) ||
    conflictIds.some((sourceId) => sourceIds.includes(sourceId)) ||
    !isIds(dependencyIds) ||
    !Array.isArray(counterexamples) ||
    counterexamples.length > 32 ||
    !Array.from(counterexamples).every(isCounterexample) ||
    !isDate(validFrom) ||
    !isDate(validUntil) ||
    (validFrom && validUntil && validUntil <= validFrom) ||
    !safeText(reason) ||
    !(baseRevisionId === null || isId(baseRevisionId)) ||
    !validBody(kind as LearningKind, body)
  ) {
    return null;
  }
  return {
    kind,
    topicKey,
    title,
    scope,
    exclusions: sortedUnique(exclusions),
    sourceIds: sortedUnique(sourceIds),
    conflictIds: sortedUnique(conflictIds),
    dependencyIds: sortedUnique(dependencyIds),
    counterexamples: counterexamples.map(({ when, expected, sourceIds }) => ({
      when,
      expected,
      sourceIds: sortedUnique(sourceIds),
    })),
    validFrom,
    validUntil,
    reason,
    baseRevisionId,
    body: structuredClone(body),
  } as LearningProposal;
}

export function readResponseJson(reply: unknown): unknown {
  if (typeof reply !== "string") return reply;
  if (reply.length > 1_000_000) return null;
  try {
    return JSON.parse(reply);
  } catch {
    return null;
  }
}

export function parseLearningResponse(reply: unknown) {
  const proposals: { index: number; proposal: LearningProposal }[] = [];
  const issues: LearningIssue[] = [];
  const response = readResponseJson(reply);
  if (
    !hasOnly(response, ["candidates"]) ||
    !Array.isArray(response.candidates) ||
    response.candidates.length > 64
  ) {
    issues.push({ index: null, code: reply == null ? "pending_extraction" : "invalid_response" });
    return { proposals, issues };
  }
  const keys = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of response.candidates) {
    if (!isPlainObject(item) || !isId(item.topicKey) || !isId(item.kind)) continue;
    const key = `${item.kind}:${item.topicKey}`;
    if (keys.has(key)) duplicates.add(key);
    keys.add(key);
  }
  for (const [index, item] of response.candidates.entries()) {
    const proposal = readProposal(item);
    if (!proposal) issues.push({ index, code: "invalid_candidate" });
    else if (duplicates.has(`${proposal.kind}:${proposal.topicKey}`)) {
      issues.push({ index, code: "duplicate_candidate" });
    } else proposals.push({ index, proposal });
  }
  return { proposals, issues };
}
