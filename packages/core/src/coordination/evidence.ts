import { isPlainObject } from "../primitives/records.js";
import { isText, isValue } from "./contract.js";
import { evaluateRule } from "./rules.js";
import type {
  CoordinationEvidence,
  CoordinationIssue,
  CoordinationNode,
  CoordinationRule,
  CoordinationValue,
} from "./types.js";

export function checkEvidence(
  node: CoordinationNode,
  evidence: CoordinationEvidence | undefined,
  expectedVersion: string | undefined,
  rules: Map<string, CoordinationRule>,
  values: Map<string, CoordinationValue>,
): CoordinationIssue[] {
  const issues: CoordinationIssue[] = [];
  function issue(code: string, property: string, message: string, ruleId?: string) {
    const path = `nodes.${node.key}.evidence${property}`;
    issues.push({ code, path, message, ...(ruleId && { ruleId }) });
  }
  if (!isPlainObject(evidence)) {
    issue("missing_evidence", "", "Supply evidence for this output.");
    return issues;
  }
  if (evidence.output !== node.output)
    issue("wrong_output", ".output", "Output does not match the plan.");
  if (!isText(evidence.ref))
    issue("missing_reference", ".ref", "Supply a verified source reference.");
  if (
    !isText(evidence.version) ||
    (expectedVersion !== undefined && evidence.version !== expectedVersion)
  ) {
    issue("stale_evidence", ".version", "Supply the current evidence version.");
  }

  const review = evidence.review;
  if (node.independentReview || node.criteria?.length || review !== undefined) {
    if (!isPlainObject(review) || !isText(review.reviewerId)) {
      issue("review_required", ".review", "A reviewer must assess the evidence.");
    } else {
      if (review.version !== evidence.version)
        issue("stale_review", ".review.version", "Review the current version.");
      if (review.decision !== "accepted")
        issue("review_rejected", ".review.decision", "Review did not pass.");
      if (
        node.independentReview &&
        (!isText(evidence.authorId) || review.reviewerId === evidence.authorId)
      ) {
        issue(
          "independent_review",
          ".review.reviewerId",
          "The author and reviewer must be known and distinct.",
        );
      }
    }
  }

  const fields = evidence.fields;
  if (fields !== undefined && !isPlainObject(fields)) {
    issue("invalid_fields", ".fields", "Expected a record of field values.");
    return issues;
  }
  const declared = new Map(node.fields?.map((field) => [field.key, field.type]));
  for (const key of Object.keys(fields ?? {})) {
    if (!declared.has(key)) issue("unknown_field", `.fields.${key}`, "Undeclared output field.");
  }
  for (const [key, type] of declared) {
    const value = fields?.[key];
    if (!isValue(value) || typeof value !== type) {
      issue("invalid_field", `.fields.${key}`, `Supply a ${type} value.`);
    }
  }
  if (issues.length) return issues;

  for (const id of node.checks ?? []) {
    const { result, missing } = evaluateRule(rules.get(id)!, values, { node: node.key, fields });
    if (result === false) issue("rule_failed", ".fields", `Correct the output against ${id}.`, id);
    if (result === null) {
      const message = missing.length
        ? `Missing inputs: ${missing.join(", ")}.`
        : "Undefined calculation.";
      issue("rule_unknown", ".fields", message, id);
    }
  }
  return issues;
}
