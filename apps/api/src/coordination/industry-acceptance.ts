import { createHash } from "node:crypto";
import type {
  CoordinationDecision,
  CoordinationDeliveryInput,
  CoordinationPlan,
  CoordinationState,
  CoordinationValue,
} from "@rakazo/core";
import {
  ClientError,
  evaluateCoordinationPlan,
  mergeCoordinationDeliverable,
  validateCoordinationEvidence,
  validateCoordinationPlan,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";

export type NodeAcceptanceFailure = {
  nodeKey: string;
  code: string;
  path: string;
  message: string;
  ruleId?: string;
};

export type NodeAcceptanceItem = {
  nodeKey: string;
  required: boolean;
  status: CoordinationDecision["status"];
  reason: string;
  passed: boolean;
  evidenceVersion: string | null;
  reviewVersion: string | null;
  reviewerId: string | null;
  approvalRequired: string | null;
  approvalStatus: "approved" | "rejected" | "pending" | null;
  failures: NodeAcceptanceFailure[];
};

export type AcceptanceInspectionReport = {
  passed: boolean;
  complete: boolean;
  items: NodeAcceptanceItem[];
  failures: NodeAcceptanceFailure[];
  passedNodeKeys: string[];
  failedNodeKeys: string[];
};

export type PreservedEvidencePin = {
  nodeKey: string;
  version: string;
  ref: string;
  reviewerId: string | null;
};

export type PartialReworkPlan = {
  directReworkNodes: string[];
  downstreamInvalidatedNodes: string[];
  recomputeBranch: string[];
  reusedAcceptedNodes: string[];
  preservedEvidencePins: Record<string, PreservedEvidencePin>;
  nextState: CoordinationState;
};

export type ApprovalReceipt = {
  approvalKey: string;
  approverId: string;
  decision: "approved" | "rejected";
  approvedAt: string;
  reason?: string;
};

export type NodeVersionReference = {
  nodeKey: string;
  output: string;
  round: number;
  runId: string;
  evidenceVersion: string;
  reviewVersion: string;
  reviewerId: string;
  inputVersions: Record<string, string>;
};

type MergeResult = Awaited<ReturnType<typeof mergeCoordinationDeliverable>>;
type ReadyMergeResult = Extract<MergeResult, { receipt: unknown }>;
type DeliveryConflict = MergeResult["conflicts"][number];
type DeliveryMergedItem = ReadyMergeResult["merged"][number];
type DeliveryReceipt = ReadyMergeResult["receipt"];

export type VersionedCoordinationDelivery = {
  deliveryId: string;
  idempotencyKey: string;
  rootTicketId: string;
  planVersion: number;
  factVersion: number;
  factVersionDigest: string;
  deliveryVersion: number;
  publicationKey: string;
  digest: string;
  deliverables: string[];
  nodeVersions: NodeVersionReference[];
  approvals: ApprovalReceipt[];
  merged: DeliveryMergedItem[];
  conflictsResolved: { key: string; nodeKey: string; ref: string }[];
  reusedNodeKeys: string[];
  receipt: DeliveryReceipt;
};

export type VersionedDeliveryStore = {
  get(idempotencyKey: string): VersionedCoordinationDelivery | undefined;
  put(delivery: VersionedCoordinationDelivery): {
    delivery: VersionedCoordinationDelivery;
    deduplicated: boolean;
  };
  list(): VersionedCoordinationDelivery[];
};

export type IndustryAcceptanceDeliveryInput = {
  plan: CoordinationPlan;
  state: CoordinationState;
  rootTicketId: string;
  planVersion: number;
  factVersion: number;
  deliveryVersion: number;
  sources: CoordinationDeliveryInput["sources"];
  previous?: CoordinationDeliveryInput["previous"];
  requireConfirmation?: boolean;
  confirmation?: CoordinationDeliveryInput["confirmation"];
  requiredApprovals?: readonly string[];
  approvalReceipts?: readonly ApprovalReceipt[];
  preservedPins?: Readonly<Record<string, PreservedEvidencePin>>;
  deliveryStore?: VersionedDeliveryStore;
};

export type IndustryAcceptanceDeliveryResult =
  | {
      status: "blocked_for_rework";
      reason:
        | "acceptance_failed"
        | "missing_evidence"
        | "approval_required"
        | "unresolved_conflicts"
        | "invalid_confirmation"
        | "unverified_source"
        | "incomplete";
      inspection: AcceptanceInspectionReport;
      failedNodes: NodeAcceptanceFailure[];
      conflicts: DeliveryConflict[];
      pendingDigest: string | null;
      reworkPlan: PartialReworkPlan | null;
      delivery: null;
    }
  | {
      status: "delivered";
      deduplicated: boolean;
      inspection: AcceptanceInspectionReport;
      delivery: VersionedCoordinationDelivery;
    };

function sha256(value: unknown): string {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

function effectiveFactsSnapshot(
  plan: CoordinationPlan,
  state: CoordinationState,
): [string, string | null, CoordinationValue | null][] {
  return plan.facts.map(({ key, value, unit }) => [
    key,
    unit ?? null,
    state.facts && Object.hasOwn(state.facts, key) ? (state.facts[key] ?? null) : value,
  ]);
}

export function computeFactVersionDigest(
  plan: CoordinationPlan,
  state: CoordinationState,
  factVersion: number,
): string {
  return sha256({ factVersion, facts: effectiveFactsSnapshot(plan, state) });
}

export function createVersionedDeliveryStore(): VersionedDeliveryStore {
  const byKey = new Map<string, VersionedCoordinationDelivery>();
  return {
    get(idempotencyKey: string) {
      return byKey.get(idempotencyKey);
    },
    put(delivery: VersionedCoordinationDelivery) {
      const existing = byKey.get(delivery.idempotencyKey);
      if (existing) {
        return { delivery: existing, deduplicated: true };
      }
      byKey.set(delivery.idempotencyKey, delivery);
      return { delivery, deduplicated: false };
    },
    list() {
      return [...byKey.values()];
    },
  };
}

/** Inspect every node's acceptance conditions, evidence completeness, rules, and approval gates. */
export function inspectNodeAcceptance(
  plan: CoordinationPlan,
  state: CoordinationState,
): AcceptanceInspectionReport {
  const planIssues = validateCoordinationPlan(plan);
  if (planIssues.length > 0) {
    const failures: NodeAcceptanceFailure[] = planIssues.map((issue) => ({
      nodeKey: "plan",
      code: issue.code,
      path: issue.path,
      message: issue.message,
      ...(issue.ruleId ? { ruleId: issue.ruleId } : {}),
    }));
    return {
      passed: false,
      complete: false,
      items: [],
      failures,
      passedNodeKeys: [],
      failedNodeKeys: [],
    };
  }

  const evaluation = evaluateCoordinationPlan(plan, state);
  const items: NodeAcceptanceItem[] = [];
  const failures: NodeAcceptanceFailure[] = [];
  const passedNodeKeys: string[] = [];
  const failedNodeKeys: string[] = [];

  for (const node of plan.nodes) {
    const required = node.required !== false;
    const decision = evaluation.decisions[node.key]!;
    const current = state.nodes?.[node.key];
    const evidence = current?.evidence;
    const nodeFailures: NodeAcceptanceFailure[] = [];

    if (decision.status === "accepted") {
      passedNodeKeys.push(node.key);
    } else if (decision.status === "skipped") {
      // Condition-skipped nodes do not fail acceptance.
    } else if (required) {
      if (decision.issues?.length) {
        for (const issue of decision.issues) {
          nodeFailures.push({
            nodeKey: node.key,
            code: issue.code,
            path: issue.path,
            message: issue.message,
            ...(issue.ruleId ? { ruleId: issue.ruleId } : {}),
          });
        }
      } else if (evidence && decision.status === "rejected") {
        const evidenceIssues = validateCoordinationEvidence(plan, node.key, evidence, state);
        for (const issue of evidenceIssues) {
          nodeFailures.push({
            nodeKey: node.key,
            code: issue.code,
            path: issue.path,
            message: issue.message,
            ...(issue.ruleId ? { ruleId: issue.ruleId } : {}),
          });
        }
      } else if (decision.reason === "approval" || decision.reason === "approval_rejected") {
        nodeFailures.push({
          nodeKey: node.key,
          code: decision.reason === "approval_rejected" ? "approval_rejected" : "approval_required",
          path: `nodes.${node.key}.approval`,
          message:
            decision.reason === "approval_rejected"
              ? `Approval rejected for node ${node.key}.`
              : `Approval ${node.approval ?? node.key} is required before accepting ${node.key}.`,
        });
      } else if (decision.reason === "inputs") {
        nodeFailures.push({
          nodeKey: node.key,
          code: "missing_inputs",
          path: `nodes.${node.key}.inputs`,
          message: `Missing required inputs for ${node.key}: ${(decision.missing ?? []).join(", ")}.`,
        });
      } else if (decision.reason === "guard_failed") {
        nodeFailures.push({
          nodeKey: node.key,
          code: "guard_failed",
          path: `nodes.${node.key}.guards`,
          message: `Guard ${decision.ruleId ?? "unknown"} failed for node ${node.key}.`,
          ...(decision.ruleId ? { ruleId: decision.ruleId } : {}),
        });
      } else if (!evidence) {
        nodeFailures.push({
          nodeKey: node.key,
          code: "missing_evidence",
          path: `nodes.${node.key}.evidence`,
          message: `Node ${node.key} is missing accepted evidence (${decision.reason}).`,
        });
      } else {
        nodeFailures.push({
          nodeKey: node.key,
          code: decision.reason,
          path: `nodes.${node.key}`,
          message: `Node ${node.key} did not pass acceptance (${decision.reason}).`,
          ...(decision.ruleId ? { ruleId: decision.ruleId } : {}),
        });
      }
      failedNodeKeys.push(node.key);
      failures.push(...nodeFailures);
    }

    let approvalStatus: NodeAcceptanceItem["approvalStatus"] = null;
    if (node.approval) {
      if (current?.approval === "approved") approvalStatus = "approved";
      else if (current?.approval === "rejected") approvalStatus = "rejected";
      else approvalStatus = "pending";
    }

    items.push({
      nodeKey: node.key,
      required,
      status: decision.status,
      reason: decision.reason,
      passed: decision.status === "accepted" || decision.status === "skipped" || !required,
      evidenceVersion: evidence?.version ?? null,
      reviewVersion: evidence?.review?.version ?? null,
      reviewerId: evidence?.review?.reviewerId ?? null,
      approvalRequired: node.approval ?? null,
      approvalStatus,
      failures: nodeFailures,
    });
  }

  return {
    passed: evaluation.complete && failures.length === 0,
    complete: evaluation.complete,
    items,
    failures,
    passedNodeKeys,
    failedNodeKeys,
  };
}

/**
 * Plan targeted partial recomputation after rule/evidence rejection.
 * Only failed nodes and their transitive dependents are reset; already accepted sibling
 * branches keep their exact evidence pins for reuse.
 */
export function planPartialRework(
  plan: CoordinationPlan,
  state: CoordinationState,
  failedNodeKeys: readonly string[],
): PartialReworkPlan {
  const nodeMap = new Map(plan.nodes.map((node) => [node.key, node]));
  const directReworkNodes = [...new Set(failedNodeKeys)];
  if (directReworkNodes.length === 0) {
    throw new ClientError(
      "BAD_REQUEST",
      "At least one failed node key is required to plan partial rework.",
      "EMPTY_REWORK_TARGETS",
    );
  }
  for (const key of directReworkNodes) {
    if (!nodeMap.has(key)) {
      throw new ClientError(
        "BAD_REQUEST",
        `Unknown coordination node: ${key}.`,
        "UNKNOWN_REWORK_NODE",
      );
    }
  }

  const dependents = new Map<string, string[]>();
  for (const node of plan.nodes) {
    const deps = new Set<string>(node.needs);
    if (node.parent) deps.add(node.parent);
    for (const dep of deps) {
      const list = dependents.get(dep) ?? [];
      list.push(node.key);
      dependents.set(dep, list);
    }
  }

  const affected = new Set<string>(directReworkNodes);
  const queue = [...directReworkNodes];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of dependents.get(current) ?? []) {
      if (!affected.has(child)) {
        affected.add(child);
        queue.push(child);
      }
    }
  }

  const recomputeBranch = plan.nodes.map((node) => node.key).filter((key) => affected.has(key));
  const directSet = new Set(directReworkNodes);
  const downstreamInvalidatedNodes = recomputeBranch.filter((key) => !directSet.has(key));

  const evaluation = evaluateCoordinationPlan(plan, state);
  const reusedAcceptedNodes: string[] = [];
  const preservedEvidencePins: Record<string, PreservedEvidencePin> = {};

  for (const node of plan.nodes) {
    if (affected.has(node.key)) continue;
    if (evaluation.decisions[node.key]?.status !== "accepted") continue;
    reusedAcceptedNodes.push(node.key);
    const evidence = state.nodes?.[node.key]?.evidence;
    if (evidence) {
      preservedEvidencePins[node.key] = {
        nodeKey: node.key,
        version: evidence.version,
        ref: evidence.ref,
        reviewerId: evidence.review?.reviewerId ?? null,
      };
    }
  }

  const nextNodes: NonNullable<CoordinationState["nodes"]> = {};
  for (const [key, nodeState] of Object.entries(state.nodes ?? {})) {
    if (affected.has(key)) {
      nextNodes[key] = { status: "pending" };
    } else {
      nextNodes[key] = structuredClone(nodeState);
    }
  }
  for (const key of recomputeBranch) {
    if (!nextNodes[key]) nextNodes[key] = { status: "pending" };
  }

  return {
    directReworkNodes,
    downstreamInvalidatedNodes,
    recomputeBranch,
    reusedAcceptedNodes,
    preservedEvidencePins,
    nextState: {
      facts: state.facts ? { ...state.facts } : undefined,
      nodes: nextNodes,
    },
  };
}

