import { describe, expect, it } from "vitest";
import { CoordinationPlanError } from "./contract.js";
import { evaluateCoordinationPlan } from "./evaluate.js";
import type {
  FactAmendment,
  FactAmendmentRequest,
  FactAmendmentSnapshot,
} from "./fact-amendment.js";
import { planFactAmendment } from "./fact-amendment.js";
import type { CoordinationNode, CoordinationPlan } from "./types.js";

function node(key: string, options: Partial<CoordinationNode> = {}): CoordinationNode {
  return { key, title: key, role: "Planner", output: key, needs: [], ...options };
}

const plan: CoordinationPlan = {
  title: "Order",
  summary: "Check availability and capacity",
  facts: [
    { key: "stock", type: "number", unit: "pcs", value: null, source: "brief" },
    { key: "order", type: "number", unit: "pcs", value: 120, source: "brief" },
    { key: "rush", type: "boolean", value: null, source: "brief" },
    { key: "address", type: "string", value: null, source: "brief" },
  ],
  rules: [
    {
      id: "shortage",
      source: "policy",
      description: "Stock below order",
      test: { op: "not", args: [{ op: "gte", args: [{ fact: "stock" }, { fact: "order" }] }] },
    },
    { id: "expedite", source: "policy", description: "Rush delivery", test: { fact: "rush" } },
  ],
  nodes: [
    node("report", { needs: ["merge", "capacity"] }),
    node("merge", { joinChildren: true }),
    node("buy", { parent: "merge", condition: "shortage", approval: "manager" }),
    node("count", { inputs: ["stock"], parent: "merge" }),
    node("alert", { guards: ["shortage"] }),
    node("audit", { checks: ["shortage"] }),
    node("express", { condition: "expedite" }),
    node("ship", { needs: ["express"], inputs: ["address"] }),
    node("capacity"),
    node("independent"),
  ],
  deliverables: ["report"],
};
const snapshot: FactAmendmentSnapshot = {
  plan,
  planVersion: 4,
  factVersion: 0,
  assignments: [{ nodeKey: "capacity" }],
  state: {
    nodes: {
      capacity: {
        status: "accepted",
        expectedVersion: "v1",
        evidence: { ref: "report", output: "capacity", version: "v1" },
      },
    },
  },
};
const stock = { key: "stock", value: 0, unit: "pcs" };
const rush = { key: "rush", value: false };
const address = { key: "address", value: "Workshop" };

function amend(changes: readonly FactAmendment[], current = snapshot) {
  return planFactAmendment(current, { planVersion: 4, factVersion: current.factVersion, changes });
}

