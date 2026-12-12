import { ClientError } from "../primitives/client-error.js";
import type {
  LearningCandidate,
  LearningRevision,
  RevisionChange,
  RevisionDecision,
} from "./types.js";
import { sortedUnique } from "./validation.js";

function evidence(candidate: LearningCandidate) {
  return sortedUnique([
    ...candidate.sourceIds,
    ...candidate.conflictIds,
    ...candidate.counterexamples.flatMap((example) => example.sourceIds),
  ]);
}

function materialFields(candidate: LearningCandidate): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    title: candidate.title,
    scope: candidate.scope,
    exclusions: sortedUnique(candidate.exclusions),
    dependencyIds: sortedUnique(candidate.dependencyIds),
    validFrom: candidate.validFrom,
    validUntil: candidate.validUntil,
    counterexamples: candidate.counterexamples
      .map(({ when, expected }) => ({ when, expected }))
      .sort(
        (left, right) =>
          left.when.localeCompare(right.when) || left.expected.localeCompare(right.expected),
      ),
    conflict: candidate.conflictIds.length > 0,
  };
  for (const [key, value] of Object.entries(candidate.body)) fields[`body.${key}`] = value;
  for (const [key, value] of Object.entries(candidate.contract ?? {}))
    fields[`contract.${key}`] = value;
  return fields;
}

export function decideRevision(
  candidate: LearningCandidate,
  previous?: LearningRevision,
): RevisionDecision {
  const { kind, topicKey, baseRevisionId } = candidate;
  const parent = previous?.candidate;
  if (
    baseRevisionId !== (previous?.revisionId ?? null) ||
    (parent && (parent.kind !== kind || parent.topicKey !== topicKey))
  ) {
    throw new ClientError("CONFLICT", "Learning revision changed.", "STALE_LEARNING_REVISION");
  }

  const priorSources = new Set(parent ? evidence(parent) : []);
  const addedSourceIds = evidence(candidate).filter((id) => !priorSources.has(id));
  const before = parent ? materialFields(parent) : {};
  const after = materialFields(candidate);
  const changes: RevisionChange[] = [];
  for (const field of sortedUnique([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
      changes.push({ field, before: before[field] ?? null, after: after[field] ?? null });
    }
  }
  let action: RevisionDecision["action"] = "create";
  if (previous) {
    if (previous.state === "rejected" && !addedSourceIds.length) action = "skip";
    else if (changes.length) action = "revise";
    else action = addedSourceIds.length ? "evidence" : "skip";
  }
  const requiresReauthorization =
    changes.some(({ field }) => field.startsWith("contract.")) ||
    candidate.dependencyIds.some((id) => !parent?.dependencyIds.includes(id));
  return {
    kind,
    topicKey,
    baseRevisionId,
    action,
    changes,
    addedSourceIds,
    requiresReauthorization,
  };
}