function verifyRequiredApprovals(
  plan: CoordinationPlan,
  requiredApprovals: readonly string[] | undefined,
  receipts: readonly ApprovalReceipt[] | undefined,
  state: CoordinationState,
): {
  failures: NodeAcceptanceFailure[];
  approvedReceipts: ApprovalReceipt[];
} {
  const failures: NodeAcceptanceFailure[] = [];
  const byKey = new Map<string, ApprovalReceipt>();
  for (const receipt of receipts ?? []) {
    byKey.set(receipt.approvalKey, receipt);
  }

  const authorIds = new Set(
    Object.values(state.nodes ?? {})
      .map((node) => node.evidence?.authorId)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );

  const required = new Set<string>(requiredApprovals ?? []);
  for (const node of plan.nodes) {
    if (node.required !== false && node.approval) {
      required.add(node.approval);
    }
  }

  const approvedReceipts: ApprovalReceipt[] = [];
  for (const approvalKey of required) {
    const receipt = byKey.get(approvalKey);
    if (!receipt) {
      failures.push({
        nodeKey: "approval",
        code: "approval_required",
        path: `approvals.${approvalKey}`,
        message: `Required approval ${approvalKey} has not been granted.`,
      });
      continue;
    }
    if (receipt.decision !== "approved") {
      failures.push({
        nodeKey: "approval",
        code: "approval_rejected",
        path: `approvals.${approvalKey}`,
        message: `Approval ${approvalKey} was rejected by ${receipt.approverId}.`,
      });
      continue;
    }
    if (authorIds.has(receipt.approverId)) {
      failures.push({
        nodeKey: "approval",
        code: "self_approval_forbidden",
        path: `approvals.${approvalKey}`,
        message: `Approver ${receipt.approverId} cannot approve their own node output.`,
      });
      continue;
    }
    approvedReceipts.push(receipt);
  }

  return { failures, approvedReceipts };
}

