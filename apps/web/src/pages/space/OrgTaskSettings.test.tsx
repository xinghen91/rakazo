// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const { api, queriesStub } = vi.hoisted(() => {
  const api = {
    boards: {
      taskStatuses: vi.fn(),
      customFields: vi.fn(async () => ({ canManage: true, fields: [] })),
      linkTypes: vi.fn(async () => ({ canManage: true, linkTypes: [] })),
      workflows: vi.fn(),
    },
    spaces: {
      list: vi.fn(async () => ({
        spaces: [] as { id: string; name: string; isDefault: boolean }[],
        current: { id: "", name: "" },
      })),
    },
    spaceTaskSettings: {
      get: vi.fn(),
      save: vi.fn(),
    },
  };
  const queriesStub = {
    spaces: {
      list: {
        queryOptions: () => ({ queryKey: ["spaces"], queryFn: () => api.spaces.list() }),
      },
    },
    boards: {
      taskStatuses: {
        queryOptions: () => ({
          queryKey: ["taskStatuses"],
          queryFn: () => api.boards.taskStatuses(),
        }),
        key: () => ["taskStatuses"],
      },
      workflows: {
        queryOptions: () => ({ queryKey: ["workflows"], queryFn: () => api.boards.workflows() }),
        key: () => ["workflows"],
      },
      customFields: {
        queryOptions: () => ({
          queryKey: ["customFields"],
          queryFn: () => api.boards.customFields(),
        }),
        key: () => ["customFields"],
      },
      linkTypes: {
        queryOptions: () => ({
          queryKey: ["linkTypes"],
          queryFn: () => api.boards.linkTypes(),
        }),
        key: () => ["linkTypes"],
      },
    },
    tickets: { list: { queryOptions: () => ({ queryKey: ["tickets"] }), key: () => ["tickets"] } },
    spaceTaskSettings: {
      get: {
        queryOptions: () => ({
          queryKey: ["spaceTaskSettings"],
          queryFn: () => api.spaceTaskSettings.get(),
        }),
        key: () => ["spaceTaskSettings"],
      },
    },
  };
  return { api, queriesStub };
});

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../../components/WindowChrome", () => ({ WindowChrome: () => null }));
vi.mock("../shell/app-rail", () => ({ useAppRail: () => false }));
vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => queriesStub,
  useSave: () => ({ run: vi.fn(), pending: false, error: null, reset: vi.fn() }),
}));
vi.mock("../../lib/platform/desktop", () => ({ desktopBridge: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { OrgTaskSettingsPage } from "./OrgTaskSettings";

async function settle() {
  await act(flush);
}

function render(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <OrgTaskSettingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return { host, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
  api.boards.taskStatuses.mockResolvedValue({ canManage: true, statuses: [] });
  api.boards.workflows.mockResolvedValue({
    canManage: true,
    workflows: [] as {
      id: string;
      name: string;
      description: string;
      active: boolean;
      isDefault: boolean;
      defaultStage: string;
      stages: { key: string; name: string; category: string }[];
      fields: { key: string; name: string; kind: string; required: boolean }[];
    }[],
  });
  api.spaceTaskSettings.get.mockResolvedValue({
    identifier: null,
    purpose: "",
    isPublic: true,
    triageEnabled: false,
    allowMultipleAssignees: false,
    estimateUnit: "hour",
    sprintEnabled: false,
    sprintMode: "manual",
    sprintLengthDays: 14,
    sprintCooldownDays: 14,
    sprintAutoCreate: 2,
    sprintStartWeekday: 1,
    canManage: true,
  });
});

it("groups the settings sections the way HiFox does", async () => {
  const view = render("/app/board/settings/statuses");
  await settle();
  const groupLabels = [...view.host.querySelectorAll(".org-settings-group-label")].map(
    (node) => node.textContent,
  );
  expect(groupLabels).toEqual([
    "Management",
    "Agents and resources",
    "Global defaults",
    "My settings",
  ]);
  const links = [...view.host.querySelectorAll("nav a")].map((node) => node.textContent?.trim());
  expect(links).toContain("Task statuses");
  expect(links).toContain("Custom fields");
  expect(links).toContain("Link types");
  view.unmount();
});

it("opens the status section when no section is named", async () => {
  const view = render("/app/board/settings");
  await settle();
  const active = view.host.querySelector("nav a[data-active]");
  expect(active?.textContent).toContain("Task statuses");
  view.unmount();
});

it("renders the link types section on its own route", async () => {
  const view = render("/app/board/settings/links");
  await settle();
  expect(api.boards.linkTypes).toHaveBeenCalled();
  expect(api.boards.taskStatuses).not.toHaveBeenCalled();
  view.unmount();
});

it("lists every Space on the Spaces section", async () => {
  api.spaces.list.mockResolvedValue({
    spaces: [
      { id: "s1", name: "Marketing", isDefault: false },
      { id: "s2", name: "Engineering", isDefault: true },
    ],
    current: { id: "s1", name: "Marketing" },
  });
  const view = render("/app/board/settings/spaces");
  await settle();
  const links = [...view.host.querySelectorAll("a")].map((node) => node.textContent);
  expect(links.some((text) => text?.includes("Marketing"))).toBe(true);
  expect(links.some((text) => text?.includes("Engineering"))).toBe(true);
  view.unmount();
});

it("opens a Space's task settings from its route", async () => {
  const view = render("/app/board/settings/spaces/s1/general");
  await settle();
  expect(view.host.textContent).toContain("Identifier");
  expect(view.host.textContent).toContain("Estimate unit");
  view.unmount();
});

it("shows task types with their status and field counts", async () => {
  api.boards.workflows.mockResolvedValue({
    canManage: true,
    workflows: [
      {
        id: "w1",
        name: "Bug",
        description: "A defect",
        active: true,
        isDefault: true,
        defaultStage: "status_todo",
        stages: [
          { key: "status_todo", name: "Todo", category: "todo" },
          { key: "status_done", name: "Done", category: "done" },
        ],
        fields: [{ key: "priority", name: "Priority", kind: "select", required: false }],
      },
    ],
  });
  const view = render("/app/board/settings/types");
  await settle();
  expect(view.host.textContent).toContain("Bug");
  expect(view.host.textContent).toContain("2 statuses");
  expect(view.host.textContent).toContain("Recommended");
  view.unmount();
});

it("groups task statuses under their HiFox category", async () => {
  const status = (id: string, name: string, category: string) => ({
    id,
    name,
    category,
    color: "#3d5afe",
    description: "",
    isDefault: false,
    archivedAt: null,
    typeUsageCount: 2,
    spaceUsage: [],
  });
  api.boards.taskStatuses.mockResolvedValue({
    canManage: true,
    statuses: [
      status("s1", "Todo", "unstarted"),
      status("s2", "In progress", "started"),
      status("s3", "Done", "completed"),
    ],
  });
  const view = render("/app/board/settings/statuses");
  await settle();
  const sections = [...view.host.querySelectorAll("section")].map((node) => ({
    title: node.querySelector("h3")?.textContent,
    rows: [...node.querySelectorAll("li")].map((row) => row.textContent),
  }));
  expect(sections.map((section) => section.title)).toEqual([
    "Triage",
    "Backlog",
    "Unstarted",
    "In progress",
    "Completed",
    "Canceled",
    "Duplicate",
  ]);
  expect(sections.find((section) => section.title === "Unstarted")?.rows[0]).toContain("Todo");
  expect(sections.find((section) => section.title === "In progress")?.rows[0]).toContain(
    "In progress",
  );
  view.unmount();
});
