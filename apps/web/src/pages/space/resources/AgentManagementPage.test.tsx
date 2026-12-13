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
  instructions: "",
  maxTaskConcurrency: 50,
  maxRunMinutes: 60,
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
  const pending = deferred<{ ok: true }>();
  replies["bots/restore"] = pending.promise;
  await mount(true);
  await click("Archived");
  await click("Restore");
  expect(calls.some(({ path }) => path === "bots/restore")).toBe(false);
  replies["bots/list"] = [bot];
  replies["bots/listArchived"] = [];
  const confirm = document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button");
  const submit = confirm[confirm.length - 1]!;
  await act(async () => {
    submit.click();
    submit.click();
  });
  await act(async () => pending.resolve({ ok: true }));
  await settle();
  expect(calls.filter(({ path }) => path === "bots/restore")).toEqual([
    { path: "bots/restore", input: { botId: bot.id }, space: current.id },
  ]);
  expect(calls.some(({ path }) => path === "tickets/create")).toBe(false);
  expect(document.querySelector("table")?.textContent).toContain(bot.name);
  await click("Archived");
  expect(document.querySelector("table")).toBeNull();
});

it("creates an agent from a template inside settings and records its template instruction source", async () => {
  const createdBot = {
    ...bot,
    id: "created-analyst",
    name: "Q4 Analyst",
    conversationMode: "shared",
    canChangeConversationMode: true,
    instructions: template.instructions,
    modelProvider: null,
    modelId: null,
  };
  replies["spacePolicy/get"] = { canEdit: true, membersCreateBots: true, model: null };
  replies.me = { spaceId: current.id, defaultProvider: "openai", defaultModel: "gpt-4.1" };
  replies["models/list"] = [{ provider: "openai", id: "gpt-4.1", label: "GPT-4.1" }];
  replies["bots/createFromTemplate"] = { bot: createdBot, created: true };
  replies["bots/get"] = createdBot;
  replies["routines/list"] = [];
  replies["capabilities/list"] = [];
  await mount(true);
  await click("Use template");
  await click(template.name);
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("GPT-4.1");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Space default");
  const input = document.querySelector<HTMLInputElement>("[role=dialog] input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "Q4 Analyst",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  replies["bots/list"] = [bot, createdBot];
  replies["bots/templates"] = [{ ...template, botId: createdBot.id }];
  await click("Create agent from template");
  expect(calls.filter(({ path }) => path === "bots/createFromTemplate")).toEqual([
    {
      path: "bots/createFromTemplate",
      space: current.id,
      input: { templateId: template.id, version: 3, name: "Q4 Analyst" },
    },
  ]);
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Q4 Analyst");
  await click("取消");
  await click("Profile of Q4 Analyst");
  const profile = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(profile).toContain("GPT-4.1");
  expect(profile).toContain("Space default");
  expect(profile).toContain("Template · Analyst (v3)");
  expect(profile).toContain("Accepting tasks");
});

it("clears template creation errors when the user edits the agent name", async () => {
  replies["bots/createFromTemplate"] = new Response(
    JSON.stringify({ json: { message: "Template creation failed" } }),
    { status: 500, headers: { "content-type": "application/json" } },
  );
  await mount();
  await click(template.name);
  await click("Create agent from template");
  expect(document.querySelector("[role=dialog] [role=alert]")).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>("[role=dialog] input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "Analyst Retry",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(document.querySelector("[role=dialog] [role=alert]")).toBeNull();
});

it("shows effective model sources, instruction sources, and run history with retry recovery", async () => {
  const overrideBot = {
    ...bot,
    id: "override-bot",
    name: "Deep Planner",
    conversationMode: "shared",
    canChangeConversationMode: true,
    modelProvider: "deepseek",
    modelId: "deepseek-chat",
    instructions: "Verify inventory counts before booking.",
    memoryScope: "isolated",
  };
  const defaultBot = {
    ...bot,
    id: "default-bot",
    name: "Fallback Helper",
    conversationMode: "shared",
    canChangeConversationMode: true,
    modelProvider: "custom",
    modelId: "offline-model",
    instructions: "",
  };
  replies["spacePolicy/get"] = { canEdit: true, membersCreateBots: true, model: null };
  replies.me = { spaceId: current.id, defaultProvider: "openai", defaultModel: "gpt-4.1" };
  replies["models/list"] = [
    { provider: "openai", id: "gpt-4.1", label: "GPT-4.1" },
    { provider: "deepseek", id: "deepseek-chat", label: "DeepSeek Chat" },
  ];
  replies["bots/list"] = [overrideBot, defaultBot];
  replies["runs/list"] = new Response(null, { status: 500 });
  replies["routines/list"] = [];
  await mount(true);
  const tableText = document.querySelector("table")?.textContent ?? "";
  expect(tableText).toContain("DeepSeek Chat");
  expect(tableText).toContain("Agent override");
  expect(tableText).toContain("offline-model (Unverified)");

  await click("Profile of Deep Planner");
  const settingsText = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(settingsText).toContain("DeepSeek Chat");
  expect(settingsText).toContain("Agent override");
  expect(settingsText).toContain("Custom agent instructions");
  expect(settingsText).toContain("Isolated");

  await click("Run history");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("DeepSeek Chat");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain(
    "Custom agent instructions",
  );
  expect(document.querySelector("[role=dialog] [role=alert]")).not.toBeNull();

  replies["runs/list"] = {
    runs: [
      {
        runId: "run-1",
        botId: overrideBot.id,
        botName: overrideBot.name,
        groupId: null,
        groupName: null,
        threadId: "thread-1",
        status: "completed",
        trigger: "user",
        notificationsEnabled: true,
        promptSnippet: "Audit Q4 warehouse stock",
        agentMessage: null,
        updatedAt: "2026-12-12T10:00:00Z",
      },
    ],
  };
  await click("Retry");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain(
    "Audit Q4 warehouse stock",
  );
});

it("shows space-locked model override over agent model and default prompt source", async () => {
  const lockedBot = {
    ...bot,
    id: "locked-bot",
    name: "Policy Bound",
    conversationMode: "shared",
    modelProvider: "deepseek",
    modelId: "deepseek-chat",
    instructions: "",
  };
  replies["spacePolicy/get"] = {
    canEdit: false,
    membersCreateBots: false,
    model: { provider: "openai", modelId: "gpt-4.1" },
  };
  replies["models/list"] = [
    { provider: "openai", id: "gpt-4.1", label: "GPT-4.1" },
    { provider: "deepseek", id: "deepseek-chat", label: "DeepSeek Chat" },
  ];
  replies["bots/list"] = [lockedBot];
  await mount(true);
  const tableText = document.querySelector("table")?.textContent ?? "";
  expect(tableText).toContain("GPT-4.1");
  expect(tableText).toContain("Locked by space");
  expect(tableText).not.toContain("DeepSeek Chat");
  await click("Profile of Policy Bound");
  const profileText = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(profileText).toContain("Locked by space");
  expect(profileText).toContain("Default system prompt");
});

it("archives an agent once on double click, surfaces errors inline, and removes assignment entry", async () => {
  const sharedBot = {
    ...bot,
    id: "archivable",
    name: "Intake Scout",
    conversationMode: "shared",
    canChangeConversationMode: true,
  };
  replies["spacePolicy/get"] = { canEdit: true, membersCreateBots: true, model: null };
  replies["bots/list"] = [sharedBot];
  replies["bots/archive"] = new Response(null, { status: 500 });
  await mount(true);
  await click("More actions for Intake Scout");
  const archiveItem = [...document.querySelectorAll("[role=menuitem]")].find((item) =>
    item.textContent?.includes("Archive"),
  ) as HTMLElement | undefined;
  expect(archiveItem).toBeTruthy();
  await act(async () => archiveItem!.click());
  await settle();

  const firstConfirm = document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button");
  await act(async () => firstConfirm[firstConfirm.length - 1]!.click());
  await settle();
  expect(document.querySelector("[role=alertdialog] [role=alert]")).not.toBeNull();

  const pending = deferred<{ ok: true }>();
  replies["bots/archive"] = pending.promise;
  replies["bots/list"] = [];
  replies["bots/listArchived"] = [{ ...sharedBot, archivedAt: "2026-12-12T11:00:00Z" }];
  const retryConfirm = document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button");
  const confirmButton = retryConfirm[retryConfirm.length - 1]!;
  await act(async () => {
    confirmButton.click();
    confirmButton.click();
  });
  await act(async () => pending.resolve({ ok: true }));
  await settle();
  expect(calls.filter(({ path }) => path === "bots/archive")).toHaveLength(2);
  expect(document.querySelector('[aria-label="Assign to Intake Scout"]')).toBeNull();
  await click("Profile of Intake Scout");
  const archivedProfile = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(archivedProfile).toContain("Paused (archived)");
  expect(archivedProfile).toContain("Restore");
});

it("renders backend templateOrigin, run model metadata, and toggles taskAssignmentPaused without archiving", async () => {
  const templatedBot = {
    ...bot,
    id: "templated-bot",
    name: "Morning Desk",
    conversationMode: "shared",
    canChangeConversationMode: true,
    instructions: "Custom morning summary",
    templateOrigin: {
      kind: "template" as const,
      templateId: "morning-briefing",
      label: "Morning briefing",
      version: 2,
      customized: true,
      community: false,
    },
    taskAssignmentPaused: false,
  };
  replies["spacePolicy/get"] = { canEdit: true, membersCreateBots: true, model: null };
  replies.me = { spaceId: current.id, defaultProvider: "openai", defaultModel: "gpt-4.1" };
  replies["models/list"] = [
    { provider: "openai", id: "gpt-4.1", label: "GPT-4.1" },
    { provider: "deepseek", id: "deepseek-chat", label: "DeepSeek Chat" },
  ];
  replies["bots/list"] = [templatedBot];
  replies["routines/list"] = [];
  replies["runs/list"] = {
    runs: [
      {
        runId: "run-model-1",
        botId: templatedBot.id,
        botName: templatedBot.name,
        groupId: null,
        groupName: null,
        threadId: "thread-1",
        status: "completed",
        trigger: "user",
        modelProvider: "deepseek",
        modelId: "deepseek-chat",
        notificationsEnabled: true,
        promptSnippet: "Generate morning digest",
        agentMessage: null,
        updatedAt: "2026-12-13T08:00:00Z",
      },
    ],
  };
  replies["bots/update"] = { ...templatedBot, taskAssignmentPaused: true };

  await mount(true);
  await click("Profile of Morning Desk");
  const initialProfile = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(initialProfile).toContain("Customized from template · Morning briefing (v2)");
  expect(initialProfile).toContain("Accepting tasks");

  replies["bots/list"] = [{ ...templatedBot, taskAssignmentPaused: true }];
  await click("Pause task assignment");
  expect(calls.filter(({ path }) => path === "bots/update")).toEqual([
    {
      path: "bots/update",
      space: current.id,
      input: { botId: templatedBot.id, taskAssignmentPaused: true },
    },
  ]);
  expect(calls.some(({ path }) => path === "bots/archive")).toBe(false);
  const pausedProfile = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(pausedProfile).toContain("Paused");
  expect(pausedProfile).toContain("Resume task assignment");
  expect(pausedProfile).not.toContain("Paused (archived)");

  await click("Run history");
  const historyText = document.querySelector("[role=dialog]")?.textContent ?? "";
  expect(historyText).toContain("Generate morning digest");
  expect(historyText).toContain("DeepSeek Chat");
});
