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
      workflows: vi.fn(async () => ({ canManage: true, workflows: [] })),
    },
    spaces: { list: vi.fn(async () => ({ spaces: [] })) },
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
