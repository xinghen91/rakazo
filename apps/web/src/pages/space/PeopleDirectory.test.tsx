// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Group } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { selectSpace } from "../../lib/query/rpc";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { PeopleDirectory } from "./PeopleDirectory";

const members = [
  { botId: "first", name: "小林", color: "blue" },
  { botId: "second", name: "小张", color: "green" },
];
const crew: Group = {
  id: "team",
  name: "质检组",
  spaceId: "home",
  members,
  description: "",
  instructions: "",
  sharedTaskDirectory: true,
  pinned: false,
  sectionId: null,
  archivedAt: null,
  threadId: "thread",
  preview: "",
  unread: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const home = {
  id: "home",
  name: "工厂",
  bots: [],
  groups: [{ ...crew, leaderBotId: "first", leaderConfirmed: true }],
};
const other = {
  id: "other",
  name: "仓库",
  bots: [],
  groups: [
    {
      ...crew,
      id: "remote",
      spaceId: "other",
      name: "收货组",
      leaderBotId: "second",
      leaderConfirmed: false,
    },
  ],
};
const queries = spaceQueries(null, home.id);
let replies: Record<string, unknown>;
let calls: { path: string; space: string | null; input: unknown }[];
let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  i18n.load("zh-CN", {});
  i18n.activate("zh-CN");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }),
  );
  calls = [];
  replies = {
    "spaces/list": { current: home, spaces: [home, other] },
    "groups/list": [{ ...crew, leaderBotId: "second", leaderConfirmed: true }],
    "bots/list": [
      ...members.map(({ botId, name, color }) => ({
        id: botId,
        name,
        color,
        spaceId: home.id,
        archivedAt: null,
      })),
      { id: "foreign", name: "外部成员", spaceId: other.id, color: "green", archivedAt: null },
      { id: "past", name: "归档成员", spaceId: home.id, archivedAt: crew.createdAt },
    ],
    "agentSkills/list": [],
    "mcp/servers/list": [],
    "organizations/list": { organizations: [] },
    "spaces/members/list": { members: [] },
    me: { userId: "owner" },
  };
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const body = await request.text();
    calls.push({
      path,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: body ? JSON.parse(body).json : undefined,
    });
    if (!Object.hasOwn(replies, path)) throw new Error(path);
    const reply = await replies[path];
    return reply instanceof Response ? reply : Response.json({ json: reply });
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function render(
  initialCategory: "crews" | "agents" = "crews",
  spaceId: string | null = home.id,
) {
  await act(async () =>
    root.render(
      <SpaceRpcProvider spaceId={spaceId ?? undefined}>
        <MemoryRouter>
          <PeopleDirectory embedded initialCategory={initialCategory} />
        </MemoryRouter>
      </SpaceRpcProvider>,
    ),
  );
  await act(flush);
  await act(flush);
}

function row(name: string) {
  const item = [...host.querySelectorAll("li")].find((li) => li.textContent?.includes(name));
  if (!item) throw new Error(`找不到小队 ${name}`);
  return item;
}

it("按服务端指定的成员标出队长，其他空间的兼容队长待确认且不能跨空间设置", async () => {
  await render();
  expect(row("质检组").textContent).toContain("小张（队长）");
  expect(row("质检组").querySelector("button")).not.toBeNull();
  expect(row("收货组").textContent).toContain("小张（队长待确认）");
  expect(row("收货组").querySelector("button")).toBeNull();
});

it.each([null, "departed"])("队长失效时不沿用摘要或首位成员（%s）", async (leaderBotId) => {
  await render();
  expect(row("质检组").textContent).toContain("小张（队长）");
  await act(async () => {
    root.queryClient.setQueryData(queries.groups.list.queryKey(), [
      { ...crew, leaderBotId, leaderConfirmed: true, members: members.slice(0, 1) },
    ]);
    await flush();
  });
  const text = row("质检组").textContent;
  expect(text).toContain("队长已失效，请重新指定");
  expect(text).not.toMatch(/小张|（队长|departed/);
});

