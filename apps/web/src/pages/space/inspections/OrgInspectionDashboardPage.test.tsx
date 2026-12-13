// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { RpcOutput } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { OrgInspectionDashboardPage } from "./OrgInspectionDashboardPage";

type StoredSnapshot = RpcOutput<"inspections/listSnapshots">["items"][number];
type InspectionFinding = RpcOutput<"inspections/listFindings">["items"][number];
type DrillResult = RpcOutput<"inspections/drillMetric">;
type SuggestResult = RpcOutput<"inspections/suggestMetrics">;

const spaceAlpha = { id: "space-a", name: "制造一厂" };
const spaceBeta = { id: "space-b", name: "服务交付部" };
const at = "2026-12-12T12:00:00+08:00";
const backfilledAt = "2026-12-12T13:00:00+08:00";

const snapshotV1: StoredSnapshot = {
  id: "snap-1",
  previousSnapshotId: null,
  comparison: null,
  createdAt: at,
  snapshot: {
    scope: { organizationId: "org-1", spaceIds: ["space-a"], revision: 1, canDrill: true },
    source: "manufacturing",
    asOf: at,
    calculatedAt: at,
    revision: 1,
    ruleVersion: 1,
    timeZone: "Asia/Shanghai",
    exampleOnly: true,
    connected: true,
    stale: false,
    cards: [
      {
        key: "coverage",
        version: 1,
        status: "partial",
        value: 0.6,
        numerator: 3,
        denominator: 5,
        excluded: 2,
        unit: null,
      },
      {
        key: "schedule_rate",
        version: 1,
        status: "ok",
        value: 0.948,
        numerator: 237,
        denominator: 250,
        excluded: 1,
        unit: "把",
      },
      {
        key: "limited_order_rate",
        version: 1,
        status: "ok",
        value: 2 / 3,
        numerator: 2,
        denominator: 3,
        excluded: 1,
        unit: null,
      },
    ],
    contributions: [],
    risks: [],
    passed: [],
  },
};

const snapshotV2: StoredSnapshot = {
  id: "snap-2",
  previousSnapshotId: "snap-1",
  createdAt: backfilledAt,
  comparison: {
    source: "manufacturing",
    beforeRevision: 1,
    afterRevision: 2,
    scopeChanged: false,
    cards: [
      {
        key: "coverage",
        beforeVersion: 1,
        afterVersion: 1,
        beforeStatus: "partial",
        afterStatus: "ok",
        beforeValue: 0.6,
        afterValue: 1,
        valueDelta: 0.4,
        numeratorDelta: 2,
        denominatorDelta: 0,
        causes: ["data_backfill"],
        conclusive: false,
      },
      {
        key: "schedule_rate",
        beforeVersion: 1,
        afterVersion: 1,
        beforeStatus: "ok",
        afterStatus: "ok",
        beforeValue: 0.948,
        afterValue: 0.957,
        valueDelta: 0.009,
        numeratorDelta: 50,
        denominatorDelta: 50,
        causes: ["data_backfill"],
        conclusive: true,
      },
    ],
  },
  snapshot: {
    ...snapshotV1.snapshot,
    revision: 2,
    calculatedAt: backfilledAt,
    cards: [
      {
        key: "coverage",
        version: 1,
        status: "ok",
        value: 1,
        numerator: 5,
        denominator: 5,
        excluded: 0,
        unit: null,
      },
      {
        key: "schedule_rate",
        version: 1,
        status: "ok",
        value: 0.957,
        numerator: 287,
        denominator: 300,
        excluded: 0,
        unit: "把",
      },
    ],
  },
};

const initialFinding: InspectionFinding = {
  key: "finding-d-missing",
  cycle: 1,
  source: "manufacturing",
  status: "assigned",
  ownerId: "data-steward",
  risk: {
    organizationId: "org-1",
    spaceId: "space-a",
    objectId: "D",
    projectId: null,
    ownerId: "data-steward",
    exampleOnly: true,
    version: 1,
    occurredAt: at,
    importedAt: null,
    evidenceRef: "example-allocation-D-v1",
    unit: "把",
    values: { qty: 50 },
    missingFields: ["stock"],
    rule: "missing_data",
    ruleVersion: 1,
    dedupeKey: "dedupe-d",
    materialId: null,
    value: 1,
  },
  evidence: [
    {
      revision: 1,
      asOf: at,
      calculatedAt: at,
      version: 1,
      evidenceRef: "example-allocation-D-v1",
      value: 1,
    },
  ],
};

