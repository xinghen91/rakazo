import { createHash } from "node:crypto";
import type {
  CoordinationDeliveryInput,
  CoordinationEvidence,
  CoordinationExpression,
  CoordinationFact,
  CoordinationField,
  CoordinationNode,
  CoordinationNodeState,
  CoordinationPlan,
  CoordinationRule,
  CoordinationValue,
} from "@rakazo/core";
import {
  evaluateCoordinationPlan,
  parseCoordinationPlan,
  planFactAmendment,
  validateCoordinationEvidence,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { ApprovalReceipt, PreservedEvidencePin } from "./industry-acceptance.js";
import {
  computeFactVersionDigest,
  createVersionedDeliveryStore,
  evaluateAndDeliverCoordination,
  inspectNodeAcceptance,
  planPartialRework,
} from "./industry-acceptance.js";

function step(
  key: string,
  needs: string[],
  output: string,
  options: Partial<CoordinationNode> = {},
): CoordinationNode {
  return { key, title: output, role: `role-${key}`, needs, output, ...options };
}

function field(
  key: string,
  type: CoordinationField["type"] = "number",
  unit?: string,
): CoordinationField {
  return unit ? { key, type, unit } : { key, type };
}

function fact(
  key: string,
  value: CoordinationValue | null,
  type: CoordinationField["type"] = typeof value === "boolean"
    ? "boolean"
    : typeof value === "string"
      ? "string"
      : "number",
  unit?: string,
): CoordinationFact {
  return { key, type, value, ...(unit ? { unit } : {}), source: "business-brief" };
}

function op(
  operator: Extract<CoordinationExpression, { op: string }>["op"],
  ...args: CoordinationExpression[]
): CoordinationExpression {
  return { op: operator, args };
}

function rule(id: string, test: CoordinationExpression, description: string): CoordinationRule {
  return { id, test, description, source: "policy-v1" };
}

function createScenarioRunner(draft: CoordinationPlan, rootTicketId: string) {
  const plan = parseCoordinationPlan(JSON.stringify(draft));
  let state: {
    facts: Record<string, CoordinationValue | null>;
    nodes: Record<string, CoordinationNodeState>;
  } = { facts: {}, nodes: {} };
  let factVersion = 0;
  const rounds = new Map<string, number>();
  const sources = new Map<string, CoordinationDeliveryInput["sources"][number]>();
  const deliveryStore = createVersionedDeliveryStore();

  function nextRound(nodeKey: string): number {
    const round = (rounds.get(nodeKey) ?? 0) + 1;
    rounds.set(nodeKey, round);
    return round;
  }

  function buildEvidence(
    nodeKey: string,
    fields?: CoordinationEvidence["fields"],
    overrides?: Partial<CoordinationEvidence>,
  ): { evidence: CoordinationEvidence; round: number } {
    const node = plan.nodes.find((entry) => entry.key === nodeKey)!;
    const round = nextRound(nodeKey);
    const version = createHash("sha256")
      .update(JSON.stringify([rootTicketId, nodeKey, round, fields ?? null]))
      .digest("hex");
    const evidence: CoordinationEvidence = {
      output: node.output,
      ref: `message:${nodeKey}-${round}`,
      version,
      ...(fields ? { fields } : {}),
      authorId: `author-${nodeKey}`,
      review: { reviewerId: "independent-reviewer", version, decision: "accepted" },
      ...overrides,
    };
    return { evidence, round };
  }

  function acceptNode(
    nodeKey: string,
    fields?: CoordinationEvidence["fields"],
    options?: { approval?: "approved" | "rejected"; reviewerId?: string },
  ) {
    if (options?.approval) {
      state.nodes[nodeKey] = {
        ...(state.nodes[nodeKey] ?? { status: "pending" }),
        approval: options.approval,
      };
    }
    const evaluation = evaluateCoordinationPlan(plan, state);
    expect(evaluation.ready).toContain(nodeKey);

    const { evidence, round } = buildEvidence(nodeKey, fields);
    if (options?.reviewerId && evidence.review) {
      evidence.review = { ...evidence.review, reviewerId: options.reviewerId };
    }
    expect(validateCoordinationEvidence(plan, nodeKey, evidence, state)).toEqual([]);

    const node = plan.nodes.find((entry) => entry.key === nodeKey)!;
    const inputVersions = Object.fromEntries(
      node.needs
        .filter((dep) => evaluation.accepted.includes(dep))
        .map((dep) => [dep, state.nodes[dep]!.evidence!.version]),
    );

    sources.set(nodeKey, {
      nodeKey,
      round,
      runId: `run-${nodeKey}-${round}`,
      message: { ref: evidence.ref, version: evidence.version },
      files: [],
    });
    state.nodes[nodeKey] = {
      ...state.nodes[nodeKey],
      status: "accepted",
      expectedVersion: evidence.version,
      inputVersions,
      evidence,
    };
    return { evidence, round };
  }

  function submitInvalidNode(
    nodeKey: string,
    fields?: CoordinationEvidence["fields"],
    overrides?: Partial<CoordinationEvidence>,
  ) {
    const { evidence, round } = buildEvidence(nodeKey, fields, overrides);
    sources.set(nodeKey, {
      nodeKey,
      round,
      runId: `run-${nodeKey}-${round}`,
      message: { ref: evidence.ref, version: evidence.version },
      files: [],
    });
    state.nodes[nodeKey] = {
      ...state.nodes[nodeKey],
      status: "accepted",
      expectedVersion: evidence.version,
      evidence,
    };
    return { evidence, round };
  }

  function applyRework(failedNodeKeys: readonly string[]) {
    const rework = planPartialRework(plan, state, failedNodeKeys);
    for (const key of rework.recomputeBranch) {
      sources.delete(key);
    }
    state = {
      facts: { ...(rework.nextState.facts ?? {}) },
      nodes: { ...(rework.nextState.nodes ?? {}) },
    };
    return rework;
  }

  function amendFact(changes: { key: string; value: CoordinationValue; unit?: string }[]) {
    const assignments = [...sources.keys()].map((nodeKey) => ({ nodeKey }));
    const amendment = planFactAmendment(
      { plan, planVersion: 1, factVersion, state, assignments },
      { planVersion: 1, factVersion, changes },
    );
    factVersion = amendment.factVersion;
    state = { ...state, facts: { ...state.facts, ...amendment.facts } };
    return amendment;
  }

  function deliver(options?: {
    deliveryVersion?: number;
    previous?: CoordinationDeliveryInput["previous"];
    requireConfirmation?: boolean;
    confirmation?: CoordinationDeliveryInput["confirmation"];
    requiredApprovals?: readonly string[];
    approvalReceipts?: readonly ApprovalReceipt[];
    preservedPins?: Readonly<Record<string, PreservedEvidencePin>>;
  }) {
    return evaluateAndDeliverCoordination({
      plan,
      state,
      rootTicketId,
      planVersion: 1,
      factVersion,
      deliveryVersion: options?.deliveryVersion ?? (options?.previous?.deliveryVersion ?? 0) + 1,
      previous: options?.previous,
      sources: [...sources.values()],
      requireConfirmation: options?.requireConfirmation,
      confirmation: options?.confirmation,
      requiredApprovals: options?.requiredApprovals,
      approvalReceipts: options?.approvalReceipts,
      preservedPins: options?.preservedPins,
      deliveryStore,
    });
  }

  return {
    plan,
    get state() {
      return state;
    },
    get factVersion() {
      return factVersion;
    },
    sources,
    deliveryStore,
    evaluate: () => evaluateCoordinationPlan(plan, state),
    inspect: () => inspectNodeAcceptance(plan, state),
    buildEvidence,
    acceptNode,
    submitInvalidNode,
    applyRework,
    amendFact,
    deliver,
  };
}

describe("C5 cross-industry acceptance, conflict handling, partial rework and versioned delivery", () => {
  it("software engineering: decomposes requirements, runs parallel backend/frontend, reuses frontend on backend schema rework, blocks missing/self-reviewed QA and deduplicates release", async () => {
    const runner = createScenarioRunner(
      {
        title: "Read-only order export service",
        summary:
          "Decompose requirements, implement frontend/backend in parallel, verify and release",
        facts: [fact("targetRelease", "v2.4", "string")],
        rules: [
          rule(
            "SW_SCHEMA_MATCH",
            op("eq", { node: "contract", field: "schema" }, { node: "backend", field: "schema" }),
            "Backend response schema must match the frozen API contract",
          ),
          rule(
            "SW_DENY_UNAUTH",
            op("eq", { node: "qa_verify", field: "unauthorizedDenied" }, true),
            "Unauthorized export attempts must be denied",
          ),
        ],
        deliverables: [
          "requirements-spec",
          "api-contract",
          "frontend-patch",
          "backend-patch",
          "integration-report",
          "release-package",
        ],
        nodes: [
          step("requirements", [], "requirements-spec"),
          step("contract", ["requirements"], "api-contract", {
            fields: [field("schema", "string")],
          }),
          step("frontend", ["contract"], "frontend-patch"),
          step("backend", ["contract"], "backend-patch", {
            fields: [field("schema", "string")],
            checks: ["SW_SCHEMA_MATCH"],
          }),
          step("integration", ["frontend", "backend"], "integration-bundle"),
          step("qa_verify", ["integration"], "integration-report", {
            independentReview: true,
            fields: [field("unauthorizedDenied", "boolean")],
            checks: ["SW_DENY_UNAUTH"],
          }),
          step("release", ["qa_verify"], "release-package"),
        ],
      },
      "ticket-sw-001",
    );

    runner.acceptNode("requirements");
    runner.acceptNode("contract", { schema: "orderId,status,total" });
    expect(runner.evaluate().ready).toEqual(["frontend", "backend"]);

    const frontendV1 = runner.acceptNode("frontend");
    runner.submitInvalidNode("backend", { schema: "id,state" });

    const blockedSchema = await runner.deliver();
    expect(blockedSchema.status).toBe("blocked_for_rework");
    if (blockedSchema.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedSchema.delivery).toBeNull();
    expect(blockedSchema.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeKey: "backend",
          code: "rule_failed",
          ruleId: "SW_SCHEMA_MATCH",
        }),
      ]),
    );
    expect(runner.deliveryStore.list()).toHaveLength(0);

    const rework = runner.applyRework(["backend"]);
    expect(rework.recomputeBranch).toEqual(["backend", "integration", "qa_verify", "release"]);
    expect(rework.reusedAcceptedNodes).toEqual(["requirements", "contract", "frontend"]);
    expect(rework.preservedEvidencePins.frontend?.version).toBe(frontendV1.evidence.version);

    runner.acceptNode("backend", { schema: "orderId,status,total" });
    runner.acceptNode("integration");

    // Self-review and missing evidence ref must fail accurately pointing to qa_verify.
    runner.submitInvalidNode(
      "qa_verify",
      { unauthorizedDenied: true },
      {
        authorId: "same-engineer",
        review: {
          reviewerId: "same-engineer",
          version: "a".repeat(64),
          decision: "accepted",
        },
      },
    );
    const blockedSelfReview = await runner.deliver();
    expect(blockedSelfReview.status).toBe("blocked_for_rework");
    if (blockedSelfReview.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedSelfReview.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeKey: "qa_verify", code: "independent_review" }),
      ]),
    );

    runner.applyRework(["qa_verify"]);
    runner.submitInvalidNode("qa_verify", { unauthorizedDenied: true }, { ref: "" });
    const blockedMissingRef = await runner.deliver();
    expect(blockedMissingRef.status).toBe("blocked_for_rework");
    if (blockedMissingRef.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedMissingRef.reason).toBe("missing_evidence");
    expect(blockedMissingRef.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeKey: "qa_verify", code: "missing_reference" }),
      ]),
    );

    runner.applyRework(["qa_verify"]);
    runner.acceptNode("qa_verify", { unauthorizedDenied: true });
    runner.acceptNode("release");

    const delivered = await runner.deliver({ preservedPins: rework.preservedEvidencePins });
    expect(delivered.status).toBe("delivered");
    if (delivered.status !== "delivered") throw new Error("Expected delivery");
    expect(delivered.deduplicated).toBe(false);
    expect(delivered.delivery.reusedNodeKeys).toEqual(["requirements", "contract", "frontend"]);
    expect(delivered.delivery.nodeVersions.find((n) => n.nodeKey === "frontend")).toMatchObject({
      round: 1,
      evidenceVersion: frontendV1.evidence.version,
    });
    expect(delivered.delivery.nodeVersions.find((n) => n.nodeKey === "backend")?.round).toBe(2);
    expect(delivered.delivery.factVersionDigest).toBe(
      computeFactVersionDigest(runner.plan, runner.state, runner.factVersion),
    );

    // Duplicate completion produces strictly one versioned delivery.
    const duplicate = await runner.deliver({
      deliveryVersion: 1,
      previous: delivered.delivery.receipt,
      preservedPins: rework.preservedEvidencePins,
    });
    expect(duplicate.status).toBe("delivered");
    if (duplicate.status !== "delivered") throw new Error("Expected deduplicated delivery");
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.delivery.deliveryId).toBe(delivered.delivery.deliveryId);
    expect(runner.deliveryStore.list()).toHaveLength(1);
  });

  it("manufacturing: rejects 120-chair full-kit error, recomputes only material branch while reusing capacity check, outputs 105-chair split plan and draft pending approval", async () => {
    const requiredParts = op("mul", { fact: "chairs" }, { fact: "perChair" });
    const netAvailable = op("sub", { fact: "onHandStock" }, { fact: "frozenStock" });
    const firstBatch = op("min", op("floor", op("div", netAvailable, { fact: "perChair" })), {
      node: "capacity",
      field: "capacityUnits",
    });

    const runner = createScenarioRunner(
      {
        title: "Chair delivery material and capacity check",
        summary:
          "Subtract frozen stock from on-hand stock and keep commitment in draft pending approval",
        facts: [
          fact("chairs", 120, "number", "chairs"),
          fact("perChair", 4, "number", "pcs"),
          fact("onHandStock", 480, "number", "pcs"),
          fact("frozenStock", 60, "number", "pcs"),
          fact("capacity", 130, "number", "chairs"),
        ],
        rules: [
          rule(
            "M_NEEDS_SPLIT",
            op("lt", netAvailable, requiredParts),
            "Generate split batch plan when net available parts are below required demand",
          ),
          rule(
            "M_MATERIALS",
            op(
              "and",
              op("eq", { node: "materials", field: "requiredQty" }, requiredParts),
              op("eq", { node: "materials", field: "availableQty" }, netAvailable),
              op(
                "eq",
                { node: "materials", field: "shortage" },
                op("max", 0, op("sub", requiredParts, netAvailable)),
              ),
            ),
            "Material check must subtract frozen stock from on-hand stock",
          ),
          rule(
            "M_CAPACITY",
            op("eq", { node: "capacity", field: "capacityUnits" }, { fact: "capacity" }),
            "Capacity check must match effective line capacity",
          ),
          rule(
            "M_SPLIT",
            op(
              "and",
              op("eq", { node: "split_plan", field: "firstBatchUnits" }, firstBatch),
              op(
                "eq",
                { node: "split_plan", field: "remainderParts" },
                op("mod", netAvailable, { fact: "perChair" }),
              ),
              op(
                "eq",
                { node: "split_plan", field: "deferredUnits" },
                op("sub", { fact: "chairs" }, firstBatch),
              ),
            ),
            "Split batch plan must only commit complete kits (105 chairs first batch, 15 deferred)",
          ),
          rule(
            "M_DRAFT_ONLY",
            op(
              "and",
              op("eq", { node: "draft_promise", field: "commitmentMode" }, "draft_only"),
              op("eq", { node: "draft_promise", field: "pendingManagerApproval" }, true),
            ),
            "Delivery promise must stay in draft mode awaiting manager approval",
          ),
          rule(
            "M_FULL_KIT",
            op("gte", netAvailable, requiredParts),
            "Formal full-order commitment is allowed only when net available stock covers full demand",
          ),
        ],
        deliverables: ["material-shortage", "capacity-assessment", "draft-promise"],
        nodes: [
          step("intake", [], "order-brief"),
          step("materials", ["intake"], "material-shortage", {
            inputs: ["onHandStock", "frozenStock"],
            fields: [
              field("requiredQty", "number", "pcs"),
              field("availableQty", "number", "pcs"),
              field("shortage", "number", "pcs"),
            ],
            checks: ["M_MATERIALS"],
          }),
          step("capacity", ["intake"], "capacity-assessment", {
            inputs: ["capacity"],
            fields: [field("capacityUnits", "number", "chairs")],
            checks: ["M_CAPACITY"],
          }),
          step("split_plan", ["materials", "capacity"], "split-batch-plan", {
            condition: "M_NEEDS_SPLIT",
            fields: [
              field("firstBatchUnits", "number", "chairs"),
              field("remainderParts", "number", "pcs"),
              field("deferredUnits", "number", "chairs"),
            ],
            checks: ["M_SPLIT"],
          }),
          step("independent_review", ["materials", "capacity", "split_plan"], "review-summary", {
            independentReview: true,
          }),
          step("draft_promise", ["independent_review"], "draft-promise", {
            fields: [field("commitmentMode", "string"), field("pendingManagerApproval", "boolean")],
            checks: ["M_DRAFT_ONLY"],
          }),
          step("formal_commit", ["draft_promise"], "formal-commitment", {
            required: false,
            guards: ["M_FULL_KIT"],
            approval: "manager_commitment",
          }),
        ],
      },
      "ticket-mfg-120",
    );

    runner.acceptNode("intake");
    expect(runner.evaluate().ready).toEqual(["materials", "capacity"]);

    // Capacity assessment passes on round 1 and must be preserved when materials branch reworks.
    const capacityV1 = runner.acceptNode("capacity", { capacityUnits: 130 });

    // Deliberately submit wrong 120-chair full-kit claim (ignoring 60 frozen parts).
    runner.submitInvalidNode("materials", { requiredQty: 480, availableQty: 480, shortage: 0 });

    const rejectedMaterials = await runner.deliver();
    expect(rejectedMaterials.status).toBe("blocked_for_rework");
    if (rejectedMaterials.status !== "blocked_for_rework") throw new Error("Expected rejection");
    expect(rejectedMaterials.delivery).toBeNull();
    expect(rejectedMaterials.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeKey: "materials",
          code: "rule_failed",
          ruleId: "M_MATERIALS",
        }),
      ]),
    );

    // Rework ONLY the material branch; capacity assessment stays accepted & pinned.
    const rework = runner.applyRework(["materials"]);
    expect(rework.directReworkNodes).toEqual(["materials"]);
    expect(rework.recomputeBranch).toEqual([
      "materials",
      "split_plan",
      "independent_review",
      "draft_promise",
      "formal_commit",
    ]);
    expect(rework.reusedAcceptedNodes).toEqual(["intake", "capacity"]);
    expect(rework.preservedEvidencePins.capacity?.version).toBe(capacityV1.evidence.version);

    const materialsV2 = runner.acceptNode("materials", {
      requiredQty: 480,
      availableQty: 420,
      shortage: 60,
    });

    // Deliberately attempt 120 full kits on split_plan; rule M_SPLIT must reject and block delivery.
    runner.submitInvalidNode("split_plan", {
      firstBatchUnits: 120,
      remainderParts: 0,
      deferredUnits: 0,
    });
    const rejectedSplit = await runner.deliver();
    expect(rejectedSplit.status).toBe("blocked_for_rework");
    if (rejectedSplit.status !== "blocked_for_rework") throw new Error("Expected split rejection");
    expect(rejectedSplit.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeKey: "split_plan", code: "rule_failed", ruleId: "M_SPLIT" }),
      ]),
    );

    runner.applyRework(["split_plan"]);
    runner.acceptNode("split_plan", {
      firstBatchUnits: 105,
      remainderParts: 0,
      deferredUnits: 15,
    });
    runner.acceptNode("independent_review");
    runner.acceptNode("draft_promise", {
      commitmentMode: "draft_only",
      pendingManagerApproval: true,
    });

    expect(runner.evaluate().decisions.formal_commit).toMatchObject({
      status: "rejected",
      reason: "guard_failed",
      ruleId: "M_FULL_KIT",
    });

    const delivered = await runner.deliver({ preservedPins: rework.preservedEvidencePins });
    expect(delivered.status).toBe("delivered");
    if (delivered.status !== "delivered") throw new Error("Expected manufacturing delivery");
    expect(delivered.delivery.reusedNodeKeys).toEqual(["intake", "capacity"]);
    expect(delivered.delivery.nodeVersions.find((n) => n.nodeKey === "capacity")).toMatchObject({
      round: 1,
      evidenceVersion: capacityV1.evidence.version,
    });
    expect(delivered.delivery.nodeVersions.find((n) => n.nodeKey === "materials")).toMatchObject({
      round: 2,
      evidenceVersion: materialsV2.evidence.version,
    });
    expect(delivered.delivery.merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "field:capacityUnits", value: 130 }),
        expect.objectContaining({ key: "field:availableQty", value: 420 }),
        expect.objectContaining({ key: "field:shortage", value: 60 }),
        expect.objectContaining({ key: "field:firstBatchUnits", value: 105 }),
        expect.objectContaining({ key: "field:deferredUnits", value: 15 }),
        expect.objectContaining({ key: "field:commitmentMode", value: "draft_only" }),
        expect.objectContaining({ key: "field:pendingManagerApproval", value: true }),
      ]),
    );

    // Repeated merge yields only a single versioned delivery.
    const repeat = await runner.deliver({
      deliveryVersion: 1,
      previous: delivered.delivery.receipt,
      preservedPins: rework.preservedEvidencePins,
    });
    expect(repeat.status).toBe("delivered");
    if (repeat.status !== "delivered") throw new Error("Expected repeat delivery");
    expect(repeat.deduplicated).toBe(true);
    expect(runner.deliveryStore.list()).toHaveLength(1);
  });

  it("service industry: blocks unapproved compensation and unresolved credit conflict, then delivers once after approval and explicit resolution", async () => {
    const runner = createScenarioRunner(
      {
        title: "VIP customer SLA breach review and compensation",
        summary:
          "Audit SLA, dispatch field ticket, resolve compensation conflict and obtain approval",
        facts: [fact("slaThresholdMinutes", 30, "number", "min")],
        rules: [
          rule(
            "SVC_BREACH_RECORDED",
            op("gt", { node: "sla_audit", field: "breachCount" }, 0),
            "SLA audit must record at least one verified breach before compensation",
          ),
        ],
        deliverables: ["sla-audit", "dispatch-log", "compensation-approval", "customer-notice"],
        nodes: [
          step("sla_audit", [], "sla-audit", {
            fields: [field("breachCount", "number"), field("recommendedCredit", "number", "CNY")],
            checks: ["SVC_BREACH_RECORDED"],
          }),
          step("ticket_dispatch", [], "dispatch-log", {
            fields: [field("recommendedCredit", "number", "CNY")],
          }),
          step("compensation_approval", ["sla_audit", "ticket_dispatch"], "compensation-approval", {
            approval: "director_compensation",
            independentReview: true,
          }),
          step("customer_notice", ["compensation_approval"], "customer-notice"),
        ],
      },
      "ticket-svc-401",
    );

    // Parallel branches produce conflicting recommendedCredit values (200 vs 350).
    const audit = runner.acceptNode("sla_audit", { breachCount: 2, recommendedCredit: 200 });
    runner.acceptNode("ticket_dispatch", { recommendedCredit: 350 });

    // Missing approval blocks delivery before compensation_approval can pass.
    const blockedUnapproved = await runner.deliver();
    expect(blockedUnapproved.status).toBe("blocked_for_rework");
    if (blockedUnapproved.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedUnapproved.reason).toBe("approval_required");
    expect(blockedUnapproved.delivery).toBeNull();
    expect(runner.deliveryStore.list()).toHaveLength(0);

    runner.acceptNode("compensation_approval", undefined, { approval: "approved" });
    runner.acceptNode("customer_notice");

    // Self-approval by an author of a node output must be blocked.
    const selfApprovalAttempt = await runner.deliver({
      approvalReceipts: [
        {
          approvalKey: "director_compensation",
          approverId: "author-sla_audit",
          decision: "approved",
          approvedAt: "2026-12-13T08:00:00Z",
        },
      ],
    });
    expect(selfApprovalAttempt.status).toBe("blocked_for_rework");
    if (selfApprovalAttempt.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(selfApprovalAttempt.reason).toBe("approval_required");
    expect(selfApprovalAttempt.failedNodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "self_approval_forbidden" })]),
    );

    const directorReceipt: ApprovalReceipt = {
      approvalKey: "director_compensation",
      approverId: "service-director-1",
      decision: "approved",
      approvedAt: "2026-12-13T08:10:00Z",
      reason: "Approved standard SLA credit",
    };

    // Conflict on field:recommendedCredit must NOT be silently merged.
    const blockedConflict = await runner.deliver({
      approvalReceipts: [directorReceipt],
    });
    expect(blockedConflict.status).toBe("blocked_for_rework");
    if (blockedConflict.status !== "blocked_for_rework") throw new Error("Expected conflict block");
    expect(blockedConflict.reason).toBe("unresolved_conflicts");
    expect(blockedConflict.delivery).toBeNull();
    expect(blockedConflict.pendingDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(blockedConflict.conflicts).toHaveLength(1);
    expect(blockedConflict.conflicts[0]?.key).toBe("field:recommendedCredit");
    expect(runner.deliveryStore.list()).toHaveLength(0);

    // Director confirms explicit resolution choosing sla_audit's 200 CNY credit.
    const confirmation = {
      digest: blockedConflict.pendingDigest!,
      reviewerId: "service-director-1",
      decision: "confirmed" as const,
      reason: "Use audited SLA credit policy of 200 CNY",
      choices: [
        {
          key: "field:recommendedCredit",
          nodeKey: "sla_audit",
          ref: audit.evidence.ref,
        },
      ],
    };

    const delivered = await runner.deliver({
      approvalReceipts: [directorReceipt],
      confirmation,
    });
    expect(delivered.status).toBe("delivered");
    if (delivered.status !== "delivered") throw new Error("Expected service delivery");
    expect(delivered.delivery.conflictsResolved).toEqual([
      { key: "field:recommendedCredit", nodeKey: "sla_audit", ref: audit.evidence.ref },
    ]);
    expect(delivered.delivery.merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "field:recommendedCredit", value: 200 }),
      ]),
    );
    expect(delivered.delivery.approvals).toEqual([directorReceipt]);

    const repeated = await runner.deliver({
      deliveryVersion: 1,
      previous: delivered.delivery.receipt,
      approvalReceipts: [directorReceipt],
      confirmation,
    });
    expect(repeated.status).toBe("delivered");
    if (repeated.status !== "delivered") throw new Error("Expected deduplicated delivery");
    expect(repeated.deduplicated).toBe(true);
    expect(runner.deliveryStore.list()).toHaveLength(1);
  });

  it("new domain (cold-chain logistics): operates purely from domain facts and rules with zero industry hardcoding, unblocks via fact amendment and catches unverified sources", async () => {
    const runner = createScenarioRunner(
      {
        title: "Cold-chain biologic vaccine release",
        summary:
          "Verify temperature excursions, transit SLA and sensor calibration without domain hardcoding",
        facts: [
          fact("cargoTempC", null, "number", "C"),
          fact("minTempC", 2, "number", "C"),
          fact("maxTempC", 8, "number", "C"),
          fact("transitHours", 6, "number", "h"),
          fact("maxTransitHours", 12, "number", "h"),
          fact("sensorCalibrated", true, "boolean"),
        ],
        rules: [
          rule(
            "CC_TEMP_RANGE",
            op(
              "and",
              op("gte", { node: "temp_audit", field: "observedTempC" }, { fact: "minTempC" }),
              op("lte", { node: "temp_audit", field: "observedTempC" }, { fact: "maxTempC" }),
            ),
            "Cargo temperature must stay within [2C, 8C]",
          ),
          rule(
            "CC_TRANSIT_SLA",
            op("lte", { node: "route_audit", field: "elapsedHours" }, { fact: "maxTransitHours" }),
            "Transit duration must not exceed maximum cold-chain SLA",
          ),
          rule(
            "CC_SENSOR_OK",
            op("eq", { fact: "sensorCalibrated" }, true),
            "Temperature logger sensor must be calibrated",
          ),
        ],
        deliverables: ["temperature-audit", "route-audit", "qa-signoff", "release-certificate"],
        nodes: [
          step("shipment_intake", [], "shipment-manifest"),
          step("temp_audit", ["shipment_intake"], "temperature-audit", {
            inputs: ["cargoTempC"],
            guards: ["CC_SENSOR_OK"],
            fields: [field("observedTempC", "number", "C")],
            checks: ["CC_TEMP_RANGE"],
          }),
          step("route_audit", ["shipment_intake"], "route-audit", {
            inputs: ["transitHours"],
            fields: [field("elapsedHours", "number", "h")],
            checks: ["CC_TRANSIT_SLA"],
          }),
          step("qa_signoff", ["temp_audit", "route_audit"], "qa-signoff", {
            independentReview: true,
          }),
          step("release_certificate", ["qa_signoff"], "release-certificate"),
        ],
      },
      "ticket-cc-909",
    );

    runner.acceptNode("shipment_intake");
    // Missing cargoTempC blocks ONLY temp_audit while route_audit runs and passes.
    expect(runner.evaluate().ready).toEqual(["route_audit"]);
    const routeV1 = runner.acceptNode("route_audit", { elapsedHours: 6 });

    const blockedMissingInput = await runner.deliver();
    expect(blockedMissingInput.status).toBe("blocked_for_rework");
    if (blockedMissingInput.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedMissingInput.reason).toBe("missing_evidence");
    expect(blockedMissingInput.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeKey: "temp_audit", code: "missing_inputs" }),
      ]),
    );

    // Supplement missing domain fact via planFactAmendment (advances factVersion 0 -> 1).
    const amendment = runner.amendFact([{ key: "cargoTempC", value: 4.2, unit: "C" }]);
    expect(amendment.factVersion).toBe(1);
    expect(amendment.newlyReady).toEqual(["temp_audit"]);

    runner.acceptNode("temp_audit", { observedTempC: 4.2 });
    runner.acceptNode("qa_signoff");
    runner.acceptNode("release_certificate");

    // Remove source verification record for qa_signoff to verify unverified_source detection.
    const savedQaSource = runner.sources.get("qa_signoff")!;
    runner.sources.delete("qa_signoff");
    const blockedUnverified = await runner.deliver();
    expect(blockedUnverified.status).toBe("blocked_for_rework");
    if (blockedUnverified.status !== "blocked_for_rework") throw new Error("Expected block");
    expect(blockedUnverified.reason).toBe("unverified_source");
    expect(blockedUnverified.failedNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeKey: "qa_signoff", code: "unverified_source" }),
      ]),
    );
    expect(runner.deliveryStore.list()).toHaveLength(0);

    // Restore verified source and emit final versioned delivery.
    runner.sources.set("qa_signoff", savedQaSource);
    const delivered = await runner.deliver();
    expect(delivered.status).toBe("delivered");
    if (delivered.status !== "delivered") throw new Error("Expected cold-chain delivery");
    expect(delivered.delivery.factVersion).toBe(1);
    expect(delivered.delivery.factVersionDigest).toBe(
      computeFactVersionDigest(runner.plan, runner.state, 1),
    );
    expect(delivered.delivery.nodeVersions.find((n) => n.nodeKey === "route_audit")).toMatchObject({
      round: 1,
      evidenceVersion: routeV1.evidence.version,
    });
    expect(delivered.delivery.merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "field:observedTempC", value: 4.2, unit: "C" }),
        expect.objectContaining({ key: "field:elapsedHours", value: 6, unit: "h" }),
      ]),
    );

    const repeated = await runner.deliver({
      deliveryVersion: 1,
      previous: delivered.delivery.receipt,
    });
    expect(repeated.status).toBe("delivered");
    if (repeated.status !== "delivered") throw new Error("Expected deduplicated delivery");
    expect(repeated.deduplicated).toBe(true);
    expect(runner.deliveryStore.list()).toHaveLength(1);
  });
});
