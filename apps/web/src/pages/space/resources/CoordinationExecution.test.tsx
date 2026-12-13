// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { CoordinationExecution } from "./CoordinationExecution";
import type { PlanDraft } from "./CoordinationReview";

const spaceId = "space-c4";
const baseDraft: PlanDraft = {
  id: "plan-c4",
  revision: 3,
  updatedAt: "2026-12-13T08:00:00Z",
  title: "C4 调度验证计划",
  business: "并行核对库存、排产与复核",
  decisions: {
    stock: { status: "ready", reason: "ready" },
    schedule: { status: "ready", reason: "ready" },
    audit: { status: "ready", reason: "ready" },
    notify: { status: "ready", reason: "ready" },
  },
  plan: {
    title: "C4 调度验证计划",
    summary: "验证排队等待、撤权阻断与超时停止",
    deliverables: ["排产结果"],
    facts: [],
    rules: [],
    nodes: [
      { key: "stock", title: "核对库存", role: "采购", output: "库存单", needs: [] },
      { key: "schedule", title: "云电脑排产", role: "生产", output: "排产表", needs: [] },
      { key: "audit", title: "合规复核", role: "风控", output: "复核意见", needs: [] },
      { key: "notify", title: "同步看板", role: "助理", output: "通知记录", needs: [] },
    ],
  },
};

const calls: { path: string; space: string | null; input: unknown }[] = [];
let root: Root;
let client: QueryClient;
let rpcReply: (path: string, input: unknown) => Response;
const refresh = vi.fn();
const update = vi.fn(async () => {});

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  calls.length = 0;
  refresh.mockClear();
  update.mockClear();
  rpcReply = (path) => {
    throw new Error(`Unexpected RPC: ${path}`);
  };
  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    const input = request.body ? (await request.json()).json : undefined;
    calls.push({ path, space, input });
    if (path === "coordination/delivery") {
      return Response.json({
        json: {
          revision: 7,
          version: 1,
          versions: [1],
          status: "blocked",
          deliverables: ["排产结果"],
          sources: [],
          conflicts: [],
          merged: [],
        },
      });
    }
    return rpcReply(path, input);
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  client.clear();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function renderExecution(draft: PlanDraft) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={spaceId}>
          <CoordinationExecution
            draft={draft}
            spaceName="工厂空间"
            refreshing={false}
            conflict={false}
            invalid={false}
            refresh={refresh}
            update={update}
          />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

function findButton(label: string) {
  const found = [...document.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!found) throw new Error(`Missing button "${label}" in ${document.body.textContent}`);
  return found;
}

async function click(label: string) {
  await act(async () => findButton(label).click());
  await settle();
}

async function setInputValue(selector: string, value: string) {
  const element = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!element) throw new Error(`Missing input ${selector}`);
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("renders tool/computer capacity waits and revocation block details without leaking raw ids", async () => {
  await renderExecution({
    ...baseDraft,
    execution: {
      rootTicketId: "root-1",
      ref: "FO-1",
      phase: "active",
      revision: 7,
      blocked: null,
      resourceLimits: { maxToolConcurrency: 1, maxComputerConcurrency: 1, maxTotalRetries: 3 },
      assignments: [],
      waiting: [
        {
          nodeKey: "stock",
          reason: "tool_capacity",
          missing: ["mcp:erp:stock_query"],
          details: {
            category: "capacity",
            congested: ["mcp:erp:stock_query"],
            excludedReasons: ["tool_capacity"],
          },
        },
        {
          nodeKey: "schedule",
          reason: "computer_capacity",
          missing: [],
          details: {
            category: "capacity",
            excludedReasons: ["computer_capacity"],
          },
        },
        {
          nodeKey: "audit",
          reason: "capabilities",
          missing: ["mcp:erp:stock_query", "tool:browser_navigate", "agent:bot-secret-999"],
          details: {
            category: "revocation",
            revoked: [
              { kind: "mcp_tool", key: "mcp:erp:stock_query" },
              { kind: "builtin_tool", key: "tool:browser_navigate" },
              { kind: "agent", key: "agent:bot-secret-999" },
            ],
          },
        },
        {
          nodeKey: "notify",
          reason: "ticket_comment",
          missing: [],
          details: {
            category: "revocation",
            revoked: [{ kind: "ticket_tool", key: "ticket_comment" }],
          },
        },
      ],
      history: [],
    },
  });

  const text = document.body.textContent ?? "";
  expect(text).toContain("工具并发上限 1");
  expect(text).toContain("云电脑并发上限 1");
  expect(text).toContain("总重试预算 3");
  expect(text).toContain("工具并发已满，排队等待释放");
  expect(text).toContain("云电脑并发已满，排队等待释放");
  expect(text).toContain("排队等待");
  expect(text).toContain("撤权阻断");
  expect(text).toContain("MCP 工具权限已撤销或不可用");
  expect(text).toContain("内置工具权限已禁用（browser_navigate）");
  expect(text).toContain("指定 Agent 权限已撤销或已停用");
  expect(text).toContain("工单回报权限已禁用");
  expect(text).not.toContain("bot-secret-999");
  expect(text).not.toContain("mcp:erp:stock_query");
});

