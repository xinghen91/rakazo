// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ReworkCoordination } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import type { ExecutionProps } from "./CoordinationExecution";
import { CoordinationRework } from "./CoordinationRework";

type Draft = ExecutionProps["draft"];
type Execution = NonNullable<Draft["execution"]>;
type Assignment = Execution["assignments"][number];
const spaceId = "inspected-space";
const policy = { maxRetries: 1, deadline: "2099-01-01T00:00:00Z", allowReassignment: true };
const failed: Assignment = {
  nodeKey: "internal-node",
  round: 1,
  ticketId: "internal-ticket",
  ref: "PO-7",
  runId: "internal-run",
  botId: "internal-bot",
  botName: "采购助手",
  status: "failed",
};
const evidence = { version: "a".repeat(64), text: "internal-evidence" };
const rejected: Assignment = { ...failed, status: "completed", review: "rejected", evidence };
const state: Execution = {
  revision: 7,
  phase: "active",
  blocked: null,
  rootTicketId: "internal-root",
  ref: "PO-1",
  assignments: [failed],
  retryPolicy: policy,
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
  plan: {
    title: "采购计划",
    summary: "采购设备",
    deliverables: ["采购单"],
    facts: [],
    rules: [],
    nodes: [{ key: failed.nodeKey, title: "核对金额", role: "财务", output: "明细", needs: [] }],
  },
};
const bots = [
  { id: failed.botId, name: failed.botName, spaceId },
  { id: "internal-second", name: "财务助手", spaceId },
  { id: "archived", name: "已归档", spaceId, archivedAt: "2026-01-12T00:00:00Z" },
  { id: "foreign", name: "外部助手", spaceId: "other" },
];
const refresh = vi.fn();
const writes: ReworkCoordination[] = [];
const calls: { path: string; space: string | null }[] = [];
let root: Root;
let client: QueryClient;
let reply: () => Response;
let roster: () => Response;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.setItem("rakazo:space-id", "other");
  refresh.mockClear();
  writes.length = 0;
  calls.length = 0;
  reply = () =>
    Response.json({
      json: {
        ...draft,
        execution: {
          ...state,
          revision: 8,
          assignments: [{ ...failed, round: 2, status: "queued" }],
        },
      },
    });
  roster = () => Response.json({ json: bots });
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    calls.push({ path, space });
    if (path === "bots/list") return roster();
    if (path !== "coordination/rework") throw new Error("Unexpected procedure");
    writes.push((await request.json()).json);
    return reply();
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
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(
    calls.every(
      ({ path, space }) => space === spaceId && ["bots/list", "coordination/rework"].includes(path),
    ),
  ).toBe(true);
});
async function settle() {
  await act(flush);
  await act(flush);
}
async function show(
  patch: Partial<Execution> = {},
  space: string | null = spaceId,
  plan = draft.plan,
) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={space}>
          <CoordinationRework
            draft={{ ...draft, plan, execution: { ...state, ...patch } }}
            spaceName="采购空间"
            refresh={refresh}
          />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
function button(text: string) {
  const found = [...document.querySelectorAll("button")].find((node) => node.textContent === text);
  if (!found) throw new Error(`Missing ${text} in ${document.body.textContent}`);
  return found;
}
async function click(node: HTMLElement | string) {
  await act(async () => (typeof node === "string" ? button(node) : node).click());
  await settle();
}
async function choose(name: string) {
  await click(document.querySelector<HTMLElement>('[role="combobox"]')!);
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((o) => o.textContent)).not.toContain("外部助手");
  expect(options.map((o) => o.textContent)).not.toContain("已归档");
  await click(options.find((o) => o.textContent === name)!);
}
async function enter(note: string) {
  const field = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, note);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function review(name = "采购助手") {
  await click("返工或改派");
  await choose(name);
  await enter("  补齐采购日期  ");
  await click("核对派工");
}
function refusal(code: string, status: number) {
  return Response.json(
    { json: { code, status, defined: false, message: "internal-error" } },
    { status },
  );
}