describe("fact supplements", () => {
  it("calculates direct and transitive impact in dependency order without restarting accepted work", () => {
    const before = structuredClone(snapshot);
    const result = amend([address, rush, stock]);
    expect(snapshot).toEqual(before);
    expect(result).toMatchObject({
      planVersion: 4,
      factVersion: 1,
      facts: { stock: 0, rush: false, address: "Workshop" },
      changedKeys: ["stock", "rush", "address"],
      direct: ["buy", "count", "alert", "audit", "express", "ship"],
      affected: ["buy", "count", "merge", "report", "alert", "audit", "express", "ship"],
      newlyReady: ["count", "alert", "ship"],
    });
    expect(amend([stock, rush, address])).toEqual(result);
    const evaluation = evaluateCoordinationPlan(plan, { ...snapshot.state, facts: result.facts });
    expect(evaluation.accepted).toEqual(["capacity"]);
    expect(evaluation.skipped).toEqual(["express"]);
    expect(evaluation.decisions.buy?.reason).toBe("approval");
    expect(evaluation.decisions.merge?.reason).toBe("dependencies");
    expect(evaluation.ready).toContain("independent");
  });

  it("keeps partial answers, does not count repeats and releases a successor of a skipped branch", () => {
    const first = amend([address]);
    expect(first.newlyReady).toEqual([]);
    const current = {
      ...snapshot,
      factVersion: first.factVersion,
      state: { ...snapshot.state, facts: first.facts },
    };
    expect(amend([address], current)).toMatchObject({
      factVersion: 1,
      changedKeys: [],
      affected: [],
      newlyReady: [],
    });
    expect(amend([rush], current)).toMatchObject({
      factVersion: 2,
      facts: { rush: false, address: "Workshop" },
      affected: ["express", "ship"],
      newlyReady: ["ship"],
    });
    expect(() => amend([{ ...address, value: "Elsewhere" }], current)).toThrow(
      CoordinationPlanError,
    );
  });

  it.each([
    ["unknown_fact", { key: "extra", value: true }],
    ["unknown_fact", { key: "count.output", value: true }],
    ["unknown_fact", { key: "__proto__", value: true }],
    ["unknown_fact", { key: "constructor", value: true }],
    ["unit_mismatch", { key: "stock", value: 1 }],
    ["unit_mismatch", { ...stock, unit: "kg" }],
    ["unit_mismatch", { ...rush, unit: "pcs" }],
    ["type_mismatch", { ...stock, value: "0" }],
    ["type_mismatch", { ...stock, value: Infinity }],
    ["type_mismatch", { ...stock, value: NaN }],
    ["type_mismatch", { ...rush, value: 1 }],
    ["type_mismatch", { ...rush, value: null }],
    ["type_mismatch", { ...address, value: "   " }],
    ["type_mismatch", { ...address, value: "a\0b" }],
    ["invalid_shape", { ...rush, source: "system" }],
    ["invalid_shape", { ...rush, type: "number" }],
    ["fact_already_set", { ...stock, key: "order" }],
    ["duplicate", address],
  ] as const)("rejects the entire batch on %s", (code, change) => {
    const before = structuredClone(snapshot);
    const first = change.key === address.key && code !== "duplicate" ? rush : address;
    expect(() => amend([first, change as FactAmendment])).toThrow(
      expect.objectContaining({
        issues: [expect.objectContaining({ code, path: expect.stringContaining("changes[1]") })],
      }),
    );
    expect(snapshot).toEqual(before);
  });

  it.each([{ planVersion: 3 }, { factVersion: 1 }, { factVersion: -1 }])(
    "rejects obsolete or invalid versions %o",
    (version) => {
      expect(() =>
        planFactAmendment(snapshot, {
          planVersion: 4,
          factVersion: 0,
          changes: [stock],
          ...version,
        }),
      ).toThrow(expect.objectContaining({ code: "COORDINATION_FACT_VERSION" }));
    },
  );

  it("does not accept caller-supplied execution state or an empty batch", () => {
    const request: FactAmendmentRequest = { planVersion: 4, factVersion: 0, changes: [stock] };
    const forged = { ...request, assignments: [] };
    expect(() => planFactAmendment(snapshot, forged)).toThrow(CoordinationPlanError);
    expect(() => amend([])).toThrow(CoordinationPlanError);
  });

  it.each([
    ["extra", true],
    ["stock", "1"],
    ["order", null],
    ["order", 1],
    ["address", "a\0b"],
  ] as const)("refuses an inconsistent saved overlay %o", (key, value) => {
    const facts = { [key]: value };
    expect(() => amend([rush], { ...snapshot, state: { facts } })).toThrow(
      expect.objectContaining({
        issues: [expect.objectContaining({ code: "invalid_snapshot" })],
      }),
    );
  });

  it("preserves a predecessor's accepted evidence and requires all inputs before resuming", () => {
    const ship = node("ship", { needs: ["capacity"], inputs: ["stock", "address"] });
    const current = {
      ...snapshot,
      plan: { ...plan, nodes: [ship, node("capacity")], rules: [], deliverables: ["ship"] },
    };
    expect(amend([stock], current).newlyReady).toEqual([]);
    expect(amend([stock, address], current).newlyReady).toEqual(["ship"]);
    const stale = { ...snapshot.state.nodes!.capacity!, expectedVersion: "v2" };
    expect(
      amend([stock, address], { ...current, state: { nodes: { capacity: stale } } }).newlyReady,
    ).toEqual([]);
  });

  it.each(["count", "buy", "alert", "audit", "merge", "report"])(
    "refuses to change inputs of previously dispatched %s even if its current run is missing",
    (nodeKey) => {
      expect(() => amend([stock], { ...snapshot, assignments: [{ nodeKey }] })).toThrow(
        expect.objectContaining({
          code: "COORDINATION_FACT_LOCKED",
          details: expect.objectContaining({ locked: [nodeKey] }),
        }),
      );
    },
  );

  it.each([
    "accepted",
    "running",
    "review",
    "completed",
    "canceled",
    "rejected",
    "failed",
    "skipped",
    "duplicate",
  ] as const)("never reopens a %s branch even without its assignment list", (status) => {
    const state = { nodes: { express: { status } } };
    expect(() => amend([rush], { ...snapshot, state })).toThrow(
      expect.objectContaining({ code: "COORDINATION_FACT_LOCKED" }),
    );
  });

  it.each([
    { approval: "approved" },
    { approval: "rejected" },
    { inputVersions: {} },
    { expectedVersion: "v1" },
  ] as const)("preserves prior decisions and version pins %o", (pin) => {
    const state = { nodes: { buy: { status: "pending" as const, ...pin } } };
    expect(() => amend([stock], { ...snapshot, state })).toThrow(
      expect.objectContaining({ code: "COORDINATION_FACT_LOCKED" }),
    );
  });

  it("excludes an optional child from an already executed join, and respects the child's cutoff", () => {
    const optional = node("optional", {
      inputs: ["address"],
      parent: "merge",
      required: false,
      due: "2000-01-01T00:00:00Z",
    });
    const current = {
      ...snapshot,
      assignments: [{ nodeKey: "merge" }],
      plan: { ...plan, nodes: [...plan.nodes, optional] },
    };
    const result = amend([address], current);
    expect(result.affected).toEqual(["ship", "optional"]);
    expect(result.newlyReady).toEqual([]);
  });
});
