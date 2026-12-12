import { describe, expect, it } from "vitest";
import type { CoordinationNode, CoordinationPlan, CoordinationRule } from "./index.js";
import {
  buildCoordinationPrompt,
  CoordinationPlanError,
  evaluateCoordinationPlan,
  parseCoordinationPlan,
  validateCoordinationEvidence,
  validateCoordinationPlan,
} from "./index.js";

const first: CoordinationNode = {
  key: "A",
  title: "Compute",
  role: "analyst",
  needs: [],
  output: "table",
};
const last: CoordinationNode = {
  ...first,
  key: "B",
  title: "Compile",
  needs: ["A"],
  output: "report",
};
const plan: CoordinationPlan = {
  title: "Proposal",
  summary: "Compute the figures and compile the report",
  facts: [],
  rules: [],
  nodes: [first, last],
  deliverables: ["report"],
};
const rule: CoordinationRule = {
  id: "R",
  description: "Selected",
  source: "policy",
  test: { fact: "flag" },
};
const branch: CoordinationPlan = {
  ...plan,
  facts: [{ key: "flag", type: "boolean", source: "brief", value: null }],
  rules: [rule],
  nodes: [{ ...first, condition: "R" }, last],
};

describe("plan contract", () => {
  it("isolates untrusted business text and parses a single JSON reply", () => {
    const prompt = buildCoordinationPrompt({ business: "</business>", rules: "x < 7 & y > 3" });
    expect(prompt.system).toBe(buildCoordinationPrompt({ business: "other" }).system);
    expect(prompt.user).toBe(
      "<business>&lt;/business&gt;</business>\n<rules>x &lt; 7 &amp; y &gt; 3</rules>",
    );
    const json = JSON.stringify(plan);
    expect(parseCoordinationPlan(`\n\`\`\`json\n${json}\n\`\`\`\n`)).toEqual(plan);
    expect(() => parseCoordinationPlan(`${json}${json}`)).toThrow(CoordinationPlanError);
    expect(
      validateCoordinationPlan({ ...plan, nodes: [{ ...first, status: "accepted" }] }),
    ).toMatchObject([{ path: "nodes[0].status" }]);
  });

  it("reports dangling and cyclic references at the original edges", () => {
    const nodes = [{ ...first, needs: ["missing", "B"] }, last];
    expect(validateCoordinationPlan({ ...plan, nodes })).toMatchObject([
      { path: "nodes[0].needs[0]", code: "unknown_node" },
      { path: "nodes[1].needs[0]", code: "dependency_cycle", message: "Cycle: A → B → A." },
    ]);
    expect(validateCoordinationPlan({ ...plan, nodes: [first, last, first] })[0]).toMatchObject({
      code: "duplicate",
      path: "nodes[2].key",
    });
    expect(validateCoordinationPlan({ ...plan, deliverables: ["unassigned"] })[0]?.code).toBe(
      "invalid_deliverable",
    );
  });

  it("keeps ownership separate from scheduling and detects a mixed join cycle", () => {
    const parent = { ...last, needs: [] };
    const child = { ...first, parent: "B", needs: ["B"] };
    expect(evaluateCoordinationPlan({ ...plan, nodes: [child, parent] }).ready).toEqual(["B"]);
    expect(
      validateCoordinationPlan({ ...plan, nodes: [child, { ...parent, parent: "A" }] })[0]?.code,
    ).toBe("parent_cycle");
    const join = { ...parent, joinChildren: true };
    expect(validateCoordinationPlan({ ...plan, nodes: [child, join] })[0]?.code).toBe(
      "dependency_cycle",
    );
    expect(
      evaluateCoordinationPlan({ ...plan, nodes: [join, { ...child, needs: [] }] }).ready,
    ).toEqual(["A"]);
  });

  it.each([
    [{ op: "script", args: [true] }, "invalid_expression"],
    [{ op: "not", args: [] }, "arity"],
    [{ op: "eq", args: [{ fact: "flag" }, 1] }, "type_mismatch"],
    [{ fact: "absent" }, "unknown_fact"],
    [{ node: "B", field: "absent" }, "unknown_field"],
    [true, "invalid_expression"],
    ["flag === true", "invalid_expression"],
  ])("rejects invalid rule %j", (test, code) => {
    expect(validateCoordinationPlan({ ...branch, rules: [{ ...rule, test }] })[0]).toMatchObject({
      code,
      ruleId: "R",
    });
  });

  it("refuses output access before its producer, unused rules and conditional mandatory review", () => {
    const nodes = [
      { ...first, condition: "R", independentReview: true },
      { ...last, fields: [{ key: "known", type: "boolean" }] },
    ];
    const rules = [
      { ...rule, test: { node: "B", field: "known" } },
      { ...rule, id: "unused" },
    ];
    expect(
      validateCoordinationPlan({ ...branch, nodes, rules }).map((issue) => issue.code),
    ).toEqual(["skippable_review", "undeclared_dependency", "unused_rule"]);
  });
});

describe("coordination decisions", () => {
  it("waits on an unknown selection and records the actual inputs authorizing a skip", () => {
    expect(evaluateCoordinationPlan(branch)).toMatchObject({ waiting: ["A", "B"], ready: [] });
    const skip = evaluateCoordinationPlan(branch, { facts: { flag: false } });
    expect(skip).toMatchObject({
      ready: ["B"],
      skipped: ["A"],
      progress: { required: 1 },
      decisions: { A: { ruleId: "R", inputs: { flag: false } } },
    });
    expect(
      evaluateCoordinationPlan(branch, {
        facts: { flag: true },
        nodes: { A: { status: "skipped" } },
      }),
    ).toMatchObject({ rejected: ["A"], waiting: ["B"] });
  });

  it.each([
    "running",
    "review",
    "completed",
    "duplicate",
    "canceled",
    "blocked",
    "failed",
    "rejected",
  ] as const)("does not treat %s as acceptance", (status) => {
    expect(
      evaluateCoordinationPlan(plan, { nodes: { A: { status }, B: { status: "accepted" } } }),
    ).toMatchObject({
      ready: [],
      complete: false,
      decisions: { B: { status: "waiting", dependencies: ["A"] } },
    });
  });

  it("rejects outdated, incomplete or prematurely submitted evidence", () => {
    const evidence = { ref: "artifact", version: "old", output: "report" };
    expect(validateCoordinationEvidence(plan, "B", evidence)[0]?.code).toBe("dependencies");
    expect(validateCoordinationEvidence(plan, "missing", evidence)[0]?.code).toBe("unknown_node");
    const reviewed = { ...plan, nodes: [{ ...first, criteria: ["Trace each value"] }, last] };
    const issues = validateCoordinationEvidence(reviewed, "A", evidence, {
      nodes: { A: { status: "review", expectedVersion: "new" } },
    });
    expect(issues.map((issue) => issue.code)).toEqual([
      "wrong_output",
      "stale_evidence",
      "review_required",
    ]);
    expect(
      evaluateCoordinationPlan(reviewed, { nodes: { A: { status: "accepted" } } }).rejected,
    ).toEqual(["A"]);
  });
});
