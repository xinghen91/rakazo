import { IsoDate } from "@rakazo/contracts";
import { isValue } from "./contract.js";
import { checkEvidence } from "./evidence.js";
import { preparePlan } from "./plan.js";
import { evaluateRule } from "./rules.js";
import type {
  CoordinationDecision,
  CoordinationEvaluation,
  CoordinationEvidence,
  CoordinationIssue,
  CoordinationNode,
  CoordinationPlan,
  CoordinationState,
  CoordinationValue,
} from "./types.js";

type Proposal = { key: string; evidence: CoordinationEvidence };

/** Only an absolute delivery deadline can gate dispatch. Never interpret a relative
 * instruction against the time a paused plan is opened or resumed. */
export function coordinationDueBlock(due: string | undefined, now = Date.now()) {
  if (due === undefined) return null;
  const parsed = IsoDate.safeParse(due.trim());
  const deadline = parsed.success ? Date.parse(parsed.data) : NaN;
  if (!Number.isFinite(deadline)) return "due_unresolved";
  return now >= deadline ? "due_elapsed" : null;
}

function evaluate(plan: CoordinationPlan, state: CoordinationState, proposal?: Proposal) {
  const { order, rules, needs } = preparePlan(plan);
  const now = Date.now();
  const values = new Map<string, CoordinationValue>();
  for (const fact of plan.facts) {
    const value =
      state.facts && Object.hasOwn(state.facts, fact.key) ? state.facts[fact.key] : fact.value;
    if (isValue(value) && typeof value === fact.type) values.set(fact.key, value);
  }

  const decisions: Record<string, CoordinationDecision> = {};
  const versions = new Map<string, string>();
  function decide(node: CoordinationNode, candidate?: Proposal): CoordinationDecision {
    const current = state.nodes?.[node.key];
    const status = current?.status ?? "pending";
    if (["canceled", "duplicate", "failed", "rejected"].includes(status)) {
      return { status: "rejected", reason: status };
    }
    const predecessors = [...needs.get(node.key)!.keys()];
    const dependencies = predecessors.filter((key) => {
      const decision = decisions[key]!;
      return decision.status !== "accepted" && decision.status !== "skipped";
    });
    if (dependencies.length) return { status: "waiting", reason: "dependencies", dependencies };

    if (node.condition) {
      const { result, ...trace } = evaluateRule(rules.get(node.condition)!, values);
      if (result === null) return { status: "waiting", reason: "unknown_condition", ...trace };
      if (!result) return { status: "skipped", reason: "condition_false", ...trace };
    }
    if (status === "skipped") return { status: "rejected", reason: "unverified_skip" };
    if (current?.approval === "rejected")
      return { status: "rejected", reason: "approval_rejected" };

    let unknown: CoordinationDecision | undefined;
    for (const id of node.guards ?? []) {
      const { result, ...trace } = evaluateRule(rules.get(id)!, values);
      if (result === false) return { status: "rejected", reason: "guard_failed", ...trace };
      if (result === null) unknown ??= { status: "waiting", reason: "unknown_guard", ...trace };
    }
    if (unknown) return unknown;
    const missing = node.inputs?.filter((key) => !values.has(key));
    if (missing?.length) return { status: "waiting", reason: "inputs", missing };
    if (node.approval && current?.approval !== "approved")
      return { status: "waiting", reason: "approval" };

    const pinned = current?.inputVersions;
    if (pinned) {
      const accepted = predecessors.filter((key) => decisions[key]!.status === "accepted");
      const stale = accepted.some((key) => !versions.has(key) || versions.get(key) !== pinned[key]);
      if (stale || Object.keys(pinned).length !== accepted.length) {
        return { status: "rejected", reason: "stale_inputs", dependencies: accepted };
      }
    }

    if (status === "blocked") return { status: "waiting", reason: status };
    if (!candidate && status !== "accepted") {
      if (status === "pending" || status === "ready") {
        const reason = coordinationDueBlock(node.due, now);
        if (reason) return { status: "waiting", reason };
        return { status: "ready", reason: "eligible" };
      }
      return { status: "waiting", reason: status };
    }
    const evidence = candidate ? candidate.evidence : current?.evidence;
    if (
      candidate ||
      evidence !== undefined ||
      current?.expectedVersion !== undefined ||
      node.fields?.length ||
      node.checks?.length ||
      node.criteria?.length ||
      node.independentReview
    ) {
      const issues = checkEvidence(node, evidence, current?.expectedVersion, rules, values);
      if (issues.length) return { status: "rejected", reason: "evidence", issues };
    }
    if (evidence) {
      versions.set(node.key, evidence.version);
      for (const [key, value] of Object.entries(evidence.fields ?? {})) {
        values.set(`${node.key}.${key}`, value);
      }
    }
    return { status: "accepted", reason: "accepted" };
  }

  const evaluation: CoordinationEvaluation = {
    ready: [],
    skipped: [],
    waiting: [],
    rejected: [],
    accepted: [],
    decisions,
    progress: { required: 0, accepted: 0 },
    complete: false,
  };
  for (const node of order) {
    const decision = decide(node, proposal?.key === node.key ? proposal : undefined);
    decisions[node.key] = decision;
    evaluation[decision.status].push(node.key);
    if (node.required === false || decision.status === "skipped") continue;
    evaluation.progress.required++;
    if (decision.status === "accepted") evaluation.progress.accepted++;
  }
  const { accepted, required } = evaluation.progress;
  evaluation.complete = required > 0 && accepted === required;
  return evaluation;
}

export function evaluateCoordinationPlan(
  plan: CoordinationPlan,
  state: CoordinationState = {},
): CoordinationEvaluation {
  return evaluate(plan, state);
}

export function validateCoordinationEvidence(
  plan: CoordinationPlan,
  nodeKey: string,
  evidence: CoordinationEvidence,
  state: CoordinationState = {},
): CoordinationIssue[] {
  const { decisions } = evaluate(plan, state, { key: nodeKey, evidence });
  if (!Object.hasOwn(decisions, nodeKey)) {
    return [{ path: "nodeKey", code: "unknown_node", message: "Unknown evidence target." }];
  }
  const decision = decisions[nodeKey]!;
  if (decision.status === "accepted") return [];
  if (decision.issues) return decision.issues;
  return [
    {
      path: `nodes.${nodeKey}`,
      code: decision.reason,
      message: `Cannot accept this node: ${decision.reason}.`,
      ...(decision.ruleId && { ruleId: decision.ruleId }),
    },
  ];
}
