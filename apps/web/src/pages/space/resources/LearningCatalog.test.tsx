// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { RpcOutput } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningCatalog } from "./LearningCatalog";

type Page = RpcOutput<"assets/catalog">;
function entry(title: string): Page["items"][number] {
  return {
    publicationId: "internal-publication",
    editionId: "internal-edition",
    revisionId: "internal-revision",
    version: 3,
    kind: "knowledge",
    audience: "organization",
    status: "published",
    decision: "approve",
    publishedAt: "2025-01-01T00:00:00Z",
    withdrawnAt: null,
    validFrom: null,
    validUntil: null,
    contentDigest: "f".repeat(64),
    redactedEdition: JSON.stringify({
      kind: "knowledge",
      title,
      scope: "备货审核",
      body: { rule: "扣除冻结量", exceptions: [], sourceId: "internal-source" },
      exclusions: [],
      counterexamples: [],
    }),
  };
}
const calls: { space: string | null; input: unknown }[] = [];
let reply: Page | Response | Promise<Page>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }),
  );
  calls.length = 0;
  reply = { items: [entry("库存规则")], nextCursor: "next" };
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    if (new URL(request.url).pathname !== "/rpc/assets/catalog") throw new Error("Unexpected RPC");
    calls.push({
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: JSON.parse(await request.text()).json,
    });
    const data = await reply;
    return data instanceof Response ? data : Response.json({ json: data });
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}
async function show(space: string | null = "a", user = "reader") {
  await act(async () =>
    root.render(
      <QueryUserProvider value={user}>
        <SpaceRpcProvider spaceId={space}>
          <LearningCatalog />
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();
}
function button(label: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent === label);
}
async function click(element: HTMLElement | undefined | null) {
  expect(element).toBeTruthy();
  await act(async () => element!.click());
  await settle();
}

it("uses only the bound catalog and discloses the shared redacted edition on demand", async () => {
  await show(null);
  expect(calls).toEqual([]);
  await show();
  expect(calls).toEqual([{ space: "a", input: { limit: 12 } }]);
  expect(host.textContent).toContain("库存规则");
  expect(host.textContent).toContain("第 3 版");
  expect(host.textContent).toContain("当前组织");
  expect(host.textContent).toContain("长期有效");
  expect(host.textContent).not.toContain("扣除冻结量");
  await click(button("预览"));
  expect(host.textContent).toContain("扣除冻结量");
  expect(host.textContent).toContain("备货审核");
  expect(button("引用")).toBeTruthy();
  expect(button("订阅")).toBeTruthy();
  expect(host.textContent).not.toMatch(/internal-|安装|contentDigest/);
  await click(button("收起"));
  expect(host.textContent).not.toContain("扣除冻结量");
});

it("pages with server cursors, returns to the first page and resets the cursor on type changes", async () => {
  await show();
  reply = {
    items: [{ ...entry("第二页"), audience: "space", validUntil: "2099-12-15T15:00:00Z" }],
    nextCursor: null,
  };
  await click(button("下一页"));
  expect(calls.at(-1)?.input).toEqual({ limit: 12, cursor: "next" });
  expect(host.textContent).toContain("当前空间");
  expect(host.textContent).toContain("2099");
  expect(button("下一页")?.disabled).toBe(true);
  reply = { items: [entry("首页")], nextCursor: "next" };
  await click(button("上一页"));
  expect(calls.at(-1)?.input).toEqual({ limit: 12 });
  await click(button("下一页"));
  await click(button("预览"));
  await click(host.querySelector('[role="combobox"]'));
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual([
    "全部类型",
    "技能",
    "Agent",
    "MCP",
    "知识",
    "经验",
    "记忆",
  ]);
  reply = { items: [], nextCursor: null };
  await click(options.find((option) => option.textContent === "技能"));
  expect(calls.at(-1)?.input).toEqual({ kind: "skill", limit: 12 });
  expect(host.textContent).toContain("暂无可查看");
  expect(host.textContent).not.toContain("扣除冻结量");
  expect(button("上一页")).toBeUndefined();
});

it("removes the old page and preview during revalidation, after revocation and on retry", async () => {
  await show();
  await click(button("预览"));
  reply = Response.json(
    { json: { defined: false, code: "FORBIDDEN", status: 403, message: "internal-error" } },
    { status: 403 },
  );
  await click(button("刷新目录"));
  expect(host.textContent).toContain("访问权限");
  expect(host.textContent).not.toMatch(/库存规则|扣除冻结量|internal/);
  expect(JSON.stringify(root.queryClient.getQueriesData({}))).not.toContain("库存规则");
  reply = { items: [entry("重新授权")], nextCursor: null };
  await click(button("重试"));
  expect(host.textContent).toContain("重新授权");
  expect(host.textContent).not.toContain("扣除冻结量");
  await click(button("预览"));
  const late = deferred<Page>();
  reply = late.promise;
  await click(button("刷新目录"));
  expect(host.textContent).not.toMatch(/重新授权|扣除冻结量/);
  late.resolve({ items: [], nextCursor: null });
  await settle();
  expect(host.textContent).toContain("暂无可查看");
});

it("discards late responses and selected content across spaces and readers", async () => {
  const late = deferred<Page>();
  reply = late.promise;
  await show();
  reply = { items: [entry("新空间")], nextCursor: null };
  await show("b");
  late.resolve({ items: [entry("旧空间")], nextCursor: null });
  await settle();
  expect(calls.map((call) => call.space)).toEqual(["a", "b"]);
  expect(host.textContent).not.toContain("旧空间");
  await click(button("预览"));
  reply = { items: [], nextCursor: null };
  await show("b", "other");
  expect(host.textContent).not.toMatch(/新空间|扣除冻结量/);
});

it("hides unapproved, withdrawn and expired results and never interprets a mismatched edition", async () => {
  reply = {
    items: [
      { ...entry("已过期"), validUntil: "2025-01-02T00:00:00Z" },
      { ...entry("未生效"), validFrom: "2099-01-01T00:00:00Z" },
      { ...entry("错配"), kind: "agent" },
    ],
    nextCursor: null,
  };
  // Exercise stale or malformed responses outside the current output contract.
  reply.items.push(
    Object.assign(entry("未审核"), { decision: "reject" }),
    Object.assign(entry("已撤回"), { withdrawnAt: "2025-02-01T00:00:00Z" }),
  );
  await show();
  expect(host.textContent).not.toMatch(/已过期|未生效|错配|未审核|已撤回/);
  expect(button("内容不可用")?.disabled).toBe(true);
});

it("closes an open edition at expiry without a polling request", async () => {
  const deadline = Date.now() + 60_000;
  reply = {
    items: [{ ...entry("即将到期"), validUntil: new Date(deadline).toISOString() }],
    nextCursor: null,
  };
  await show();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(deadline - 500);
  await act(async () => button("预览")!.click());
  expect(host.textContent).toContain("扣除冻结量");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(host.textContent).not.toMatch(/即将到期|扣除冻结量/);
  expect(calls).toHaveLength(1);
});

it.each(["agent", "skill", "mcp"] as const)(
  "does not offer a reference or simulated install for %s",
  async (kind) => {
    reply = {
      items: [{ ...entry("执行资源"), kind, redactedEdition: "公开模板" }],
      nextCursor: null,
    };
    await show();
    await click(button("预览"));
    expect(host.textContent).toContain("公开模板");
    expect(host.textContent).not.toMatch(/引用|订阅|安装/);
  },
);

it("clears the catalog and the action if reference preview loses access", async () => {
  await show();
  await click(button("预览"));
  vi.stubGlobal("fetch", async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/rpc/bots/list") return Response.json({ json: [] });
    if (path === "/rpc/assets/previewReference")
      return Response.json(
        { json: { defined: false, code: "FORBIDDEN", status: 403, message: "internal-error" } },
        { status: 403 },
      );
    return Response.json({ json: { items: [], nextCursor: null } });
  });
  await click(button("引用"));
  await click(button("预览引用"));
  expect(host.textContent).toContain("访问权限");
  expect(host.textContent).not.toMatch(/库存规则|扣除冻结量|internal|确认引用/);
  await click(button("重试"));
  expect(host.textContent).toContain("暂无可查看");
});
