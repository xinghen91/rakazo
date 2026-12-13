// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type {
  AuthorizedBusinessSource,
  CapabilityImprovementProposal,
  RemediationCase,
} from "@rakazo/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { OrgInspectionDashboardPage } from "./OrgInspectionDashboardPage";
import { RemediationWorkflowPanel } from "./RemediationWorkflowPanel";

const calls: { space: string | null; path: string; input: unknown }[] = [];
let handlers: Record<string, (input: unknown) => unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;

const spaceAlpha = { id: "space-alpha", name: "制造一厂" };
const at = "2026-12-13T09:00:00Z";
const dueAt = "2026-12-13T17:00:00Z";

const activeSource: AuthorizedBusinessSource = {
  id: "src-erp-1",
  organizationId: "org-1",
  spaceIds: ["space-alpha"],
  source: "manufacturing",
  name: "一厂 ERP 排产只读库",
  connectorKind: "erp_ledger",
  credentialRef: "vault://erp/plant-1-readonly",
  allowedFields: ["qty", "capacity", "stock", "output"],
  timeZone: "Asia/Shanghai",
  ownerId: "user-admin",
  status: "active",
  revision: 1,
  authorizedAt: at,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  cursor: null,
  backfillSupported: true,
};

const revokedSource: AuthorizedBusinessSource = {
  ...activeSource,
  id: "src-legacy-2",
  name: "旧版手工导入表",
  connectorKind: "approved_file",
  credentialRef: "vault://files/legacy-sheet",
  status: "revoked",
  revokedAt: at,
  revokedBy: "user-admin",
  revokeReason: "已切换至正式 ERP 只读台账",
};

const openCase: RemediationCase = {
  id: "case-1",
  organizationId: "org-1",
  spaceId: "space-alpha",
  source: "manufacturing",
  sourceId: "src-erp-1",
  credentialRef: "vault://erp/plant-1-readonly",
  fingerprint: "space-alpha|shortage_order_rate|ORD-1001|material_shortage",
  fingerprintParts: {
    spaceId: "space-alpha",
    metricKey: "shortage_order_rate",
    entityKey: "ORD-1001",
    findingKind: "material_shortage",
  },
  findingKey: "finding-1001",
  dedupeKey: "dedupe-1001",
  cycle: 2,
  ticketId: "TICKET-1001",
  ticketSourceKey: "inspection:case-1",
  status: "open",
  ownerId: "planner-li",
  fallbackOwnerId: "ops-backup",
  escalationOwnerId: "ops-director",
  dueAt,
  createdAt: at,
  updatedAt: at,
  closedAt: null,
  closedBy: null,
  metricVersion: 1,
  rechecks: [
    {
      snapshotId: "snap-10",
      revision: 1,
      asOf: at,
      calculatedAt: at,
      trigger: "event",
      metricKey: "shortage_order_rate",
      metricVersion: 1,
      metricValue: 0.28,
      findingValue: 60,
      evidenceRef: "erp-ord-1001",
      stillExceedsThreshold: true,
    },
  ],
  handoffs: [
    {
      fromOwnerId: "ops-triage",
      toOwnerId: "planner-li",
      handedOffBy: "user-admin",
      reason: "交由排产专员跟进缺料补齐",
      at,
    },
  ],
  escalations: [],
  submissions: [],
  verificationSnapshotId: null,
};

const sampleProposal: CapabilityImprovementProposal = {
  id: "prop-1",
  organizationId: "org-1",
  status: "draft",
  autoActivated: false,
  requiresHumanReview: true,
  patternKey: "manufacturing:shortage_order_rate:material_shortage",
  source: "manufacturing",
  metricKey: "shortage_order_rate",
  findingKind: "material_shortage",
  targetKinds: ["skill", "knowledge"],
  recurrenceCount: 3,
  affectedSpaceIds: ["space-alpha"],
  caseIds: ["case-1"],
  ticketIds: ["TICKET-1001"],
  evidenceRefs: ["erp-ord-1001"],
  title: "排产缺料预警自动扣除冻结库存规则",
  problemSummary: "同一缺料异常在制造一厂连续触发 3 次，源于未提前校验冻结库存字段。",
  proposedGuardrail: "在排产技能前置步骤强制核验 frozen_qty 并在缺失时阻断承诺。",
  counterexamples: [],
  createdAt: at,
};