it("offers stopTimedOut only on timed-out active runs and submits coordination.stopTimedOut", async () => {
  const activeExecution = {
    rootTicketId: "root-1",
    ref: "FO-1",
    phase: "active" as const,
    revision: 7,
    blocked: null,
    retryPolicy: {
      maxRetries: 2,
      allowReassignment: true,
      deadline: "2099-01-01T00:00:00Z",
    },
    assignments: [
      {
        nodeKey: "stock",
        round: 1,
        ticketId: "ticket-1",
        ref: "FO-2",
        botId: "bot-a",
        runId: "run-timed-out",
        botName: "采购助手",
        status: "running" as const,
        timedOut: "run_timeout" as const,
      },
      {
        nodeKey: "schedule",
        round: 1,
        ticketId: "ticket-2",
        ref: "FO-3",
        botId: "bot-b",
        runId: "run-normal",
        botName: "排产助手",
        status: "running" as const,
      },
    ],
    waiting: [],
    history: [],
  };
  const stoppedDraft: PlanDraft = {
    ...baseDraft,
    execution: {
      ...activeExecution,
      revision: 8,
      assignments: [
        {
          ...activeExecution.assignments[0]!,
          status: "cancelled",
          timedOut: undefined,
          stopped: { reason: "run_timeout", at: "2026-12-13T08:30:00Z" },
        },
        activeExecution.assignments[1]!,
      ],
    },
  };
  rpcReply = (path) => {
    if (path === "coordination/stopTimedOut") return Response.json({ json: stoppedDraft });
    throw new Error(path);
  };

  await renderExecution({ ...baseDraft, execution: activeExecution });
  const stopButtons = [...document.querySelectorAll("button")].filter(
    (el) => el.textContent === "停止超时任务",
  );
  expect(stopButtons).toHaveLength(1);
  expect(document.body.textContent).toContain("运行已超时");

  await click("停止超时任务");
  expect(findButton("确认停止超时任务").disabled).toBe(true);
  await setInputValue('textarea[name="reason"]', "  运行超时，人工终止  ");
  expect(findButton("确认停止超时任务").disabled).toBe(false);
  await click("确认停止超时任务");

  expect(calls.filter((entry) => entry.path === "coordination/stopTimedOut")).toEqual([
    {
      path: "coordination/stopTimedOut",
      space: spaceId,
      input: {
        id: baseDraft.id,
        revision: 7,
        planVersion: baseDraft.revision,
        nodeKey: "stock",
        round: 1,
        runId: "run-timed-out",
        reason: "运行超时，人工终止",
        confirmed: true,
        requestId: expect.stringMatching(/^[a-f\d-]{36}$/),
      },
    },
  ]);
  expect(update).toHaveBeenCalledExactlyOnceWith(stoppedDraft);
});