const drillPayload: DrillResult = {
  snapshotId: "snap-1",
  source: "manufacturing",
  revision: 1,
  metricKey: "schedule_rate",
  card: snapshotV1.snapshot.cards[1]!,
  rows: [
    {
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
    },
    {
      organizationId: "org-1",
      spaceId: "space-a",
      objectId: "D",
      projectId: null,
      ownerId: "data-steward",
      exampleOnly: true,
      version: 1,
      occurredAt: at,
      importedAt: null,
      evidenceRef: "example-allocation-D-v1",
      unit: "把",
      values: { qty: 50 },
      missingFields: ["stock"],
      key: "schedule_rate",
      metricVersion: 1,
      numerator: null,
      denominator: null,
      reason: "missing_field",
    },
  ],
  next: null,
};

const suggestNormal: SuggestResult = {
  scope: { organizationId: "org-1", spaceIds: ["space-a"], revision: 1, canDrill: true },
  suggestions: [
    {
      source: "manufacturing",
      key: "schedule_rate",
      version: 1,
      numerator: { field: "output" },
      denominator: { field: "qty" },
      status: "draft",
      basis: ["source", "industry"],
      requiredFields: ["qty", "capacity", "unit", "perUnit", "stock"],
      missingFields: [],
      conflicts: [],
      fieldMap: {
        qty: "qty",
        capacity: "capacity",
        unit: "unit",
        perUnit: "perUnit",
        stock: "stock",
      },
    },
  ],
  missingFields: [],
  mappingConflicts: [],
  hasBlockingIssues: false,
  readyToSimulate: true,
};

const suggestWithConflict: SuggestResult = {
  ...suggestNormal,
  suggestions: [
    {
      ...suggestNormal.suggestions[0]!,
      conflicts: ["perUnit", "stock"],
    },
  ],
  mappingConflicts: [
    {
      physicalField: "shared_qty_col",
      logicalFields: ["perUnit", "stock"],
      sources: ["manufacturing"],
    },
  ],
  hasBlockingIssues: true,
  readyToSimulate: false,
};

let calls: { path: string; space: string | null; input: unknown }[];
let handlers: Record<string, (input: unknown) => unknown>;
let cleanup: (() => Promise<void>) | undefined;

function errorResponse(code: string, status: number, message = "Denied") {
  return Response.json({ json: { defined: false, code, status, message } }, { status });
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  calls = [];
  let snapshots: StoredSnapshot[] = [snapshotV1];
  let findings: InspectionFinding[] = [initialFinding];

  handlers = {
    "spaces/list": () => ({ current: spaceAlpha, spaces: [spaceAlpha, spaceBeta] }),
    "inspections/listSnapshots": () => ({ items: snapshots }),
    "inspections/listFindings": () => ({ items: findings }),
    "inspections/suggestMetrics": (input) => {
      const parsed = input as { fieldMap?: Record<string, string> } | undefined;
      return parsed?.fieldMap ? suggestWithConflict : suggestNormal;
    },
    "inspections/drillMetric": () => drillPayload,
    "inspections/run": () => {
      snapshots = [snapshotV2, snapshotV1];
      return {
        snapshotId: snapshotV2.id,
        snapshot: snapshotV2.snapshot,
        previousSnapshotId: snapshotV1.id,
        comparison: snapshotV2.comparison,
        createdAt: snapshotV2.createdAt,
        findings,
        createdFindings: [],
        verifiedFindings: [],
      };
    },
    "inspections/transitionFinding": (input) => {
      const { findingKey, status } = input as {
        findingKey: string;
        status: InspectionFinding["status"];
      };
      findings = findings.map((item) => (item.key === findingKey ? { ...item, status } : item));
      return findings.find((item) => item.key === findingKey)!;
    },
    "inspections/verifyFinding": (input) => {
      const { findingKey } = input as { findingKey: string };
      findings = findings.map((item) =>
        item.key === findingKey ? { ...item, status: "resolved" } : item,
      );
      return findings.find((item) => item.key === findingKey)!;
    },
  };

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const body = await request.text();
    const input = body ? JSON.parse(body).json : undefined;
    calls.push({
      path,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input,
    });
    const handler = handlers[path];
    if (!handler) return new Response(null, { status: 404 });
    const result = await handler(input);
    return result instanceof Response ? result : Response.json({ json: result });
  });
});

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () =>
    root.render(
      <QueryUserProvider value="owner-1">
        <QueryClientProvider client={client}>
          <OrgInspectionDashboardPage />
        </QueryClientProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();
}

