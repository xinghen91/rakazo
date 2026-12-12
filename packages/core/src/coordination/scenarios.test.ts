import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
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
} from "./index.js";
import {
  evaluateCoordinationPlan,
  mergeCoordinationDeliverable,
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
  const facts: Record<string, boolean | number> = {};
  const sources = new Map<string, CoordinationDeliveryInput["sources"][number]>();
  const evaluate = () => evaluateCoordinationPlan(plan, { nodes, facts });
  const nextRound = (key: string) => (sources.get(key)?.round ?? 0) + 1;
  function evidence(key: string, fields?: CoordinationEvidence["fields"]): CoordinationEvidence {
    const node = plan.nodes.find((entry) => entry.key === key)!;
    const round = nextRound(key);
    const version = createHash("sha256")
      .update(JSON.stringify([key, round, fields]))
      .digest("hex");
    return {
      output: node.output,
      ref: `message:${key}-${round}`,
      version,
      fields,
      authorId: `author-${key}`,
      review: { reviewerId: "reviewer", version, decision: "accepted" },
    };
  }
  function accept(key: string, fields?: CoordinationEvidence["fields"]) {
    const { ready, accepted } = evaluate();
    expect(ready).toContain(key);
    const result = evidence(key, fields);
    expect(validateCoordinationEvidence(plan, key, result, { nodes, facts })).toEqual([]);
    const { needs } = plan.nodes.find((entry) => entry.key === key)!;
    const inputVersions = Object.fromEntries(
      needs.filter((id) => accepted.includes(id)).map((id) => [id, nodes[id]!.evidence!.version]),
    );
    const round = nextRound(key);
    sources.set(key, {
      nodeKey: key,
      round,
      runId: `run-${key}-${round}`,
      message: { ref: result.ref, version: result.version },
      files: [],
    });
    nodes[key] = {
      ...nodes[key],
      status: "accepted",
      inputVersions,
      expectedVersion: result.version,
      evidence: result,
    };
    return result;
  }
  function merge(
    previous?: CoordinationDeliveryInput["previous"],
    confirmation?: CoordinationDeliveryInput["confirmation"],
  ) {
    return mergeCoordinationDeliverable({
      plan,
      state: { nodes, facts },
      rootTicketId: "root",
      planVersion: 1,
      previous,
      deliveryVersion: (previous?.deliveryVersion ?? 0) + 1,
      sources: [...sources.values()],
      requireConfirmation: true,
      confirmation,
    });
  }
  async function deliver(previous?: CoordinationDeliveryInput["previous"]) {
    const preview = await merge(previous);
    if (preview.status !== "needs_confirmation") throw new Error("Expected a delivery preview");
    expect(preview.conflicts).toEqual([]);
    const result = await merge(previous, {
      digest: preview.digest,
      reviewerId: "manager",
      decision: "confirmed",
      reason: "Verified internal deliverables",
      choices: [],
    });
    if (result.status !== "ready") throw new Error("Expected an internal delivery");
    return result;
  }
  return { plan, nodes, facts, evaluate, evidence, accept, merge, deliver };
}

