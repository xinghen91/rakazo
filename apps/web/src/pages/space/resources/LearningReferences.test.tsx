// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider, spaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { RpcClient } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningReferences } from "./LearningReferences";

type Page = Awaited<ReturnType<RpcClient["assets"]["references"]>>;
type Receipt = Page["items"][number];
const bookmark: Receipt = {
  bindingId: "internal-binding",
  pin: {
    publicationId: "internal-publication",
    revisionId: "internal-revision",
    editionId: "internal-edition",
    contentDigest: "f".repeat(64),
    version: 4,
  },
  kind: "knowledge",
  mode: "reference",
  title: "发货前的库存核对",
  botId: null,
  createdAt: "2026-01-02T03:04:05Z",
};
const subscription: Receipt = {
  ...bookmark,
  bindingId: "internal-second",
  kind: "experience",
  mode: "subscribe",
  botId: "internal-bot",
  title: "采购复核流程",
};
const first: Page = { items: [bookmark], nextCursor: "internal-cursor" };
const empty: Page = { items: [], nextCursor: null };
const calls: { path: string; space: string | null; input: unknown }[] = [];
let page: Page | Response | Promise<Page>;
let write: Response | Promise<Response>;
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
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;
  page = first;
  write = Response.json({ json: { removed: true } });
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const body = await request.text();
    calls.push({
      path,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: body ? JSON.parse(body).json : undefined,
    });
    if (path === "assets/unbind") return write;
    if (path === "bots/list")
      return Response.json({
        json: [
          { id: "internal-bot", spaceId: "b", name: "外部 Agent" },
          { id: "internal-bot", spaceId: "a", name: "采购助手" },
          { id: "missing", spaceId: "a", name: "归档助手", archivedAt: bookmark.createdAt },
        ],
      });
    if (path !== "assets/references") throw new Error("Unexpected procedure");
    const data = await page;
    return data instanceof Response ? data : Response.json({ json: data });
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  document.body.replaceChildren();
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
          <LearningReferences />
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();
}
function button(text: string) {
  const element = [...document.querySelectorAll("button")].find((el) => el.textContent === text);
  if (!element) throw new Error(`Missing ${text} in ${document.body.textContent}`);
  return element;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await settle();
}
function writes() {
  return calls.filter((call) => call.path === "assets/unbind");
}
function failure(code: string, status: number) {
  return Response.json(
    { json: { defined: false, code, status, message: "internal-error" } },
    { status },
  );
}

