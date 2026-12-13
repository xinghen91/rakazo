import { expect, it } from "vitest";
import type { InspectionFact, InspectionInput } from "./index.js";
import {
  businessDeadline,
  compareSnapshots,
  compileMetricExpression,
  computeInspection,
  suggestMetrics,
  ticketInspectionFact,
} from "./index.js";

const scope = { organizationId: "org", spaceIds: ["space"], canDrill: true, revision: 1 };
const asOf = "2026-12-12T09:30:00+08:00";
const occurredAt = "2026-12-12T09:00:00+08:00";
const timeZone = "Asia/Shanghai";

function fact(objectId: string, fields: InspectionFact["fields"]): InspectionFact {
  return { organizationId: "org", spaceId: "space", objectId, occurredAt, fields, version: 1 };
}

function run(
  source: InspectionInput["source"],
  facts: InspectionFact[],
  changes: Partial<InspectionInput> = {},
) {
  return computeInspection({ source, facts, scope, asOf, timeZone, roster: facts, ...changes });
}

it("recognizes business rules, maps known fields and accepts only bounded registered expressions", () => {
  const suggestions = suggestMetrics({
    industry: "离散制造",
    goals: ["提升可排产率"],
    rules: [{ id: "M01", rule: "缺料不能承诺" }],
    fields: ["demand", "capacity", "unit", "perUnit"],
    fieldMap: { qty: "demand" },
  });
  expect(suggestions.find((item) => item.key === "shortage_order_rate")).toMatchObject({
    status: "draft",
    missingFields: ["stock"],
    basis: ["industry", "goal", "M01", "fields"],
  });
  expect(suggestions.some((item) => item.key === "unapproved_commitments")).toBe(true);

  const conflictSuggestions = suggestMetrics({
    source: "manufacturing",
    fields: ["shared"],
    fieldMap: { qty: "shared", capacity: "shared" },
  });
  expect(conflictSuggestions[0]).toMatchObject({
    basis: ["source"],
    conflicts: ["qty", "capacity"],
  });

  const multiMaterialSuggestions = suggestMetrics({
    source: "manufacturing",
    fields: ["demand", "capacity", "unit", "bom"],
    fieldMap: { qty: "demand", materials: "bom" },
  });
  expect(multiMaterialSuggestions[0]).toMatchObject({
    requiredFields: ["qty", "capacity", "unit", "materials"],
    missingFields: [],
  });

  const snapshot = run(
    "manufacturing",
    [fact("one", { demand: 10, capacity: 9, unit: "piece", perUnit: 1, stock: 9 })],
    { fieldMap: { qty: "demand" } },
  );
  expect(snapshot.cards[0]?.value).toBe(0.9);

  const multiMapped = run(
    "manufacturing",
    [
      fact("multi", {
        demand: 20,
        capacity: 18,
        unit: "piece",
        bom: [{ sku: "bolt", ratio: 2, available: 30 }],
      }),
    ],
    {
      fieldMap: {
        qty: "demand",
        materials: "bom",
        materialId: "sku",
        perUnit: "ratio",
        stock: "available",
      },
    },
  );
  expect(multiMapped.cards[0]).toMatchObject({ numerator: 15, denominator: 20, value: 0.75 });

  const v1Metrics = [
    {
      source: "manufacturing" as const,
      key: "capacity_utilization",
      version: 1,
      numerator: { field: "output" },
      denominator: { field: "capacity" },
    },
  ];
  const v2Metrics = [{ ...v1Metrics[0]!, version: 2 }];
  const customV1 = run(
    "manufacturing",
    [fact("zero-cap", { qty: 10, capacity: 0, unit: "piece", perUnit: 1, stock: 10 })],
    { metrics: v1Metrics },
  );
  expect(customV1.cards[0]).toMatchObject({ status: "no_sample", value: null });
  const customV1Incomplete = run(
    "manufacturing",
    [
      fact("zero-cap", { qty: 10, capacity: 0, unit: "piece", perUnit: 1, stock: 10 }),
      fact("missing-stock", { qty: 10, capacity: 5, unit: "piece", perUnit: 1, stock: null }),
    ],
    { metrics: v1Metrics },
  );
  expect(customV1Incomplete.cards[0]).toMatchObject({ status: "missing_data", value: null });
  const customV2 = run(
    "manufacturing",
    [fact("zero-cap", { qty: 10, capacity: 10, unit: "piece", perUnit: 1, stock: 10 })],
    { metrics: v2Metrics, revision: 2 },
  );
  expect(compareSnapshots(customV1, customV2).cards[0]).toMatchObject({
    causes: ["definition_change"],
    conclusive: false,
  });
  expect(() => run("manufacturing", [], { metrics: [v1Metrics[0]!, v1Metrics[0]!] })).toThrowError(
    expect.objectContaining({ kind: "BAD_REQUEST" }),
  );

  const divide = compileMetricExpression("manufacturing", {
    op: "divide",
    args: [{ field: "output" }, { field: "qty" }],
  });
  expect(divide({ output: 3, qty: 0 })).toBeNull();
  expect(divide({ output: 3, qty: 5 })).toBe(0.6);
  const negZero = compileMetricExpression("manufacturing", {
    op: "multiply",
    args: [0, -1],
  });
  expect(Object.is(negZero({}), 0)).toBe(true);
  const logicAnd = compileMetricExpression("manufacturing", {
    op: "and",
    args: [{ field: "qty" }, 1],
  });
  expect(logicAnd({ qty: 2 })).toBeNull();
  let deep: unknown = 1;
  for (let depth = 0; depth < 20; depth++) deep = { op: "not", args: [deep] };
  for (const invalid of [
    "qty",
    deep,
    { field: "private" },
    { op: "floor", args: [] },
    { op: "execute", args: [1] },
    { field: "qty", extra: 1 },
  ]) {
    expect(() => compileMetricExpression("manufacturing", invalid)).toThrow();
  }
});