describe("coordination across domains", () => {
  it("keeps a verified client while the producer corrects its contract, then requires an independent test", async () => {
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
      deliverables: [
        "requirements trace",
        "contract",
        "changes",
        "test run",
        "release recommendation",
      ],
      nodes: [
        step("A", [], "requirements trace"),
        step("B", ["A"], "contract", { fields: [field("schema", "string")] }),
        step("C", ["B"], "client"),
        step("D", ["B"], "server", { checks: ["SW2"], fields: [field("schema", "string")] }),
        step("changes", ["C", "D"], "changes"),
        step("E", ["changes"], "test run", {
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
      waiting: ["changes", "E", "F"],
      complete: false,
    });
    run.nodes.D = { status: "pending" };
    run.accept("D", { schema: "orderId" });
    run.accept("changes");
    run.nodes.E = { status: "completed" };
    expect(run.evaluate().ready).toEqual([]);
    expect(await run.merge()).toMatchObject({ status: "blocked", reason: "incomplete" });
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
    run.nodes.E = { status: "pending" };
    const firstTest = run.accept("E", { denied: true });
    run.accept("F");
    expect(run.evaluate().complete).toBe(true);
    run.nodes.D = { status: "pending" };
    run.accept("D", { schema: "orderId" });
    expect(run.evaluate()).toMatchObject({
      complete: false,
      decisions: { changes: { reason: "stale_inputs" }, E: { status: "waiting" } },
    });
    run.nodes.changes = { status: "pending" };
    run.accept("changes");
    expect(run.evaluate().decisions.E).toMatchObject({ reason: "stale_inputs" });
    run.nodes.E = { status: "pending" };
    const rerun = run.accept("E", { denied: true });
    rerun.review!.version = firstTest.version;
    expect(run.evaluate().decisions.E).toMatchObject({
      status: "rejected",
      issues: [{ code: "stale_review", path: "nodes.E.evidence.review.version" }],
    });
    expect(await run.merge()).toMatchObject({ status: "blocked", reason: "incomplete" });
    rerun.review!.version = rerun.version;
    expect(run.evaluate().decisions.F).toMatchObject({ reason: "stale_inputs" });
    run.nodes.F = { status: "pending" };
    run.accept("F");
    const result = await run.deliver();
    expect(result.sources.map(({ runId }) => runId)).toEqual([
      "run-A-1",
      "run-B-1",
      "run-C-1",
      "run-D-2",
      "run-E-2",
      "run-F-2",
      "run-changes-2",
    ]);
    expect(result.merged).toMatchObject([
      { key: "field:denied", value: true, ref: rerun.ref },
      { key: "field:schema", value: "orderId" },
    ]);
  });

  it("rejects a capacity-only promise, reuses the capacity check and accepts a split proposal", async () => {
    const demand = op("mul", { fact: "chairs" }, { fact: "perChair" });
    const stock = { fact: "stock" };
    const capacityField = { node: "C", field: "capacity" };
    const batch = op("min", op("floor", op("div", stock, { fact: "perChair" })), capacityField);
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
        rule("capacityCheck", op("eq", capacityField, { fact: "capacity" }), "Verify capacity"),
        rule(
          "split",
          op(
            "and",
            op("eq", { node: "D", field: "fullKits" }, batch),
            op("eq", { node: "D", field: "remainder" }, op("mod", stock, { fact: "perChair" })),
            op("eq", { node: "D", field: "deferred" }, op("sub", { fact: "chairs" }, batch)),
          ),
          "Only complete kits can ship",
        ),
        rule("M01", op("gte", stock, demand), "Do not promise incomplete kits"),
      ],
      deliverables: ["shortage report", "assumptions", "draft"],
      nodes: [
        step("A", [], "order"),
        step("B", ["A"], "shortage report", {
          inputs: ["stock"],
          fields: [field("requiredQty"), field("shortage")],
          checks: ["materials"],
        }),
        step("C", ["A"], "capacity", {
          inputs: ["capacity"],
          fields: [field("capacity")],
          checks: ["capacityCheck"],
        }),
        step("D", ["B", "C"], "split options", {
          condition: "needsSupply",
          fields: [field("fullKits"), field("remainder"), field("deferred")],
          checks: ["split"],
        }),
        step("E", ["B", "C", "D"], "assumptions", { independentReview: true }),
        step("F", ["E"], "draft"),
        step("G", ["F"], "commitment", {
          required: false,
          guards: ["M01"],
          approval: "M02",
        }),
      ],
    });
    run.accept("A");
    expect(
      evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts: { stock: null } }).ready,
    ).toEqual(["C"]);
    run.accept("B", { requiredQty: 480, shortage: 30 });
    const capacity = run.accept("C", { capacity: 130 });
    const corrected = { fullKits: 112, remainder: 2, deferred: 8 };
    for (const error of [{ fullKits: 120 }, { fullKits: 130 }, { remainder: 0 }, { deferred: 0 }]) {
      const wrong = run.evidence("D", { ...corrected, ...error });
      expect(validateCoordinationEvidence(run.plan, "D", wrong, run)).toMatchObject([
        { code: "rule_failed", ruleId: "split" },
      ]);
    }
    expect(await run.merge()).toMatchObject({ status: "blocked", reason: "incomplete" });
    run.accept("D", corrected);
    run.accept("E");
    run.accept("F");
    expect(run.evaluate()).toMatchObject({
      ready: [],
      complete: true,
      rejected: ["G"],
      decisions: { G: { reason: "guard_failed", ruleId: "M01" } },
      progress: { required: 6, accepted: 6 },
    });
    const split = await run.deliver();
    expect(split.merged).toMatchObject([
      { key: "field:capacity", value: 130 },
      { key: "field:deferred", value: 8 },
      { key: "field:fullKits", value: 112 },
      { key: "field:remainder", value: 2 },
      { key: "field:requiredQty", value: 480 },
      { key: "field:shortage", value: 30 },
    ]);

    run.facts.stock = 480;
    run.nodes.B = { status: "pending" };
    const restocked = run.accept("B", { requiredQty: 480, shortage: 0 });
    expect(run.evaluate()).toMatchObject({
      skipped: ["D"],
      decisions: { E: { reason: "stale_inputs", dependencies: ["B", "C"] } },
    });
    expect((await run.merge(split.receipt)).status).toBe("blocked");
    run.nodes.E = { status: "pending" };
    run.accept("E");
    run.nodes.F = { status: "pending" };
    run.accept("F");
    const sufficient = await run.deliver(split.receipt);
    expect(sufficient.receipt.deliveryVersion).toBe(2);
    expect(sufficient.sources).toMatchObject([
      { nodeKey: "A", round: 1 },
      { nodeKey: "B", round: 2 },
      { nodeKey: "C", round: 1, version: capacity.version },
      {
        nodeKey: "E",
        inputVersions: [
          ["B", restocked.version],
          ["C", capacity.version],
        ],
      },
      { nodeKey: "F", round: 2 },
    ]);
    expect(sufficient.merged).toMatchObject([
      { key: "field:capacity", value: 130 },
      { key: "field:requiredQty", value: 480 },
      { key: "field:shortage", value: 0 },
    ]);
    expect(run.evaluate().decisions.G).toMatchObject({ status: "waiting", reason: "approval" });
  });

  it("escalates once at the threshold and checks first response independently of arrival", async () => {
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
      deliverables: ["coverage", "roster", "reply draft", "follow-up checklist"],
      nodes: [
        step("A", [], "service window"),
        step("B", ["A"], "coverage", { fields: [field("due")], checks: ["S01"] }),
        step("C", ["A"], "roster"),
        step("D", ["C"], "escalation", { condition: "S02", fields: [field("escalatedAt")] }),
        step("E", ["B", "C", "D"], "review", { independentReview: true }),
        step("F", ["E"], "reply draft", { criteria: ["Remove customer identifiers"] }),
        step("followup", ["E"], "follow-up checklist"),
        step("G", ["F"], "send", { approval: "dispatch", required: false }),
      ],
    });
    run.accept("A");
    run.accept("C");
    const at = (now: number) =>
      evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts: { now } });
    expect(at(559).skipped).toEqual(["D"]);
    expect(at(560).ready).toEqual(["B", "D"]);
    expect(
      evaluateCoordinationPlan(run.plan, { nodes: run.nodes, facts: { accepted: true } }).skipped,
    ).toEqual(["D"]);
    run.accept("D", { escalatedAt: 561 });
    expect(at(562).ready).toEqual(["B"]);
    expect(
      validateCoordinationEvidence(run.plan, "B", run.evidence("B", { due: 630 }), run),
    ).toMatchObject([{ ruleId: "S01" }]);
    run.accept("B", { due: 570 });
    run.accept("E");
    const reply = run.accept("F");
    run.accept("followup");
    delete reply.review;
    expect(run.evaluate().decisions.F).toMatchObject({
      status: "rejected",
      issues: [{ code: "review_required" }],
    });
    expect((await run.merge()).status).toBe("blocked");
    reply.review = { reviewerId: "reviewer", version: reply.version, decision: "accepted" };
    expect(run.evaluate()).toMatchObject({ complete: true, waiting: ["G"], ready: [] });
    const result = await run.deliver();
    expect(result.merged).toMatchObject([
      { key: "field:due", value: 570 },
      { key: "field:escalatedAt", value: 561 },
    ]);
    expect(result.sources.filter((item) => item.nodeKey === "D")).toMatchObject([{ round: 1 }]);
    expect(result.checklist).toContainEqual({
      nodeKey: "G",
      status: "waiting",
      reason: "approval",
    });
    expect(result.sources.some((item) => item.nodeKey === "G")).toBe(false);
    run.nodes.G = { status: "pending", approval: "approved" };
    expect(run.evaluate().ready).toEqual(["G"]);
  });

  it("adds a library digitization workflow with missing rights and conflicting source counts", async () => {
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
    const catalog = run.accept("catalog", { pages: 41 });
    const incomplete = run.accept("scan", { pages: 40 });
    expect(run.evaluate().decisions.merge).toMatchObject({
      status: "rejected",
      inputs: { "catalog.pages": 41, "scan.pages": 40 },
    });
    const rejected = await run.merge();
    expect(rejected).toMatchObject({
      status: "blocked",
      reason: "incomplete",
      conflicts: [
        {
          key: "field:pages",
          alternatives: [
            { ref: catalog.ref, value: 41, authorId: "author-catalog" },
            { ref: incomplete.ref, value: 40, authorId: "author-scan" },
          ],
        },
      ],
    });
    expect(rejected).not.toHaveProperty("receipt");
    run.nodes.scan = { status: "pending" };
    const corrected = run.accept("scan", { pages: 41 });
    expect(run.evaluate().decisions.merge).toMatchObject({
      status: "waiting",
      missing: ["licensed"],
    });
    expect(await run.merge()).toMatchObject({ status: "blocked", conflicts: [] });
    run.facts.licensed = true;
    run.accept("merge");
    const result = await run.deliver();
    expect(result.merged).toMatchObject([{ key: "field:pages", value: 41 }]);
    expect(result.sources).toMatchObject([
      { nodeKey: "catalog", round: 1, ref: catalog.ref },
      {
        nodeKey: "merge",
        inputVersions: [
          ["catalog", catalog.version],
          ["scan", corrected.version],
        ],
      },
      { nodeKey: "scan", round: 2, ref: corrected.ref },
    ]);
    run.facts.licensed = false;
    expect(await run.merge(result.receipt)).toMatchObject({
      status: "blocked",
      reason: "incomplete",
    });
  });
});