it("lists only the bound space and treats a null target as personal without reading agents", async () => {
  await show(null);
  expect(calls).toEqual([]);
  await show();
  expect(calls).toEqual([{ path: "assets/references", space: "a", input: { limit: 12 } }]);
  for (const text of [
    bookmark.title,
    "知识",
    "第 4 版",
    "已锁版",
    "仅个人收藏，不供 Agent 使用",
    "2026",
    "订阅不会自动升级",
  ])
    expect(host.textContent).toContain(text);
  expect(host.textContent).not.toMatch(/internal-|安装|fffffff/);
  await click("解除引用");
  await click("Cancel");
  expect(writes()).toEqual([]);
});
it("uses opaque cursors and current agent names, and stops repeated pagination", async () => {
  await show();
  page = {
    items: [
      subscription,
      {
        ...subscription,
        bindingId: "internal-third",
        kind: "memory",
        title: "盘点约定",
        botId: "missing",
      },
    ],
    nextCursor: first.nextCursor,
  };
  await click("下一页");
  expect(calls[1]).toEqual({
    path: "assets/references",
    space: "a",
    input: { limit: 12, cursor: first.nextCursor },
  });
  expect(button("下一页").disabled).toBe(true);
  for (const text of ["经验", "记忆", "采购助手", "无法核实指定的 Agent"])
    expect(host.textContent).toContain(text);
  expect(host.textContent).not.toMatch(/internal-|外部 Agent|归档助手/);
  page = first;
  await click("上一页");
  expect(calls.at(-1)?.input).toEqual({ limit: 12 });
  expect(host.textContent).not.toContain(subscription.title);
});
it("confirms a fixed subscription and sends only the binding ID before returning to page one", async () => {
  await show();
  page = { items: [subscription], nextCursor: null };
  await click("下一页");
  await click("取消订阅");
  const dialog = document.querySelector('[role="alertdialog"]');
  for (const text of [
    subscription.title,
    "第 4 版",
    "采购助手",
    "仅解除当前引用或订阅，不影响原始公共资产",
    "不会删除",
  ])
    expect(dialog?.textContent).toContain(text);
  expect(dialog?.textContent).not.toContain("internal-");
  expect(writes()).toEqual([]);
  page = empty;
  const confirm = button("确认解绑");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  await settle();
  expect(writes()).toEqual([
    {
      path: "assets/unbind",
      space: "a",
      input: { bindingId: subscription.bindingId, confirmed: true },
    },
  ]);
  expect(calls.at(-1)?.input).toEqual({ limit: 12 });
  expect(host.textContent).toContain("已处理解绑请求，仅解除当前引用或订阅，不影响原始公共资产。");
  expect(host.textContent).toContain("暂无可见的引用或订阅");
  expect(host.textContent).not.toContain(subscription.title);
});
it("hides cached records and closes confirmation while revalidating, including on access loss", async () => {
  await show();
  await click("解除引用");
  const pending = deferred<Page>();
  page = pending.promise;
  const reload = root.queryClient.invalidateQueries({
    queryKey: spaceQueries("reader", "a").assets.references.key(),
  });
  await settle();
  expect(document.body.textContent).not.toContain(bookmark.title);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  pending.resolve(empty);
  await act(async () => reload);
  await settle();
  expect(host.textContent).not.toContain(bookmark.title);
  page = first;
  await click("刷新引用");
  page = failure("FORBIDDEN", 403);
  await click("刷新引用");
  expect(host.textContent).toContain("访问权限");
  expect(host.textContent).not.toMatch(/发货前|internal-/);
  expect(writes()).toEqual([]);
});
it("handles an expired cursor and a failed unbind without asserting removal", async () => {
  await show();
  page = failure("BAD_REQUEST", 400);
  await click("下一页");
  expect(host.textContent).not.toContain(bookmark.title);
  page = first;
  await click("重新读取");
  expect(calls.at(-1)?.input).toEqual({ limit: 12 });
  write = failure("INTERNAL_SERVER_ERROR", 500);
  await click("解除引用");
  await click("确认解绑");
  expect(host.textContent).toContain("未能确认解绑结果");
  expect(host.textContent).not.toMatch(/internal-|已处理解绑/);
  expect(host.textContent).toContain(bookmark.title);
});
it("resets pagination and confirmation and ignores late reads after space and account switches", async () => {
  await show();
  const late = deferred<Page>();
  page = late.promise;
  await click("下一页");
  page = first;
  await show("b");
  expect(calls.at(-1)).toEqual({ path: "assets/references", space: "b", input: { limit: 12 } });
  late.resolve({ items: [subscription], nextCursor: null });
  await settle();
  expect(host.textContent).not.toContain(subscription.title);
  await click("解除引用");
  page = empty;
  await show("b", "other");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.body.textContent).not.toContain(bookmark.title);
  expect(writes()).toEqual([]);
});
it("does not refresh or signal success in another space after a delayed unbind", async () => {
  const late = deferred<Response>();
  write = late.promise;
  await show();
  await click("解除引用");
  await click("确认解绑");
  page = empty;
  await show("b");
  late.resolve(Response.json({ json: { removed: true } }));
  await settle();
  expect(calls.map((item) => item.space)).toEqual(["a", "a", "b"]);
  expect(host.textContent).not.toContain("已处理解绑");
});
it("disables controls while an unbind is in flight to block repeated clicks", async () => {
  const pending = deferred<Response>();
  write = pending.promise;
  await show();
  await click("解除引用");
  await click("确认解绑");
  expect(host.textContent).toContain("正在解除当前引用或订阅");
  expect(button("解除引用").disabled).toBe(true);
  expect(button("刷新引用").disabled).toBe(true);
  expect(button("下一页").disabled).toBe(true);
  await act(async () => {
    button("解除引用").click();
    button("刷新引用").click();
  });
  await settle();
  expect(writes()).toHaveLength(1);
  page = empty;
  pending.resolve(Response.json({ json: { removed: true } }));
  await settle();
  expect(host.textContent).toContain("已处理解绑请求，仅解除当前引用或订阅，不影响原始公共资产。");
});
it("recovers from a failed unbind via inline retry and recheck actions", async () => {
  write = failure("INTERNAL_SERVER_ERROR", 500);
  await show();
  await click("解除引用");
  await click("确认解绑");
  expect(host.textContent).toContain("未能确认解绑结果，原始公共资产未受影响");
  expect(button("重新核对").disabled).toBe(false);
  expect(button("重试解绑").disabled).toBe(false);

  write = Response.json({ json: { removed: true } });
  page = empty;
  const retry = button("重试解绑");
  await act(async () => {
    retry.click();
    retry.click();
  });
  await settle();
  expect(writes()).toHaveLength(2);
  expect(host.textContent).not.toContain("未能确认解绑结果");
  expect(host.textContent).toContain("已处理解绑请求，仅解除当前引用或订阅，不影响原始公共资产。");

  page = first;
  await click("刷新引用");
  write = failure("INTERNAL_SERVER_ERROR", 500);
  await click("解除引用");
  await click("确认解绑");
  expect(host.textContent).toContain("未能确认解绑结果");
  const countBeforeRecheck = writes().length;
  await click("重新核对");
  expect(writes()).toHaveLength(countBeforeRecheck);
  expect(host.textContent).not.toContain("未能确认解绑结果");
  expect(host.textContent).toContain(bookmark.title);
});
