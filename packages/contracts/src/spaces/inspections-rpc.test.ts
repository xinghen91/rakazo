import { describe, expect, it } from "vitest";
import { inspectionsRpc } from "./inspections-rpc.js";

const { inspections } = inspectionsRpc;
const at = "2026-12-12T12:00:00+08:00";
const later = "2026-12-12T13:00:00+08:00";

const validInputs = {
  suggestMetrics: {
    source: "manufacturing",
    industry: "家具制造",
    goals: ["缺料不能承诺"],
    rules: [{ id: "rule-1", rule: "缺料订单需要排产预警" }],
    fields: ["qty", "capacity", "unit", "perUnit", "stock"],
    fieldMap: { stock: "available_qty" },
    spaceIds: ["space-a"],
    scopeRevision: 1,
  },
  run: {
    useSyntheticDemo: true,
    source: "manufacturing",
    syntheticStage: "initial",
    spaceIds: ["space-a"],
    requestId: "req-run-1",
  },
  listSnapshots: {
    spaceIds: ["space-a"],
    source: "manufacturing",
    exampleOnly: true,
    from: at,
    to: later,
    limit: 20,
    seedDemoIfEmpty: true,
  },
  getSnapshot: {
    snapshotId: "snap-1",
    spaceIds: ["space-a"],
  },
  drillMetric: {
    snapshotId: "snap-1",
    metricKey: "schedule_rate",
    spaceIds: ["space-a"],
    after: "A",
    limit: 50,
  },
  listFindings: {
    spaceIds: ["space-a"],
    source: "manufacturing",
    exampleOnly: true,
    status: "assigned",
  },
  transitionFinding: {
    findingKey: "finding-1",
    status: "pending_review",
    ownerId: "planner-1",
    spaceIds: ["space-a"],
    requestId: "req-trans-1",
  },
  verifyFinding: {
    findingKey: "finding-1",
    snapshotId: "snap-2",
    spaceIds: ["space-a"],
    requestId: "req-verify-1",
  },
} as const;

describe("inspections RPC contract", () => {
  it.each(Object.keys(validInputs) as (keyof typeof validInputs)[])(
    "%s accepts valid scoped inputs and rejects caller-forged privileged fields",
    (name) => {
      const schema = inspections[name]["~orpc"].inputSchema!;
      const valid = validInputs[name];
      expect(schema.parse(valid)).toEqual(valid);

      for (const forbiddenKey of [
        "organizationId",
        "userId",
        "canDrill",
        "role",
        "actor",
        "apiKey",
        "secret",
      ]) {
        expect(schema.safeParse({ ...valid, [forbiddenKey]: "forged" }).success).toBe(false);
      }
    },
  );

  it("allows synthetic demo runs without explicit source or facts, and requires source for real runs", () => {
    const schema = inspections.run["~orpc"].inputSchema!;
    expect(schema.safeParse({ useSyntheticDemo: true }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
    expect(
      schema.safeParse({
        source: "manufacturing",
        facts: [
          {
            objectId: "A",
            version: 1,
            occurredAt: at,
            fields: { qty: 120, perUnit: 4, stock: 450, capacity: 130, unit: "把" },
          },
        ],
        roster: [{ objectId: "A", ownerId: "planner-1" }],
      }).success,
    ).toBe(true);
  });

  it("rejects inverted time ranges, invalid limits, and direct resolved transitions", () => {
    expect(
      inspections.listSnapshots["~orpc"].inputSchema!.safeParse({
        from: later,
        to: at,
      }).success,
    ).toBe(false);

    expect(
      inspections.drillMetric["~orpc"].inputSchema!.safeParse({
        snapshotId: "snap-1",
        metricKey: "schedule_rate",
        limit: 501,
      }).success,
    ).toBe(false);

    expect(
      inspections.transitionFinding["~orpc"].inputSchema!.safeParse({
        findingKey: "finding-1",
        status: "resolved",
      }).success,
    ).toBe(false);
  });

  it("validates structured snapshot, drilldown, and finding outputs", () => {
    const scope = {
      organizationId: "org-1",
      spaceIds: ["space-a"],
      revision: 1,
      canDrill: true,
    };
    const card = {
      key: "schedule_rate",
      version: 1,
      status: "ok",
      value: 0.948,
      numerator: 237,
      denominator: 250,
      excluded: 1,
      unit: "把",
    };
    const contribution = {
      organizationId: "org-1",
      spaceId: "space-a",
      objectId: "A",
      projectId: null,
      ownerId: "material-planner",
      exampleOnly: true,
      version: 1,
      occurredAt: at,
      importedAt: null,
      evidenceRef: "example-allocation-A-v1",
      unit: "把",
      values: { qty: 120, output: 112 },
      missingFields: [],
      key: "schedule_rate",
      metricVersion: 1,
      numerator: 112,
      denominator: 120,
      reason: null,
    };
    const risk = {
      organizationId: "org-1",
      spaceId: "space-a",
      objectId: "A",
      projectId: null,
      ownerId: "material-planner",
      exampleOnly: true,
      version: 1,
      occurredAt: at,
      importedAt: null,
      evidenceRef: "example-allocation-A-v1",
      unit: "把",
      values: { qty: 120, output: 112 },
      missingFields: [],
      rule: "material_shortage",
      ruleVersion: 1,
      dedupeKey: '["org-1","manufacturing",true,"material_shortage",1,"A",null]',
      materialId: null,
      value: 30,
    };
    const snapshot = {
      scope,
      source: "manufacturing",
      asOf: at,
      calculatedAt: at,
      revision: 1,
      ruleVersion: 1,
      timeZone: "Asia/Shanghai",
      exampleOnly: true,
      connected: true,
      stale: false,
      cards: [card],
      contributions: [contribution],
      risks: [risk],
      passed: [],
    };
    const finding = {
      key: '[["org-1","manufacturing",true,"material_shortage",1,"A",null],1]',
      cycle: 1,
      source: "manufacturing",
      status: "assigned",
      ownerId: "material-planner",
      risk,
      evidence: [
        {
          revision: 1,
          asOf: at,
          calculatedAt: at,
          version: 1,
          evidenceRef: "example-allocation-A-v1",
          value: 30,
        },
      ],
    };

    expect(
      inspections.run["~orpc"].outputSchema!.safeParse({
        snapshotId: "snap-1",
        snapshot,
        previousSnapshotId: null,
        comparison: null,
        createdAt: at,
        findings: [finding],
        createdFindings: [finding],
        verifiedFindings: [],
      }).success,
    ).toBe(true);

    expect(
      inspections.drillMetric["~orpc"].outputSchema!.safeParse({
        snapshotId: "snap-1",
        source: "manufacturing",
        revision: 1,
        metricKey: "schedule_rate",
        card,
        rows: [contribution],
        next: null,
      }).success,
    ).toBe(true);
  });
});
