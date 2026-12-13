import { describe, expect, it } from "vitest";
import type { InspectionFact, InspectionInput, InspectionSnapshot } from "./index.js";
import {
  compareSnapshots,
  computeInspection,
  drillInspection,
  reconcileFindings,
  verifyFinding,
} from "./index.js";

const scope = { organizationId: "org", spaceIds: ["plant"], revision: 1, canDrill: true };
const asOf = "2026-12-12T12:00:00+08:00";
const object = (objectId: string) => ({
  organizationId: "org",
  spaceId: "plant",
  objectId,
  exampleOnly: true,
});

function order(
  objectId: string,
  qty: number,
  perUnit: number,
  stock: number | null,
  capacity: number,
): InspectionFact {
  return {
    ...object(objectId),
    version: 1,
    evidenceRef: `allocation-${objectId}`,
    occurredAt: "2026-12-11T00:00:00+08:00",
    fields: { qty, perUnit, stock, capacity, unit: "把" },
  };
}

const first = order("A", 120, 4, 450, 130);
const second = order("B", 80, 2, 160, 80);
const third = order("C", 50, 4, 220, 45);
const fourth = order("D", 50, 4, null, 60);
const corrected = {
  ...order("D", 50, 4, 200, 60),
  version: 2,
  importedAt: "2026-12-12T13:00:00+08:00",
};
const baseline: InspectionInput = {
  source: "manufacturing",
  exampleOnly: true,
  scope,
  asOf,
  timeZone: "Asia/Shanghai",
  facts: [first, second, third, fourth],
  roster: ["A", "B", "C", "D"].map(object),
};

function run(changes: Partial<InspectionInput> = {}) {
  return computeInspection({ ...baseline, ...changes });
}

function card(snapshot: InspectionSnapshot, key: string) {
  return snapshot.cards.find((item) => item.key === key)!;
}

