import { parseLearningResponse } from "./response.js";
import { decideRevision } from "./revision.js";
import { prepareLearningInput } from "./sources.js";
import type {
  LearningCandidate,
  LearningInput,
  LearningProposal,
  LearningResult,
  LearningSource,
} from "./types.js";

function candidateStatus(
  proposal: LearningProposal,
  support: LearningSource[],
  independentCases: number,
): LearningCandidate["status"] {
  if (proposal.kind === "mcp" && !proposal.body.contractId) return "requirement";
  if (proposal.conflictIds.length) return "conflict";
  if (support.some((source) => source.signal === "confirmed")) return "draft";
  if (proposal.kind === "knowledge") {
    return support.some(
      (source) => source.kind === "knowledge" && source.signal === "authoritative",
    )
      ? "draft"
      : "needs_evidence";
  }
  return independentCases < 2 ? "needs_evidence" : "draft";
}

export function compileLearning(input: LearningInput, reply: unknown): LearningResult {
  const { families, contracts, previous, dependencyIds } = prepareLearningInput(input);
  const { proposals, issues } = parseLearningResponse(reply);
  const result: LearningResult = { candidates: [], decisions: [], issues };
  const sources = new Map<string, LearningSource>();
  const familyIds = new Map<string, number>();
  for (const [familyId, family] of families.entries()) {
    for (const source of family) {
      sources.set(source.id, source);
      familyIds.set(source.id, familyId);
    }
  }
  function countCases(support: LearningSource[]) {
    return new Set(support.map((source) => familyIds.get(source.id))).size;
  }

  for (const { index, proposal } of proposals) {
    const parent = previous.get(`${proposal.kind}:${proposal.topicKey}`);
    if (proposal.baseRevisionId !== (parent?.revisionId ?? null)) {
      issues.push({ index, code: "stale_revision" });
      continue;
    }
    const cited = [
      ...proposal.sourceIds,
      ...proposal.conflictIds,
      ...proposal.counterexamples.flatMap((example) => example.sourceIds),
    ];
    if (cited.some((id) => !sources.has(id))) {
      issues.push({ index, code: "unknown_source" });
      continue;
    }
    if (
      cited.some((id) => {
        const source = sources.get(id);
        if (!source) return false;
        if (source.usedRevisionIds?.length) {
          return (
            !proposal.baseRevisionId || !source.usedRevisionIds.includes(proposal.baseRevisionId)
          );
        }
        return Boolean(source.usedRevisionId && source.usedRevisionId !== proposal.baseRevisionId);
      })
    ) {
      issues.push({ index, code: "stale_revision" });
      continue;
    }
    if (
      proposal.dependencyIds.some(
        (id) => !dependencyIds.includes(id) || id === proposal.baseRevisionId,
      )
    ) {
      issues.push({ index, code: "unavailable_dependency" });
      continue;
    }
    const support = proposal.sourceIds.map((id) => sources.get(id)!);
    if (support.some(({ signal }) => signal === "rejected")) {
      issues.push({ index, code: "invalid_support" });
      continue;
    }
    const independentCases = countCases(support);
    const successful = support.filter(
      ({ signal }) => signal === "accepted" || signal === "adopted",
    );
    const correction = parent && support.some(({ signal }) => signal === "correction");
    if (
      (proposal.kind === "skill" || proposal.kind === "agent") &&
      countCases(successful) < 2 &&
      !correction
    ) {
      issues.push({ index, code: "insufficient_evidence" });
      continue;
    }

    let contract = null;
    if (proposal.kind === "mcp" && proposal.body.contractId !== null) {
      contract = contracts.get(proposal.body.contractId) ?? null;
      if (!contract) issues.push({ index, code: "unapproved_contract" });
      if (!correction && countCases(successful) < 2) {
        issues.push({ index, code: "insufficient_evidence" });
        contract = null;
      }
      if (!contract) proposal.body.contractId = null;
    }
    const candidate: LearningCandidate = {
      ...proposal,
      contract,
      independentCases,
      requiresReview: true,
      status: candidateStatus(proposal, support, independentCases),
    };
    const decision = decideRevision(candidate, parent);
    result.decisions.push(decision);
    if (decision.action === "create" || decision.action === "revise")
      result.candidates.push(candidate);
  }
  return result;
}
