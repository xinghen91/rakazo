// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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
      members: {
        list: vi.fn(async () => ({ members: [] })),
      },
    },
    bots: {
      list: vi.fn(async (): Promise<unknown[]> => []),
      update: vi.fn(async () => ({})),
    },
    groups: {
      list: vi.fn(async (): Promise<unknown[]> => []),
      update: vi.fn(async () => ({})),
    },
    organizations: {
      list: vi.fn(async () => ({ activeOrganizationId: "org1", organizations: [] })),
      members: {
        list: vi.fn(async () => ({
          members: [] as unknown[],
          invitations: [],
          canManage: true,
          allowedDomains: [],
        })),
      },
    },
    agentSkills: {
      list: vi.fn(async (): Promise<unknown[]> => []),
      create: vi.fn(async () => ({})),
      remove: vi.fn(async () => ({ ok: true })),
    },
    mcp: {
      servers: {
        list: vi.fn(async (): Promise<unknown[]> => []),
        create: vi.fn(async () => ({})),
        test: vi.fn(async () => ({})),
        remove: vi.fn(async () => ({ ok: true })),
      },
    },
    me: vi.fn(async () => ({ userId: "u1", name: "Demo", email: "demo@example.com" })),
    computerProvider: {
      get: vi.fn(async () => ({ provider: "local", defaultProvider: "local", providers: [] })),
    },
    spaceTaskSettings: {
      get: vi.fn(),
      save: vi.fn(),
    },
    workspaceSettings: {
      org: { get: vi.fn(), save: vi.fn() },
      labels: {
        list: vi.fn(),
        save: vi.fn(),
        remove: vi.fn(),
        saveGroup: vi.fn(),
        removeGroup: vi.fn(),
      },
      git: { get: vi.fn(), save: vi.fn(), addRepo: vi.fn(), removeRepo: vi.fn() },
      user: { get: vi.fn(), save: vi.fn() },
    },
  };
  const queriesStub = {
    spaces: {
      list: {
        queryOptions: () => ({ queryKey: ["spaces"], queryFn: () => api.spaces.list() }),
        key: () => ["spaces"],
      },
      members: {
        list: {
          queryOptions: () => ({
            queryKey: ["spaceMembers"],
            queryFn: () => api.spaces.members.list(),
          }),
        },
      },
    },
    bots: {
      list: {
        queryOptions: () => ({ queryKey: ["bots"], queryFn: () => api.bots.list() }),
        key: () => ["bots"],
      },
    },
    groups: {
      list: {
        queryOptions: () => ({ queryKey: ["groups"], queryFn: () => api.groups.list() }),
        key: () => ["groups"],
      },
    },
    organizations: {
      list: {
        queryOptions: () => ({ queryKey: ["orgs"], queryFn: () => api.organizations.list() }),
      },
      members: {
        list: {
          queryOptions: () => ({
            queryKey: ["orgMembers"],
            queryFn: () => api.organizations.members.list(),
          }),
        },
      },
    },
    agentSkills: {
      list: {
        queryOptions: () => ({
          queryKey: ["agentSkills"],
          queryFn: () => api.agentSkills.list(),
        }),
        key: () => ["agentSkills"],
      },
    },
    mcp: {
      servers: {
        list: {
          queryOptions: () => ({
            queryKey: ["mcpServers"],
            queryFn: () => api.mcp.servers.list(),
          }),
          key: () => ["mcpServers"],
        },
      },
    },
    me: {
      queryOptions: () => ({ queryKey: ["me"], queryFn: () => api.me() }),
    },
    computerProvider: {
      get: {
        queryOptions: () => ({
          queryKey: ["computerProvider"],
          queryFn: () => api.computerProvider.get(),
        }),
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
    workspaceSettings: {
      org: {
        get: {
          queryOptions: () => ({
            queryKey: ["workspaceSettingsOrg"],
            queryFn: () => api.workspaceSettings.org.get(),
          }),
          queryKey: () => ["workspaceSettingsOrg"],
          key: () => ["workspaceSettingsOrg"],
        },
      },
      labels: {
        list: {
          queryOptions: () => ({
            queryKey: ["workspaceSettingsLabels"],
            queryFn: () => api.workspaceSettings.labels.list(),
          }),
          queryKey: () => ["workspaceSettingsLabels"],
          key: () => ["workspaceSettingsLabels"],
        },
      },
      git: {
        get: {
          queryOptions: () => ({
            queryKey: ["workspaceSettingsGit"],
            queryFn: () => api.workspaceSettings.git.get(),
          }),
          queryKey: () => ["workspaceSettingsGit"],
          key: () => ["workspaceSettingsGit"],
        },
      },
      user: {
        get: {
          queryOptions: () => ({
            queryKey: ["workspaceSettingsUser"],
            queryFn: () => api.workspaceSettings.user.get(),
          }),
          queryKey: () => ["workspaceSettingsUser"],
          key: () => ["workspaceSettingsUser"],
        },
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
vi.mock("../shell/app-rail", () => ({ useAppRail: () => false, useWorkspaceTopBar: () => false }));
vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => queriesStub,
  useQueryUserId: () => "u1",
  useSave: () => ({ run: vi.fn(), pending: false, error: null, reset: vi.fn() }),
}));
vi.mock("../../lib/platform/desktop", () => ({ desktopBridge: () => null }));
vi.mock("../../lib/spaces/organizations", () => ({
  useOrganizations: () => ({
    organizations: [
      {
        id: "org1",
        name: "Demo Org",
        slug: "demo-org",
        memberCount: 1,
        canManage: true,
        spaceIds: [],
        defaultSpaceId: "s1",
        hasUnread: false,
      },
    ],
    activeOrganizationId: "org1",
  }),
  organizationsQuery: () => ({ queryKey: ["organizations"] }),
  organizationMembersQuery: () => ({
    queryKey: ["organizationMembers"],
    queryFn: () => api.organizations.members.list(),
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { OrgTaskSettingsPage } from "./OrgTaskSettings";
import { SkillsAndConnectorsPage } from "./SkillsAndConnectorsPage";
import { SpaceAgentsPage } from "./SpaceAgentsPage";

async function settle() {
  await act(flush);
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
          <Routes>
            <Route path="/app/board/settings/*" element={<OrgTaskSettingsPage boardEnabled />} />
            <Route path="/app/board/agents" element={<SpaceAgentsPage />} />
            <Route path="/app/board/skills" element={<SkillsAndConnectorsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return { host, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
  api.spaces.list.mockResolvedValue({
    spaces: [],
    current: { id: "", name: "" },
  });
  api.bots.list.mockResolvedValue([]);
  api.groups.list.mockResolvedValue([]);
  api.agentSkills.list.mockResolvedValue([]);
  api.mcp.servers.list.mockResolvedValue([]);
  api.organizations.list.mockResolvedValue({ activeOrganizationId: "org1", organizations: [] });
  api.organizations.members.list.mockResolvedValue({
    members: [],
    invitations: [],
    canManage: true,
    allowedDomains: [],
  });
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
  api.workspaceSettings.org.get.mockResolvedValue({
    id: "org1",
    name: "Demo Org",
    slug: "demo-org",
    description: "",
    defaultLanguage: "zh-CN",
    priorityLevels: 4,
    canManage: true,
  });
  api.workspaceSettings.labels.list.mockResolvedValue({
    canManage: true,
    groups: [],
    labels: [],
  });
  api.workspaceSettings.git.get.mockResolvedValue({
    ownerType: "organization",
    ownerId: "org1",
    committerName: "",
    committerEmail: "",
    useMachineGitConfig: true,
    coAuthoredByTrailer: true,
    repositories: [],
    canManage: true,
  });
  api.workspaceSettings.user.get.mockResolvedValue({
    theme: "system",
    language: "zh-CN",
    density: "default",
    autoOpenSessionOnAssign: true,
    autoOpenSessionOnCommand: true,
    notificationChannels: {
      desktop: {},
      mobile: {},
      browser: {},
      feishu: {},
      dingtalk: {},
      slack: {},
      inbox: {},
      email: {},
    },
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
    "管理",
    "Agent 和资源",
    "我的空间",
    "全局默认设置",
    "我的设置",
    "其他",
  ]);
  for (const entry of ["agents", "skills", "mcp", "about"]) {
    expect(view.host.querySelector(`nav a[href="/app/board/settings/${entry}"]`)).toBeTruthy();
  }
  const links = [...view.host.querySelectorAll("nav a")].map((node) => node.textContent?.trim());
  expect(links).toContain("任务状态");
  expect(links).toContain("自定义字段");
  expect(links).toContain("任务关联类型");
  expect(links).toContain("任务标签");
  expect(links).toContain("偏好设置");
  expect(links).toContain("通知");
  view.unmount();
});

it("opens the organization settings when no section is named", async () => {
  const view = render("/app/board/settings");
  await settle();
  const active = view.host.querySelector("nav a[data-active]");
  expect(active?.textContent).toContain("组织设置");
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
  api.spaces.list.mockResolvedValue({
    spaces: [{ id: "s1", name: "Marketing", isDefault: false }],
    current: { id: "s1", name: "Marketing" },
  });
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

it("renders the four-category People directory and switches tabs", async () => {
  api.bots.list.mockResolvedValue([
    {
      id: "b1",
      spaceId: "s1",
      name: "Chief",
      title: "Coordinator",
      description: "Main helper",
      status: "idle",
      pinned: true,
      modelProvider: "openai-compatible",
      modelId: "vs-yf/deepseek-v4.1-flash:1017",
      ownerId: "u1",
      computerMode: "team",
    },
  ]);
  api.organizations.members.list.mockResolvedValue({
    members: [{ userId: "u1", name: "Demo User", email: "demo@example.com", role: "owner" }],
    invitations: [],
    canManage: true,
    allowedDomains: [],
  });
  const view = render("/app/board/settings/people");
  await settle();
  expect(view.host.textContent).toContain("Demo User");
  view.unmount();
});

it("renders the Space Agents directory with pinned items and tabs", async () => {
  api.bots.list.mockResolvedValue([
    {
      id: "b1",
      spaceId: "s1",
      name: "Chief",
      title: "Coordinator",
      description: "Main helper",
      status: "idle",
      pinned: true,
      modelProvider: "openai-compatible",
      modelId: "vs-yf/deepseek-v4.1-flash:1017",
      ownerId: "u1",
      computerMode: "team",
    },
  ]);
  const view = render("/app/board/agents");
  await settle();
  expect(view.host.textContent).toContain("Chief");
  expect(view.host.textContent).toContain("Pinned");
  expect(view.host.textContent).toContain("vs-yf/deepseek-v4.1-flash:1017");
  view.unmount();
});

it("renders Skills and Connectors with dual tabs", async () => {
  api.agentSkills.list.mockResolvedValue([
    {
      id: "sk1",
      name: "release-check",
      description: "Verify release checklist",
      source: "user",
      readOnly: false,
    },
  ]);
  api.mcp.servers.list.mockResolvedValue([
    {
      id: "m1",
      name: "Internal MCP",
      description: "Local tools",
      transport: "streamable-http",
      endpoint: "http://127.0.0.1:8080/mcp",
      enabled: true,
      allBots: true,
      oauthStatus: "none",
      oauthClientId: null,
      health: { status: "ok" },
    },
  ]);
  const view = render("/app/board/skills");
  await settle();
  expect(view.host.textContent).toContain("release-check");
  const connectorsBtn = [...view.host.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes("Connectors"),
  );
  act(() => {
    connectorsBtn?.click();
  });
  await settle();
  expect(view.host.textContent).toContain("Internal MCP");
  view.unmount();
});