describe("synthetic manufacturing snapshots", () => {
  it("replays both revisions with exact drill totals and a separate disconnected financial source", () => {
    const facts = [corrected, first, fourth, second, first, third];
    const before = run({ facts });
    const after = run({ facts, calculatedAt: corrected.importedAt, revision: 2 });
    for (const [snapshot, output, qty, included] of [
      [before, 237, 250, 3],
      [after, 287, 300, 4],
    ] as const) {
      for (const [key, numerator, denominator] of [
        ["schedule_rate", output, qty],
        ["limited_order_rate", 2, included],
        ["shortage_order_rate", 1, included],
        ["coverage", included, 4],
      ] as const) {
        expect(card(snapshot, key)).toMatchObject({
          numerator,
          denominator,
          value: numerator / denominator,
        });
        const { rows } = drillInspection(snapshot, scope, key);
        expect(rows.map((row) => row.objectId)).toEqual(["A", "B", "C", "D"]);
        expect(rows.reduce((sum, row) => sum + (row.numerator ?? 0), 0)).toBe(numerator);
        expect(rows.reduce((sum, row) => sum + (row.denominator ?? 0), 0)).toBe(denominator);
      }
      expect(card(snapshot, "net_revenue")).toMatchObject({ status: "not_connected", value: null });
      expect(drillInspection(snapshot, scope, "net_revenue").rows).toEqual([]);
      expect(snapshot.risks).toContainEqual(
        expect.objectContaining({ objectId: "C", rule: "capacity_shortage", value: 5 }),
      );
    }
    expect(card(before, "schedule_rate").status).toBe("partial");
    expect(card(before, "limited_order_rate").status).toBe("partial");
    expect(card(before, "shortage_order_rate").status).toBe("partial");
    expect(card(before, "coverage").status).toBe("ok");
    expect(card(after, "schedule_rate").status).toBe("ok");
    expect(card(after, "limited_order_rate").status).toBe("ok");
    expect(card(after, "shortage_order_rate").status).toBe("ok");
    expect(card(after, "coverage").status).toBe("ok");
    const details = drillInspection(before, scope, "schedule_rate", { limit: 2 });
    expect(details.rows[0]).toMatchObject({
      numerator: 112,
      denominator: 120,
      materials: [{ required: 480, shortage: 30, remainder: 2 }],
    });
    const rest = drillInspection(before, scope, "schedule_rate", { after: details.next! });
    expect(rest.rows.map((row) => row.objectId)).toEqual(["C", "D"]);
    expect(rest.rows[1]).toMatchObject({
      reason: "missing_field",
      missingFields: ["stock"],
      numerator: null,
    });
    expect(drillInspection(after, scope, "coverage").rows[3]).toMatchObject({
      version: 2,
      importedAt: corrected.importedAt,
    });
    expect(run({ facts: [...facts].reverse() })).toEqual(before);

    const backfillDiff = compareSnapshots(before, after);
    expect(backfillDiff.scopeChanged).toBe(false);
    expect(backfillDiff.cards.find((item) => item.key === "limited_order_rate")).toMatchObject({
      numeratorDelta: 0,
      denominatorDelta: 1,
      causes: ["data_backfill"],
      conclusive: false,
    });
    expect(backfillDiff.cards.find((item) => item.key === "shortage_order_rate")).toMatchObject({
      numeratorDelta: 0,
      denominatorDelta: 1,
      causes: ["data_backfill"],
      conclusive: false,
    });
    expect(backfillDiff.cards.find((item) => item.key === "schedule_rate")).toMatchObject({
      numeratorDelta: 50,
      denominatorDelta: 50,
      causes: ["data_backfill"],
      conclusive: false,
    });
    expect(backfillDiff.cards.find((item) => item.key === "coverage")).toMatchObject({
      numeratorDelta: 1,
      denominatorDelta: 0,
      causes: ["data_backfill"],
      conclusive: true,
    });
    expect(backfillDiff.cards.find((item) => item.key === "net_revenue")).toMatchObject({
      causes: [],
      conclusive: false,
    });

    const replenished = run({
      facts: [
        ...facts,
        { ...order("A", 120, 4, 480, 130), version: 2, importedAt: "2026-12-12T14:00:00+08:00" },
      ],
      calculatedAt: "2026-12-12T14:00:00+08:00",
      revision: 3,
    });
    const businessDiff = compareSnapshots(after, replenished);
    expect(businessDiff.cards.find((item) => item.key === "limited_order_rate")).toMatchObject({
      numeratorDelta: -1,
      denominatorDelta: 0,
      causes: ["business_change"],
      conclusive: true,
    });
  });

  it("uses an independent roster even if an entire order is missing and never guesses a missing roster", () => {
    const facts = [first, second, third];
    const snapshot = run({ facts, roster: [...baseline.roster!, object("A")] });
    expect(card(snapshot, "coverage").value).toBe(0.75);
    expect(snapshot.contributions).toContainEqual(
      expect.objectContaining({
        objectId: "D",
        reason: "missing_object",
        key: "coverage",
        numerator: 0,
      }),
    );
    expect(card(run({ facts, roster: null }), "coverage")).toMatchObject({
      status: "unknown",
      value: null,
    });
    const unknownRoster = run({ facts, roster: null });
    expect(card(unknownRoster, "schedule_rate").status).toBe("partial");
    expect(
      drillInspection(unknownRoster, scope, "coverage").rows.every(
        (row) => row.reason === "unknown_roster",
      ),
    ).toBe(true);
    const emptyUnknown = run({ facts: [], roster: null });
    expect(card(emptyUnknown, "coverage")).toMatchObject({ status: "unknown", value: null });
    expect(card(emptyUnknown, "schedule_rate")).toMatchObject({
      status: "missing_data",
      value: null,
    });
    expect(card(run({ facts: [], roster: [] }), "coverage")).toMatchObject({
      status: "no_sample",
      value: null,
    });
    expect(card(run({ facts: [] }), "coverage").value).toBe(0);
    expect(card(run({ facts: [] }), "schedule_rate").status).toBe("missing_data");

    const allClear = run({
      facts: [second, { ...order("D", 50, 4, 200, 60), version: 1 }],
      roster: [object("B"), object("D")],
    });
    expect(card(allClear, "limited_order_rate")).toMatchObject({ status: "ok", value: 0 });
    expect(card(allClear, "shortage_order_rate")).toMatchObject({ status: "ok", value: 0 });

    const missingFindings = reconcileFindings([], snapshot);
    const missingD = missingFindings.findings.find(
      (item) => item.risk.objectId === "D" && item.risk.rule === "missing_data",
    )!;
    expect(missingD.risk.version).toBeNull();
    const arrivedD = run({
      revision: 2,
      calculatedAt: corrected.importedAt,
      facts: [first, second, third, { ...order("D", 50, 4, 200, 60), version: 1 }],
    });
    const resolvedD = verifyFinding({ ...missingD, status: "pending_review" }, arrivedD);
    expect(resolvedD.status).toBe("resolved");
    expect(resolvedD.evidence.at(-1)).toMatchObject({ version: 1, value: 0 });
  });

  it("does not resurrect withdrawn evidence, cancelled orders or conflicting versions", () => {
    const withdrawn = { ...first, withdrawn: true, version: 2, evidenceRef: "withdrawn-ref" };
    const snapshot = run({
      facts: [
        withdrawn,
        first,
        second,
        { ...third, cancelled: true },
        fourth,
        order("D", 50, 4, 200, 60),
      ],
    });
    expect(card(snapshot, "coverage")).toMatchObject({ numerator: 1, denominator: 3 });
    expect(card(snapshot, "schedule_rate")).toMatchObject({ numerator: 80, denominator: 80 });
    expect(JSON.stringify(snapshot)).not.toContain("withdrawn-ref");
    expect(snapshot.contributions.map((item) => item.reason)).toContain("withdrawn");
    expect(snapshot.contributions.map((item) => item.reason)).toContain("conflicting_version");

    const equivalentA = {
      ...first,
      occurredAt: "2026-12-10T16:00:00.000Z",
      importedAt: "2026-12-11T00:00:00+08:00",
      cancelled: false,
      withdrawn: false,
      fromInspection: false,
    };
    const futureB = { ...second, version: 2, occurredAt: "2026-12-12T13:00:00+08:00" };
    const dedupForward = run({
      facts: [first, equivalentA, second, futureB],
      roster: [object("A"), object("B")],
    });
    const dedupReverse = run({
      facts: [futureB, second, equivalentA, first],
      roster: [object("A"), object("B")],
    });
    expect(dedupForward).toEqual(dedupReverse);
    expect(card(dedupForward, "coverage")).toMatchObject({ numerator: 2, denominator: 2 });
    expect(drillInspection(dedupForward, scope, "coverage").rows[0]).toMatchObject({
      objectId: "A",
      reason: null,
    });
  });

  it("checks every allocated material, rejects unsafe units and counts a constrained order once", () => {
    const materials = [
      { materialId: "leg", stock: 450, perUnit: 4 },
      { materialId: "pad", stock: 30, perUnit: 2 },
    ];
    const multi = { ...first, fields: { qty: 120, capacity: 90, unit: "把", materials } };
    const snapshot = run({ facts: [multi], roster: [object("A")] });
    expect(card(snapshot, "schedule_rate").numerator).toBe(15);
    expect(card(snapshot, "limited_order_rate").numerator).toBe(1);
    expect(snapshot.risks.map((risk) => risk.value)).toEqual([30, 30, 210]);
    const mixed = { ...second, fields: { ...second.fields, unit: "kg" } };
    expect(card(run({ facts: [first, mixed] }), "schedule_rate").status).toBe("missing_data");
    for (const invalid of [
      { perUnit: 0 },
      { stock: -1 },
      { capacityUnit: "kg" },
      { materials: [...materials, materials[0]] },
      { materials: [materials[0], { materialId: "pad", stock: null, perUnit: 2 }] },
    ]) {
      const bad = { ...first, fields: { ...first.fields, ...invalid } };
      expect(card(run({ facts: [bad] }), "schedule_rate").value).toBeNull();
    }
  });

  it("aggregates multi-space organizations by raw object totals and deduplicates cross-space references", () => {
    const multiScope = {
      organizationId: "org",
      spaceIds: ["space-b", "space-a"],
      revision: 1,
      canDrill: true,
    };
    const itemA = {
      ...order("O1", 100, 1, 80, 100),
      spaceId: "space-a",
    };
    const crossSpaceRef = {
      ...order("O1", 100, 1, 100, 100),
      spaceId: "space-b",
    };
    const itemB = {
      ...order("O2", 10, 1, 10, 10),
      spaceId: "space-b",
    };
    const snapshot = run({
      scope: multiScope,
      roster: [
        { organizationId: "org", spaceId: "space-a", objectId: "O1", exampleOnly: true },
        { organizationId: "org", spaceId: "space-b", objectId: "O2", exampleOnly: true },
      ],
      facts: [itemA, crossSpaceRef, itemB],
    });
    expect(card(snapshot, "schedule_rate")).toMatchObject({
      numerator: 90,
      denominator: 110,
      value: 90 / 110,
      status: "ok",
    });
    expect(
      drillInspection(
        snapshot,
        { ...multiScope, spaceIds: ["space-a", "space-b"] },
        "schedule_rate",
      ).rows.map((row) => [row.objectId, row.spaceId]),
    ).toEqual([
      ["O1", "space-a"],
      ["O2", "space-b"],
    ]);
    expect(() =>
      run({
        scope: multiScope,
        roster: null,
        facts: [itemA, crossSpaceRef],
      }),
    ).toThrowError(expect.objectContaining({ kind: "BAD_REQUEST" }));
  });
});