it("refreshes when coordination.stopTimedOut is refused with COORDINATION_TIMEOUT_STOP_BLOCKED", async () => {
  rpcReply = () =>
    Response.json(
      { json: { code: "COORDINATION_TIMEOUT_STOP_BLOCKED", status: 409, message: "Blocked" } },
      { status: 409 },
    );
  await renderExecution({
    ...baseDraft,
    execution: {
      rootTicketId: "root-1",
      ref: "FO-1",
      phase: "active",
      revision: 7,
      blocked: null,
      assignments: [
        {
          nodeKey: "stock",
          round: 1,
          ticketId: "ticket-1",
          ref: "FO-2",
          botId: "bot-a",
          runId: "run-1",
          botName: "采购助手",
          status: "queued",
          timedOut: "queue_timeout",
        },
      ],
      waiting: [],
      history: [],
    },
  });
  expect(document.body.textContent).toContain("排队已超时");
  await click("停止超时任务");
  await setInputValue('textarea[name="reason"]', "排队超时停止");
  await click("确认停止超时任务");
  expect(refresh).toHaveBeenCalledWith(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("sends optional resourceLimits on coordination.start when configured", async () => {
  const startedDraft: PlanDraft = {
    ...baseDraft,
    execution: {
      rootTicketId: "root-1",
      ref: "FO-1",
      phase: "active",
      revision: 1,
      blocked: null,
      resourceLimits: { maxToolConcurrency: 2, maxComputerConcurrency: 1, maxTotalRetries: 4 },
      assignments: [],
      waiting: [],
      history: [],
    },
  };
  rpcReply = (path) => {
    if (path === "coordination/start") return Response.json({ json: startedDraft });
    throw new Error(path);
  };

  await renderExecution(baseDraft);
  await click("启动计划");
  const checkboxes = [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
  // Second checkbox enables resource concurrency and total retry limits.
  await act(async () => checkboxes[1]!.click());
  await settle();
  await setInputValue('input[name="maxToolConcurrency"]', "2");
  await setInputValue('input[name="maxComputerConcurrency"]', "1");
  await setInputValue('input[name="maxTotalRetries"]', "4");
  await click("确认启动");

  expect(calls.filter((entry) => entry.path === "coordination/start")).toEqual([
    {
      path: "coordination/start",
      space: spaceId,
      input: {
        id: baseDraft.id,
        revision: baseDraft.revision,
        confirmed: true,
        requestId: expect.stringMatching(/^[a-f\d-]{36}$/),
        resourceLimits: {
          maxToolConcurrency: 2,
          maxComputerConcurrency: 1,
          maxTotalRetries: 4,
        },
      },
    },
  ]);
});

it("allows reworking timeout-stopped tasks and enforces maxTotalRetries in CoordinationRework", async () => {
  await renderExecution({
    ...baseDraft,
    execution: {
      rootTicketId: "root-1",
      ref: "FO-1",
      phase: "active",
      revision: 8,
      blocked: null,
      retryPolicy: {
        maxRetries: 2,
        allowReassignment: true,
        deadline: "2099-01-01T00:00:00Z",
      },
      resourceLimits: { maxTotalRetries: 1 },
      assignments: [
        {
          nodeKey: "stock",
          round: 1,
          ticketId: "ticket-1",
          ref: "FO-2",
          botId: "bot-a",
          runId: "run-1",
          botName: "采购助手",
          status: "cancelled",
          stopped: { reason: "run_timeout", at: "2026-12-13T08:30:00Z" },
        },
      ],
      waiting: [],
      history: [],
    },
  });
  expect(document.body.textContent).toContain("运行超时已停止");
  expect(findButton("返工或改派").disabled).toBe(false);

  await renderExecution({
    ...baseDraft,
    execution: {
      rootTicketId: "root-1",
      ref: "FO-1",
      phase: "active",
      revision: 9,
      blocked: null,
      retryPolicy: {
        maxRetries: 2,
        allowReassignment: true,
        deadline: "2099-01-01T00:00:00Z",
      },
      resourceLimits: { maxTotalRetries: 1 },
      assignments: [
        {
          nodeKey: "stock",
          round: 1,
          ticketId: "ticket-1",
          ref: "FO-2",
          botId: "bot-a",
          runId: "run-1",
          botName: "采购助手",
          status: "cancelled",
          stopped: { reason: "run_timeout", at: "2026-12-13T08:30:00Z" },
        },
        {
          nodeKey: "schedule",
          round: 2,
          ticketId: "ticket-2",
          ref: "FO-3",
          botId: "bot-b",
          runId: "run-2",
          botName: "排产助手",
          status: "running",
        },
      ],
      waiting: [],
      history: [],
    },
  });
  expect(document.body.textContent).toContain("已达到总重试预算上限");
  expect(findButton("返工或改派").disabled).toBe(true);
});
