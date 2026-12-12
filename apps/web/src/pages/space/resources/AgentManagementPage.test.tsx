// @vitest-environment jsdom

import { BOT_TEMPLATE_CHANGED } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { AgentManagementPage } from "./AgentManagementPage";
import { AgentTemplateMarket } from "./AgentManagementPageTemplates";

const current = { id: "space", name: "Workshop" };
const template = {
  id: "analyst",
  name: "Analyst",
  version: 3,
  summary: "Review records",
  description: "",
  instructions: "Read the report",
  skills: [],
  routines: [],
  apps: [],
  botId: null,
};
const bot = {
  id: "agent",
  name: "Reviewer",
  spaceId: current.id,
  conversationMode: "private",
  canChangeConversationMode: false,
  color: "blue",
  status: "idle",
};
const opened = vi.fn();
let replies: Record<string, unknown>;
let calls: { path: string; input: unknown; space: string | null }[];
let cleanup: () => Promise<void>;

beforeEach(() => {
  opened.mockClear();
  calls = [];
  replies = {
    "bots/templates": [template],
    "spaces/list": { current, spaces: [current] },
    "bots/list": [bot, { ...bot, id: "elsewhere", name: "Outside", spaceId: "elsewhere" }],
    "bots/listArchived": [],
    "spaces/members/list": { members: [] },
    me: { spaceId: current.id },
    "spacePolicy/get": { canEdit: false, membersCreateBots: false },
    "models/list": [],
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    if (path === "notifications/subscribe")
      return new Response(null, { headers: { "content-type": "text/event-stream" } });
    const body = await request.text();
    calls.push({
      path,
      input: body ? JSON.parse(body).json : undefined,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
    });
    if (!Object.hasOwn(replies, path)) return new Response(null, { status: 404 });
    const result = await replies[path];
    return result instanceof Response ? result : Response.json({ json: result });
  });
});

afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
}
async function mount(roster = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={current.id}>
          <MemoryRouter>
            {roster ? (
              <AgentManagementPage />
            ) : (
              <AgentTemplateMarket spaceName={current.name} onClose={() => {}} onOpen={opened} />
            )}
          </MemoryRouter>
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
function button(label: string) {
  const result = [...document.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent?.trim().startsWith(label),
  );
  if (!result) throw new Error(`Missing ${label} in ${document.body.textContent}`);
  return result;
}
async function click(label: string) {
  await act(async () => button(label).click());
  await settle();
}

it("binds a single creation to the reviewed version and space even on double click", async () => {
  const pending = deferred<{ bot: typeof bot; created: boolean }>();
  replies["bots/createFromTemplate"] = pending.promise;
  await mount();
  await click(template.name);
  const input = document.querySelector<HTMLInputElement>("[role=dialog] input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      " Reviewer ",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const create = button("Create agent from template");
  await act(async () => {
    create.click();
    create.click();
  });
  expect(calls.filter(({ path }) => path === "bots/createFromTemplate")).toEqual([
    {
      path: "bots/createFromTemplate",
      space: current.id,
      input: { templateId: template.id, version: 3, name: "Reviewer" },
    },
  ]);
  expect(opened).not.toHaveBeenCalled();
  await act(async () => pending.resolve({ bot, created: true }));
  await settle();
  expect(opened.mock.calls.map(([result]) => result)).toEqual([bot]);
});

it("requires a fresh preview after a version conflict and reopens an existing agent without creating another", async () => {
  replies["bots/createFromTemplate"] = Response.json(
    {
      json: {
        defined: false,
        code: "PRECONDITION_FAILED",
        status: 412,
        message: "Changed",
        data: { reason: BOT_TEMPLATE_CHANGED },
      },
    },
    { status: 412 },
  );
  await mount();
  await click(template.name);
  replies["bots/templates"] = [{ ...template, version: 4, botId: bot.id }];
  await click("Create agent from template");
  expect(button("Create agent from template").disabled).toBe(true);
  expect(opened).not.toHaveBeenCalled();
  await click("Back to templates");
  await click(template.name);
  replies["bots/get"] = bot;
  await click("Open existing agent");
  expect(opened).toHaveBeenCalledTimes(1);
  expect(calls.filter(({ path }) => path === "bots/createFromTemplate")).toHaveLength(1);
  expect(calls.find(({ path }) => path === "bots/get")?.input).toEqual({ botId: bot.id });
});

it("keeps private agents readable without management rights and excludes other spaces", async () => {
  await mount(true);
  expect(document.querySelector("table")?.textContent).not.toContain("Outside");
  expect(document.querySelector('[aria-label="Configure Reviewer"]')).toBeNull();
  expect(document.body.textContent).not.toContain("New agent");
  await click("Profile of Reviewer");
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(document.body.textContent).not.toContain("Edit settings");
});

it("restores only after confirmation and refreshes both rosters without creating a task", async () => {
  replies["bots/list"] = [];
  replies["bots/listArchived"] = [
    { ...bot, archivedAt: "2026-01-02T00:00:00Z", canChangeConversationMode: true },
  ];
  replies["bots/restore"] = { ok: true };
  await mount(true);
  await click("Archived");
  await click("Restore");
  expect(calls.some(({ path }) => path === "bots/restore")).toBe(false);
  replies["bots/list"] = [bot];
  replies["bots/listArchived"] = [];
  const confirm = document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button");
  await act(async () => confirm[confirm.length - 1]!.click());
  await settle();
  expect(calls.filter(({ path }) => path === "bots/restore")).toEqual([
    { path: "bots/restore", input: { botId: bot.id }, space: current.id },
  ]);
  expect(calls.some(({ path }) => path === "tickets/create")).toBe(false);
  expect(document.querySelector("table")?.textContent).toContain(bot.name);
  await click("Archived");
  expect(document.querySelector("table")).toBeNull();
});
