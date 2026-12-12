import { describe, expect, it } from "vitest";
import type {
  CoordinationEvidence,
  CoordinationExpression,
  CoordinationFact,
  CoordinationField,
  CoordinationNode,
  CoordinationNodeState,
  CoordinationPlan,
  CoordinationRule,
} from "./index.js";
import {
  evaluateCoordinationPlan,
  parseCoordinationPlan,
  validateCoordinationEvidence,
} from "./index.js";

function step(
  key: string,
  needs: string[],
  output: string,
  options: Partial<CoordinationNode> = {},
): CoordinationNode {
  return { key, title: output, role: "planner", needs, output, ...options };
}

function field(key: string, type: CoordinationField["type"] = "number"): CoordinationField {
  return { key, type };
}

function fact(key: string, value: number | boolean | null, unit?: string): CoordinationFact {
  return {
    ...field(key, typeof value === "boolean" ? "boolean" : "number"),
    value,
    unit,
    source: "brief",
  };
}

function op(
  op: Extract<CoordinationExpression, { op: string }>["op"],
  ...args: CoordinationExpression[]
): CoordinationExpression {
  return { op, args };
}

function rule(id: string, test: CoordinationExpression, description: string): CoordinationRule {
  return { id, test, description, source: "policy-v1" };
}

function replay(draft: CoordinationPlan) {
  const plan = parseCoordinationPlan(JSON.stringify(draft));
  const nodes: Record<string, CoordinationNodeState> = {};
  const evaluate = () => evaluateCoordinationPlan(plan, { nodes });
  function evidence(key: string, fields?: CoordinationEvidence["fields"]): CoordinationEvidence {
    const node = plan.nodes.find((entry) => entry.key === key)!;
    return {
      output: node.output,
      ref: `artifact-${key}`,
      version: "v1",
      fields,
      authorId: "author",
      review: node.independentReview
        ? { reviewerId: "reviewer", version: "v1", decision: "accepted" }
        : undefined,
    };
  }
  function accept(key: string, fields?: CoordinationEvidence["fields"]) {
    expect(evaluate().ready).toContain(key);
    const result = evidence(key, fields);
    expect(validateCoordinationEvidence(plan, key, result, { nodes })).toEqual([]);
    nodes[key] = { ...nodes[key], status: "accepted", evidence: result };
  }
  return { plan, nodes, evaluate, evidence, accept };
}

