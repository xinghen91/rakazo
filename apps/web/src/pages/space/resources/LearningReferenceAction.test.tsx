// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider, spaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningReferenceAction } from "./LearningReferenceAction";

type Item = RpcOutput<"assets/catalog">["items"][number];
type Target = RpcInput<"assets/previewReference">;
const pin = {
  publicationId: "internal-publication",
  revisionId: "internal-revision",
  editionId: "internal-edition",
  version: 4,
  contentDigest: "a".repeat(64),
};
const publishedAt = "2025-01-01T00:00:00Z";
const item: Item = {
  ...pin,
  kind: "knowledge",
  audience: "organization",
  publishedAt,
  withdrawnAt: null,
  status: "published",
  decision: "approve",
  validFrom: null,
  validUntil: null,
  redactedEdition: "库存核对",
};
const personal: Target = { pin, mode: "reference", botId: null };
const calls: { path: string; space: string | null; input: unknown }[] = [];
const unavailable = vi.fn();
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;
let preview: unknown;
let write: unknown;
function replies(target: Target = personal, kind: Item["kind"] = "knowledge") {
  const details = { ...target, kind, title: "库存核对" };
  preview = {
    ...details,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    previewKey: "internal-key",
    dependencyCount: 2,
  };
  write = { ...details, bindingId: "internal-binding", createdAt: publishedAt };
}
function failure(code: string, status: number) {
  return Response.json(
    { json: { code, status, defined: false, message: "internal-error" } },
    { status },
  );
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
  unavailable.mockClear();
  replies();
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    calls.push({ space, path, input: body ? JSON.parse(body).json : undefined });
    if (path === "bots/list")
      return Response.json({
        json: [
          { id: "A", spaceId: space, name: "计划员", archivedAt: null, ownerId: "reader" },
          { id: "B", spaceId: "foreign", name: "其他空间" },
          { id: "C", spaceId: space, name: "已归档", archivedAt: publishedAt },
          { id: "D", spaceId: space, name: "他人", ownerId: "another" },
        ],
      });
    if (path === "assets/references")
      return Response.json({ json: { items: [], nextCursor: null } });
    if (path !== "assets/previewReference" && path !== "assets/reference") throw new Error(path);
    const data = await (path === "assets/previewReference" ? preview : write);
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
const inputs = (method: string) =>
  calls.filter((call) => call.path === `assets/${method}`).map((call) => call.input);
async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}
async function show(space = "a", entry = item, user = "reader") {
  await act(async () =>
    root.render(
      <QueryUserProvider value={user}>
        <SpaceRpcProvider spaceId={space}>
          <LearningReferenceAction item={entry} onUnavailable={unavailable} />
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();
}
function button(label: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent === label);
}
async function click(label: string) {
  const node = button(label);
  expect(node, label).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}
async function selectAgent() {
  await act(async () => host.querySelector<HTMLElement>('[role="combobox"]')!.click());
  await settle();
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual(["仅个人收藏", "计划员"]);
  await act(async () => options[1]!.click());
  await settle();
}

it.each(["knowledge", "experience", "memory"] as const)(
  "confirms an exact personal %s pin and refreshes only this tenant's active references",
  async (kind) => {
    replies(personal, kind);
    const observe = (space: string) =>
      new QueryObserver(
        root.queryClient,
        spaceQueries("reader", space).assets.references.queryOptions({ input: { limit: 12 } }),
      ).subscribe(() => {});
    const stop = [observe("a"), observe("b")];
    try {
      await show("a", { ...item, kind });
      await click("引用");
      expect(host.textContent).toContain("不分配给任何 Agent");
      expect(inputs("previewReference")).toHaveLength(0);
      await click("预览引用");
      expect(inputs("previewReference")).toEqual([personal]);
      expect(inputs("reference")).toHaveLength(0);
      expect(host.textContent).toContain("库存核对，第 4 版，仅个人收藏，依赖 2 项");
      expect(host.textContent).not.toContain("internal-");
      const confirm = button("确认引用")!;
      await act(async () => {
        confirm.click();
        confirm.click();
      });
      await settle();
      expect(inputs("reference")).toEqual([
        { ...personal, previewKey: "internal-key", confirmed: true, requestId: expect.any(String) },
      ]);
      expect(host.textContent).toContain("已引用第 4 版");
      expect(
        calls.filter((call) => call.path === "assets/references").map((call) => call.space),
      ).toEqual(["a", "b", "a"]);
    } finally {
      for (const unsubscribe of stop) unsubscribe();
    }
  },
);

it("requires a new subscription preview for the selected active agent", async () => {
  await show();
  await click("订阅");
  expect(host.textContent).toContain("不会自动更新");
  const target: Target = { pin, mode: "subscribe", botId: null };
  replies(target);
  await click("预览订阅");
  expect(button("确认订阅")).toBeTruthy();
  await selectAgent();
  expect(button("确认订阅")).toBeUndefined();
  const agent = { ...target, botId: "A" };
  replies(agent);
  await click("预览订阅");
  expect(inputs("previewReference")).toEqual([target, agent]);
  expect(host.textContent).toContain("计划员，依赖 2 项");
  await click("确认订阅");
  expect(inputs("reference")).toEqual([
    { ...agent, confirmed: true, previewKey: "internal-key", requestId: expect.any(String) },
  ]);
  expect(host.textContent).toContain("已订阅第 4 版");
});

it("rejects expired previews at click time even before the timer fires", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await show();
  await click("引用");
  await click("预览引用");
  vi.setSystemTime(Date.now() + 120_000);
  await click("确认引用");
  expect(inputs("reference")).toEqual([]);
  expect(host.textContent).toContain("已过期");
  expect(button("预览引用")).toBeTruthy();
});

