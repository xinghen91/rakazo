import { describe, expect, it, vi } from "vitest";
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

describe("business delivery deadlines", () => {
  const due = "2026-12-13T09:30:00+08:00";
  const cutoff = Date.parse("2026-12-13T01:30:00Z");
  const timed = {
    ...plan,
    nodes: [
      { ...first, due },
      last,
      { ...first, key: "C", output: "Independent", due: "2026-12-13T01:31:00Z" },
      { ...first, key: "D", output: "Unscheduled" },
    ],
  };

  it("closes only the due branch at the exact instant and holds its successor", () => {
    vi.useFakeTimers({ now: cutoff - 1 });
    expect(evaluateCoordinationPlan(timed).ready).toEqual(["A", "C", "D"]);
    vi.setSystemTime(cutoff);
    const result = evaluateCoordinationPlan(timed);
    expect(result.ready).toEqual(["C", "D"]);
    expect(result.decisions.A).toEqual({ status: "waiting", reason: "due_elapsed" });
    expect(result.decisions.B).toMatchObject({ reason: "dependencies", dependencies: ["A"] });
    expect(result.complete).toBe(false);
  });

  it.each(["in 15 minutes", "2026-12-13", "2026-12-13T09:30:00", "2026-02-30T09:30:00Z"])(
    "holds ambiguous or invalid due %s without inferring a timezone or relative start",
    (value) => {
      const result = evaluateCoordinationPlan({ ...plan, nodes: [{ ...first, due: value }, last] });
      expect(result.decisions.A).toEqual({ status: "waiting", reason: "due_unresolved" });
    },
  );

  it("keeps work in progress, reviews, and accepted outputs intact after the cutoff", () => {
    vi.useFakeTimers({ now: cutoff + 1 });
    for (const status of ["running", "review", "failed", "canceled"] as const) {
      const result = evaluateCoordinationPlan(timed, { nodes: { A: { status } } });
      expect(result.decisions.A?.reason).toBe(status);
      expect(result.ready).not.toContain("A");
    }
    const accepted = evaluateCoordinationPlan(timed, { nodes: { A: { status: "accepted" } } });
    expect(accepted.accepted).toEqual(["A"]);
    expect(accepted.ready).toContain("B");
    expect(
      evaluateCoordinationPlan(timed, { nodes: { A: { status: "ready" } } }).decisions.A,
    ).toMatchObject({ reason: "due_elapsed" });
  });
});

describe("plan contract", () => {
  it("requires an explicit source before a plan names any capability", () => {
    const prompt = buildCoordinationPrompt({ business: "Schedule a delivery" });
    expect(prompt.system).toContain("Omit capabilities entirely");
    expect(prompt.system).toContain("never invent or guess a capability name");
    expect(prompt.system).toContain(
      "input business rules or an explicit available-capabilities list",
    );
    expect(prompt.system).toContain("MUST share the exact same unit string");
  });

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