describe("coordination across domains", () => {
  it("keeps a verified client while the producer corrects its contract, then requires an independent test", () => {
    const run = replay({
      title: "Read-only order export",
      summary: "Verify the interface and deny unauthorized export",
      facts: [],
      rules: [
        rule(
          "SW1",
          op("eq", { node: "E", field: "denied" }, true),
          "Unauthorized export is denied",
        ),
        rule(
          "SW2",
          op("eq", { node: "B", field: "schema" }, { node: "D", field: "schema" }),
          "Match the interface",
        ),
      ],
      deliverables: ["release recommendation"],
      nodes: [
        step("A", [], "scope"),
        step("B", ["A"], "contract", { fields: [field("schema", "string")] }),
        step("C", ["B"], "client"),
        step("D", ["B"], "server", { checks: ["SW2"], fields: [field("schema", "string")] }),
        step("E", ["C", "D"], "test run", {
          independentReview: true,
          checks: ["SW1"],
          fields: [field("denied", "boolean")],
        }),
        step("F", ["E"], "release recommendation"),
      ],
    });
    run.accept("A");
    run.accept("B", { schema: "orderId" });
    expect(run.evaluate().ready).toEqual(["C", "D"]);
    run.accept("C");
    run.nodes.D = { status: "accepted", evidence: run.evidence("D", { schema: "id" }) };
    expect(run.evaluate()).toMatchObject({
      accepted: ["A", "B", "C"],
      rejected: ["D"],
      waiting: ["E", "F"],
      complete: false,
    });
    run.nodes.D = { status: "pending" };
    run.accept("D", { schema: "orderId" });
    run.nodes.E = { status: "completed" };
    expect(run.evaluate().ready).toEqual([]);
    const testResult = run.evidence("E", { denied: true });
    expect(
      validateCoordinationEvidence(run.plan, "E", { ...testResult, ref: "" }, run),
    ).toMatchObject([{ code: "missing_reference" }]);
    expect(
      validateCoordinationEvidence(run.plan, "E", { ...testResult, authorId: "reviewer" }, run),
    ).toMatchObject([{ code: "independent_review" }]);
    expect(
      validateCoordinationEvidence(run.plan, "E", run.evidence("E", { denied: false }), run),
    ).toMatchObject([{ ruleId: "SW1" }]);
    run.nodes.E = { status: "accepted", evidence: testResult, inputVersions: { C: "v1", D: "v1" } };
    run.accept("F");
    expect(run.evaluate().complete).toBe(true);
    run.nodes.D.evidence = { ...run.evidence("D", { schema: "orderId" }), version: "v2" };
    expect(run.evaluate()).toMatchObject({
      complete: false,
      decisions: { E: { reason: "stale_inputs" }, F: { status: "waiting" } },
    });
  });

  it("rejects a capacity-only promise, reuses the capacity check and accepts a split proposal", () => {
    const demand = op("mul", { fact: "chairs" }, { fact: "perChair" });
    const stock = { fact: "stock" };
    const batch = op("min", op("floor", op("div", stock, { fact: "perChair" })), {
      fact: "capacity",
    });
    const run = replay({
      title: "Chair delivery",
      summary: "Assess materials and capacity independently",
      facts: [fact("chairs", 120), fact("perChair", 4), fact("stock", 450), fact("capacity", 130)],
      rules: [
        rule("needsSupply", op("lt", stock, demand), "Evaluate alternatives if stock is short"),
        rule(
          "materials",
          op(
            "and",
            op("eq", { node: "B", field: "requiredQty" }, demand),
            op("eq", { node: "B", field: "shortage" }, op("max", 0, op("sub", demand, stock))),
          ),
          "Reconcile requirements with stock",
        ),
        rule(
          "M01",
          op(
            "and",
            op("eq", { node: "D", field: "fullKits" }, batch),
            op("eq", { node: "D", field: "remainder" }, op("mod", stock, { fact: "perChair" })),
          ),
          "Only complete kits can ship",
        ),
        rule("sufficient", op("gte", stock, demand), "Do not promise incomplete kits"),
      ],
      deliverables: ["shortage report", "draft"],
      nodes: [
        step("A", [], "order"),
        step("B", ["A"], "shortage report", {
          inputs: ["stock"],
          fields: [field("requiredQty"), field("shortage")],
          checks: ["materials"],
        }),
        step("C", ["A"], "capacity", { inputs: ["capacity"] }),
        step("D", ["B", "C"], "split options", {
          condition: "needsSupply",
          fields: [field("fullKits"), field("remainder")],
          checks: ["M01"],
        }),
        step("E", ["B", "C", "D"], "assumptions", { independentReview: true }),
        step("F", ["E"], "draft"),
        step("G", ["F"], "commitment", {
          required: false,
          guards: ["sufficient"],
          approval: "M02",
        }),
      ],
    });
    run.accept("A");
    expect(
      evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts: { stock: null } }).ready,
    ).toEqual(["C"]);
    run.accept("B", { requiredQty: 480, shortage: 30 });
    run.accept("C");
    const wrong = run.evidence("D", { fullKits: 120, remainder: 2 });
    expect(validateCoordinationEvidence(run.plan, "D", wrong, run)).toMatchObject([
      { code: "rule_failed", ruleId: "M01" },
    ]);
    run.accept("D", { fullKits: 112, remainder: 2 });
    run.accept("E");
    run.accept("F");
    expect(run.evaluate()).toMatchObject({
      ready: [],
      complete: true,
      rejected: ["G"],
      progress: { required: 6, accepted: 6 },
    });
    run.nodes.B = {
      status: "accepted",
      evidence: run.evidence("B", { requiredQty: 480, shortage: 0 }),
    };
    const sufficient = evaluateCoordinationPlan(run.plan, {
      nodes: run.nodes,
      facts: { stock: 480 },
    });
    expect(sufficient).toMatchObject({ skipped: ["D"], decisions: { G: { reason: "approval" } } });
  });

  it("escalates once at the threshold and checks first response independently of arrival", () => {
    const run = replay({
      title: "Repair request",
      summary: "Working day, 09:00–18:00, minutes since midnight",
      facts: [
        fact("received", 540, "min"),
        fact("now", 561, "min"),
        fact("accepted", false),
        fact("delay", 20, "min"),
        fact("response", 30, "min"),
      ],
      rules: [
        rule(
          "S01",
          op(
            "eq",
            { node: "B", field: "due" },
            op("add", { fact: "received" }, { fact: "response" }),
          ),
          "Response deadline",
        ),
        rule(
          "S02",
          op(
            "and",
            op("not", { fact: "accepted" }),
            op("gte", { fact: "now" }, op("add", { fact: "received" }, { fact: "delay" })),
          ),
          "Escalate unanswered requests",
        ),
      ],
      deliverables: ["reply draft"],
      nodes: [
        step("A", [], "service window"),
        step("B", ["A"], "coverage", { fields: [field("due")], checks: ["S01"] }),
        step("C", ["A"], "roster"),
        step("D", ["C"], "escalation", { condition: "S02" }),
        step("E", ["B", "C", "D"], "review", { independentReview: true }),
        step("F", ["E"], "reply draft"),
        step("G", ["F"], "send", { approval: "dispatch", required: false }),
      ],
    });
    run.accept("A");
    run.accept("C");
    const at = (now: number) =>
      evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts: { now } });
    expect(at(559).skipped).toEqual(["D"]);
    expect(at(560).ready).toEqual(["B", "D"]);
    run.accept("D");
    expect(run.evaluate().ready).toEqual(["B"]);
    expect(
      validateCoordinationEvidence(run.plan, "B", run.evidence("B", { due: 630 }), run),
    ).toMatchObject([{ ruleId: "S01" }]);
    run.accept("B", { due: 570 });
    run.accept("E");
    run.accept("F");
    expect(run.evaluate()).toMatchObject({ complete: true, waiting: ["G"], ready: [] });
    run.nodes.G = { status: "pending", approval: "approved" };
    expect(run.evaluate().ready).toEqual(["G"]);
  });

  it("adds a library digitization workflow with missing rights and conflicting source counts", () => {
    const run = replay({
      title: "馆藏数字化",
      summary: "核对馆藏目录与扫描件，授权后开放",
      facts: [
        { key: "licensed", type: "boolean", value: null, source: "待查", question: "已获授权吗？" },
      ],
      rules: [
        rule("rights", { fact: "licensed" }, "Permission required"),
        rule(
          "counts",
          op("eq", { node: "catalog", field: "pages" }, { node: "scan", field: "pages" }),
          "Page counts must agree",
        ),
      ],
      deliverables: ["index"],
      nodes: [
        step("catalog", [], "catalog", { fields: [field("pages")] }),
        step("scan", [], "images", { fields: [field("pages")] }),
        step("merge", ["catalog", "scan"], "index", { guards: ["counts", "rights"] }),
      ],
    });
    run.accept("catalog", { pages: 41 });
    run.accept("scan", { pages: 40 });
    expect(run.evaluate().decisions.merge).toMatchObject({
      status: "rejected",
      inputs: { "catalog.pages": 41, "scan.pages": 40 },
    });
    run.nodes.scan = { status: "pending" };
    run.accept("scan", { pages: 41 });
    expect(run.evaluate().decisions.merge).toMatchObject({
      status: "waiting",
      missing: ["licensed"],
    });
    const facts = { licensed: true };
    expect(evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts }).ready).toEqual([
      "merge",
    ]);
    run.nodes.merge = { status: "accepted", evidence: run.evidence("merge") };
    expect(evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts }).complete).toBe(true);
  });
});