describe("scope and remediation", () => {
  it("rejects revoked drill access, omits unauthorized rows and separates demonstrations", () => {
    expect(() => run({ scope: { ...scope, spaceIds: [] } })).toThrowError(
      expect.objectContaining({ kind: "FORBIDDEN" }),
    );
    const hidden = { ...order("private", 1, 1, 1, 1), spaceId: "private" };
    const foreign = { ...order("foreign", 1, 1, 1, 1), organizationId: "foreign" };
    const snapshot = run({
      roster: [object("A"), hidden, foreign],
      facts: [first, hidden, foreign],
    });
    expect(card(snapshot, "coverage").denominator).toBe(1);
    expect(JSON.stringify(snapshot)).not.toMatch(/private|foreign/);
    for (const changed of [
      { revision: 2 },
      { canDrill: false },
      { spaceIds: [] },
      { spaceIds: ["plant", "other"] },
      { minimumGroupSize: 2 },
      { organizationId: "foreign" },
    ]) {
      expect(() => drillInspection(snapshot, { ...scope, ...changed }, "coverage")).toThrowError(
        expect.objectContaining({ kind: "FORBIDDEN" }),
      );
    }
    expect(() => drillInspection(snapshot, scope, "coverage", { limit: 0 })).toThrowError(
      expect.objectContaining({ kind: "BAD_REQUEST" }),
    );
    expect(() => drillInspection(snapshot, scope, "coverage", { limit: 501 })).toThrowError(
      expect.objectContaining({ kind: "BAD_REQUEST" }),
    );
    expect(() => drillInspection(snapshot, scope, "unknown_metric")).toThrowError(
      expect.objectContaining({ kind: "NOT_FOUND" }),
    );
    const tampered: InspectionSnapshot = {
      ...snapshot,
      contributions: [
        ...snapshot.contributions,
        { ...snapshot.contributions[0]!, objectId: "leak", spaceId: "private" },
      ],
    };
    expect(() => drillInspection(tampered, scope, snapshot.contributions[0]!.key)).toThrowError(
      expect.objectContaining({ kind: "FORBIDDEN" }),
    );
    const real = run({ exampleOnly: false });
    expect(real.contributions).toEqual([]);
    expect(real.risks).toEqual([]);
  });

  it("returns no identifying details or issue actions on summary, disconnected or stale views", () => {
    const summary = run({ scope: { ...scope, canDrill: false } });
    expect(card(summary, "schedule_rate").numerator).toBe(237);
    expect(summary.contributions).toEqual([]);
    expect(summary.risks).toEqual([]);
    expect(summary.passed).toEqual([]);
    expect(() =>
      drillInspection(summary, { ...scope, canDrill: true }, "schedule_rate"),
    ).toThrowError(expect.objectContaining({ kind: "FORBIDDEN" }));
    expect(() => reconcileFindings([], summary)).toThrow();
    const small = run({ scope: { ...scope, canDrill: false, minimumGroupSize: 4 } });
    expect(card(small, "schedule_rate")).toMatchObject({
      status: "suppressed",
      numerator: null,
      excluded: null,
    });
    const offline = run({ connected: false });
    expect(offline.cards.every((item) => item.status === "not_connected")).toBe(true);
    expect(offline.contributions).toEqual([]);
    const reconnected = run({ connected: true, revision: 2 });
    expect(reconnected.risks).toHaveLength(3);
    expect(
      compareSnapshots(offline, reconnected).cards.find((item) => item.key === "schedule_rate"),
    ).toMatchObject({
      causes: ["data_backfill"],
      conclusive: false,
    });
    const stale = run({ freshUntil: "2026-12-11T10:00:00Z" });
    expect(card(stale, "schedule_rate").status).toBe("stale");
    expect(stale.risks).toEqual([]);
    const narrowedScope = run({ scope: { ...scope, revision: 2 } });
    expect(compareSnapshots(reconnected, narrowedScope)).toMatchObject({
      scopeChanged: true,
    });
    expect(
      compareSnapshots(reconnected, narrowedScope).cards.every(
        (item) => item.causes.includes("scope_change") && !item.conclusive,
      ),
    ).toBe(true);
    expect(() => compareSnapshots(reconnected, run({ exampleOnly: false }))).toThrowError(
      expect.objectContaining({ kind: "BAD_REQUEST" }),
    );
  });

  it("persists one open cycle across retries and requires a new passing fact for the same issue", () => {
    const initial = reconcileFindings([], run({ fallbackOwnerId: "backup" }));
    expect(initial.created).toHaveLength(3);
    const foreignFinding = {
      ...initial.findings[0]!,
      key: "foreign-key",
      risk: { ...initial.findings[0]!.risk, spaceId: "other-space" },
    };
    const restored = JSON.parse(JSON.stringify(initial.findings));
    const supplemented = run({
      revision: 2,
      calculatedAt: corrected.importedAt,
      facts: [...baseline.facts, corrected],
      fallbackOwnerId: "replacement",
    });
    const repeat = reconcileFindings([...restored, foreignFinding], supplemented);
    expect(repeat.created).toEqual([]);
    expect(repeat.findings.some((item) => item.key === "foreign-key")).toBe(false);
    expect(reconcileFindings(repeat.findings, supplemented)).toEqual(repeat);
    const shortage = repeat.findings.find((item) => item.risk.objectId === "A")!;
    expect(shortage.ownerId).toBe("replacement");
    expect(shortage.evidence).toHaveLength(2);
    const inProgress = { ...shortage, status: "in_progress" as const };
    const preservedOwner = reconcileFindings(
      [inProgress],
      run({
        revision: 3,
        calculatedAt: corrected.importedAt,
        facts: [...baseline.facts, corrected],
        fallbackOwnerId: "replacement",
      }),
    );
    expect(preservedOwner.findings[0]?.status).toBe("in_progress");
    const removedOwner = reconcileFindings(
      [inProgress],
      run({
        revision: 3,
        calculatedAt: corrected.importedAt,
        facts: [...baseline.facts, corrected],
      }),
    );
    expect(removedOwner.findings[0]?.status).toBe("new");
    expect(removedOwner.findings[0]?.ownerId).toBeNull();
    const pending = { ...shortage, status: "pending_review" as const };
    expect(() => verifyFinding(pending, supplemented)).toThrowError(
      expect.objectContaining({ kind: "CONFLICT", code: "RECHECK_REQUIRED" }),
    );
    const check = { revision: 3, calculatedAt: corrected.importedAt, roster: [object("A")] };
    const fixed = { ...order("A", 120, 4, 480, 130), version: 2 };
    for (const changes of [
      { facts: [first] },
      { facts: [] },
      { facts: [{ ...fixed, withdrawn: true }] },
      { facts: [{ ...fixed, version: 1 }] },
      { facts: [fixed], connected: false },
      { facts: [fixed], ruleVersion: 2 },
      { facts: [fixed], scope: { ...scope, spaceIds: ["other"] } },
    ]) {
      expect(() => verifyFinding(pending, run({ ...check, ...changes }))).toThrow();
    }
    const fixedSnapshot = run({ ...check, facts: [fixed] });
    expect(() => verifyFinding(shortage, fixedSnapshot)).toThrow();
    const closed = verifyFinding(pending, fixedSnapshot);
    expect(closed.status).toBe("resolved");
    expect(closed.evidence.at(-1)).toMatchObject({ version: 2, value: 0 });
    const saved = repeat.findings.map((item) => (item.key === closed.key ? closed : item));
    expect(reconcileFindings(saved, supplemented).created).toEqual([]);
    const recurrence = run({ ...check, facts: [{ ...first, version: 3 }], revision: 4 });
    expect(reconcileFindings([closed], recurrence).created[0]?.cycle).toBe(2);
  });
});
