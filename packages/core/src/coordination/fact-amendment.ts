import { ClientError } from "../primitives/client-error.js";
import { isPlainObject } from "../primitives/records.js";
import { CoordinationPlanError, isValue } from "./contract.js";
import { evaluateCoordinationPlan } from "./evaluate.js";
import { preparePlan } from "./plan.js";
import type {
  CoordinationExpression,
  CoordinationPlan,
  CoordinationState,
  CoordinationValue,
} from "./types.js";

/** Server snapshot under the draft lock. Include every assignment, even if its Run is gone. */
export type FactAmendmentSnapshot = {
  plan: CoordinationPlan;
  planVersion: number;
  /** Starts at zero. Independent of the plan version and predecessor evidence pins. */
  factVersion: number;
  state: CoordinationState;
  assignments: readonly { nodeKey: string }[];
};

export type FactAmendment = {
  key: string;
  value: CoordinationValue;
  unit?: string;
};

export type FactAmendmentRequest = {
  planVersion: number;
  factVersion: number;
  changes: readonly FactAmendment[];
};

function invalid(path: string, code: string, message: string): never {
  throw new CoordinationPlanError([{ path, code, message }]);
}

function matches(
  value: unknown,
  type: CoordinationPlan["facts"][number]["type"],
): value is CoordinationValue {
  return (
    isValue(value) && typeof value === type && !(typeof value === "string" && value.includes("\0"))
  );
}

function readsChange(expr: CoordinationExpression, changed: ReadonlySet<string>): boolean {
  if (typeof expr !== "object") return false;
  if ("fact" in expr) return changed.has(expr.fact);
  return "op" in expr && expr.args.some((arg) => readsChange(arg, changed));
}

/** Plan a single atomic supplement. The returned facts belong in state.facts, never in
 * the hashed plan. newlyReady is a decision delta, not authorization to wake a Run. */
export function planFactAmendment(snapshot: FactAmendmentSnapshot, request: FactAmendmentRequest) {
  const { planVersion, factVersion, state, assignments } = snapshot;
  if (
    !isPlainObject(request) ||
    Object.keys(request).some((key) => !["planVersion", "factVersion", "changes"].includes(key)) ||
    !Array.isArray(request.changes) ||
    !request.changes.length ||
    request.changes.length > 256
  )
    invalid("changes", "invalid_shape", "Supply one batch of fact values.");
  if (
    !Number.isSafeInteger(planVersion) ||
    planVersion < 1 ||
    !Number.isSafeInteger(factVersion) ||
    factVersion < 0 ||
    request.planVersion !== planVersion ||
    request.factVersion !== factVersion
  )
    throw new ClientError(
      "CONFLICT",
      "Reload the current plan and facts.",
      "COORDINATION_FACT_VERSION",
    );

  const { plan, order, needs } = preparePlan(snapshot.plan);
  const declared = new Map(plan.facts.map((fact) => [fact.key, fact]));
  const facts: Record<string, CoordinationValue> = {};
  if (state.facts !== undefined && !isPlainObject(state.facts))
    invalid("state.facts", "invalid_snapshot", "Expected saved fact values by key.");
  for (const [key, value] of Object.entries(state.facts ?? {})) {
    const fact = declared.get(key);
    if (
      !fact ||
      (fact.value !== null && value !== fact.value) ||
      (value !== null && !matches(value, fact.type))
    )
      invalid("state.facts", "invalid_snapshot", "The saved facts do not match this plan.");
    if (value !== null) facts[key] = value;
  }

  const seen = new Set<string>();
  const changed = new Set<string>();
  for (const [index, change] of request.changes.entries()) {
    const at = `changes[${index}]`;
    if (
      !isPlainObject(change) ||
      Object.keys(change).some((key) => !["key", "value", "unit"].includes(key))
    )
      invalid(at, "invalid_shape", "Supply only a fact key, value and its declared unit.");
    const { key, value, unit } = change;
    if (typeof key !== "string")
      invalid(`${at}.key`, "unknown_fact", "Choose a fact declared by the plan.");
    const fact = declared.get(key);
    if (!fact) invalid(`${at}.key`, "unknown_fact", "Choose a fact declared by the plan.");
    if (seen.has(key)) invalid(`${at}.key`, "duplicate", "Supply each fact only once.");
    seen.add(key);
    if (unit !== fact.unit)
      invalid(`${at}.unit`, "unit_mismatch", "Use the exact unit declared by the plan.");
    if (!matches(value, fact.type))
      invalid(`${at}.value`, "type_mismatch", `Supply a valid ${fact.type} value.`);
    const previous = facts[key] ?? fact.value;
    if (previous === value) continue;
    if (previous !== null)
      invalid(`${at}.value`, "fact_already_set", "Revise the plan to change an existing value.");
    facts[key] = value;
    changed.add(key);
  }

  // Include acceptance checks and every operand, even a short-circuited condition.
  const rules = new Set(
    plan.rules.filter((rule) => readsChange(rule.test, changed)).map((rule) => rule.id),
  );
  const direct: string[] = [];
  const affected = new Set<string>();
  for (const node of order) {
    if (
      node.inputs?.some((key) => changed.has(key)) ||
      (node.condition && rules.has(node.condition)) ||
      node.guards?.some((id) => rules.has(id)) ||
      node.checks?.some((id) => rules.has(id))
    ) {
      direct.push(node.key);
      affected.add(node.key);
    } else if ([...needs.get(node.key)!.keys()].some((key) => affected.has(key))) {
      affected.add(node.key);
    }
  }

  const assigned = new Set(assignments.map((item) => item.nodeKey));
  const locked = [...affected].filter((key) => {
    const current = state.nodes?.[key];
    if (assigned.has(key)) return true;
    if (!current) return false;
    return (
      !["pending", "ready", "blocked"].includes(current.status) ||
      current.inputVersions !== undefined ||
      current.evidence !== undefined ||
      current.expectedVersion !== undefined ||
      current.approval !== undefined
    );
  });
  if (locked.length)
    throw new ClientError(
      "CONFLICT",
      "These inputs are already bound to work or a decision.",
      "COORDINATION_FACT_LOCKED",
      { details: { locked, affected: [...affected] } },
    );

  const nextVersion = factVersion + (changed.size ? 1 : 0);
  if (!Number.isSafeInteger(nextVersion))
    invalid("factVersion", "invalid_version", "Cannot advance the fact version.");
  const before = evaluateCoordinationPlan(plan, state);
  const after = evaluateCoordinationPlan(plan, { ...state, facts });
  return {
    planVersion,
    factVersion: nextVersion,
    facts,
    changedKeys: plan.facts.filter(({ key }) => changed.has(key)).map(({ key }) => key),
    direct,
    affected: [...affected],
    newlyReady: after.ready.filter(
      (key) => affected.has(key) && before.decisions[key]?.status !== "ready",
    ),
  };
}
