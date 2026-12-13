// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { RpcOutput } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { ImportExportSettingsPanel } from "./ImportExportSettingsPanel";

type CallRecord = { space: string | null; path: string; input: unknown };
type BundleOutput = RpcOutput<"importExport/exportBundle">;
type CsvOutput = RpcOutput<"importExport/exportTicketsCsv">;
type PreflightOutput = RpcOutput<"importExport/preflight">;
type BatchRecord = RpcOutput<"importExport/getBatch">;

const calls: CallRecord[] = [];
let handlers: Record<string, (input: unknown) => unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;

const exportedBundleFixture: BundleOutput = {
  schemaVersion: "rakazo.space-package/v1",
  exportedAt: "2026-12-13T10:00:00.000Z",
  space: {
    sourceSpaceId: "space-alpha",
    name: "Alpha Ops",
    identifier: "ALPHA",
  },
  statuses: [{ sourceKey: "status:todo", name: "待办", category: "backlog" }],
  labels: [{ sourceKey: "label:sev1", name: "高优" }],
  skills: [{ sourceKey: "skill:audit", name: "Audit Skill", version: "1.2.0" }],
  mcpServers: [{ sourceKey: "mcp:erp", name: "ERP Connector" }],
  agents: [{ sourceKey: "agent:planner", name: "排产助手", skillKeys: ["skill:audit"] }],
  crews: [{ sourceKey: "crew:ops", name: "运营小队", memberAgentKeys: ["agent:planner"] }],
  tickets: [
    {
      sourceKey: "ticket:tk-1",
      title: "核对物料短缺",
      status: "todo",
      priority: "high",
    },
  ],
  ticketLinks: [],
  redactionAudit: {
    redactedFieldCount: 2,
    redactedPatternCount: 1,
    totalRedactedCount: 3,
    redactedPaths: ["mcpServers[0].metadata.apiKey", "agents[0].instructions"],
  },
};

const exportedCsvFixture: CsvOutput = {
  csv: "sourceKey,title,status,priority\nticket:tk-1,核对物料短缺,todo,high\n",
  ticketCount: 1,
  redactionAudit: {
    redactedFieldCount: 0,
    redactedPatternCount: 1,
    totalRedactedCount: 1,
    redactedPaths: ["tickets[0].description"],
  },
};

const preflightWithDepsFixture: PreflightOutput = {
  valid: true,
  canExecute: true,
  schemaVersion: "rakazo.space-package/v1",
  conflictStrategy: "skip",
  formatErrors: [],
  items: [
    { kind: "agent", sourceKey: "agent:planner", label: "排产助手", action: "create" },
    {
      kind: "ticket",
      sourceKey: "ticket:tk-1",
      label: "核对物料短缺",
      action: "skip_duplicate",
      reason: "目标空间已存在相同 sourceKey",
    },
  ],
  missingDependencies: [
    {
      kind: "mcp",
      dependencyKey: "mcp:erp",
      referencedBy: ["agent:planner"],
      severity: "warning",
      message: "目标空间尚未接入 ERP Connector MCP 服务。",
      suggestedAction: "请前往 MCP 配置页安装并授权 ERP Connector 后再运行该 Agent。",
    },
  ],
  redactionAudit: {
    redactedFieldCount: 0,
    redactedPatternCount: 0,
    totalRedactedCount: 0,
    redactedPaths: [],
  },
  summary: {
    totalItems: 2,
    toCreate: 1,
    toUpdate: 0,
    toSkipDuplicate: 1,
    formatErrorCount: 0,
    missingDependencyCount: 1,
  },
  csvParse: null,
};

const preflightCsvErrorFixture: PreflightOutput = {
  valid: false,
  canExecute: false,
  schemaVersion: "rakazo.space-package/v1",
  conflictStrategy: "skip",
  formatErrors: [],
  items: [],
  missingDependencies: [],
  redactionAudit: {
    redactedFieldCount: 0,
    redactedPatternCount: 0,
    totalRedactedCount: 0,
    redactedPaths: [],
  },
  summary: {
    totalItems: 0,
    toCreate: 0,
    toUpdate: 0,
    toSkipDuplicate: 0,
    formatErrorCount: 1,
    missingDependencyCount: 0,
  },
  csvParse: {
    tickets: [],
    errors: [{ row: 2, column: "priority", code: "INVALID_PRIORITY", message: "无效优先级值" }],
    totalRows: 1,
    validRows: 0,
    headers: ["title", "priority"],
    resolvedMapping: { title: "title", priority: "priority" },
  },
};