async function click(label: string) {
  const target = [...document.querySelectorAll<HTMLElement>("button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent?.trim() === label,
  );
  if (!target) throw new Error(`Missing button "${label}" in ${document.body.textContent}`);
  await act(async () => target.click());
  await settle();
}

it("loads initial snapshot cards, alerts on coverage below 75%, and previews mapping conflicts", async () => {
  await mount();
  expect(calls.some((call) => call.path === "inspections/listSnapshots")).toBe(true);
  expect(document.body.textContent).toContain("组织巡检与经营看板");
  expect(document.body.textContent).toContain("演示样例");
  expect(document.body.textContent).toContain("60.0%");
  expect(document.body.textContent).toContain("94.8%");
  expect(document.body.textContent).toContain("当前数据覆盖率低于 75%");

  await click("模拟口径冲突检测");
  expect(document.body.textContent).toContain("检测到口径字段映射冲突");
  expect(document.body.textContent).toContain("shared_qty_col");
});

it("runs a synthetic inspection on button click and updates to the new snapshot with comparison trend", async () => {
  await mount();
  await click("一键运行巡检");

  const runs = calls.filter((call) => call.path === "inspections/run");
  expect(runs).toEqual([
    {
      path: "inspections/run",
      space: "space-a",
      input: { useSyntheticDemo: true, source: "manufacturing" },
    },
  ]);
  expect(document.body.textContent).toContain("已完成第 2 版组织巡检");
  expect(document.body.textContent).toContain("95.7%");
  expect(document.body.textContent).toContain("数据补齐");
});

it("drills into a metric card to show scoped evidence rows", async () => {
  await mount();
  await click("穿透明细：可排产比例");

  const drills = calls.filter((call) => call.path === "inspections/drillMetric");
  expect(drills).toEqual([
    {
      path: "inspections/drillMetric",
      space: "space-a",
      input: { snapshotId: "snap-1", metricKey: "schedule_rate", limit: 50 },
    },
  ]);
  const dialog = document.querySelector('[data-testid="metric-drill-dialog"]');
  expect(dialog).toBeTruthy();
  expect(dialog?.textContent).toContain("example-allocation-A-v1");
  expect(dialog?.textContent).toContain("制造一厂");
  expect(dialog?.textContent).toContain("缺少必要字段");
  expect(dialog?.textContent).toContain("stock");
});

it("transitions a finding to pending_review and closes it via verifyFinding", async () => {
  await mount();
  await click("开始处理");
  expect(calls.at(-1)).toMatchObject({
    path: "inspections/transitionFinding",
    space: "space-a",
    input: { findingKey: "finding-d-missing", status: "in_progress" },
  });
  expect(document.body.textContent).toContain("处理中");

  await click("提交待复核");
  expect(
    calls.filter((call) => call.path === "inspections/transitionFinding").at(-1),
  ).toMatchObject({
    input: { findingKey: "finding-d-missing", status: "pending_review" },
  });
  expect(document.body.textContent).toContain("待复核");

  await click("复核关闭");
  expect(calls.filter((call) => call.path === "inspections/verifyFinding")).toEqual([
    {
      path: "inspections/verifyFinding",
      space: "space-a",
      input: { findingKey: "finding-d-missing", snapshotId: "snap-1" },
    },
  ]);
  expect(document.body.textContent).toContain("已验证闭环");
});

it("degrades gracefully when caller lacks drilldown, findings, and run permissions", async () => {
  handlers["inspections/listSnapshots"] = () => ({
    items: [
      {
        ...snapshotV1,
        snapshot: {
          ...snapshotV1.snapshot,
          scope: { ...snapshotV1.snapshot.scope, canDrill: false },
        },
      },
    ],
  });
  handlers["inspections/listFindings"] = () => errorResponse("FORBIDDEN", 403);
  handlers["inspections/drillMetric"] = () => errorResponse("FORBIDDEN", 403);
  handlers["inspections/run"] = () => errorResponse("FORBIDDEN", 403);

  await mount();
  expect(document.body.textContent).toContain("汇总只读视图");
  expect(document.body.textContent).toContain("当前账号无权查看或处置巡检异常明细");

  await click("穿透明细：可排产比例");
  expect(document.querySelector('[data-testid="metric-drill-dialog"]')?.textContent).toContain(
    "当前角色仅支持查看汇总指标，无权穿透查看明细证据记录",
  );
  await click("Close");

  await click("一键运行巡检");
  expect(document.body.textContent).toContain("当前账号无权执行组织巡检");
});
