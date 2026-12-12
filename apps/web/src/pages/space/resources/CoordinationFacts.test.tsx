// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import type { ExecutionProps } from "./CoordinationExecution";
import { CoordinationFacts } from "./CoordinationFacts";

type Draft = ExecutionProps["draft"];
type Execution = NonNullable<Draft["execution"]>;
type Amend = RpcClient["coordination"]["amendFacts"];
const execution: Execution = {
  revision: 7,
  factVersion: 0,
  phase: "active",
  blocked: null,
  rootTicketId: "internal-root",
  ref: "PO-1",
  assignments: [],
  waiting: [],
  history: [],
};
const draft: Draft = {
  id: "internal-plan",
  revision: 3,
  updatedAt: "2026-01-01T00:00:00Z",
  title: "采购计划",
  business: "采购",
  decisions: {},
  execution,
  plan: {
    title: "采购计划",
    summary: "采购设备",
    deliverables: ["采购单"],
    facts: [
      {
        key: "stock",
        type: "number",
        source: "库存表",
        question: "现有库存",
        unit: "件",
        value: null,
      },
      { key: "rush", type: "boolean", source: "是否加急", value: null },
      { key: "address", type: "string", source: "收货地址", value: null },
      { key: "order", type: "number", source: "原始订单", value: 7 },
    ],
    rules: [{ id: "priority", description: "优先采购", source: "制度", test: { fact: "rush" } }],
    nodes: [
      { key: "count", title: "盘点", role: "仓库", output: "库存", needs: [], inputs: ["stock"] },
      { key: "buy", title: "采购", role: "采购员", output: "采购单", needs: ["count"] },
      {
        key: "expedite",
        title: "加急处理",
        role: "采购员",
        output: "加急单",
        needs: [],
        condition: "priority",
      },
      { key: "independent", title: "核算", role: "财务", output: "成本", needs: [] },
    ],
  },
};
const next = {
  ...draft,
  plan: {
    ...draft.plan,
    facts: draft.plan.facts.map((f) => (f.key === "stock" ? { ...f, value: 0 } : f)),
  },
  execution: { ...execution, revision: 8, factVersion: 1 },
};
const result: Awaited<ReturnType<Amend>> = {
  ...next,
  amendment: {
    planVersion: 3,
    revision: 8,
    factVersion: 1,
    changedKeys: ["stock"],
    direct: ["count"],
    affected: ["count", "buy"],
    newlyReady: ["count"],
  },
};
const refresh = vi.fn();
const update = vi.fn(async (_next: Draft) => {});
const writes: Parameters<Amend>[0][] = [];
const calls: string[] = [];
let root: Root;
let client: QueryClient;
let reply: () => Response | Promise<Response>;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.setItem("rakazo:space-id", "elsewhere");
  refresh.mockClear();
  update.mockClear();
  writes.length = 0;
  calls.length = 0;
  reply = () => Response.json({ json: result });
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    calls.push(space + new URL(request.url).pathname);
    writes.push((await request.json()).json);
    return reply();
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  client.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  expect(calls.every((call) => call === "A/rpc/coordination/amendFacts")).toBe(true);
});
async function show(data: Draft = draft, space: string | null = "A", refreshing = false) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={space}>
          <CoordinationFacts
            draft={data}
            spaceName="采购空间"
            refresh={refresh}
            update={update}
            refreshing={refreshing}
          />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
}
function button(text: string) {
  const found = [...document.querySelectorAll("button")].find((node) => node.textContent === text);
  if (!found) throw new Error(`Missing ${text} in ${document.body.textContent}`);
  return found;
}
async function click(target: string | HTMLElement) {
  await act(async () => (typeof target === "string" ? button(target) : target).click());
  await act(flush);
  await act(flush);
}
async function fill(value: string, index?: number) {
  const field =
    index === undefined
      ? document.querySelector("textarea")!
      : document.querySelectorAll("input[placeholder]")[index]!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function review() {
  await click("补资料");
  await fill("0", 0);
  await fill("  复核盘点  ");
  await click("核对影响范围");
}
function refusal(code: string, status: number) {
  return Response.json(
    { json: { code, status, defined: false, message: "internal-error" } },
    { status },
  );
}
it("confirms exact versions, preserves zero and renders the returned impact only at its version", async () => {
  await show();
  await review();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("盘点");
  expect(dialog.textContent).toContain("采购");
  expect(dialog.textContent).toContain("可能立即派工");
  expect(dialog.textContent).not.toMatch(/核算|internal-|原始订单|新就绪节点/);
  expect(writes).toEqual([]);
  await click("确认补录");
  expect(writes).toEqual([
    {
      id: draft.id,
      revision: 7,
      planVersion: 3,
      factVersion: 0,
      reason: "复核盘点",
      requestId: expect.any(String),
      changes: [{ key: "stock", value: 0, unit: "件" }],
    },
  ]);
  expect(update).toHaveBeenCalledWith(next);
  await show(next);
  expect(document.body.textContent).toContain("新就绪节点");
  expect(document.body.textContent).toContain("资料版本 1");
  await show(next, "B");
  expect(document.body.textContent).not.toContain("新就绪节点");
});
it("accepts false and text during pause, leaves blanks alone and retries with the same request", async () => {
  await show({ ...draft, execution: { ...execution, phase: "paused" } });
  await click("补资料");
  expect(document.body.textContent).not.toContain("原始订单");
  await click(document.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (o) => o.textContent === "否",
    )!,
  );
  await fill(" 东门 ", 1);
  await fill("客户确认");
  await click("核对影响范围");
  expect(document.body.textContent).toContain("不会启动新派工");
  expect(document.body.textContent).toContain("加急处理");
  reply = () => refusal("INTERNAL_SERVER_ERROR", 500);
  await click("确认补录");
  await click("重试补录");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]?.changes).toEqual([
    { key: "rush", value: false },
    { key: "address", value: "东门" },
  ]);
});
it("blocks invalid and sensitive entries, and drops confirmation on version changes", async () => {
  await show();
  await click("补资料");
  await fill("复核");
  expect(button("核对影响范围").disabled).toBe(true);
  await fill("abc", 0);
  expect(button("核对影响范围").disabled).toBe(true);
  await fill("2", 0);
  for (const reason of ["  ", "api_key=hidden-credential"]) {
    await fill(reason);
    expect(button("核对影响范围").disabled).toBe(true);
  }
  await fill("核实");
  await click("核对影响范围");
  await show({ ...draft, execution: { ...execution, factVersion: 1 } });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(writes).toEqual([]);
});
it.each([
  ["CONFLICT", 409],
  ["COORDINATION_FACT_LOCKED", 409],
  ["FORBIDDEN", 403],
] as const)("refreshes on %s and closes the stale form", async (code, status) => {
  await show();
  await review();
  reply = () => refusal(code, status);
  await click("确认补录");
  if (status === 409) expect(refresh).toHaveBeenCalledWith(true);
  else {
    expect(refresh).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("补资料");
  }
  expect(document.body.textContent).not.toMatch(/internal-error|确认补录/);
  expect(update).not.toHaveBeenCalled();
});
it("requires an active or paused unblocked root, server version and bound space", async () => {
  for (const patch of [
    { phase: "canceled" },
    { rootTicketId: null },
    { blocked: "closed" },
    { factVersion: undefined },
  ] as const) {
    await show({ ...draft, execution: { ...execution, ...patch } });
    expect(document.body.textContent).not.toContain("补资料");
  }
  await show(draft, null);
  expect(document.body.textContent).not.toContain("补资料");
  await show(draft, "A", true);
  expect(button("补资料").disabled).toBe(true);
});
it("ignores a delayed response when the space changes", async () => {
  const pending = deferred<Response>();
  reply = () => pending.promise;
  await show();
  await review();
  await click("确认补录");
  await show(draft, "B");
  await act(async () => {
    pending.resolve(Response.json({ json: result }));
    await flush();
  });
  expect(writes).toHaveLength(1);
  expect(update).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("复核盘点");
});

it("excludes only facts that reach an assigned successor, including through conditions", async () => {
  const assigned = {
    round: 1,
    ticketId: "internal-ticket",
    ref: "PO-2",
    botName: null,
    status: null,
  };
  await show({
    ...draft,
    execution: {
      ...execution,
      assignments: [
        { ...assigned, nodeKey: "buy" },
        { ...assigned, nodeKey: "expedite" },
      ],
    },
  });
  await click("补资料");
  expect(document.body.textContent).toContain("当前无法补录");
  expect(document.querySelector("input[placeholder='填写数字']")).toBeNull();
  expect(document.querySelector('[role="combobox"]')).toBeNull();
  await fill("东门", 0);
  await fill("客户确认");
  await click("核对影响范围");
  expect(button("确认补录").disabled).toBe(false);
  expect(writes).toHaveLength(0);
});
