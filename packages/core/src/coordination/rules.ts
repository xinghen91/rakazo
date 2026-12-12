import { isPlainObject } from "../primitives/records.js";
import { isValue } from "./contract.js";
import type {
  CoordinationExpression,
  CoordinationField,
  CoordinationIssue,
  CoordinationRule,
  CoordinationValue,
} from "./types.js";

type Operator = Extract<CoordinationExpression, { op: string }>["op"];
type ValueType = CoordinationField["type"];
type Signature = [ValueType | "same", number, number, ValueType];

const signatures = {
  eq: ["same", 2, 2, "boolean"],
  ne: ["same", 2, 2, "boolean"],
  gt: ["number", 2, 2, "boolean"],
  gte: ["number", 2, 2, "boolean"],
  lt: ["number", 2, 2, "boolean"],
  lte: ["number", 2, 2, "boolean"],
  and: ["boolean", 2, 32, "boolean"],
  or: ["boolean", 2, 32, "boolean"],
  not: ["boolean", 1, 1, "boolean"],
  add: ["number", 2, 32, "number"],
  sub: ["number", 2, 2, "number"],
  mul: ["number", 2, 32, "number"],
  div: ["number", 2, 2, "number"],
  mod: ["number", 2, 2, "number"],
  floor: ["number", 1, 1, "number"],
  min: ["number", 2, 32, "number"],
  max: ["number", 2, 32, "number"],
} satisfies Record<Operator, Signature>;

type Operand = { type: ValueType; unit?: string };

export function inspectRule(
  rule: CoordinationRule,
  path: string,
  declarations: Map<string, CoordinationField>,
  issues: CoordinationIssue[],
) {
  const sources = new Set<string>();
  let references = 0;
  let size = 0;
  function fail(at: string, message: string, code = "invalid_expression"): undefined {
    issues.push({ code, path: at, message, ruleId: rule.id });
    return undefined;
  }

  function inspect(expr: unknown, at: string, depth: number): Operand | undefined {
    if (++size > 256 || depth > 12) return fail(at, "Rule expression is too complex.");
    if (isValue(expr)) return { type: typeof expr as ValueType };
    if (!isPlainObject(expr)) return fail(at, "Expected a scalar, a reference or an operation.");
    const count = Object.keys(expr).length;
    if (count === 1 && typeof expr.fact === "string" && !expr.fact.includes(".")) {
      references++;
      return declarations.get(expr.fact) ?? fail(`${at}.fact`, "Unknown fact.", "unknown_fact");
    }
    if (count === 2 && typeof expr.node === "string" && typeof expr.field === "string") {
      references++;
      sources.add(expr.node);
      return (
        declarations.get(`${expr.node}.${expr.field}`) ??
        fail(at, "Unknown output field.", "unknown_field")
      );
    }
    if (count !== 2 || typeof expr.op !== "string" || !Object.hasOwn(signatures, expr.op)) {
      return fail(`${at}.op`, "Unsupported expression or operator.");
    }
    const op = expr.op as Operator;
    const [input, min, max, result] = signatures[op];
    if (!Array.isArray(expr.args) || expr.args.length < min || expr.args.length > max) {
      return fail(`${at}.args`, `Invalid operand count for ${op}.`, "arity");
    }
    let expected: ValueType | undefined = input === "same" ? undefined : input;
    let unit: string | undefined;
    const sameUnit = !["mul", "div"].includes(op);
    for (const [index, arg] of expr.args.entries()) {
      const location = `${at}.args[${index}]`;
      const operand = inspect(arg, location, depth + 1);
      if (!operand) return undefined;
      expected ??= operand.type;
      if (operand.type !== expected)
        return fail(location, `Expected ${expected}.`, "type_mismatch");
      if (sameUnit && operand.unit) {
        if (unit && unit !== operand.unit)
          return fail(location, "Incompatible units.", "unit_mismatch");
        unit = operand.unit;
      }
    }
    return { type: result, unit: result === "number" ? unit : undefined };
  }

  const result = inspect(rule.test, path, 0);
  if (result && (result.type !== "boolean" || !references)) {
    fail(path, "A rule needs a boolean test based on a fact or output field.");
  }
  return sources;
}

type Result = CoordinationValue | null;

function calculate(op: Operator, values: Result[]): Result {
  if (op === "and" && values.includes(false)) return false;
  if (op === "or" && values.includes(true)) return true;
  if (values.includes(null)) return null;
  if (op === "and") return true;
  if (op === "or") return false;
  if (op === "not") return !values[0];
  if (op === "eq") return values[0] === values[1];
  if (op === "ne") return values[0] !== values[1];
  if (!values.every((value) => typeof value === "number")) return null;
  const left = values[0]!;
  const right = values[1]!;
  switch (op) {
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
    case "floor":
      return Math.floor(left);
    case "min":
      return Math.min(...values);
    case "max":
      return Math.max(...values);
    case "add":
      return values.reduce((sum, value) => sum + value);
    case "mul":
      return values.reduce((product, value) => product * value);
    case "sub":
      return left - right;
    case "div":
      return right === 0 ? null : left / right;
    case "mod":
      return right === 0 ? null : left % right;
  }
}

export function evaluateRule(
  rule: CoordinationRule,
  values: ReadonlyMap<string, CoordinationValue>,
  output?: { node: string; fields?: Record<string, CoordinationValue> },
) {
  const inputs: Record<string, Result> = {};
  function read(expr: CoordinationExpression): Result {
    if (typeof expr !== "object") return expr;
    if ("op" in expr) {
      const result = calculate(expr.op, expr.args.map(read));
      return typeof result === "number" && !Number.isFinite(result) ? null : result;
    }
    const key = "fact" in expr ? expr.fact : `${expr.node}.${expr.field}`;
    const value =
      ("node" in expr && expr.node === output?.node
        ? output.fields?.[expr.field]
        : values.get(key)) ?? null;
    inputs[key] = value;
    return value;
  }
  const result = read(rule.test);
  const missing = Object.keys(inputs).filter((key) => inputs[key] === null);
  return { result, inputs, missing, ruleId: rule.id };
}
