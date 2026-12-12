import { ClientError } from "../primitives/client-error.js";
import { isPlainObject } from "../primitives/records.js";
import type {
  CoordinationField,
  CoordinationIssue,
  CoordinationPlan,
  CoordinationValue,
} from "./types.js";

export class CoordinationPlanError extends ClientError {
  readonly issues: CoordinationIssue[];

  constructor(issues: CoordinationIssue[]) {
    const first = issues[0]!;
    super("UNPROCESSABLE_CONTENT", `${first.path}: ${first.message}`, "INVALID_COORDINATION_PLAN", {
      details: { issues },
    });
    this.name = "CoordinationPlanError";
    this.issues = issues;
  }
}

export function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValue(value: unknown): value is CoordinationValue {
  return typeof value === "boolean" || Number.isFinite(value) || isText(value);
}

function isKey(value: unknown): value is string {
  return (
    isText(value) &&
    /^[\p{L}\p{N}_-]{1,64}$/u.test(value) &&
    !Object.hasOwn(Object.prototype, value)
  );
}

function invalid(path: string, message: string, code = "invalid_shape"): never {
  throw new CoordinationPlanError([{ path, message, code }]);
}

function object(value: unknown, path: string, allowed: string[]) {
  if (!isPlainObject(value)) invalid(path, "Expected an object.");
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${path}.${key}`, "Unknown property.", "unknown_property");
  }
  return value;
}

function list(value: unknown, path: string, nonempty = false): unknown[] {
  if (!Array.isArray(value) || value.length > 256 || (nonempty && !value.length)) {
    invalid(path, `Expected an array with ${nonempty ? 1 : 0} to 256 entries.`);
  }
  return value;
}

function strings(value: unknown, path: string, keys = false, nonempty = false) {
  const seen = new Set<string>();
  const entries = list(value, path, nonempty);
  for (const [index, item] of entries.entries()) {
    const at = `${path}[${index}]`;
    if (!isText(item) || (keys && !isKey(item)))
      invalid(at, keys ? "Invalid key." : "Expected text.");
    if (seen.has(item)) invalid(at, "Duplicate entry.", "duplicate");
    seen.add(item);
  }
}

function textFields(
  record: Record<string, unknown>,
  path: string,
  required: string[],
  optional: string[] = [],
) {
  for (const key of [...required, ...optional.filter((key) => Object.hasOwn(record, key))]) {
    if (!isText(record[key])) invalid(`${path}.${key}`, "Expected nonempty text.");
  }
}

function checkFields(value: unknown, path: string, facts = false) {
  const allowed = ["key", "type", "unit"] satisfies (keyof CoordinationField)[];
  const seen = new Set<string>();
  for (const [index, entry] of list(value, path).entries()) {
    const at = `${path}[${index}]`;
    const field = object(entry, at, facts ? [...allowed, "value", "source", "question"] : allowed);
    if (!isKey(field.key)) invalid(`${at}.key`, "Invalid field key.");
    if (seen.has(field.key)) invalid(`${at}.key`, "Duplicate field key.", "duplicate");
    seen.add(field.key);
    if (field.type !== "number" && field.type !== "string" && field.type !== "boolean") {
      invalid(`${at}.type`, "Expected number, string or boolean.");
    }
    textFields(field, at, facts ? ["source"] : [], facts ? ["unit", "question"] : ["unit"]);
    if (
      facts &&
      field.value !== null &&
      (!isValue(field.value) || typeof field.value !== field.type)
    ) {
      invalid(`${at}.value`, "Fact does not match its declared type.", "type_mismatch");
    }
  }
}

function checkNode(value: unknown, path: string) {
  const flags = ["required", "joinChildren", "independentReview"];
  const references = ["inputs", "checks", "guards"];
  const node = object(value, path, [
    "key",
    "title",
    "role",
    "needs",
    "output",
    "parent",
    "condition",
    "due",
    "approval",
    "capabilities",
    "criteria",
    "fields",
    ...flags,
    ...references,
  ]);
  textFields(node, path, ["title", "role", "output"], ["due", "approval"]);
  for (const key of ["key", "parent", "condition"]) {
    if ((key === "key" || key in node) && !isKey(node[key]))
      invalid(`${path}.${key}`, "Invalid key.");
  }
  for (const key of flags) {
    if (key in node && typeof node[key] !== "boolean")
      invalid(`${path}.${key}`, "Expected a boolean.");
  }
  strings(node.needs, `${path}.needs`, true);
  for (const key of [...references, "capabilities", "criteria"]) {
    if (key in node) strings(node[key], `${path}.${key}`, references.includes(key));
  }
  if ("fields" in node) checkFields(node.fields, `${path}.fields`);
}

function decode(raw: string): unknown {
  const text = raw.trim();
  if (text.length > 1_048_576) invalid("$", "Plan exceeds the size limit.", "too_large");
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  try {
    return JSON.parse(fenced?.[1] ?? text);
  } catch {
    invalid("$", "Expected one valid JSON object.", "invalid_json");
  }
}

export function readPlan(raw: unknown): CoordinationPlan {
  const value = typeof raw === "string" ? decode(raw) : raw;
  const plan = object(value, "$", [
    "title",
    "summary",
    "facts",
    "rules",
    "nodes",
    "deliverables",
    "assumptions",
    "questions",
  ] satisfies (keyof CoordinationPlan)[]);
  textFields(plan, "$", ["title", "summary"]);
  for (const key of ["assumptions", "questions"]) {
    if (key in plan) strings(plan[key], key);
  }
  strings(plan.deliverables, "deliverables", false, true);
  checkFields(plan.facts, "facts", true);
  for (const [index, item] of list(plan.rules, "rules").entries()) {
    const path = `rules[${index}]`;
    const rule = object(item, path, ["id", "description", "source", "test"]);
    if (!isKey(rule.id)) invalid(`${path}.id`, "Invalid rule ID.");
    textFields(rule, path, ["description", "source"]);
  }
  for (const [index, node] of list(plan.nodes, "nodes", true).entries()) {
    checkNode(node, `nodes[${index}]`);
  }
  return plan as CoordinationPlan;
}