const partialFailedBatchFixture: BatchRecord = {
  batchId: "batch-imp-001",
  requestId: "req-1",
  spaceId: "space-alpha",
  actorUserId: "user-1",
  schemaVersion: "rakazo.space-package/v1",
  conflictStrategy: "skip",
  status: "partial_failed",
  counts: {
    total: 2,
    created: 1,
    updated: 0,
    skippedDuplicate: 0,
    failed: 1,
  },
  missingDependencies: [],
  redactionAudit: {
    redactedFieldCount: 0,
    redactedPatternCount: 0,
    totalRedactedCount: 0,
    redactedPaths: [],
  },
  items: [
    {
      kind: "agent",
      sourceKey: "agent:planner",
      label: "排产助手",
      plannedAction: "create",
      status: "created",
      targetId: "bot-new-1",
      attempts: 1,
      error: null,
    },
    {
      kind: "ticket",
      sourceKey: "ticket:tk-2",
      label: "补齐库存异常",
      plannedAction: "create",
      status: "failed",
      targetId: null,
      attempts: 1,
      error: "目标工单状态映射超时",
    },
  ],
  retryCount: 0,
  createdAt: "2026-12-13T10:05:00.000Z",
  updatedAt: "2026-12-13T10:05:00.000Z",
};

const retriedCompletedBatchFixture: BatchRecord = {
  ...partialFailedBatchFixture,
  status: "completed",
  retryCount: 1,
  counts: {
    total: 2,
    created: 2,
    updated: 0,
    skippedDuplicate: 0,
    failed: 0,
  },
  items: [
    partialFailedBatchFixture.items[0]!,
    {
      ...partialFailedBatchFixture.items[1]!,
      status: "created",
      targetId: "ticket-new-2",
      attempts: 2,
      error: null,
    },
  ],
};

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function settle() {
  await act(flush);
  await act(flush);
}

async function clickButton(label: string) {
  const target = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
  );
  if (!target) throw new Error(`Missing button "${label}" in ${host.textContent}`);
  await act(async () => target.click());
  await settle();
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

  let currentBatch = partialFailedBatchFixture;

  handlers = {
    "importExport/exportBundle": () => exportedBundleFixture,
    "importExport/exportTicketsCsv": () => exportedCsvFixture,
    "importExport/preflight": (input) => {
      const parsed = input as { csv?: string } | undefined;
      return parsed?.csv ? preflightCsvErrorFixture : preflightWithDepsFixture;
    },
    "importExport/execute": () => {
      currentBatch = partialFailedBatchFixture;
      return { batch: currentBatch, replayed: false };
    },
    "importExport/getBatch": () => currentBatch,
    "importExport/retryBatch": () => {
      currentBatch = retriedCompletedBatchFixture;
      return {
        batch: currentBatch,
        retriedItemCount: 1,
        resolvedItemCount: 1,
      };
    },
  };

  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const raw = await request.text();
    const input = raw ? JSON.parse(raw).json : undefined;
    calls.push({
      space: new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id"),
      path,
      input,
    });
    const handler = handlers[path];
    if (!handler) return new Response(null, { status: 404 });
    const result = await handler(input);
    return result instanceof Response ? result : Response.json({ json: result });
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mountPanel(props?: { spaceId?: string; canManage?: boolean }) {
  await act(async () => {
    root.render(<ImportExportSettingsPanel spaceId="space-alpha" {...props} />);
  });
  await settle();
}