function failure(code: string, status: number, message = "Operation failed") {
  return Response.json({ json: { defined: false, code, status, message } }, { status });
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;

  let sources: AuthorizedBusinessSource[] = [activeSource, revokedSource];
  let cases: RemediationCase[] = [openCase];
  let proposals: CapabilityImprovementProposal[] = [sampleProposal];

  handlers = {
    "inspectionRemediation/listSources": () => ({ items: sources }),
    "inspectionRemediation/registerSource": (input) => {
      const payload = input as {
        spaceIds: string[];
        source: AuthorizedBusinessSource["source"];
        name: string;
        connectorKind: AuthorizedBusinessSource["connectorKind"];
        credentialRef: string;
        allowedFields: string[];
        timeZone?: string;
        backfillSupported?: boolean;
      };
      const created: AuthorizedBusinessSource = {
        ...activeSource,
        id: "src-new-3",
        spaceIds: payload.spaceIds,
        source: payload.source,
        name: payload.name,
        connectorKind: payload.connectorKind,
        credentialRef: payload.credentialRef,
        allowedFields: payload.allowedFields,
        timeZone: payload.timeZone ?? "Asia/Shanghai",
        backfillSupported: payload.backfillSupported ?? true,
      };
      sources = [created, ...sources];
      return created;
    },
    "inspectionRemediation/revokeSource": (input) => {
      const { sourceId, reason } = input as { sourceId: string; reason: string };
      sources = sources.map((item) =>
        item.id === sourceId
          ? { ...item, status: "revoked" as const, revokedAt: at, revokeReason: reason }
          : item,
      );
      return sources.find((item) => item.id === sourceId)!;
    },
    "inspectionRemediation/triggerInspection": () => ({
      snapshotId: "snap-evt-22",
      findingsCount: 2,
      createdCases: [openCase],
      updatedCases: [openCase],
      notificationsSent: [
        {
          dedupeKey: "notif-1",
          kind: "remediation_created",
          organizationId: "org-1",
          spaceId: "space-alpha",
          recipientId: "planner-li",
          title: "新建整改工单",
          summary: "发现缺料异常",
        },
      ],
      generatedProposals: [],
      strippedFields: ["secret_token", "customer_phone"],
      skippedFromInspection: 1,
      hindsight: { status: "degraded", reason: "timeout_500ms" },
    }),
    "inspectionRemediation/backfillSource": () => ({
      snapshotId: "snap-bf-23",
      findingsCount: 1,
      createdCases: [],
      updatedCases: [openCase],
      notificationsSent: [],
      generatedProposals: [],
      strippedFields: ["raw_password"],
      skippedFromInspection: 0,
      filteredOutOfWindow: 4,
      hindsight: { status: "synced" },
    }),
    "inspectionRemediation/checkEscalations": () => {
      const escalated: RemediationCase = {
        ...openCase,
        status: "escalated",
        escalations: [
          {
            level: 1,
            escalatedTo: "ops-director",
            reason: "超过 SLA 截止时间",
            at,
            overdueMinutes: 45,
          },
        ],
      };
      cases = [escalated];
      return {
        escalatedCases: [escalated],
        notificationsSent: [
          {
            dedupeKey: "notif-esc-1",
            kind: "remediation_escalated",
            organizationId: "org-1",
            spaceId: "space-alpha",
            recipientId: "ops-director",
            title: "整改单超时升级",
            summary: "TICKET-1001 超时 45 分钟",
          },
        ],
      };
    },
    "inspectionRemediation/listCases": (input) => {
      const filter = input as { status?: RemediationCase["status"] } | undefined;
      return {
        items: filter?.status ? cases.filter((item) => item.status === filter.status) : cases,
      };
    },
    "inspectionRemediation/handoffCase": (input) => {
      const { caseId, toOwnerId, reason } = input as {
        caseId: string;
        toOwnerId: string;
        reason: string;
      };
      const target = cases.find((item) => item.id === caseId)!;
      const updatedCase: RemediationCase = {
        ...target,
        ownerId: toOwnerId,
        handoffs: [
          ...target.handoffs,
          { fromOwnerId: target.ownerId, toOwnerId, handedOffBy: "user-admin", reason, at },
        ],
      };
      cases = cases.map((item) => (item.id === caseId ? updatedCase : item));
      return { updatedCase, notificationSent: null };
    },
    "inspectionRemediation/submitRemediation": (input) => {
      const { caseId, summary, evidenceRefs, acceptanceNotes } = input as {
        caseId: string;
        summary: string;
        evidenceRefs: string[];
        acceptanceNotes?: string;
      };
      const target = cases.find((item) => item.id === caseId)!;
      const updated: RemediationCase = {
        ...target,
        status: "pending_review",
        submissions: [
          ...target.submissions,
          { submittedBy: "planner-li", submittedAt: at, summary, evidenceRefs, acceptanceNotes },
        ],
      };
      cases = cases.map((item) => (item.id === caseId ? updated : item));
      return updated;
    },
    "inspectionRemediation/verifyAndCloseCase": (input) => {
      const { caseId } = input as { caseId: string };
      const target = cases.find((item) => item.id === caseId)!;
      const closedCase: RemediationCase = {
        ...target,
        status: "closed",
        closedAt: at,
        closedBy: "reviewer-wang",
        verificationSnapshotId: "snap-verify-99",
      };
      cases = cases.map((item) => (item.id === caseId ? closedCase : item));
      return {
        closedCase,
        resolvedFinding: { key: target.findingKey, status: "resolved" },
        verificationSnapshotId: "snap-verify-99",
        notificationSent: null,
        hindsight: { status: "synced" },
      };
    },
    "inspectionRemediation/listProposals": () => ({ items: proposals }),
    "inspectionRemediation/generateProposals": () => {
      const secondProposal: CapabilityImprovementProposal = {
        ...sampleProposal,
        id: "prop-2",
        title: "ERP 字段白名单自动巡检护栏",
        recurrenceCount: 4,
      };
      proposals = [secondProposal, sampleProposal];
      return { items: proposals };
    },
    // Minimal dashboard endpoints for Tab integration test
    "spaces/list": () => ({ current: spaceAlpha, spaces: [spaceAlpha] }),
    "inspections/listSnapshots": () => ({ items: [] }),
    "inspections/listFindings": () => ({ items: [] }),
    "inspections/suggestMetrics": () => ({
      scope: { organizationId: "org-1", spaceIds: ["space-alpha"], revision: 1, canDrill: true },
      suggestions: [],
      missingFields: [],
      mappingConflicts: [],
      hasBlockingIssues: false,
      readyToSimulate: true,
    }),
  };

  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    const input = body ? JSON.parse(body).json : undefined;
    calls.push({ path, space, input });
    const handler = handlers[path];
    if (!handler) throw new Error(`Unexpected RPC path: ${path}`);
    const data = await handler(input);
    return data instanceof Response ? data : Response.json({ json: data });
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function renderPanel(props: { canManage?: boolean } = {}) {
  await act(async () =>
    root.render(
      <RemediationWorkflowPanel
        spaceId="space-alpha"
        spaceIds={["space-alpha"]}
        spaces={[spaceAlpha]}
        {...props}
      />,
    ),
  );
  await settle();
}

function findButton(label: string, container: ParentNode = host) {
  return [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes(label),
  );
}

async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}

