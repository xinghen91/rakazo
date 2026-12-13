// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Group, Ticket } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { TicketConversations } from "./tickets/TicketConversations";
import { TicketDialog } from "./tickets/TicketDialog";
import { TicketSubtasks } from "./tickets/TicketSubtasks";
import { TicketSummon } from "./tickets/TicketSummon";

const api = vi.hoisted(() => ({
  spaceTaskSettings: { get: vi.fn() },
  boards: { plans: vi.fn(), workflows: vi.fn() },
  spaces: { list: vi.fn(), members: { list: vi.fn() } },
  tickets: {
    attachments: vi.fn(),
    comments: vi.fn(),
    fields: vi.fn(),
    crewEvaluations: vi.fn(),
    timeline: vi.fn(),
    summon: vi.fn(),
    links: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    changeLink: vi.fn(),
    list: vi.fn(),
    conversations: vi.fn(),
    conversationArchive: vi.fn(),
  },
  groups: { list: vi.fn() },
  threads: { get: vi.fn(), subscribe: vi.fn(), send: vi.fn(), retry: vi.fn() },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: (id: string) => {
    if (id !== "work") throw new Error("Wrong space");
    return api;
  },
  createSpaceRpc: () => api,
  selectedSpaceId: () => "elsewhere",
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;
const onOpen = vi.fn();
const dirty = vi.fn();
const subtasks = (
  <TicketSubtasks ticketId="main" archived={false} onOpen={onOpen} onDirty={dirty} />
);
const conversations = (
  <TicketConversations ticketId="main" spaceId="work" bots={[]} onDirty={dirty} />
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    container,
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  api.spaceTaskSettings.get.mockResolvedValue({ triageEnabled: false });
  api.boards.workflows.mockResolvedValue({ workflows: [], canManage: false });
  api.spaces.list.mockResolvedValue({ spaces: [] });
  api.spaces.members.list.mockResolvedValue({ members: [] });
  api.tickets.comments.mockResolvedValue([]);
  api.tickets.crewEvaluations.mockResolvedValue([]);
  api.tickets.attachments.mockResolvedValue([]);
  api.tickets.fields.mockResolvedValue({});
  api.tickets.conversations.mockResolvedValue([
    { id: "first", kind: "bot", botId: "a", title: "Planner" },
    { id: "second", kind: "group", groupId: "crew", title: "Reviewers" },
    { id: "archive", kind: "imported", title: "Imported" },
  ]);
  api.threads.subscribe.mockResolvedValue({
    [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
}

async function render(node: ReactNode) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryUserProvider value="viewer">
          <SpaceRpcProvider spaceId="work">{node}</SpaceRpcProvider>
        </QueryUserProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

function button(text: string) {
  const match = [...container.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(text),
  );
  if (!match) throw new Error(`Button missing: ${text}`);
  return match;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
  await settle();
}

async function type(
  text: string,
  field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="hidden"]),textarea',
  )!,
) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function link(direction: string, id: string, title: string, archived = false) {
  return { direction, target: { id, title, ref: `T-${id}`, archived } };
}

it("follows only child links, reads status, opens a descendant and terminates cyclic data", async () => {
  api.tickets.links.mockImplementation(async ({ ticketId }) =>
    ticketId === "main"
      ? [
          link("parent", "1", "Parent"),
          link("blockedBy", "2", "Dependency"),
          link("child", "3", "Parts"),
          link("child", "4", "Budget", true),
        ]
      : [link("child", "5", "Inspection"), link("child", "main", "Cycle")],
  );
  api.tickets.get.mockImplementation(async ({ id }) => ({
    id,
    spaceId: "work",
    status: id === "3" ? "closed" : "review",
  }));
  await render(subtasks);
  expect(container.textContent).toContain("Parts");
  expect(container.textContent).toContain("Won't do");
  expect(container.textContent).toContain("已归档");
  expect(container.textContent).not.toMatch(/Parent|Dependency|Inspection/);
  await click(container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!);
  expect(container.textContent).toContain("In review");
  expect(container.textContent).not.toContain("Cycle");
  await click(button("Inspection"));
  expect(onOpen).toHaveBeenCalledWith("5");
});

it("keeps a create receipt after link failure, retries only the relation, then reads it after reopening", async () => {
  let linked = false;
  api.tickets.links.mockImplementation(async ({ ticketId }) =>
    linked && ticketId === "main" ? [link("child", "2", "Review stock")] : [],
  );
  api.tickets.get.mockResolvedValue({ id: "2", spaceId: "work", status: "todo" });
  api.tickets.create.mockResolvedValue({ id: "2", spaceId: "work", ref: "T-2" });
  api.tickets.changeLink
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockImplementation(async () => {
      linked = true;
      return { changed: true };
    });
  await render(subtasks);
  await click(button("添加子任务"));
  await type(" Review stock ");
  const add = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await act(async () => {
    add.click();
    add.click();
  });
  await settle();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).toContain("T-2");
  expect(api.tickets.create.mock.calls[0]?.[0]).toMatchObject({
    title: "Review stock",
    assigneeBotId: null,
  });
  expect(api.tickets.changeLink.mock.calls[0]?.[0]).toEqual({
    ticketId: "main",
    targetId: "2",
    direction: "child",
  });
  await click(button("重试关联"));
  expect(api.tickets.create).toHaveBeenCalledTimes(1);
  expect(api.tickets.changeLink).toHaveBeenCalledTimes(2);
  expect(dirty).toHaveBeenLastCalledWith(false);
  await render(null);
  root.queryClient.clear();
  await render(subtasks);
  expect(container.textContent).toContain("Review stock");
});

it("never overwrites a new parent while recovering a lost link response", async () => {
  api.tickets.links.mockImplementation(async ({ ticketId }) =>
    ticketId === "2" ? [link("parent", "3", "Other")] : [],
  );
  api.tickets.create.mockResolvedValue({ id: "2", spaceId: "work", ref: "T-2" });
  api.tickets.changeLink.mockRejectedValue(new TypeError("Failed to fetch"));
  await render(subtasks);
  await click(button("添加子任务"));
  await type("Review stock");
  await click(container.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  await click(button("重试关联"));
  expect(api.tickets.create).toHaveBeenCalledTimes(1);
  expect(api.tickets.changeLink).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

function chat(text: string, group = false) {
  const threadId = group ? "team-chat" : "planner-chat";
  return {
    ...(group ? { groupId: "crew", members: [{ botId: "a", name: "Planner" }] } : { botId: "a" }),
    spaceId: "work",
    threadId,
    cursor: 3,
    run: null,
    olderCursor: null,
    messages: [
      {
        id: "note",
        seq: 1,
        botId: "a",
        threadId,
        role: "bot",
        createdAt: "2026-12-01T00:00:00Z",
        blocks: [{ kind: "text", text }],
      },
    ],
  };
}

async function openChat(title = "Planner") {
  await render(conversations);
  await click(container.querySelector("button")!);
  await click(button(title));
}

it("retains a failed reply and its nonce across switches, sends once on retry and reads the saved message after reopening", async () => {
  let stored = "First reply";
  api.threads.get.mockImplementation(async ({ groupId }) =>
    groupId ? chat("Crew only", true) : chat(stored),
  );
  api.threads.send
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockImplementation(async ({ text }) => {
      stored = text;
      return { seq: 2 };
    });
  await openChat();
  expect(container.textContent).toContain("First reply");
  const signal = api.threads.subscribe.mock.calls[0]?.[1].signal;
  await type("Recount parts");
  await click(button("发送"));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click(button("Reviewers"));
  expect(signal.aborted).toBe(true);
  expect(container.textContent).toContain("Crew only");
  expect(container.querySelector("textarea")?.value).toBe("");
  await click(button("Planner"));
  expect(container.querySelector("textarea")?.value).toBe("Recount parts");
  const retry = button("重试发送");
  await act(async () => {
    retry.click();
    retry.click();
  });
  await settle();
  expect(api.threads.send).toHaveBeenCalledTimes(2);
  const request = api.threads.send.mock.calls[0]![0];
  expect(request).toEqual({
    botId: "a",
    expectedThreadId: "planner-chat",
    clientNonce: expect.any(String),
    text: "Recount parts",
  });
  expect(api.threads.send.mock.calls[1]![0]).toEqual(request);
  expect(container.querySelector("textarea")?.value).toBe("");
  expect(dirty).toHaveBeenLastCalledWith(false);
  await render(null);
  root.queryClient.clear();
  await openChat();
  expect(container.querySelector("ol")?.textContent).toContain("Recount parts");
});

it("reads a new group reply from its own stream, ignores other threads and retries only an eligible run", async () => {
  const other = deferred<void>();
  const current = deferred<void>();
  const frame = { type: "thread.message.created", spaceId: "work", seq: 4 };
  api.threads.subscribe.mockResolvedValue({
    async *[Symbol.asyncIterator]() {
      await other.promise;
      yield { ...frame, threadId: "other" };
      await current.promise;
      yield { ...frame, threadId: "team-chat" };
      await new Promise(() => {});
    },
  });
  const run = {
    id: "run",
    threadId: "team-chat",
    botId: "a",
    userId: "viewer",
    trigger: "user",
    status: "waiting_input",
  };
  api.threads.get.mockResolvedValue({ ...chat("Input needed", true), run });
  await openChat("Reviewers");
  expect(api.threads.subscribe.mock.calls[0]![0]).toEqual({ groupId: "crew", cursor: 3 });
  expect(container.textContent).toContain("Needs input");
  await act(async () => other.resolve());
  await settle();
  expect(api.threads.get).toHaveBeenCalledTimes(1);
  api.threads.get.mockResolvedValue({
    ...chat("Try later", true),
    cursor: 4,
    run: { ...run, status: "failed", retryable: true },
  });
  await act(async () => current.resolve());
  await settle();
  expect(container.querySelector("ol")?.textContent).toContain("Try later");
  api.threads.retry.mockResolvedValue({ runId: "second-run" });
  await click(button("重试回复"));
  expect(api.threads.retry.mock.calls[0]![0]).toEqual({ groupId: "crew", runId: "run" });
});

it("refuses an unrelated snapshot and keeps imported transcripts read-only", async () => {
  api.threads.get.mockResolvedValue({ ...chat("Wrong chat"), spaceId: "elsewhere" });
  api.tickets.conversationArchive.mockResolvedValue({
    id: "archive",
    messages: [{ at: "2026-12-01T00:00:00Z", role: "user", text: "Earlier note" }],
  });
  await openChat();
  expect(container.textContent).not.toContain("Wrong chat");
  expect(container.querySelector("textarea")).toBeNull();
  expect(api.threads.subscribe).not.toHaveBeenCalled();
  await click(button("Imported"));
  expect(container.textContent).toContain("Earlier note");
  expect(container.querySelector("textarea")).toBeNull();
});

it("does not open or expand a child from another space, and recovers on a fresh read", async () => {
  api.tickets.links.mockResolvedValue([link("child", "3", "Parts")]);
  api.tickets.get
    .mockResolvedValueOnce({ id: "3", title: "Outside", spaceId: "other", status: "todo" })
    .mockResolvedValue({ id: "3", title: "Parts", spaceId: "work", status: "todo" });
  await render(subtasks);
  expect(container.textContent).not.toContain("Outside");
  expect(container.querySelector("[aria-expanded]")).toBeNull();
  await click(button("重试读取状态"));
  await click(button("Parts"));
  expect(onOpen).toHaveBeenCalledWith("3");
});

it("reconciles an already committed relationship after losing the acknowledgement", async () => {
  api.tickets.links.mockImplementation(async ({ ticketId }) =>
    ticketId === "2" ? [link("parent", "main", "Original")] : [],
  );
  api.tickets.create.mockResolvedValue({ id: "2", spaceId: "work", ref: "T-2" });
  api.tickets.changeLink.mockRejectedValue(new TypeError("Failed to fetch"));
  await render(subtasks);
  await click(button("添加子任务"));
  await type("Review");
  await click(container.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  await click(button("重试关联"));
  expect(api.tickets.create).toHaveBeenCalledTimes(1);
  expect(api.tickets.changeLink).toHaveBeenCalledTimes(1);
  expect(container.querySelector("input")).toBeNull();
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("rechecks the link before sending and refuses a different target with the same link id", async () => {
  api.threads.get.mockResolvedValue(chat("First"));
  await openChat();
  await type("Private draft");
  api.tickets.conversations.mockResolvedValue([
    { id: "first", kind: "bot", botId: "b", title: "Someone else" },
  ]);
  await click(button("发送"));
  expect(api.threads.send).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.querySelector("ol")).toBeNull();
  expect(api.threads.subscribe.mock.calls[0]![1].signal.aborted).toBe(true);
  api.tickets.conversations.mockResolvedValue([]);
  await click(button("重新读取"));
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("waits for a fresh snapshot on return and never carries a draft to a replacement thread", async () => {
  api.threads.get.mockImplementation(async ({ groupId }) =>
    groupId ? chat("Team", true) : chat("Original"),
  );
  await openChat();
  await type("Only for original");
  await click(button("Reviewers"));
  const read = deferred<ReturnType<typeof chat>>();
  api.threads.get.mockReturnValueOnce(read.promise);
  await click(button("Planner"));
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.textContent).not.toContain("Original");
  await act(async () =>
    read.resolve({ ...chat("Replacement"), threadId: "replacement", messages: [] }),
  );
  await settle();
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click(button("放弃草稿"));
  expect(container.querySelector("textarea")?.value).toBe("");
  expect(api.threads.send).not.toHaveBeenCalled();
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("blocks a run retry for a different member and a run outside the linked thread", async () => {
  const run = {
    id: "bad",
    threadId: "planner-chat",
    botId: "a",
    userId: "other",
    trigger: "user",
    status: "failed",
    retryable: true,
  };
  api.threads.get.mockResolvedValue({
    ...chat("First"),
    activeRuns: [
      run,
      { ...run, id: "elsewhere", userId: "viewer", threadId: "another", error: "Other failure" },
    ],
  });
  await openChat();
  expect(container.textContent).not.toContain("重试回复");
  expect(container.textContent).not.toContain("Other failure");
  expect(api.threads.retry).not.toHaveBeenCalled();
});

it("keeps the group draft intact when a bot send completes after switching", async () => {
  api.threads.get.mockImplementation(async ({ groupId }) =>
    groupId ? chat("Team", true) : chat("Original"),
  );
  const pending = deferred<{ seq: number }>();
  api.threads.send.mockReturnValueOnce(pending.promise);
  await openChat();
  await type("First draft");
  await click(button("发送"));
  await click(button("Reviewers"));
  await type("Team draft");
  await act(async () => pending.resolve({ seq: 4 }));
  await settle();
  expect(container.querySelector("textarea")?.value).toBe("Team draft");
  expect(dirty).toHaveBeenLastCalledWith(true);
  await click(button("Planner"));
  expect(container.querySelector("textarea")?.value).toBe("");
  await click(button("Reviewers"));
  expect(container.querySelector("textarea")?.value).toBe("Team draft");
  expect(api.threads.send).toHaveBeenCalledTimes(1);
});

it("requires a fresh choice when the selected captain changes and blocks unavailable crews", async () => {
  const summon = (leaderBotId: string | null) => (
    <TicketSummon
      ticketId="main"
      spaceId="work"
      bots={[]}
      onDirty={dirty}
      groups={[
        {
          id: "crew",
          spaceId: "work",
          name: "展务组",
          archivedAt: null,
          leaderBotId,
          leaderConfirmed: true,
          members: [
            { botId: "a", name: "甲" },
            { botId: "b", name: "乙" },
          ],
        },
      ]}
    />
  );
  const pick = async () => {
    await click(container.querySelector<HTMLElement>('[role="combobox"]')!);
    await click(document.querySelector<HTMLElement>('[role="option"]')!);
  };
  await render(summon("b"));
  await click(button("Summon"));
  await pick();
  expect(container.textContent).toContain("队长 乙");
  await render(summon(null));
  expect(button("Start").disabled).toBe(true);
  await render(summon("a"));
  expect(button("Start").disabled).toBe(true);
  await pick();
  await click(button("Start"));
  expect(api.tickets.summon.mock.calls[0]?.[0]).toMatchObject({
    ticketId: "main",
    groupId: "crew",
    expectedLeaderBotId: "a",
  });
});

it("drops a removed summon target and dispatches only the selected active agent once", async () => {
  const agent = { id: "agent:one", name: "Analyst", spaceId: "work", archivedAt: null };
  const summon = (active: boolean) => (
    <TicketSummon
      ticketId="main"
      spaceId="work"
      groups={[]}
      onDirty={dirty}
      bots={[
        { ...agent, archivedAt: active ? null : "2026-01-01T00:00:00Z" },
        { ...agent, id: "other", name: "Other space", spaceId: "outside" },
      ]}
    />
  );
  await render(summon(true));
  await click(button("Summon"));
  await click(container.querySelector<HTMLElement>('[role="combobox"]')!);
  const options = document.querySelectorAll<HTMLElement>('[role="option"]');
  expect(options).toHaveLength(1);
  await click(options[0]!);
  await type(" Review details ", container.querySelector("textarea")!);
  expect(dirty).toHaveBeenLastCalledWith(true);
  await render(summon(false));
  expect(button("Start").disabled).toBe(true);
  await click(button("Start"));
  expect(api.tickets.summon).not.toHaveBeenCalled();
  await render(summon(true));
  expect(button("Start").disabled).toBe(true);
  await click(container.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(document.querySelector<HTMLElement>('[role="option"]')!);
  const start = button("Start");
  await act(async () => {
    start.click();
    start.click();
  });
  await settle();
  expect(api.tickets.summon).toHaveBeenCalledTimes(1);
  expect(api.tickets.summon.mock.calls[0]?.[0]).toEqual({
    ticketId: "main",
    botId: agent.id,
    message: "Review details",
  });
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("does not create a second task when the creation receipt is unknown", async () => {
  api.tickets.links.mockResolvedValue([]);
  api.tickets.create.mockRejectedValue(new TypeError("Failed to fetch"));
  await render(subtasks);
  await click(button("添加子任务"));
  await type("Review");
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await click(submit);
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(api.tickets.create).toHaveBeenCalledTimes(1);
  expect(api.tickets.changeLink).not.toHaveBeenCalled();
});

it("resets the ticket editor on navigation and does not read another space's ticket", async () => {
  const ticket: Ticket = {
    id: "main",
    ref: "T-1",
    spaceId: "work",
    boardId: "board",
    number: 1,
    title: "First task",
    description: null,
    status: "todo",
    priority: "normal",
    assigneeBotId: null,
    assigneeGroupId: null,
    createdByBotId: null,
    createdByUserId: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
  };
  const detail = (row: Ticket) => (
    <TicketDialog
      ticket={row}
      changing={false}
      onChange={vi.fn()}
      bots={[]}
      groups={[]}
      onClose={vi.fn()}
      onOpen={onOpen}
    />
  );
  api.tickets.links.mockResolvedValue([link("child", "child", "Parts")]);
  api.tickets.get.mockResolvedValue({ id: "child", spaceId: "work", status: "todo" });
  await render(detail(ticket));
  const find = (name: string) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent?.includes(name))!;
  await click(find("添加子任务"));
  await type("Only here", document.querySelector<HTMLInputElement>('[aria-label="子任务标题"]')!);
  await click(find("Parts"));
  expect(onOpen).not.toHaveBeenCalled();
  await click(find("放弃并打开"));
  expect(onOpen).toHaveBeenCalledWith("child");
  api.tickets.links.mockResolvedValue([]);
  await render(
    detail({ ...ticket, id: "child", title: "Parts", archivedAt: "2026-01-02T00:00:00Z" }),
  );
  expect(document.querySelector('[aria-label="子任务标题"]')).toBeNull();
  expect(document.querySelector('[data-testid="ticket-summon"]')).toBeNull();
  expect(document.body.textContent).not.toContain("添加子任务");
  await render(detail({ ...ticket, id: "private", title: "Outside", spaceId: "elsewhere" }));
  expect(document.body.textContent).not.toContain("Outside");
  expect(document.querySelector('[data-testid="ticket-subtasks"]')).toBeNull();
  expect(api.tickets.links.mock.calls.map(([input]) => input.ticketId)).not.toContain("private");
});

it("isolates archive failures from a live conversation and rejects mismatched transcript ids", async () => {
  api.threads.get.mockResolvedValue(chat("Live"));
  api.tickets.conversationArchive
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue({
      id: "other",
      messages: [{ at: "2026-01-01T00:00:00Z", role: "user", text: "Unrelated transcript" }],
    });
  await openChat("Imported");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click(button("重试"));
  expect(container.textContent).not.toContain("Unrelated transcript");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click(button("Planner"));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector("ol")?.textContent).toContain("Live");
  expect(container.querySelector("textarea")).not.toBeNull();
});

it("requires a fresh link and thread after a permission error before a draft can be retried", async () => {
  api.threads.get.mockResolvedValue(chat("Initial"));
  api.threads.send.mockRejectedValueOnce(
    Object.assign(new Error("Access denied"), { code: "FORBIDDEN" }),
  );
  await openChat();
  await type("Keep this");
  await click(button("发送"));
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.querySelector("ol")).toBeNull();
  const refreshed = deferred<ReturnType<typeof chat>>();
  api.threads.get.mockReturnValueOnce(refreshed.promise);
  await click(button("重新读取"));
  expect(container.querySelector("textarea")).toBeNull();
  await act(async () => refreshed.resolve(chat("New read")));
  await settle();
  expect(container.querySelector("textarea")?.value).toBe("Keep this");
  expect(container.querySelector("ol")?.textContent).toContain("New read");
  expect(api.threads.send).toHaveBeenCalledTimes(1);
  await click(button("发送"));
  expect(api.threads.send.mock.calls[1]?.[0]).toEqual(api.threads.send.mock.calls[0]?.[0]);
});

it("requires an explicit opt-out when triage closes during ticket creation", async () => {
  api.boards.plans.mockResolvedValue([]);
  api.spaceTaskSettings.get.mockResolvedValue({ triageEnabled: true });
  await render(
    <TicketDialog
      ticket={null}
      changing={false}
      onChange={vi.fn()}
      bots={[]}
      groups={[]}
      onClose={vi.fn()}
      onOpen={onOpen}
    />,
  );
  const checkbox = document.querySelector<HTMLElement>('[id$="-triage"]')!;
  await click(checkbox);
  await type("Review", document.querySelector<HTMLInputElement>('input[id$="-title"]')!);
  const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(false);
  api.spaceTaskSettings.get.mockResolvedValue({ triageEnabled: false });
  await act(async () => {
    await root.queryClient.invalidateQueries();
  });
  await settle();
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(api.tickets.create).not.toHaveBeenCalled();
  await click(checkbox);
  expect(document.querySelector('[id$="-triage"]')).toBeNull();
  await click(submit);
  expect(api.tickets.create).toHaveBeenCalledOnce();
  expect(api.tickets.create.mock.calls[0]?.[0]).not.toHaveProperty("triagePending");
});

it("preserves a draft and requires a fresh crew choice when leadership changes", async () => {
  api.boards.plans.mockResolvedValue([]);
  api.spaceTaskSettings.get.mockResolvedValue({ triageEnabled: true });
  const editor = (leaderBotId: string) => {
    const group: Group = {
      id: "crew",
      name: "协调组",
      spaceId: "work",
      archivedAt: null,
      leaderBotId,
      leaderConfirmed: true,
      description: "",
      instructions: "",
      sharedTaskDirectory: true,
      pinned: false,
      sectionId: null,
      threadId: "crew-thread",
      preview: "",
      unread: false,
      updatedAt: "2026-01-01T00:00:00Z",
      createdAt: "2026-01-01T00:00:00Z",
      members: ["甲", "乙"].map((name) => ({ botId: name, name, color: "green" })),
    };
    return (
      <TicketDialog
        ticket={null}
        changing={false}
        onChange={vi.fn()}
        bots={[]}
        groups={[group]}
        onClose={vi.fn()}
        onOpen={onOpen}
      />
    );
  };
  const choose = async (name: string) => {
    await click(document.querySelector<HTMLElement>('[id$="-crew"]')!);
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.includes(name),
    );
    expect(row).toBeTruthy();
    await click(row!);
  };
  await render(editor("乙"));
  await type("布展准备", document.querySelector<HTMLInputElement>('input[id$="-title"]')!);
  await choose("队长 乙");
  const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(false);
  await render(editor("甲"));
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(api.tickets.create).not.toHaveBeenCalled();
  await choose("队长 甲");
  await click(submit);
  expect(api.tickets.create).toHaveBeenCalledOnce();
  expect(api.tickets.create.mock.calls[0]?.[0]).toMatchObject({
    title: "布展准备",
    assigneeGroupId: "crew",
    expectedLeaderBotId: "甲",
    assigneeBotId: null,
  });
});