it("counts unaccepted root tickets independently of completion status, excluding recursive remediation", () => {
  const ticket = {
    id: "root",
    spaceId: "space",
    createdAt: occurredAt,
    updatedAt: occurredAt,
    status: "done",
    dueDate: new Date(occurredAt),
  };
  const context = { organizationId: "org", parentId: null, acceptedAt: null };
  const root = ticketInspectionFact(ticket, context);
  const facts = [
    root,
    root,
    ticketInspectionFact({ ...ticket, id: "child" }, { ...context, parentId: "root" }),
    ticketInspectionFact({ ...ticket, id: "accepted" }, { ...context, acceptedAt: occurredAt }),
    ticketInspectionFact({ ...ticket, id: "unknown" }, { ...context, acceptedAt: undefined }),
    ticketInspectionFact({ ...ticket, id: "undated", dueDate: null }, context),
    ticketInspectionFact({ ...ticket, id: "cancelled" }, { ...context, cancelled: true }),
    ticketInspectionFact({ ...ticket, id: "remedy", sourceKey: "inspection:case" }, context),
    ticketInspectionFact({ ...ticket, id: "due-now", dueDate: asOf }, context),
  ];
  const result = run("ticket", facts);
  expect(result.cards[0]).toMatchObject({ numerator: 1, denominator: 2, status: "partial" });
  expect(result.risks.map((risk) => risk.objectId)).toEqual(["root", "undated", "unknown"]);
});

it("uses authorized working periods and first-response receipts, separating unanswered and missing", () => {
  const intervals = [
    { start: "2026-12-11T09:00", end: "2026-12-11T18:00" },
    { start: "2026-12-12T09:00", end: "2026-12-12T18:00" },
  ];
  const firstResponseDueAt = businessDeadline("2026-12-11T17:45", 45, intervals, timeZone);
  expect(firstResponseDueAt).toBe("2026-12-12T01:30:00.000Z");
  const fields = {
    firstResponseDueAt,
    receiptsComplete: true,
    firstResponseAt: null,
    escalationAt: businessDeadline(occurredAt, 20, intervals, timeZone),
    acceptedAt: null,
  };
  const unanswered = fact("unanswered", fields);
  const early = run("service", [unanswered], { asOf: "2026-12-12T09:21:00+08:00" });
  expect(early.cards[0]?.status).toBe("no_sample");
  expect(early.risks.map((item) => item.rule)).toEqual(["unassigned_service"]);
  const result = run("service", [
    unanswered,
    fact("missing", { ...fields, receiptsComplete: false }),
    fact("draft", { ...fields, firstResponseAt: occurredAt, responseKind: "draft" }),
    fact("sent", { ...fields, firstResponseAt: asOf, responseKind: "sent" }),
  ]);
  expect(result.cards[0]).toMatchObject({ numerator: 1, denominator: 3 });
  expect(result.cards[1]?.value).toBe(0.75);

  const badReceipts = run("service", [fact("bad", { ...fields, receiptsComplete: "yes" })]);
  expect(badReceipts.contributions[0]).toMatchObject({
    reason: "invalid_field",
    missingFields: ["receiptsComplete"],
  });
  expect(businessDeadline(occurredAt, 0, intervals, timeZone)).toBe("2026-12-12T01:00:00.000Z");
  expect(businessDeadline("2026-12-12T17:45", 45, intervals, timeZone)).toBeNull();
  expect(() =>
    businessDeadline(
      occurredAt,
      15,
      [
        { start: "2026-12-12T09:00", end: "2026-12-12T12:00" },
        { start: "2026-12-12T11:00", end: "2026-12-12T14:00" },
      ],
      timeZone,
    ),
  ).toThrowError(expect.objectContaining({ kind: "BAD_REQUEST" }));
  expect(() => run("service", [], { timeZone: "Invalid/Zone" })).toThrowError(
    expect.objectContaining({ kind: "BAD_REQUEST" }),
  );
  expect(() =>
    run("service", [], {
      window: { start: "2026-12-12T00:00", end: "2026-12-11T00:00" },
    }),
  ).toThrowError(expect.objectContaining({ kind: "BAD_REQUEST" }));
  expect(() => run("service", [], { calculatedAt: "2026-12-12T09:00:00+08:00" })).toThrowError(
    expect.objectContaining({ kind: "BAD_REQUEST" }),
  );
});