describe("RemediationWorkflowPanel", () => {
  it("loads authorized sources, remediation cases, proposals and supports read-only mode", async () => {
    await renderPanel({ canManage: false });

    expect(calls.map((c) => [c.path, c.space])).toEqual([
      ["inspectionRemediation/listSources", "space-alpha"],
      ["inspectionRemediation/listCases", "space-alpha"],
      ["inspectionRemediation/listProposals", "space-alpha"],
    ]);
    expect(host.textContent).toContain("当前为只读视图");
    expect(host.textContent).toContain("一厂 ERP 排产只读库");
    expect(host.textContent).toContain("已撤销");
    expect(host.textContent).toContain("已切换至正式 ERP 只读台账");
    expect(host.textContent).toContain("TICKET-1001");
    expect(host.textContent).toContain(
      "space-alpha|shortage_order_rate|ORD-1001|material_shortage",
    );
    expect(host.textContent).toContain("排产缺料预警自动扣除冻结库存规则");

    const eventBtn = findButton("事件巡检") as HTMLButtonElement | undefined;
    expect(eventBtn?.disabled).toBe(true);
  });

  it("registers a new business source and revokes an active source with required reason", async () => {
    await renderPanel();

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="经营源名称"]');
    expect(nameInput).toBeTruthy();
    await act(async () => setNativeValue(nameInput!, "二厂 MES 只读接口"));
    await click(findButton("登记经营源授权"));

    const registerCall = calls.find((c) => c.path === "inspectionRemediation/registerSource");
    expect(registerCall?.input).toMatchObject({
      spaceIds: ["space-alpha"],
      source: "manufacturing",
      name: "二厂 MES 只读接口",
      connectorKind: "readonly_db",
      credentialRef: "vault://erp/readonly-prod",
      backfillSupported: true,
    });
    expect(host.textContent).toContain("已新增经营源授权「二厂 MES 只读接口」");

    const sourceCard = host.querySelector('[data-testid="remediation-source-src-erp-1"]');
    expect(sourceCard).toBeTruthy();
    await click(findButton("撤销授权", sourceCard!));

    await click(findButton("确认撤销", sourceCard!));
    expect(host.textContent).toContain("请填写撤销授权原因后再确认撤销");

    const reasonInput = sourceCard!.querySelector<HTMLInputElement>(
      'input[aria-label="撤销授权原因"]',
    );
    await act(async () => setNativeValue(reasonInput!, "停用旧凭据并轮换"));
    await click(findButton("确认撤销", sourceCard!));

    const revokeCall = calls.find((c) => c.path === "inspectionRemediation/revokeSource");
    expect(revokeCall?.input).toEqual({
      sourceId: "src-erp-1",
      reason: "停用旧凭据并轮换",
    });
    expect(host.textContent).toContain("已撤销经营源「一厂 ERP 排产只读库」授权");
  });

  it("triggers event/calendar inspections, window backfill, and escalation checks with summaries", async () => {
    await renderPanel();

    await click(findButton("事件巡检"));
    const eventCall = calls.find((c) => c.path === "inspectionRemediation/triggerInspection");
    expect(eventCall?.input).toMatchObject({
      sourceId: "src-erp-1",
      spaceIds: ["space-alpha"],
      trigger: "event",
      useSyntheticDemo: true,
    });
    const summary = host.querySelector('[data-testid="remediation-run-summary"]');
    expect(summary?.textContent).toContain("snap-evt-22");
    expect(summary?.textContent).toContain("新建工单 1 条");
    expect(summary?.textContent).toContain("去重更新 1 条");
    expect(summary?.textContent).toContain("secret_token, customer_phone");
    expect(summary?.textContent).toContain("Hindsight 降级");

    await click(findButton("日历巡检"));
    const calendarCall = calls
      .filter((c) => c.path === "inspectionRemediation/triggerInspection")
      .at(-1);
    expect(calendarCall?.input).toMatchObject({ trigger: "calendar" });

    await click(findButton("窗口补算"));
    const backfillCall = calls.find((c) => c.path === "inspectionRemediation/backfillSource");
    expect(backfillCall?.input).toMatchObject({
      sourceId: "src-erp-1",
      spaceIds: ["space-alpha"],
      useSyntheticDemo: true,
    });
    expect(host.textContent).toContain("窗口外过滤 4 条");
    expect(host.textContent).toContain("Hindsight 已同步");

    await click(findButton("执行超时升级检查"));
    const escalationCall = calls.find((c) => c.path === "inspectionRemediation/checkEscalations");
    expect(escalationCall?.input).toMatchObject({
      spaceIds: ["space-alpha"],
      escalationOwnerId: "ops-director",
      escalationStepMinutes: 60,
    });
    expect(host.textContent).toContain("已升级至 L1");
  });

  it("executes remediation case handoff, evidence submission, verification closure, and proposal generation", async () => {
    await renderPanel();

    const caseCard = host.querySelector('[data-testid="remediation-case-case-1"]');
    expect(caseCard).toBeTruthy();

    await click(findButton("移交责任人", caseCard!));
    await act(async () => {
      setNativeValue(
        caseCard!.querySelector<HTMLInputElement>('input[aria-label="目标责任人"]')!,
        "planner-zhang",
      );
      setNativeValue(
        caseCard!.querySelector<HTMLInputElement>('input[aria-label="移交原因"]')!,
        "跨班次交接处理",
      );
    });
    await click(findButton("确认移交", caseCard!));
    expect(calls.find((c) => c.path === "inspectionRemediation/handoffCase")?.input).toEqual({
      caseId: "case-1",
      spaceIds: ["space-alpha"],
      toOwnerId: "planner-zhang",
      reason: "跨班次交接处理",
    });
    expect(host.textContent).toContain("planner-zhang");

    await click(findButton("提交整改证据", caseCard!));
    await act(async () => {
      setNativeValue(
        caseCard!.querySelector<HTMLTextAreaElement>('textarea[aria-label="整改说明"]')!,
        "已补充冻结库存同步任务并回写排产表",
      );
      setNativeValue(
        caseCard!.querySelector<HTMLInputElement>('input[aria-label="证据引用"]')!,
        "erp-patch-101, sync-log-202",
      );
      setNativeValue(
        caseCard!.querySelector<HTMLInputElement>('input[aria-label="验收备注"]')!,
        "已核对两笔订单",
      );
    });
    await click(findButton("确认提交证据", caseCard!));
    expect(calls.find((c) => c.path === "inspectionRemediation/submitRemediation")?.input).toEqual({
      caseId: "case-1",
      spaceIds: ["space-alpha"],
      summary: "已补充冻结库存同步任务并回写排产表",
      evidenceRefs: ["erp-patch-101", "sync-log-202"],
      acceptanceNotes: "已核对两笔订单",
    });
    expect(host.textContent).toContain("待复核");

    // Verify independent reviewer guard message before success
    const origVerify = handlers["inspectionRemediation/verifyAndCloseCase"]!;
    handlers["inspectionRemediation/verifyAndCloseCase"] = () =>
      failure("INDEPENDENT_REVIEWER_REQUIRED", 409, "Independent reviewer required");
    await click(findButton("复算核验并结案", caseCard!));
    expect(host.textContent).toContain("已启用独立复核约束");

    handlers["inspectionRemediation/verifyAndCloseCase"] = origVerify;
    await click(findButton("复算核验并结案", caseCard!));
    expect(
      calls.filter((c) => c.path === "inspectionRemediation/verifyAndCloseCase").at(-1)?.input,
    ).toEqual({
      caseId: "case-1",
      spaceIds: ["space-alpha"],
      useSyntheticRecompute: true,
      sourceId: "src-erp-1",
      requireIndependentReviewer: true,
    });
    expect(host.textContent).toContain("已通过复算核验闭环");
    expect(host.textContent).toContain("snap-verify-99");

    await click(findButton("生成改进提案"));
    expect(calls.find((c) => c.path === "inspectionRemediation/generateProposals")?.input).toEqual({
      spaceIds: ["space-alpha"],
      recurrenceThreshold: 2,
    });
    expect(host.textContent).toContain("ERP 字段白名单自动巡检护栏");
  });

  it("mounts inside OrgInspectionDashboardPage when switching to the remediation tab", async () => {
    await act(async () =>
      root.render(
        <QueryUserProvider value="owner-1">
          <OrgInspectionDashboardPage />
        </QueryUserProvider>,
      ),
    );
    await settle();

    expect(host.textContent).toContain("指标看板与异常穿透");
    expect(host.textContent).toContain("经营源与整改复核");
    expect(calls.some((c) => c.path.startsWith("inspectionRemediation/"))).toBe(false);

    const remediationTab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((node) =>
      node.textContent?.includes("经营源与整改复核"),
    );
    await click(remediationTab);

    expect(host.querySelector('[data-testid="remediation-workflow-panel"]')).toBeTruthy();
    expect(calls.some((c) => c.path === "inspectionRemediation/listSources")).toBe(true);
  });
});
