import { ClientError } from "../primitives/client-error.js";
import { isPlainObject } from "../primitives/records.js";
import type { InspectionSource, MetricExpression } from "./types.js";

export class InspectionError extends ClientError {}

export const metricFields = {
  ticket: ["overdue", "accepted"],
  manufacturing: ["qty", "capacity", "output", "limited", "short", "capacityShortage"],
  service: ["due", "onTime"],
  commitment: ["unapproved", "blocked", "draft"],
  finance: ["amount", "reversal"],
} satisfies Record<InspectionSource, readonly string[]>;

type Operator = Extract<MetricExpression, { op: string }>["op"];
type Evaluator = (values: Readonly<Record<string, number>>) => number | null;

const arities: Record<Operator, number> = {
  add: 2,
  subtract: 2,
  multiply: 2,
  divide: 2,
  min: 2,
  max: 2,
  floor: 1,
  gt: 2,
  eq: 2,
  and: 2,
  or: 2,
  not: 1,
};

export function safeNumber(value: unknown): value is number {
  return typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

function flag(value: number): boolean {
  return value === 0 || value === 1;
}

function applyOperator(op: Operator, left: number, right: number): number | null {
  switch (op) {
    case "add":
      return left + right;
    case "subtract":
      return left - right;
    case "multiply":
      return left * right;
    case "divide":
      return right === 0 ? null : left / right;
    case "floor":
      return Math.floor(left);
    case "min":
      return Math.min(left, right);
    case "max":
      return Math.max(left, right);
    case "gt":
      return Number(left > right);
    case "eq":
      return Number(left === right);
    case "and":
      return flag(left) && flag(right) ? Number(left && right) : null;
    case "or":
      return flag(left) && flag(right) ? Number(left || right) : null;
    case "not":
      return flag(left) ? Number(!left) : null;
  }
}

function invalidFormula(): never {
  throw new InspectionError("BAD_REQUEST", "Invalid inspection formula.", "INVALID_METRIC_FORMULA");
}

export function compileMetricExpression(source: InspectionSource, expression: unknown): Evaluator {
  if (!Object.hasOwn(metricFields, source)) invalidFormula();
  let remaining = 64;
  function compile(node: unknown, depth: number): Evaluator {
    if (depth > 12 || --remaining < 0) invalidFormula();
    if (safeNumber(node)) return () => node;
    if (!isPlainObject(node)) invalidFormula();
    const keys = Object.keys(node);
    const field = node.field;
    if (keys.length === 1 && keys[0] === "field" && typeof field === "string") {
      if (!metricFields[source].includes(field)) invalidFormula();
      return (values) => {
        const value = Object.hasOwn(values, field) ? values[field] : null;
        return safeNumber(value) ? value : null;
      };
    }
    if (
      keys.length !== 2 ||
      !keys.includes("op") ||
      !keys.includes("args") ||
      typeof node.op !== "string" ||
      !Object.hasOwn(arities, node.op) ||
      !Array.isArray(node.args)
    )
      invalidFormula();
    const op = node.op as Operator;
    if (node.args.length !== arities[op]) invalidFormula();
    const left = compile(node.args[0], depth + 1);
    const right = arities[op] === 2 ? compile(node.args[1], depth + 1) : () => 0;
    return (values) => {
      const first = left(values);
      const second = right(values);
      if (first === null || second === null) return null;
      const result = applyOperator(op, first, second);
      return safeNumber(result) ? (result === 0 ? 0 : result) : null;
    };
  }
  return compile(expression, 0);
}
