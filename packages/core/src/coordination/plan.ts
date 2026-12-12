import { CoordinationPlanError, readPlan } from "./contract.js";
import { inspectRule } from "./rules.js";
import type {
  CoordinationField,
  CoordinationIssue,
  CoordinationNode,
  CoordinationPlan,
} from "./types.js";

type Edges = Map<string, Map<string, string>>;

function topologicalOrder(edges: Edges, issues: CoordinationIssue[], code: string) {
  const visited = new Set<string>();
  const active = new Map<string, number>();
  const stack: string[] = [];
  const order: string[] = [];

  function visit(key: string) {
    if (visited.has(key)) return;
    active.set(key, stack.length);
    stack.push(key);
    for (const [dependency, path] of edges.get(key)!) {
      const start = active.get(dependency);
      if (start !== undefined) {
        const cycle = [...stack.slice(start), dependency].join(" → ");
        issues.push({ code, path, message: `Cycle: ${cycle}.` });
      } else if (!edges.has(dependency)) {
        issues.push({ code: "unknown_node", path, message: `Unknown node ${dependency}.` });
      } else {
        visit(dependency);
      }
    }
    stack.pop();
    active.delete(key);
    visited.add(key);
    order.push(key);
  }

  for (const key of edges.keys()) visit(key);
  return order;
}

function dependencies(nodes: CoordinationNode[], issues: CoordinationIssue[]) {
  const parents: Edges = new Map();
  const needs: Edges = new Map();
  const byKey = new Map<string, CoordinationNode>();
  for (const [index, node] of nodes.entries()) {
    const path = `nodes[${index}]`;
    if (byKey.has(node.key)) {
      issues.push({
        code: "duplicate",
        path: `${path}.key`,
        message: `Duplicate node ${node.key}.`,
      });
    }
    byKey.set(node.key, node);
    parents.set(node.key, new Map(node.parent ? [[node.parent, `${path}.parent`]] : []));
    needs.set(node.key, new Map(node.needs.map((key, pos) => [key, `${path}.needs[${pos}]`])));
    if (node.independentReview && (node.condition || node.required === false)) {
      issues.push({
        code: "skippable_review",
        path: `${path}.${node.condition ? "condition" : "required"}`,
        message: "Independent review must be required and unconditional.",
      });
    }
  }
  for (const [index, child] of nodes.entries()) {
    if (child.parent && child.required !== false && byKey.get(child.parent)?.joinChildren) {
      const waits = needs.get(child.parent)!;
      if (!waits.has(child.key)) waits.set(child.key, `nodes[${index}].parent`);
    }
  }
  topologicalOrder(parents, issues, "parent_cycle");
  const order = topologicalOrder(needs, issues, "dependency_cycle").map((key) => byKey.get(key)!);
  return { needs, order };
}

function checkRules(plan: CoordinationPlan, needs: Edges, issues: CoordinationIssue[]) {
  const fields = new Map<string, CoordinationField>(plan.facts.map((fact) => [fact.key, fact]));
  for (const node of plan.nodes) {
    for (const field of node.fields ?? []) fields.set(`${node.key}.${field.key}`, field);
  }
  const sources = new Map<string, Set<string>>();
  for (const [index, rule] of plan.rules.entries()) {
    const path = `rules[${index}]`;
    if (sources.has(rule.id)) {
      issues.push({ code: "duplicate", path: `${path}.id`, message: `Duplicate rule ${rule.id}.` });
    }
    sources.set(rule.id, inspectRule(rule, `${path}.test`, fields, issues));
  }
  const used = new Set<string>();
  for (const [index, node] of plan.nodes.entries()) {
    const path = `nodes[${index}]`;
    for (const [pos, input] of (node.inputs ?? []).entries()) {
      if (!fields.has(input)) {
        issues.push({
          code: "unknown_fact",
          path: `${path}.inputs[${pos}]`,
          message: `Unknown fact ${input}.`,
        });
      }
    }
    function bind(ruleId: string, location: string, check = false) {
      const producers = sources.get(ruleId);
      if (!producers) {
        issues.push({
          code: "unknown_rule",
          path: location,
          ruleId,
          message: `Unknown rule ${ruleId}.`,
        });
        return;
      }
      used.add(ruleId);
      for (const producer of producers) {
        if ((check && node.key === producer) || needs.get(node.key)!.has(producer)) continue;
        issues.push({
          code: "undeclared_dependency",
          path: location,
          ruleId,
          message: `Rule ${ruleId} needs output from ${producer} outside this node's inputs.`,
        });
      }
    }
    if (node.condition) bind(node.condition, `${path}.condition`);
    for (const [pos, id] of (node.guards ?? []).entries()) bind(id, `${path}.guards[${pos}]`);
    for (const [pos, id] of (node.checks ?? []).entries()) bind(id, `${path}.checks[${pos}]`, true);
  }
  for (const [index, rule] of plan.rules.entries()) {
    if (!used.has(rule.id)) {
      issues.push({
        code: "unused_rule",
        path: `rules[${index}].id`,
        ruleId: rule.id,
        message: "Rule has no consumer.",
      });
    }
  }
}

export function preparePlan(raw: unknown) {
  const plan = readPlan(raw);
  const issues: CoordinationIssue[] = [];
  const { needs, order } = dependencies(plan.nodes, issues);
  checkRules(plan, needs, issues);
  for (const [index, output] of plan.deliverables.entries()) {
    const producers = plan.nodes.filter((node) => node.output === output);
    if (producers.length !== 1 || producers[0]?.condition || producers[0]?.required === false) {
      issues.push({
        code: "invalid_deliverable",
        path: `deliverables[${index}]`,
        message: "Each deliverable needs exactly one required, unconditional producer.",
      });
    }
  }
  if (issues.length) throw new CoordinationPlanError(issues);
  const rules = new Map(plan.rules.map((rule) => [rule.id, rule]));
  return { plan, order, needs, rules };
}

export function parseCoordinationPlan(raw: unknown): CoordinationPlan {
  return preparePlan(raw).plan;
}

export function validateCoordinationPlan(raw: unknown): CoordinationIssue[] {
  try {
    preparePlan(raw);
    return [];
  } catch (error) {
    if (error instanceof CoordinationPlanError) return error.issues;
    throw error;
  }
}