function classifyBlockReason(
  failures: readonly NodeAcceptanceFailure[],
  mergeReason?: string,
): Extract<IndustryAcceptanceDeliveryResult, { status: "blocked_for_rework" }>["reason"] {
  if (mergeReason === "unverified_source") return "unverified_source";
  if (
    mergeReason === "invalid_confirmation" ||
    mergeReason === "stale_confirmation" ||
    mergeReason === "rejected"
  ) {
    return "invalid_confirmation";
  }
  if (
    failures.some(
      (item) =>
        item.code === "approval_required" ||
        item.code === "approval_rejected" ||
        item.code === "self_approval_forbidden",
    )
  ) {
    return "approval_required";
  }
  if (
    failures.some(
      (item) =>
        item.code === "missing_evidence" ||
        item.code === "missing_reference" ||
        item.code === "missing_inputs",
    )
  ) {
    return "missing_evidence";
  }
  if (failures.length > 0) return "acceptance_failed";
  return "incomplete";
}

/**
 * Execute full acceptance verification, conflict detection, approval gating, and
 * versioned idempotent delivery assembly across any industry plan.
 */
export async function evaluateAndDeliverCoordination(
  input: IndustryAcceptanceDeliveryInput,
): Promise<IndustryAcceptanceDeliveryResult> {
  const inspection = inspectNodeAcceptance(input.plan, input.state);
  const approvalCheck = verifyRequiredApprovals(
    input.plan,
    input.requiredApprovals,
    input.approvalReceipts,
    input.state,
  );
  const combinedFailures = [...inspection.failures, ...approvalCheck.failures];

  if (!inspection.passed || approvalCheck.failures.length > 0) {
    const reworkTargets = inspection.failedNodeKeys.filter((key) =>
      input.plan.nodes.some((node) => node.key === key),
    );
    return {
      status: "blocked_for_rework",
      reason: classifyBlockReason(combinedFailures),
      inspection,
      failedNodes: combinedFailures,
      conflicts: [],
      pendingDigest: null,
      reworkPlan:
        reworkTargets.length > 0 ? planPartialRework(input.plan, input.state, reworkTargets) : null,
      delivery: null,
    };
  }

  const merged = await mergeCoordinationDeliverable({
    plan: input.plan,
    state: input.state,
    rootTicketId: input.rootTicketId,
    planVersion: input.planVersion,
    deliveryVersion: input.deliveryVersion,
    previous: input.previous,
    sources: input.sources,
    requireConfirmation: input.requireConfirmation,
    confirmation: input.confirmation,
  });

  if (merged.status === "needs_confirmation") {
    const conflictFailures: NodeAcceptanceFailure[] = merged.conflicts.map((conflict) => ({
      nodeKey: conflict.alternatives.map((alt) => alt.nodeKey).join(","),
      code: "unresolved_conflict",
      path: `conflicts.${conflict.key}`,
      message: `Conflict on ${conflict.key} requires explicit human confirmation.`,
    }));
    return {
      status: "blocked_for_rework",
      reason: merged.conflicts.length > 0 ? "unresolved_conflicts" : "approval_required",
      inspection,
      failedNodes: conflictFailures,
      conflicts: merged.conflicts,
      pendingDigest: merged.digest,
      reworkPlan: null,
      delivery: null,
    };
  }

  if (merged.status === "blocked") {
    const unverifiedFailures: NodeAcceptanceFailure[] = merged.checklist
      .filter((entry) => entry.reason === "unverified_source" || entry.status === "rejected")
      .map((entry) => ({
        nodeKey: entry.nodeKey,
        code: entry.reason,
        path: `nodes.${entry.nodeKey}.evidence`,
        message: `Node ${entry.nodeKey} failed source verification (${entry.reason}).`,
      }));
    return {
      status: "blocked_for_rework",
      reason: classifyBlockReason(
        unverifiedFailures,
        unverifiedFailures.some((item) => item.code === "unverified_source")
          ? "unverified_source"
          : merged.reason,
      ),
      inspection,
      failedNodes: unverifiedFailures,
      conflicts: merged.conflicts,
      pendingDigest: null,
      reworkPlan: null,
      delivery: null,
    };
  }

  const factVersionDigest = computeFactVersionDigest(input.plan, input.state, input.factVersion);
  const nodeVersions: NodeVersionReference[] = merged.sources.map((source) => {
    const stateEvidence = input.state.nodes?.[source.nodeKey]?.evidence;
    return {
      nodeKey: source.nodeKey,
      output: source.output,
      round: source.round,
      runId: source.runId,
      evidenceVersion: source.version,
      reviewVersion: stateEvidence?.review?.version ?? source.version,
      reviewerId: source.reviewerId,
      inputVersions: Object.fromEntries(source.inputVersions),
    };
  });

  const versionByNode = new Map(nodeVersions.map((ref) => [ref.nodeKey, ref.evidenceVersion]));
  const reusedNodeKeys = input.plan.nodes
    .map((node) => node.key)
    .filter((key) => {
      const pin = input.preservedPins?.[key];
      return pin ? pin.version === versionByNode.get(key) : false;
    });

  const idempotencyKey = sha256({
    rootTicketId: input.rootTicketId,
    planVersion: input.planVersion,
    factVersion: input.factVersion,
    factVersionDigest,
    deliveryVersion: merged.receipt.deliveryVersion,
    publicationKey: merged.receipt.publicationKey,
  });

  const assembled: VersionedCoordinationDelivery = {
    deliveryId: `delivery-${idempotencyKey.slice(0, 16)}`,
    idempotencyKey,
    rootTicketId: input.rootTicketId,
    planVersion: input.planVersion,
    factVersion: input.factVersion,
    factVersionDigest,
    deliveryVersion: merged.receipt.deliveryVersion,
    publicationKey: merged.receipt.publicationKey,
    digest: merged.digest,
    deliverables: [...merged.deliverables],
    nodeVersions,
    approvals: approvalCheck.approvedReceipts,
    merged: merged.merged,
    conflictsResolved: (merged.confirmation?.selected ?? []).map(({ key, nodeKey, ref }) => ({
      key,
      nodeKey,
      ref,
    })),
    reusedNodeKeys,
    receipt: merged.receipt,
  };

  if (input.deliveryStore) {
    const stored = input.deliveryStore.put(assembled);
    return {
      status: "delivered",
      deduplicated: stored.deduplicated || merged.status === "unchanged",
      inspection,
      delivery: stored.delivery,
    };
  }

  return {
    status: "delivered",
    deduplicated: merged.status === "unchanged",
    inspection,
    delivery: assembled,
  };
}
