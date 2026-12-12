// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { RpcClient } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { AgentManagementPage } from "./AgentManagementPage";
import { LearningReferences } from "./LearningReferences";

type Page = Awaited<ReturnType<RpcClient["assets"]["references"]>>;
type Receipt = Page["items"][number];
const space = { id: "a", name: "采购空间" };
const agent = {
  id: "agent-a",
  ownerId: "reader",
  spaceId: space.id,
  name: "采购助手",
  status: "idle",
  conversationMode: "shared",
  archivedAt: null,
  maxTaskConcurrency: 2,
  maxRunMinutes: 10,
};
const second = { ...agent, id: "agent-b", name: "仓库助手" };
function row(botId: string | null, title: string, kind: Receipt["kind"] = "knowledge"): Receipt {
  return {
    bindingId: title,
    pin: {
      publicationId: "internal-publication",
      revisionId: "internal-revision",
      editionId: "internal-edition",
      contentDigest: "a".repeat(64),
      version: 5,
    },
    mode: kind === "memory" ? "subscribe" : "reference",
    botId,
    kind,
    title,
    createdAt: "2026-01-02T03:04:05Z",
  };
}
const first: Page = {
  items: [
    row(agent.id, "到货标准"),
    row(agent.id, "供应商复核", "experience"),
    row(agent.id, "优先收货", "memory"),
    row(null, "私人收藏"),
    row(second.id, "其他助手的资料"),
  ],
  nextCursor: "cursor-1",
};
const calls: { path: string; space: string | null; input: unknown }[] = [];
let page: Page | Promise<Page>;
let ownerId: string;
let root: ReturnType<typeof createQueryRoot>;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  root = createQueryRoot(
    document.body.appendChild(document.createElement("div")),
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;
  page = first;
  ownerId = agent.ownerId;
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    if (path === "notifications/subscribe")
      return new Response(null, { headers: { "content-type": "text/event-stream" } });
    const body = await request.text();
    calls.push({
      path,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: body ? JSON.parse(body).json : undefined,
    });
    const replies: Record<string, unknown> = {
      "spaces/list": { current: space, spaces: [space] },
      "bots/list": [{ ...agent, ownerId }, second],
      "bots/listArchived": [],
      "spaces/members/list": { members: [] },
      me: { spaceId: space.id },
      "spacePolicy/get": { canEdit: true, membersCreateBots: true },
      "models/list": [],
      "assets/references": page,
    };
    if (!Object.hasOwn(replies, path)) throw new Error(path);
    return Response.json({ json: await replies[path] });
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  expect(calls.some((item) => item.path === "assets/unbind")).toBe(false);
});
async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}
async function show(
  view:
    | "profile"
    | "market"
    | { id: string; ownerId?: string; spaceId: string; archivedAt: string | null },
  bound = "a",
  user: string | null = "reader",
) {
  await act(async () =>
    root.render(
      <QueryUserProvider value={user}>
        <SpaceRpcProvider spaceId={bound}>
          <MemoryRouter>
            {view === "profile" ? (
              <AgentManagementPage />
            ) : view === "market" ? (
              <LearningReferences />
            ) : (
              <LearningReferences bot={view} />
            )}
          </MemoryRouter>
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();
  if (view === "profile") await click("Profile of 采购助手");
}
function reads() {
  return calls.filter((call) => call.path === "assets/references");
}
async function click(text: string) {
  const button = [...document.querySelectorAll("button")].find(
    (node) => node.textContent === text || node.getAttribute("aria-label") === text,
  );
  expect(button).toBeTruthy();
  await act(async () => button!.click());
  await settle();
}

it("mounts the read-only knowledge, experience and memory list in the owned Agent settings tab", async () => {
  await show("profile");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).toBeTruthy();
  for (const text of ["绑定的知识、经验与记忆", "到货标准", "供应商复核", "优先收货", "第 5 版"])
    expect(dialog?.textContent).toContain(text);
  expect(dialog?.textContent).not.toMatch(/私人收藏|其他助手的资料|取消订阅|解除引用|internal-/);
  expect(reads()).toEqual([
    { path: "assets/references", space: "a", input: { botId: agent.id, limit: 12 } },
  ]);
  expect(calls.filter((call) => call.path === "bots/list")).toHaveLength(1);
});
it("does not read references for someone else's editable shared Agent", async () => {
  ownerId = "other";
  await show("profile");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Edit settings");
  expect(dialog?.textContent).not.toContain("绑定的知识");
  expect(reads()).toEqual([]);
});
it("requires matching space, active ownership and an identified user", async () => {
  await show(agent, "b");
  await show(agent, "a", null);
  await show({ ...agent, ownerId: undefined });
  await show({ ...agent, archivedAt: "2025-01-01T00:00:00Z" });
  expect(calls).toEqual([]);
  expect(document.body.textContent).toBe("");
});
it("scopes every cursor to a single Agent and ignores late pages after switching Agent", async () => {
  await show(agent);
  const late = deferred<Page>();
  page = late.promise;
  await click("下一页");
  expect(reads().at(-1)?.input).toEqual({ limit: 12, botId: agent.id, cursor: "cursor-1" });
  page = { items: [row(second.id, "仓库盘点")], nextCursor: null };
  await show(second);
  expect(reads().at(-1)?.input).toEqual({ limit: 12, botId: second.id });
  late.resolve({ items: [row(agent.id, "过期回复")], nextCursor: null });
  await settle();
  expect(document.body.textContent).toContain("仓库盘点");
  expect(document.body.textContent).not.toMatch(/过期回复|到货标准|解除引用/);
  expect(calls.every((call) => call.path === "assets/references")).toBe(true);
  await show({ ...second, ownerId: "other" });
  expect(document.body.textContent).not.toContain("仓库盘点");
});
it("keeps market pagination and unbind controls separate from the read-only profile", async () => {
  await show("market");
  expect(reads()[0]?.input).toEqual({ limit: 12 });
  expect(document.body.textContent).toContain("仅个人收藏");
  expect(document.body.textContent).toContain("取消订阅");
  await click("解除引用");
  expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
  await show(agent);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/私人收藏|解除引用|取消订阅/);
  await show("market");
  expect(reads().at(-1)?.input).toEqual({ limit: 12 });
  expect(document.body.textContent).toContain("解除引用");
});
