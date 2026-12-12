// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Group } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { CrewSettingsDrawer } from "./AgentCrewSettingsDrawers";

const bots = ["采购员", "跟单员", "复核员"].map((name, i) => ({
  id: `bot-${i}`,
  name,
  spaceId: "a",
  archivedAt: null,
}));
const crew: Group = {
  id: "order",
  spaceId: "a",
  name: "交付小队",
  description: "",
  instructions: "",
  sharedTaskDirectory: true,
  pinned: false,
  sectionId: null,
  archivedAt: null,
  members: bots.slice(0, 2).map(({ id, name }) => ({ botId: id, name, color: "blue" })),
  threadId: "thread",
  preview: "",
  unread: false,
  updatedAt: "2026-01-02T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
  leaderBotId: "bot-1",
  leaderConfirmed: false,
};
let current: Group;
let update: Response | Promise<Response>;
const writes: { space: string | null; input: unknown }[] = [];
const close = vi.fn();
let root: ReturnType<typeof createQueryRoot>;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  root = createQueryRoot(
    document.body.appendChild(document.createElement("div")),
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  close.mockClear();
  writes.length = 0;
  current = crew;
  update = Response.json({ json: { ...crew, leaderConfirmed: true } });
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname;
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    if (path === "/rpc/bots/list")
      return Response.json({
        json: [
          ...bots.map((bot) => ({ ...bot, spaceId: space })),
          { ...bots[0], id: "hidden", name: "已归档成员", archivedAt: crew.createdAt },
          { ...bots[0], id: "foreign", name: "其他空间成员", spaceId: "elsewhere" },
        ],
      });
    if (path === "/rpc/groups/get") return Response.json({ json: current });
    if (path === "/rpc/groups/update") {
      writes.push({ space, input: (await request.json()).json });
      return update;
    }
    throw new Error(path);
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
async function show(space = "a") {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryUserProvider value="owner">
          <SpaceRpcProvider spaceId={space}>
            <CrewSettingsDrawer groupId={current.id} onClose={close} />
          </SpaceRpcProvider>
        </QueryUserProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}
function button(text: string) {
  const button = [...document.querySelectorAll("button")].find((el) => el.textContent === text);
  if (!button) throw new Error(`Missing ${text}: ${document.body.textContent}`);
  return button;
}
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await settle();
}
function picker() {
  return document.querySelector<HTMLElement>('[role="combobox"]')!;
}

it("requires explicit review of the server suggestion and saves the exact roster and timestamp", async () => {
  await show();
  expect(picker().textContent).toContain("跟单员");
  expect(document.body.textContent).not.toMatch(/其他空间成员|已归档成员/);
  expect(button("保存小队设置").disabled).toBe(true);
  await click(button("确认队长"));
  await click(button("保存小队设置"));
  expect(writes).toEqual([
    {
      space: "a",
      input: expect.objectContaining({
        groupId: crew.id,
        leaderBotId: "bot-1",
        expectedUpdatedAt: crew.updatedAt,
        expectedBotIds: ["bot-0", "bot-1"],
        botIds: ["bot-0", "bot-1"],
      }),
    },
  ]);
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  [null, "原队长已失效"],
  ["hidden", "原队长已失效"],
  [undefined, "暂无队长信息"],
] as const)(
  "does not infer a leader for %s and offers only active selected members",
  async (leaderBotId, message) => {
    current = { ...crew, leaderBotId, leaderConfirmed: leaderBotId !== undefined };
    await show();
    expect(document.body.textContent).toContain(message);
    expect(button("保存小队设置").disabled).toBe(true);
    await click(picker());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((item) => item.textContent)).toEqual(["采购员", "跟单员"]);
    await click(options[0]!);
    await click(button("保存小队设置"));
    expect(writes[0]?.input).toMatchObject({ leaderBotId: "bot-0" });
  },
);

it.each([
  ["CONFLICT", 409],
  ["NOT_FOUND", 404],
] as const)(
  "requires reloading and reviewing the changed leader after %s",
  async (code, status) => {
    current = { ...crew, leaderConfirmed: true };
    update = Response.json(
      { json: { defined: false, code, status, message: "internal-detail" } },
      { status },
    );
    await show();
    await click(button("保存小队设置"));
    expect(close).not.toHaveBeenCalled();
    expect(button("保存小队设置").disabled).toBe(true);
    expect(document.body.textContent).not.toContain("internal-detail");
    current = { ...crew, leaderBotId: "bot-0", updatedAt: "2026-01-03T00:00:00Z" };
    await click(button("重新加载小队"));
    expect(picker().textContent).toContain("采购员");
    expect(button("保存小队设置").disabled).toBe(true);
    await click(button("确认队长"));
    update = Response.json({ json: { ...current, leaderConfirmed: true } });
    await click(button("保存小队设置"));
    expect(writes[1]?.input).toMatchObject({
      leaderBotId: "bot-0",
      expectedUpdatedAt: current.updatedAt,
    });
  },
);

it("isolates unsaved choices and late saves when switching groups and spaces", async () => {
  const late = deferred<Response>();
  update = late.promise;
  await show();
  await click(button("确认队长"));
  await click(button("保存小队设置"));
  expect(writes).toHaveLength(1);
  current = { ...crew, id: "other", name: "质检小队", leaderBotId: null };
  await show();
  expect(document.body.textContent).toContain("质检小队");
  expect(button("保存小队设置").disabled).toBe(true);
  current = { ...crew, spaceId: "b", leaderBotId: "bot-0" };
  await show("b");
  late.resolve(Response.json({ json: crew }));
  await settle();
  expect(close).not.toHaveBeenCalled();
  expect(picker().textContent).toContain("采购员");
  expect(button("保存小队设置").disabled).toBe(true);
  await click(button("确认队长"));
  await click(button("保存小队设置"));
  expect(writes[1]).toMatchObject({ space: "b", input: { leaderBotId: "bot-0" } });
});