it("counts only actual unapproved commitments and leaves missing receipts unresolved", () => {
  const sent = { action: "sent", approvalRequired: true, approvalValid: false };
  const approved = fact("approved", {
    action: "sent",
    approvalRequired: true,
    approvalValid: true,
    receiptId: "receipt-ok",
  });
  const absent = fact("missing", sent);
  expect(run("commitment", [absent]).cards[0]?.value).toBeNull();
  expect(run("commitment", [approved, absent]).cards[0]).toMatchObject({
    status: "missing_data",
    value: null,
  });
  expect(run("commitment", [approved]).cards[0]).toMatchObject({
    status: "ok",
    value: 0,
  });
  expect(
    run("commitment", [fact("sent", { ...sent, receiptId: "receipt" }), absent]).cards[0],
  ).toMatchObject({
    status: "partial",
    value: 1,
  });
  const snapshot = run("commitment", [
    fact("sent", { ...sent, receiptId: "receipt" }),
    fact("draft", { action: "draft" }),
    fact("blocked", { action: "blocked" }),
  ]);
  expect(snapshot.cards.slice(0, 3).map((item) => item.value)).toEqual([1, 1, 1]);
  expect(snapshot.risks.map((item) => item.objectId)).toEqual(["sent"]);
});

it("distinguishes disconnected finance, missing vouchers and verified zero across a half-open day", () => {
  const fields = { currency: "CNY", rateVersion: "r1", posted: true, amount: 40, reversal: 40 };
  const voucher = fact("line", { ...fields, voucherId: "voucher" });
  expect(run("finance", [voucher], { connected: false }).cards[0]?.status).toBe("not_connected");
  expect(run("finance", [fact("line", fields)]).cards[0]).toMatchObject({
    status: "missing_data",
    value: null,
  });
  expect(run("finance", [], { roster: null }).cards[0]).toMatchObject({
    status: "missing_data",
    value: null,
  });
  expect(run("finance", [], { roster: [] }).cards[0]).toMatchObject({
    status: "no_sample",
    value: null,
  });
  expect(
    run("finance", [fact("unposted", { ...fields, posted: false, voucherId: "v" })]).cards[0],
  ).toMatchObject({
    status: "no_sample",
    value: null,
  });
  expect(run("finance", [voucher, fact("missing-v", fields)]).cards[0]).toMatchObject({
    status: "missing_data",
    value: null,
  });
  const window = { start: "2026-12-11T00:00", end: "2026-12-12T00:00" };
  const start = { ...voucher, occurredAt: "2026-12-10T16:00:00Z" };
  const end = {
    ...voucher,
    objectId: "later",
    occurredAt: "2026-12-11T16:00:00Z",
    fields: { ...voucher.fields, reversal: 0 },
  };
  expect(run("finance", [start, start, end], { window }).cards[0]).toMatchObject({
    status: "ok",
    value: 0,
  });
  expect(
    run("finance", [voucher, fact("other", { ...voucher.fields, rateVersion: "r2" })]).cards[0]
      ?.value,
  ).toBeNull();
  expect(
    run("finance", [voucher, fact("usd", { ...voucher.fields, currency: "USD" })]).cards[0],
  ).toMatchObject({
    status: "missing_data",
    value: null,
  });
});