describe("ImportExportSettingsPanel", () => {
  it("exports space JSON bundle with redaction audit summary and exports tickets CSV", async () => {
    await mountPanel();

    await clickButton("导出空间 JSON 版本包");
    expect(calls.find((call) => call.path === "importExport/exportBundle")).toEqual({
      space: "space-alpha",
      path: "importExport/exportBundle",
      input: { includeArchivedTickets: false },
    });
    const bundleAudit = host.querySelector('[data-testid="bundle-redaction-audit"]');
    expect(bundleAudit?.textContent).toContain("累计脱敏 3 处");
    expect(bundleAudit?.textContent).toContain("mcpServers[0].metadata.apiKey");
    expect(host.textContent).toContain("复制 JSON");
    expect(host.textContent).toContain("下载 JSON");

    await clickButton("导出工单 CSV");
    expect(calls.find((call) => call.path === "importExport/exportTicketsCsv")).toEqual({
      space: "space-alpha",
      path: "importExport/exportTicketsCsv",
      input: { includeArchivedTickets: false },
    });
    const csvAudit = host.querySelector('[data-testid="csv-redaction-audit"]');
    expect(csvAudit?.textContent).toContain("累计脱敏 1 处");
    expect(host.textContent).toContain("共 1 条工单");
    expect(host.textContent).toContain("复制 CSV");
    expect(host.textContent).toContain("下载 CSV");
  });

  it("runs preflight and displays counts, missing dependencies, and CSV row errors", async () => {
    await mountPanel();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="导入源文本"]');
    expect(textarea).toBeTruthy();

    await act(async () => {
      setNativeValue(textarea!, JSON.stringify(exportedBundleFixture));
    });
    await clickButton("运行导入预检");

    expect(calls.at(-1)).toMatchObject({
      space: "space-alpha",
      path: "importExport/preflight",
      input: {
        conflictStrategy: "skip",
        bundle: { schemaVersion: "rakazo.space-package/v1" },
      },
    });
    const preflightBox = host.querySelector('[data-testid="import-preflight-result"]');
    expect(preflightBox?.textContent).toContain("新增 1");
    expect(preflightBox?.textContent).toContain("跳过重复 1");
    expect(preflightBox?.textContent).toContain("缺失依赖 1");
    expect(preflightBox?.textContent).toContain("mcp:erp");
    expect(preflightBox?.textContent).toContain("ERP Connector");

    handlers["importExport/preflight"] = () => preflightCsvErrorFixture;
    await clickButton("运行导入预检");
    expect(host.querySelector('[data-testid="import-preflight-result"]')?.textContent).toContain(
      "第 2 行",
    );
    expect(host.querySelector('[data-testid="import-preflight-result"]')?.textContent).toContain(
      "INVALID_PRIORITY",
    );
    const executeBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "执行导入",
    );
    expect(executeBtn?.disabled).toBe(true);
  });

  it("executes import, inspects batch by id, and retries a specific failed item", async () => {
    await mountPanel();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="导入源文本"]');
    await act(async () => {
      setNativeValue(textarea!, JSON.stringify(exportedBundleFixture));
    });

    await clickButton("执行导入");
    expect(calls.find((call) => call.path === "importExport/execute")).toMatchObject({
      space: "space-alpha",
      path: "importExport/execute",
      input: { conflictStrategy: "skip" },
    });

    const batchCard = host.querySelector('[data-testid="import-batch-result"]');
    expect(batchCard?.textContent).toContain("batch-imp-001");
    expect(batchCard?.textContent).toContain("部分失败");
    expect(batchCard?.textContent).toContain("目标工单状态映射超时");

    const batchIdInput = host.querySelector<HTMLInputElement>('input[aria-label="导入批次 ID"]');
    expect(batchIdInput?.value).toBe("batch-imp-001");
    await clickButton("查询批次");
    expect(calls.at(-1)).toEqual({
      space: "space-alpha",
      path: "importExport/getBatch",
      input: { batchId: "batch-imp-001" },
    });

    await clickButton("重试失败项：ticket:tk-2");
    expect(calls.at(-1)).toEqual({
      space: "space-alpha",
      path: "importExport/retryBatch",
      input: { batchId: "batch-imp-001", itemSourceKeys: ["ticket:tk-2"] },
    });
    expect(host.querySelector('[data-testid="import-batch-result"]')?.textContent).toContain(
      "已完成",
    );
    expect(host.querySelector('[data-testid="import-batch-result"]')?.textContent).toContain(
      "已重试 1 次",
    );
    expect(host.querySelector('[data-testid="import-batch-result"]')?.textContent).toContain(
      "ticket-new-2",
    );
  });

  it("respects read-only permission by disabling import execution", async () => {
    await mountPanel({ canManage: false });
    expect(host.textContent).toContain("当前账号为只读权限");

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="导入源文本"]');
    await act(async () => {
      setNativeValue(textarea!, JSON.stringify(exportedBundleFixture));
    });
    const executeBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "执行导入",
    );
    expect(executeBtn?.disabled).toBe(true);
  });
});
