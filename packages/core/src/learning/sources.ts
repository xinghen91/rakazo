import { ClientError } from "../primitives/client-error.js";
import { readProposal } from "./response.js";
import type {
  ApprovedMcpContract,
  LearningInput,
  LearningRevision,
  LearningSource,
} from "./types.js";
import { hasOnly, isId, isIds, isList, safeText, sortedUnique } from "./validation.js";

function invalidInput(): never {
  throw new ClientError("BAD_REQUEST", "Invalid learning context.", "INVALID_LEARNING_INPUT");
}

const sourceKeys = [
  "id",
  "kind",
  "caseKey",
  "lineageKey",
  "text",
  "origin",
  "signal",
  "usedRevisionId",
  "usedRevisionIds",
] satisfies (keyof LearningSource)[];

function validateSource(source: LearningSource) {
  if (
    !hasOnly(source, sourceKeys) ||
    !isId(source.id) ||
    !["conversation", "knowledge", "project", "feedback"].includes(source.kind) ||
    !isId(source.caseKey) ||
    (source.lineageKey !== undefined && !isId(source.lineageKey)) ||
    (source.usedRevisionId !== undefined && !isId(source.usedRevisionId)) ||
    (source.usedRevisionIds !== undefined &&
      (!isIds(source.usedRevisionIds) || !source.usedRevisionIds.length)) ||
    (source.usedRevisionId !== undefined &&
      source.usedRevisionIds !== undefined &&
      !source.usedRevisionIds.includes(source.usedRevisionId)) ||
    !safeText(source.text, 32000) ||
    (source.origin !== undefined &&
      !["original", "derived", "generated", "synthetic"].includes(source.origin)) ||
    (source.signal !== undefined &&
      ![
        "accepted",
        "adopted",
        "correction",
        "rejected",
        "authoritative",
        "confirmed",
        "exposure",
        "executed",
      ].includes(source.signal))
  ) {
    invalidInput();
  }
}

export function deduplicateSources(sources: readonly LearningSource[]): LearningSource[][] {
  const byId = new Map<string, LearningSource>();
  const roots = new Map<string, string>();
  function root(key: string): string {
    let current = key;
    while (roots.has(current)) current = roots.get(current)!;
    if (current !== key) roots.set(key, current);
    return current;
  }

  for (const source of sources) {
    validateSource(source);
    const existing = byId.get(source.id);
    if (
      existing &&
      sourceKeys.some((key) => JSON.stringify(existing[key]) !== JSON.stringify(source[key]))
    )
      invalidInput();
    byId.set(source.id, source);
    if (source.origin === "synthetic" || source.origin === "generated") continue;
    const family = root(`lineage:${source.lineageKey ?? source.id}`);
    const instance = root(`case:${source.caseKey}`);
    if (family !== instance) roots.set(family, instance);
  }

  const groups = new Map<string, LearningSource[]>();
  for (const id of [...byId.keys()].sort()) {
    const source = byId.get(id)!;
    if (source.origin && source.origin !== "original") continue;
    if (source.signal === "exposure" || source.signal === "executed") continue;
    const key = root(`case:${source.caseKey}`);
    const group = groups.get(key) ?? [];
    group.push(source);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function approvedContract(contract: ApprovedMcpContract): ApprovedMcpContract {
  if (
    !hasOnly(contract, [
      "id",
      "version",
      "approved",
      "tool",
      "inputs",
      "outputs",
      "access",
      "permissions",
      "healthCheck",
      "failures",
    ]) ||
    contract.approved !== true ||
    !isId(contract.id) ||
    !isId(contract.version) ||
    !isId(contract.tool) ||
    !isList(contract.inputs, true) ||
    !isList(contract.outputs) ||
    !["read", "write"].includes(contract.access) ||
    !isIds(contract.permissions) ||
    !contract.permissions.length ||
    !safeText(contract.healthCheck) ||
    !isList(contract.failures) ||
    [contract.healthCheck, ...contract.inputs, ...contract.outputs, ...contract.failures].some(
      (field) => field.includes("://"),
    )
  ) {
    invalidInput();
  }
  return {
    id: contract.id,
    version: contract.version,
    approved: true,
    tool: contract.tool,
    inputs: [...contract.inputs],
    outputs: [...contract.outputs],
    access: contract.access,
    permissions: sortedUnique(contract.permissions),
    healthCheck: contract.healthCheck,
    failures: sortedUnique(contract.failures),
  };
}

function readRevision(revision: LearningRevision): LearningRevision {
  const { revisionId, state, candidate } = revision;
  if (
    !isId(revisionId) ||
    (state !== undefined && !["draft", "published", "rejected"].includes(state))
  ) {
    invalidInput();
  }
  const { independentCases, requiresReview, status, contract, ...fields } = candidate;
  const proposal = readProposal(fields);
  if (
    !proposal ||
    !Number.isSafeInteger(independentCases) ||
    independentCases < 1 ||
    requiresReview !== true ||
    !["draft", "needs_evidence", "requirement", "conflict"].includes(status) ||
    (proposal.kind === "mcp"
      ? proposal.body.contractId !== (contract?.id ?? null)
      : contract !== null)
  ) {
    invalidInput();
  }
  return {
    revisionId,
    state,
    candidate: {
      ...proposal,
      independentCases,
      requiresReview,
      status,
      contract: contract === null ? null : approvedContract(contract),
    },
  };
}

export function prepareLearningInput(input: LearningInput) {
  const families = deduplicateSources(input.sources);
  const contracts = new Map<string, ApprovedMcpContract>();
  for (const contract of input.approvedContracts ?? []) {
    if (contracts.has(contract.id)) invalidInput();
    contracts.set(contract.id, approvedContract(contract));
  }
  const previous = new Map<string, LearningRevision>();
  const revisions = new Set<string>();
  for (const revision of input.previous ?? []) {
    const parsed = readRevision(revision);
    const key = `${parsed.candidate.kind}:${parsed.candidate.topicKey}`;
    if (previous.has(key) || revisions.has(parsed.revisionId)) invalidInput();
    previous.set(key, parsed);
    revisions.add(parsed.revisionId);
  }
  const dependencyIds = input.dependencyIds ?? [];
  if (!isIds(dependencyIds)) invalidInput();
  return { families, contracts, previous, dependencyIds: sortedUnique(dependencyIds) };
}