it.each([
  [failed, "failed", "采购助手", "rework", "确认返工"],
  [rejected, "rejected", "财务助手", "reassign", "确认改派"],
  [{ ...rejected, review: "stale" as const }, "stale", "采购助手", "rework", "确认返工"],
] as const)(
  "confirms the exact current %s round once",
  async (item, cause, name, action, confirm) => {
    await show({ assignments: [item] });
    expect(calls).toEqual([]);
    await review(name);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("采购空间");
    expect(dialog.textContent).toContain("核对金额");
    expect(dialog.textContent).toContain("原因将写入工单");
    expect(dialog.textContent).toContain("补齐采购日期");
    expect(dialog.textContent).toContain(name);
    expect(document.body.textContent).not.toContain("internal-");
    expect(document.body.textContent).not.toContain(evidence.version);
    expect(writes).toEqual([]);
    await act(async () => {
      button(confirm).click();
      button(confirm).click();
    });
    await settle();
    expect(writes).toEqual([
      {
        id: draft.id,
        revision: state.revision,
        planVersion: draft.revision,
        nodeKey: failed.nodeKey,
        round: 1,
        runId: failed.runId,
        cause,
        version: cause === "failed" ? null : evidence.version,
        action,
        botId: action === "reassign" ? "internal-second" : failed.botId,
        reason: "补齐采购日期",
        requestId: expect.stringMatching(/^[a-f\d-]{36}$/),
        confirmed: true,
      },
    ]);
    expect(refresh).toHaveBeenCalledExactlyOnceWith();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);

it("only shows the most recent round even when assignments arrive out of order", async () => {
  for (const status of ["running", "completed", "cancelled"] as const) {
    await show({ assignments: [{ ...failed, round: 2, status, runId: "later" }, failed] });
    expect(document.body.textContent).not.toContain("返工");
  }
  await show({ assignments: [{ ...rejected, review: "accepted" }] });
  expect(document.body.textContent).not.toContain("返工");
  expect(calls).toEqual([]);
});

it("explains disabled rounds without reading agents or sending a command", async () => {
  const cases: [Partial<Execution>, string][] = [
    [{ retryPolicy: undefined }, "缺少有效"],
    [{ phase: "paused" }, "调度未运行"],
    [{ phase: "canceled" }, "调度未运行"],
    [{ blocked: "triage" }, "主工单"],
    [{ retryPolicy: { ...policy, deadline: "2000-01-01T00:00:00Z" } }, "截止时间"],
    [{ retryPolicy: { ...policy, maxRetries: 0 } }, "重试上限"],
    [{ assignments: [failed, { ...failed, runId: "new", round: 2 }] }, "重试上限"],
    [{ assignments: [{ ...rejected, filesInvalid: true }] }, "附件无法核验"],
    [{ assignments: [{ ...failed, runId: undefined }] }, "不完整"],
    [{ assignments: [{ ...failed, botId: undefined }] }, "不完整"],
    [{ assignments: [{ ...rejected, evidence: undefined }] }, "不完整"],
    [{ assignments: [failed, { ...failed, runId: "ambiguous" }] }, "不完整"],
  ];
  for (const [patch, message] of cases) {
    await show(patch);
    expect(document.body.textContent).toContain(message);
    expect(document.querySelector("button")?.disabled).toBe(true);
  }
  await show({}, null);
  expect(document.body.textContent).toContain("无法确认当前空间");
  expect(calls).toEqual([]);
});

it("limits targets to the original agent when reassignment is off and requires a safe reason", async () => {
  await show({ retryPolicy: { ...policy, allowReassignment: false } });
  await click("安排返工");
  expect(button("核对派工").disabled).toBe(true);
  await enter("修正");
  expect(button("核对派工").disabled).toBe(true);
  await click(document.querySelector<HTMLElement>('[role="combobox"]')!);
  const options = document.querySelectorAll<HTMLElement>('[role="option"]');
  expect(options).toHaveLength(1);
  await click(options[0]!);
  for (const reason of ["   ", "api_key=hidden-credential"]) {
    await enter(reason);
    expect(button("核对派工").disabled).toBe(true);
  }
  await enter("修正");
  await click("核对派工");
  await click("返回修改");
  await click("取消");
  expect(writes).toEqual([]);
});

it("closes the decision on a new run or changed evidence without writing", async () => {
  await show({ assignments: [rejected] });
  await review();
  await show({
    assignments: [{ ...rejected, evidence: { ...evidence, version: "b".repeat(64) } }],
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await review();
  await show({ assignments: [{ ...rejected, runId: "different" }] });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(writes).toEqual([]);
});

it.each([
  ["2000-01-01T00:00:00Z", "已超过交付期限"],
  ["明天下午", "交付时间不明确"],
])("blocks rework for the node deadline %s even if retry time remains", async (due, message) => {
  await show({}, spaceId, {
    ...draft.plan,
    nodes: draft.plan.nodes.map((node) => ({ ...node, due })),
  });
  expect(document.body.textContent).toContain(message);
  expect(calls).toEqual([]);
});

it("blocks an expired decision even if the timer has not fired", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const deadline = Date.now() + 60_000;
  await show({ retryPolicy: { ...policy, deadline: new Date(deadline).toISOString() } });
  await review();
  vi.setSystemTime(deadline);
  await click("确认返工");
  expect(writes).toEqual([]);
});

it("reuses the exact request on an explicit retry, then refreshes on a server refusal", async () => {
  reply = () => refusal("SERVICE_UNAVAILABLE", 503);
  await show();
  await review();
  await click("确认返工");
  expect(document.body.textContent).not.toContain("internal-error");
  expect(writes).toHaveLength(1);
  reply = () => refusal("COORDINATION_REWORK_BLOCKED", 409);
  await click("确认返工");
  expect(writes).toEqual([writes[0], writes[0]]);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.textContent).not.toContain("internal-error");
});