it("旧接口没有队长字段时只说明信息缺失，不影响 Agent 目录", async () => {
  await render("agents");
  expect(host.textContent).not.toContain("队长");
  root.queryClient.setQueryData(queries.groups.list.queryKey(), [crew]);
  const crews = [...host.querySelectorAll<HTMLButtonElement>("aside button")].find((button) =>
    button.textContent?.includes("Crews"),
  );
  await act(async () => crews!.click());
  expect(row("质检组").textContent).toContain("暂无队长信息");
  expect(row("质检组").textContent).not.toMatch(/失效|（队长/);
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const created = {
  ...crew,
  name: "包装组",
  id: "new",
  leaderBotId: "second",
  leaderConfirmed: true,
};

function button(text: string) {
  return [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  )!;
}

async function draftCrew() {
  await act(async () => button("新建小队").click());
  const form = dialog()!;
  expect(form.textContent).toContain(home.name);
  expect(form.textContent).not.toMatch(/外部成员|归档成员/);
  const name = form.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      name,
      created.name,
    );
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const boxes = form.querySelectorAll<HTMLElement>('[role="checkbox"]');
  expect(boxes).toHaveLength(2);
  for (const box of boxes) await act(async () => box.click());
  expect(button("Create group").disabled).toBe(true);
  await act(async () => form.querySelector<HTMLElement>('[role="combobox"]')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (el) => el.textContent === "小张",
  );
  await act(async () => option!.click());
  expect(button("Create group").disabled).toBe(false);
}

it("在当前空间选择成员和队长，创建成功后刷新列表", async () => {
  await render();
  await draftCrew();
  replies["groups/create"] = created;
  replies["groups/list"] = [crew, created];
  calls = [];
  await act(async () => button("Create group").click());
  await act(flush);
  expect(calls.filter(({ path }) => path === "groups/create")).toEqual([
    {
      path: "groups/create",
      space: home.id,
      input: { name: created.name, botIds: ["first", "second"], leaderBotId: "second" },
    },
  ]);
  expect(calls.map(({ path }) => path)).toEqual(
    expect.arrayContaining(["groups/list", "spaces/list"]),
  );
  expect(dialog()).toBeNull();
  expect(row(created.name).textContent).toContain("小张（队长）");
});

it("创建失败保留表单，切换到其他空间时清除选择", async () => {
  await render();
  await draftCrew();
  replies["groups/create"] = new Response(null, { status: 409 });
  await act(async () => button("Create group").click());
  await act(flush);
  expect(dialog()?.querySelector('[role="alert"]')).toBeTruthy();
  expect(dialog()?.querySelector("input")?.value).toBe(created.name);
  expect(dialog()?.querySelector('[role="combobox"]')?.textContent).toContain("小张");
  replies["spaces/list"] = { current: other, spaces: [home, other] };
  await render("crews", other.id);
  expect(dialog()).toBeNull();
  await act(async () => button("新建小队").click());
  expect(dialog()?.textContent).toContain(other.name);
  expect(dialog()?.querySelector("input")?.value).toBe("");
  expect(dialog()?.textContent).not.toContain("小张");
  expect(calls.filter(({ path }) => path === "groups/create")).toHaveLength(1);
});

it("原空间的延迟成功不会关闭新空间的表单", async () => {
  await render();
  await draftCrew();
  const pending = deferred<Group>();
  replies["groups/create"] = pending.promise;
  await act(async () => button("Create group").click());
  replies["spaces/list"] = { current: other, spaces: [home, other] };
  await render("crews", other.id);
  expect(dialog()).toBeNull();
  await act(async () => button("新建小队").click());
  const search = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      other.name,
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => pending.resolve(created));
  await act(flush);
  expect(dialog()?.textContent).toContain(other.name);
  expect(search.value).toBe(other.name);
  expect(calls.filter(({ path }) => path === "groups/create").map(({ space }) => space)).toEqual([
    home.id,
  ]);
});

it("跟随全局空间时，切换关闭未提交的表单，不向新空间写入", async () => {
  const previous = localStorage.getItem("rakazo:space-id");
  try {
    selectSpace(home.id);
    await render("crews", null);
    await draftCrew();
    replies["spaces/list"] = { current: other, spaces: [home, other] };
    await act(async () => {
      selectSpace(other.id);
    });
    await act(flush);
    expect(dialog()).toBeNull();
    expect(calls.some(({ path }) => path === "groups/create")).toBe(false);
    expect(calls.findLast(({ path }) => path === "bots/list")?.space).toBe(other.id);
  } finally {
    if (previous === null) localStorage.removeItem("rakazo:space-id");
    else localStorage.setItem("rakazo:space-id", previous);
  }
});

it("筛选其他空间时不提供新建小队入口", async () => {
  await render();
  const remote = [...host.querySelectorAll<HTMLButtonElement>("aside button")].find((item) =>
    item.textContent?.includes(other.name),
  );
  await act(async () => remote!.click());
  expect(button("新建小队")).toBeUndefined();
  expect(row("收货组").textContent).toContain("小张（队长待确认）");
});
