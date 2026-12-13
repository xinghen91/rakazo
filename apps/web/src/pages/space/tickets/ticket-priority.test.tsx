// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Ticket } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { messages as zhCnMessages } from "@rakazo/i18n/locales/zh-CN/messages.po";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { BoardColumns, TicketTable } from "../board-views";
import { TicketDialog } from "./TicketDialog";
import { useTicketPriorityLabels } from "./ticket-priority";

const api = vi.hoisted(() => ({
  spaceTaskSettings: { get: vi.fn() },
  workspaceSettings: {
    org: { get: vi.fn() },
    labels: { list: vi.fn() },
  },
  boards: { plans: vi.fn(), workflows: vi.fn() },
  spaces: { list: vi.fn(), members: { list: vi.fn() } },
  groups: { list: vi.fn() },
  threads: { get: vi.fn(), subscribe: vi.fn(), send: vi.fn(), retry: vi.fn() },
  tickets: {
    attachments: vi.fn(),
    comments: vi.fn(),
    fields: vi.fn(),
    crewEvaluations: vi.fn(),
    timeline: vi.fn(),
    summon: vi.fn(),
    links: vi.fn(),
    changeLink: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    list: vi.fn(),
    conversations: vi.fn(),
    conversationArchive: vi.fn(),
  },
}));

vi.mock("../../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => "work",
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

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
  api.spaceTaskSettings.get.mockResolvedValue({ triageEnabled: false, sprintEnabled: false });
  api.workspaceSettings.org.get.mockResolvedValue({ priorityLevels: 5 });
  api.workspaceSettings.labels.list.mockResolvedValue({ labels: [] });
  api.boards.plans.mockResolvedValue([]);
  api.boards.workflows.mockResolvedValue({ workflows: [], canManage: false });
  api.spaces.list.mockResolvedValue({ spaces: [] });
  api.spaces.members.list.mockResolvedValue({ members: [] });
  api.groups.list.mockResolvedValue([]);
  api.tickets.comments.mockResolvedValue([]);
  api.tickets.attachments.mockResolvedValue([]);
  api.tickets.links.mockResolvedValue([]);
  api.tickets.fields.mockResolvedValue({});
  api.tickets.conversations.mockResolvedValue([]);
  api.tickets.timeline.mockResolvedValue([]);
  api.tickets.crewEvaluations.mockResolvedValue([]);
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

function makeTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "ticket-1",
    boardId: "board-1",
    spaceId: "work",
    number: 1,
    ref: "RAK-1",
    title: "Backlog hygiene",
    description: null,
    status: "todo",
    priority: "lowest",
    assigneeBotId: null,
    assigneeGroupId: null,
    createdByBotId: null,
    createdByUserId: "viewer",
    createdAt: "2026-12-13T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
    completedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

function PriorityProbe() {
  const labels = useTicketPriorityLabels();
  return <output data-testid="priority-labels">{JSON.stringify(labels)}</output>;
}

it("provides lowest priority labels in English and Chinese locales", async () => {
  await render(<PriorityProbe />);
  expect(
    JSON.parse(container.querySelector('[data-testid="priority-labels"]')!.textContent!),
  ).toEqual({
    lowest: "Lowest",
    low: "Low",
    normal: "Normal",
    high: "High",
    urgent: "Urgent",
  });

  i18n.load("zh-CN", zhCnMessages as Parameters<typeof i18n.load>[1]);
  i18n.activate("zh-CN");
  await render(<PriorityProbe />);
  expect(
    JSON.parse(container.querySelector('[data-testid="priority-labels"]')!.textContent!),
  ).toEqual({
    lowest: "最低",
    low: "低",
    normal: "普通",
    high: "高",
    urgent: "紧急",
  });
});

it("renders lowest priority badges on kanban cards and ticket table rows", async () => {
  const row = makeTicket({ priority: "lowest" });
  await render(
    <>
      <BoardColumns
        tickets={[row]}
        bots={[]}
        onOpen={vi.fn()}
        openOnly={false}
        changing={false}
        onArchive={vi.fn()}
        onMove={vi.fn()}
      />
      <TicketTable
        tickets={[row]}
        bots={[]}
        members={new Map()}
        onOpen={vi.fn()}
        changing={false}
        onArchive={vi.fn()}
      />
    </>,
  );
  const card = container.querySelector<HTMLElement>('[data-testid="board-card-ticket-1"]')!;
  expect(card.dataset.priority).toBe("lowest");
  expect(card.textContent).toContain("Lowest");
  expect(container.querySelector("table")?.textContent).toContain("Lowest");
});

it("exposes lowest in TicketDialog for 5-level orgs and hides it for new tickets in 4-level orgs while preserving legacy lowest tickets", async () => {
  api.tickets.create.mockResolvedValue(makeTicket({ priority: "lowest" }));
  await render(
    <TicketDialog
      ticket={null}
      changing={false}
      onChange={vi.fn()}
      bots={[]}
      groups={[]}
      onClose={vi.fn()}
      onOpen={vi.fn()}
    />,
  );
  const titleInput = document.querySelector<HTMLInputElement>('input[id$="-title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      titleInput,
      "Low priority task",
    );
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLElement>('[id$="-priority"]')!.click());
  await settle();
  const fiveLevelOptions = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(fiveLevelOptions.map((option) => option.textContent)).toEqual([
    "Lowest",
    "Low",
    "Normal",
    "High",
    "Urgent",
  ]);
  await act(async () => fiveLevelOptions[0]!.click());
  await settle();
  await act(async () =>
    titleInput.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await settle();
  expect(api.tickets.create).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Low priority task",
      priority: "lowest",
    }),
  );

  api.workspaceSettings.org.get.mockResolvedValue({ priorityLevels: 4 });
  root.queryClient.clear();
  await render(
    <TicketDialog
      ticket={null}
      changing={false}
      onChange={vi.fn()}
      bots={[]}
      groups={[]}
      onClose={vi.fn()}
      onOpen={vi.fn()}
    />,
  );
  await act(async () => document.querySelector<HTMLElement>('[id$="-priority"]')!.click());
  await settle();
  expect(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((o) => o.textContent),
  ).toEqual(["Low", "Normal", "High", "Urgent"]);

  root.queryClient.clear();
  await render(
    <TicketDialog
      ticket={makeTicket({ priority: "lowest" })}
      changing={false}
      onChange={vi.fn()}
      bots={[]}
      groups={[]}
      onClose={vi.fn()}
      onOpen={vi.fn()}
    />,
  );
  expect(document.querySelector<HTMLElement>('[id$="-priority"]')?.textContent).toBe("Lowest");
});