it("discards late previews on space switch and confirmations on pin or reader changes", async () => {
  const late = deferred<unknown>();
  const original = preview;
  preview = late.promise;
  await show();
  await click("引用");
  await click("预览引用");
  await show("b");
  late.resolve(original);
  await settle();
  expect(button("确认引用")).toBeUndefined();
  replies();
  await click("引用");
  await click("预览引用");
  expect(
    calls.filter((call) => call.path === "assets/previewReference").map((call) => call.space),
  ).toEqual(["a", "b"]);
  await show("b", { ...item, contentDigest: "b".repeat(64) });
  expect(button("确认引用")).toBeUndefined();
  await show("b");
  await click("引用");
  await click("预览引用");
  await show("b", item, "another");
  expect(button("确认引用")).toBeUndefined();
  expect(inputs("reference")).toEqual([]);
});

it("reuses the request id for transient retries, then rejects a stale confirmation", async () => {
  await show();
  await click("引用");
  await click("预览引用");
  write = failure("SERVICE_UNAVAILABLE", 503);
  await click("确认引用");
  expect(host.textContent).toContain("请重试");
  write = failure("CONFLICT", 409);
  await click("确认引用");
  expect(inputs("reference")).toHaveLength(2);
  expect(inputs("reference")[1]).toEqual(inputs("reference")[0]);
  expect(button("确认引用")).toBeUndefined();
  expect(host.textContent).toContain("重新预览");
  replies();
  await click("预览引用");
  await click("确认引用");
  expect(inputs("reference")[2]).not.toEqual(inputs("reference")[0]);
  expect(host.textContent).toContain("已引用");
});

it("never accepts a preview from a different target or a mismatched receipt", async () => {
  await show();
  await click("引用");
  replies({ ...personal, botId: "A" });
  await click("预览引用");
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(button("确认引用")).toBeUndefined();
  replies();
  await click("预览引用");
  replies({ ...personal, pin: { ...pin, version: 5 } });
  await click("确认引用");
  expect(unavailable).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("已引用");
});

it("automatically clears an open confirmation at the preview deadline", async () => {
  await show();
  await click("引用");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  replies();
  await act(async () => {
    button("预览引用")!.click();
  });
  expect(button("确认引用")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(button("确认引用")).toBeUndefined();
  expect(host.textContent).toContain("已过期");
  expect(inputs("reference")).toEqual([]);
});

it("blocks the catalog instead of reporting success when a grant is revoked at confirmation", async () => {
  await show();
  await click("引用");
  await click("预览引用");
  write = failure("FORBIDDEN", 403);
  await click("确认引用");
  expect(unavailable).toHaveBeenCalledOnce();
  expect(host.textContent).not.toMatch(/internal-|已引用第/);
});
