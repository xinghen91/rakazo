// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrgTaskSettingsPage } from "../OrgTaskSettings";
import { WorkspaceShellLayout } from "../WorkspaceShellLayout";
import { MarketplacePage } from "./MarketplacePage";
import { marketplacePath, marketplaceReturn, marketVisit } from "./MarketplacePageLinks";

const current = { id: "a", name: "Alpha" };
const other = { id: "b", name: "Beta" };
const pack = {
  id: "Registry:https://github.com/example/analysis",
  name: "analysis",
  displayName: "Analysis",
  category: "Reporting",
  registry: "Registry",
  description: "Reports",
  keywords: ["metrics"],
  source: "repo",
  installedSource: "repo",
  domains: [],
  hasConnector: false,
};
let calls: { path: string; space: string | null; input: unknown }[];
let replies: Record<string, unknown>;
let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  calls = [];
  replies = {
    "spaces/list": { current, spaces: [current, other] },
    "bots/list": [{ id: "target", spaceId: "a", name: "Reviewer" }],
    "bots/templates": [
      {
        id: "report",
        version: 3,
        name: "Reporter",
        summary: "Review",
        instructions: "Read the report",
        description: "",
        routines: [],
        apps: [],
        skills: [],
        botId: null,
      },
    ],
    "bots/listArchived": [],
    "spaces/members/list": { members: [] },
    me: { spaceId: "a" },
    "models/list": [],
    "inbox/stats": { unread: 0 },
    "mcp/assignments/all": [],
    "spacePolicy/get": { canEdit: true },
    "marketplace/catalog": { entries: [pack], unavailableRegistries: [], skippedEntries: 0 },
    "agentSkills/list": [{ id: "local", name: "Review", description: "Metrics", source: "user" }],
    "capabilities/list": [],
    "capabilities/sourcePresets": [
      { id: "preset", name: "Reports", url: "https://example.org/mcp" },
    ],
    "mcp/servers/list": [],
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
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: body ? JSON.parse(body).json : undefined,
    });
    if (!Object.hasOwn(replies, path)) return new Response(null, { status: 404 });
    const data = await replies[path];
    return data instanceof Response ? data : Response.json({ json: data });
  });
});
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});
async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}
function Destination() {
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  return (
    <>
      <output>{JSON.stringify(state?.marketSelection)}</output>
      <data data-testid="dest-url">{`${pathname}${search}`}</data>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </>
  );
}
async function mount(search: string, real = false) {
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
        <MemoryRouter
          initialEntries={[search.startsWith("/") ? search : `${marketplacePath}?${search}`]}
        >
          <Routes>
            <Route path={marketplacePath} element={<MarketplacePage />} />
            <Route path="/app/board" element={<WorkspaceShellLayout />} />
            <Route
              path="/app/board/settings/*"
              element={real ? <OrgTaskSettingsPage boardEnabled={false} /> : <Destination />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  if (real)
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  await settle();
}
function action(name: string) {
  const link = [...document.querySelectorAll<HTMLAnchorElement>("li a")].find((item) =>
    item.closest("li")?.textContent?.includes(name),
  );
  if (!link) throw new Error(`Missing action for ${name} in ${document.body.textContent}`);
  return link;
}
async function click(label: string) {
  const element = [...document.querySelectorAll<HTMLElement>('button,[role="option"]')].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!element) throw new Error(`Missing control ${label} in ${document.body.textContent}`);
  await act(async () => element.click());
  await settle();
}
async function search(value: string) {
  const input = document.querySelector<HTMLInputElement>("input[type=search]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

it("scopes navigation, restores the filtered row on back and clears the agent only on confirmed space change", async () => {
  await mount("spaceId=a&agentId=target&from=/app/board/settings/agents&q=report&sort=name");
  const link = action("Reporter");
  const url = new URL(link.href);
  expect(url.pathname).toBe("/app/board/settings/agents");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    template: "report",
    agentId: "target",
    spaceId: "a",
    market: "agents",
  });
  const back = url.searchParams.get("returnTo");
  expect(marketplaceReturn(back, "a")).toBe(back);
  expect(back).toContain("q=report&sort=name");
  expect(marketplaceReturn(back, "b")).toBeNull();
  document.querySelector("main")!.scrollTop = 70;
  await act(async () => link.click());
  await click("Back");
  expect(document.activeElement).toBe(action("Reporter"));
  expect(document.querySelector("main")!.scrollTop).toBe(70);
  await click("目标空间");
  await click("Beta");
  expect(document.querySelector("li a")).toBeNull();
  expect(calls.some((call) => call.space === "b")).toBe(false);
  await click("确认切换");
  const next = new URL(action("Reporter").href);
  expect(next.searchParams.get("spaceId")).toBe("b");
  expect(next.href).not.toContain("agentId");
  expect(
    calls
      .filter((call) => call.space === "b")
      .map((call) => call.path)
      .sort(),
  ).toEqual(["bots/templates", "spacePolicy/get"]);
  expect(document.querySelector("header a")?.getAttribute("href")).toBe(
    "/app/board/settings/agents?spaceId=b",
  );
});

it("rejects ambiguous spaces, unsafe returns and unverified targets", async () => {
  for (const path of [
    "//example.org",
    `${marketplacePath}?spaceId=a&spaceId=b`,
    `${marketplacePath}?spaceId=a#fragment`,
  ])
    expect(marketplaceReturn(path, "a")).toBeNull();
  await mount("spaceId=a&spaceId=b&from=//example.org");
  expect(calls.map((call) => call.path)).toEqual(["spaces/list"]);
  await click("使用当前空间");
  expect(document.querySelector("header a")?.getAttribute("href")).toBe("/app");
  expect(action("Reporter").href).not.toContain("example.org");
});
it("keeps foreign agent choices blocked across edits and respects creation policy", async () => {
  replies["spacePolicy/get"] = { canEdit: false, membersCreateBots: false };
  await mount("spaceId=b&agentId=target");
  await search("report");
  expect(document.body.textContent).toContain("无法核实目标 Agent");
  await click("清除选择");
  expect(document.body.textContent).toContain("请联系空间所有者");
  expect(document.querySelector("li a")).toBeNull();
});
it("preserves source filters, reconciles installed packs after retry and searches externally only on request", async () => {
  replies["capabilities/list"] = new Response(null, { status: 500 });
  replies["marketplace/skillDirectorySearch"] = {
    results: [
      {
        id: "extra",
        name: "Extra",
        repository: "example/extra",
        source: "https://github.com/example/extra",
      },
      { id: "dup", name: "Duplicate", source: "repo" },
    ],
  };
  await mount("type=skills&spaceId=b&source=Registry");
  await search("metrics");
  expect(document.body.textContent).not.toContain("Review");
  expect(action("Analysis").closest("li")?.textContent).toContain("安装状态待核实");
  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed",
      source: "REPO",
      version: "1.2",
      config: { skills: [{ name: "report", description: "Reports" }] },
    },
  ];
  await click("重试");
  expect(new URL(action("Analysis").href).searchParams.get("install")).toBe("installed");
  expect(action("Analysis").closest("li")?.textContent).toContain("1.2");
  await click("来源");
  await click("全部来源");
  expect(new URL(action("Review").href).searchParams.get("skill")).toBe("local");
  expect(calls.some((call) => call.path.includes("DirectorySearch"))).toBe(false);
  await click("搜索外部技能目录");
  expect(calls.at(-1)).toMatchObject({
    path: "marketplace/skillDirectorySearch",
    space: "b",
    input: { query: "metrics" },
  });
  expect(document.body.textContent).not.toContain("Duplicate");
  expect(action("Extra").href).not.toContain("github.com");
  await search("something else");
  expect(document.body.textContent).not.toContain("Extra");
  expect(calls.filter((call) => call.path.includes("DirectorySearch"))).toHaveLength(1);
});
it("opens existing MCP connections by id, deduplicates presets and never forwards endpoint URLs", async () => {
  replies["mcp/servers/list"] = [
    {
      id: "existing",
      name: "Report server",
      enabled: false,
      health: { status: "unknown" },
      oauthStatus: "none",
      endpoint: "https://example.org/mcp",
    },
  ];
  replies["capabilities/catalogSearch"] = {
    enabled: true,
    results: [
      {
        name: "Remote",
        surfaces: [{ kind: "mcp", source: "https://catalog.example.org/mcp", auth: null }],
      },
    ],
  };
  await mount("type=skills&spaceId=a&q=report");
  await click("MCP");
  const url = new URL(action("Report server").href);
  expect(url.pathname).toBe("/app/board/settings/mcp");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    market: "mcp",
    server: "existing",
    spaceId: "a",
  });
  expect(document.querySelectorAll("li a")).toHaveLength(1);
  expect(calls.some((call) => call.path.includes("catalogSearch"))).toBe(false);
  await click("搜索公共 MCP 目录");
  expect(calls.at(-1)).toMatchObject({
    path: "capabilities/catalogSearch",
    space: "a",
    input: { query: "report", usePublicCatalog: true },
  });
  expect(action("Remote").href).not.toContain("example.org");
  expect(calls.every((call) => Object.hasOwn(replies, call.path))).toBe(true);
});

it("keeps repository hints out of shareable URLs and filters using the real registry", async () => {
  await mount(
    "type=skills&spaceId=b&q=registry&status=available&from=/app/board/skills&returnTo=//example.org",
  );
  const link = action("Analysis");
  expect(link.href).not.toContain("github.com");
  expect(link.href).not.toContain("example.org");
  expect(document.querySelectorAll("li a")).toHaveLength(1);
  await act(async () => link.click());
  expect(JSON.parse(document.querySelector("output")!.textContent!)).toEqual({
    spaceId: "b",
    pack: pack.id,
  });
});
it("does not load a directory for an unknown space or silently enable external search after a failure", async () => {
  await mount("type=mcp&spaceId=missing&q=reports");
  expect(calls.map((call) => call.path)).toEqual(["spaces/list"]);
  await click("使用当前空间");
  expect(calls.some((call) => call.path === "capabilities/catalogSearch")).toBe(false);
  replies["capabilities/catalogSearch"] = { enabled: false, results: [] };
  await click("搜索公共 MCP 目录");
  expect(document.body.textContent).toContain("公共 MCP 目录暂不可用");
  expect(new URL(action("Reports").href).searchParams.get("preset")).toBe("preset");
  expect(document.querySelectorAll("li a")).toHaveLength(1);
});

it("pins an implicit space in history even if the active workspace changes while away", async () => {
  await mount("type=skills&category=Reporting");
  const link = action("Analysis");
  expect(new URL(link.href).searchParams.get("spaceId")).toBe("a");
  expect(document.querySelectorAll("li a")).toHaveLength(1);
  await act(async () => link.click());
  replies["spaces/list"] = { current: other, spaces: [current, other] };
  await click("Back");
  expect(new URL(action("Analysis").href).searchParams.get("spaceId")).toBe("a");
  expect(
    calls.filter((call) => call.path === "marketplace/catalog").map((call) => call.space),
  ).toEqual(["a", "a"]);
});

async function follow(link: Element | null) {
  expect(link).toBeInstanceOf(HTMLAnchorElement);
  await act(async () => {
    (link as HTMLAnchorElement).click();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await settle();
}
function backToMarket() {
  return follow(
    document.querySelector('[role=dialog] a[href^="/app/board/marketplace"]') ??
      document.querySelector(".org-settings-topbar a"),
  );
}

it("opens the home link, reviews the actual template in settings with board disabled and returns focus", async () => {
  await mount("/app/board", true);
  await follow(document.querySelector('nav a[href^="/app/board/marketplace"]'));
  expect(document.querySelector("header a")?.getAttribute("href")).toBe("/app/board");
  await search("report");
  await follow(action("Reporter"));
  expect(document.querySelector<HTMLInputElement>("[role=dialog] input")?.value).toBe("Reporter");
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Alpha");
  expect(calls.some((call) => call.path === "bots/createFromTemplate")).toBe(false);
  await backToMarket();
  expect(document.activeElement).toBe(action("Reporter"));
  expect(document.querySelector<HTMLInputElement>("input[type=search]")?.value).toBe("report");
});
it("starts from scoped Skill settings and requires a review and explicit add before the pinned install", async () => {
  replies["agentSkills/list"] = [];
  const preview = {
    name: "Analysis",
    version: "1",
    description: "Reports",
    keywords: [],
    mcpServers: [],
    skills: [{ name: "Reports", description: "Metrics" }],
    skipped: [],
    digest: `sha256:${"b".repeat(64)}`,
    pinnedSource: `https://github.com/example/analysis@${"a".repeat(40)}`,
  };
  replies["capabilities/pluginPreview"] = preview;
  replies.me = { spaceId: other.id, userId: "reviewer" };
  replies["capabilities/installSkills"] = new Response(null, { status: 409 });
  await mount("/app/board/settings/skills?spaceId=b", true);
  const nav = document.querySelector<HTMLAnchorElement>('nav a[href^="/app/board/marketplace"]')!;
  const entry = document.querySelector<HTMLAnchorElement>(
    "[data-testid=skill-management] header a",
  )!;
  expect(entry.href).toBe(nav.href);
  await follow(entry);
  expect(new URL(action("Analysis").href).searchParams.get("spaceId")).toBe("b");
  await follow(action("Analysis"));
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Registry");
  expect(calls.some((call) => call.path === "capabilities/pluginPreview")).toBe(false);
  await click("预览技能和权限");
  expect(calls.filter((call) => call.path === "capabilities/pluginPreview")).toEqual([
    { path: "capabilities/pluginPreview", space: "b", input: { source: pack.source } },
  ]);
  const writes = () => calls.filter((call) => call.path.startsWith("capabilities/install"));
  expect(writes()).toEqual([]);
  await click("Add");
  expect(writes()).toEqual([]);
  const review = document.querySelector('[role="alertdialog"]')?.textContent;
  expect(review).toContain("Beta");
  expect(review).toContain("无人获权");
  await click("确认安装");
  expect(writes()).toEqual([
    {
      path: "capabilities/installSkills",
      space: "b",
      input: {
        name: preview.name,
        source: preview.pinnedSource,
        pluginDigest: preview.digest,
        botIds: [],
        requestId: expect.any(String),
      },
    },
  ]);
  expect(document.querySelector("[data-testid=plugin-detail] [role=alert]")).toBeTruthy();
  await backToMarket();
  expect(document.activeElement).toBe(action("Analysis"));
});
it("rejects cross-space return targets without opening a template", async () => {
  const query = new URLSearchParams({
    spaceId: "a",
    market: "agents",
    template: "report",
    returnTo: `${marketplacePath}?spaceId=b&type=agents`,
  });
  await mount(`/app/board/settings/agents?${query}`, true);
  expect(document.querySelector("[data-testid=agent-management]")).toBeTruthy();
  expect(document.querySelector(".org-settings-topbar a")).toBeNull();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(calls.some((call) => call.path === "bots/templates")).toBe(false);
  await follow(document.querySelector("[data-testid=agent-management] header a"));
  expect(new URL(action("Reporter").href).searchParams.get("spaceId")).toBe("a");
});
it("keeps the validated return in MCP settings without connecting", async () => {
  await mount("type=mcp&spaceId=b&q=report", true);
  await follow(action("Reports"));
  expect(document.querySelector(".org-settings-topbar a")).toBeTruthy();
  expect(calls.some((call) => call.path === "mcp/servers/list" && call.space === "b")).toBe(true);
  await backToMarket();
  expect(document.activeElement).toBe(action("Reports"));
});

it("reviews an external hit from the scoped cache and restores it without another directory request", async () => {
  replies["agentSkills/list"] = [];
  replies["marketplace/skillDirectorySearch"] = {
    results: [
      {
        id: "extra",
        name: "Extra",
        repository: "example/extra",
        source: "https://github.com/example/extra",
      },
    ],
  };
  await mount("spaceId=b&type=skills&q=extra", true);
  await click("搜索外部技能目录");
  await follow(action("Extra"));
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("example/extra");
  await backToMarket();
  expect(document.activeElement).toBe(action("Extra"));
  expect(calls.filter((call) => call.path === "marketplace/skillDirectorySearch")).toHaveLength(1);
  expect(calls.some((call) => call.path === "capabilities/pluginPreview")).toBe(false);
});
it("preselects only the validated agent in the real skill assignment dialog without granting access", async () => {
  const skill = {
    id: "local",
    name: "Review",
    description: "Metrics",
    source: "user",
    readOnly: false,
    content: "---\nname: Review\ndescription: Metrics\n---\nReview tasks",
    availability: { allSpaces: false, spaceIds: ["a"] },
  };
  replies["agentSkills/list"] = [skill];
  replies["agentSkills/get"] = skill;
  replies["agentSkills/assignment"] = {
    skillId: "local",
    mode: "inherit",
    botIds: [],
    revision: 0,
    agents: [
      { id: "target", name: "Reviewer" },
      { id: "second", name: "Author" },
    ],
  };
  replies["bots/list"] = [
    {
      id: "target",
      spaceId: "a",
      name: "Reviewer",
      status: "idle",
      color: "blue",
      conversationMode: "shared",
    },
  ];
  await mount("/app/board/settings/agents?spaceId=a", true);
  await click("Profile of Reviewer");
  await follow(document.querySelector('[role=dialog] a[href^="/app/board/marketplace"]'));
  expect(new URL(action("Review").href).searchParams.get("agentId")).toBe("target");
  await follow(action("Review"));
  await click("Agent 授权");
  const dialog = document.querySelector('[data-testid="skill-assignment"]');
  expect(dialog?.textContent).toContain("Reviewer");
  expect(
    [...dialog!.querySelectorAll('[role="checkbox"]')].map((item) =>
      item.getAttribute("aria-checked"),
    ),
  ).toEqual(["true", "false"]);
  expect(calls.some((call) => call.path === "agentSkills/assign")).toBe(false);
  await click("Close");
  await backToMarket();
  await follow(document.querySelector("[data-testid=marketplace] header a"));
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Reviewer");
});

it("submits the reviewed template version once and stays on failure until the user returns", async () => {
  replies["bots/createFromTemplate"] = new Response(null, { status: 409 });
  await mount("type=agents&spaceId=b&q=report", true);
  await follow(action("Reporter"));
  await click("Create agent from template");
  expect(calls.filter((call) => call.path === "bots/createFromTemplate")).toEqual([
    {
      path: "bots/createFromTemplate",
      space: "b",
      input: { templateId: "report", version: 3, name: "Reporter" },
    },
  ]);
  expect(document.querySelector("[role=dialog] [role=alert]")).toBeTruthy();
  await backToMarket();
  expect(document.activeElement).toBe(action("Reporter"));
});

it("loads the reviewed catalog for the chosen space only when opened", async () => {
  replies["assets/catalog"] = { items: [], nextCursor: null };
  replies["assets/references"] = { items: [], nextCursor: null };
  await mount("spaceId=b");
  const requests = () => calls.filter((call) => call.path === "assets/catalog");
  expect(requests()).toEqual([]);
  const refs = () => calls.filter((call) => call.path === "assets/references");
  expect(refs()).toEqual([]);
  await click("公共资产");
  expect(refs()).toEqual([{ path: "assets/references", space: "b", input: { limit: 12 } }]);
  expect(document.body.textContent).toContain("Beta");
  expect(document.body.textContent).toContain("知识、经验、记忆");
  expect(document.body.textContent).toContain("我的引用与订阅");
  expect(requests()).toEqual([{ path: "assets/catalog", space: "b", input: { limit: 12 } }]);
  expect(document.body.textContent).toContain("暂无可查看的已发布资产");
  await click("收起公共资产");
  expect(document.body.textContent).not.toContain("我的引用与订阅");
  expect(document.body.textContent).not.toContain("暂无可查看的已发布资产");
});

it("validates MCP marketVisit context and rejects ambiguous multi-target links", () => {
  const back = `${marketplacePath}?type=mcp&spaceId=a&q=report`;
  const validServer = marketVisit(
    "mcp",
    "a",
    `?${new URLSearchParams({ spaceId: "a", market: "mcp", returnTo: back, server: "srv-1" })}`,
    null,
  );
  expect(validServer).toMatchObject({ back, server: "srv-1", query: "report" });

  const validPublic = marketVisit(
    "mcp",
    "a",
    `?${new URLSearchParams({ spaceId: "a", market: "mcp", returnTo: back })}`,
    { marketSelection: { spaceId: "a", publicMcp: "Remote" } },
  );
  expect(validPublic).toMatchObject({ back, publicMcp: "Remote", query: "report" });

  const ambiguous = marketVisit(
    "mcp",
    "a",
    `?${new URLSearchParams({
      spaceId: "a",
      market: "mcp",
      returnTo: back,
      server: "srv-1",
      preset: "preset-1",
    })}`,
    null,
  );
  expect(ambiguous).toBeUndefined();

  const crossSpaceHint = marketVisit(
    "mcp",
    "a",
    `?${new URLSearchParams({ spaceId: "a", market: "mcp", returnTo: back, preset: "preset-1" })}`,
    { marketSelection: { spaceId: "a", publicMcp: "Remote" } },
  );
  expect(crossSpaceHint).toBeUndefined();
});

it("displays version, source, lock status and permission notices across Agent, Skill and MCP resources", async () => {
  replies["bots/templates"] = [
    {
      id: "report",
      version: 3,
      name: "Reporter",
      summary: "Review",
      instructions: "Read the report",
      description: "Weekly reporting",
      routines: [],
      apps: ["github"],
      skills: [],
      botId: "existing-bot",
      community: true,
    },
  ];
  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "1.2",
      digest: `sha256:${"a".repeat(64)}`,
      organization: true,
      manageable: false,
      config: { skills: [{ name: "report", description: "Reports" }] },
    },
  ];
  replies["mcp/servers/list"] = [
    {
      id: "existing-mcp",
      name: "Inventory MCP",
      enabled: true,
      revision: 4,
      health: { status: "ok" },
      oauthStatus: "reconnect",
      endpoint: "https://inventory.example.org/mcp",
    },
  ];

  await mount("type=agents&spaceId=a");
  const agentRow = action("Reporter").closest("li")?.textContent ?? "";
  for (const text of [
    "社区模板",
    "模板版本 3",
    "已锁版（已有实例不自动覆盖）",
    "已安装（已有实例）",
    "权限提示：创建后需在配置页核对 1 项应用授权",
  ])
    expect(agentRow).toContain(text);

  await click("Skill");
  const skillRow = action("Analysis").closest("li")?.textContent ?? "";
  for (const text of [
    "Registry",
    "已装版本 1.2",
    "已锁版（摘要校验）",
    "权限提示：组织共享技能包，仅管理员可变更权限或升级",
  ])
    expect(skillRow).toContain(text);
  expect(skillRow).not.toContain("检查更新");
  expect(skillRow).not.toContain("aaaaaa");

  await click("MCP");
  const mcpRow = action("Inventory MCP").closest("li")?.textContent ?? "";
  for (const text of [
    "空间连接",
    "配置修订 r4",
    "已锁版（配置修订）",
    "权限变更或授权失效：需在 MCP 配置页重新审核并授权",
  ])
    expect(mcpRow).toContain(text);
});

it("clarifies existing instance vs new instance intent when recreating from an installed template and preserves the existing instance on conflict", async () => {
  replies["bots/templates"] = [
    {
      id: "report",
      version: 3,
      name: "Reporter",
      summary: "Review",
      instructions: "Read the report",
      description: "Weekly reporting",
      routines: [{ name: "Daily", prompt: "Check", crons: ["0 9 * * *"] }],
      apps: [],
      skills: [],
      botId: "existing-bot",
    },
  ];
  replies["bots/create"] = Response.json(
    { json: { defined: false, code: "CONFLICT", status: 409, message: "Name conflict" } },
    { status: 409 },
  );
  await mount("type=agents&spaceId=a");
  expect(new URL(action("Reporter").href).searchParams.get("bot")).toBe("existing-bot");
  await click("另建新实例");

  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog).toBeTruthy();
  expect(dialog?.textContent).toContain("当前空间已有此模板实例");
  expect(dialog?.textContent).toContain("避免误重复创建");
  expect(dialog?.querySelector('a[href*="bot=existing-bot"]')).toBeTruthy();

  const confirmButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (item) => item.textContent?.trim() === "确认另建新实例",
    )!;
  expect(confirmButton().disabled).toBe(true);

  const nameInput = document.querySelector<HTMLInputElement>('[role="alertdialog"] input')!;
  async function typeName(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        nameInput,
        value,
      );
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
  }

  await typeName("Reporter");
  expect(confirmButton().disabled).toBe(true);
  expect(dialog?.textContent).toContain("请使用与模板默认名称不同的实例名");

  await typeName("Reporter 2");
  expect(confirmButton().disabled).toBe(false);

  await click("确认另建新实例");
  const firstCreate = calls.filter((call) => call.path === "bots/create");
  expect(firstCreate).toHaveLength(1);
  expect(firstCreate[0]).toMatchObject({
    path: "bots/create",
    space: "a",
    input: {
      name: "Reporter 2",
      description: "Weekly reporting",
      instructions: "Read the report",
      spawnKey: expect.stringContaining("template-copy:report:v3:"),
    },
  });
  const firstSpawnKey = (firstCreate[0]!.input as { spawnKey: string }).spawnKey;
  expect(dialog?.textContent).toContain("已保留已有实例正常运行");

  await click("重新检查");
  expect(calls.filter((call) => call.path === "bots/templates").length).toBeGreaterThanOrEqual(2);

  replies["bots/create"] = {
    id: "new-bot-id",
    spaceId: "a",
    name: "Reporter 2",
  };
  const button = confirmButton();
  await act(async () => {
    button.click();
    button.click();
  });
  await settle();

  const allCreates = calls.filter((call) => call.path === "bots/create");
  expect(allCreates).toHaveLength(2);
  expect((allCreates[1]!.input as { spawnKey: string }).spawnKey).toBe(firstSpawnKey);
  const destUrl = document.querySelector('[data-testid="dest-url"]')?.textContent ?? "";
  expect(destUrl).toContain("/app/board/settings/agents?");
  expect(destUrl).toContain("spaceId=a");
  expect(destUrl).toContain("bot=new-bot-id");
  expect(destUrl).toContain("returnTo=");
});

it("requires permission re-review before upgrading, preserves the old version on conflict and supports re-checking", async () => {
  const oldDigest = `sha256:${"a".repeat(64)}`;
  const newDigest = `sha256:${"b".repeat(64)}`;
  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "1.2",
      digest: oldDigest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  replies["capabilities/pluginPreview"] = {
    format: "agent-plugins",
    name: "Analysis",
    version: "2.0",
    description: "Reports v2",
    author: null,
    homepage: null,
    repository: null,
    license: null,
    keywords: [],
    resolvedSha: "c".repeat(40),
    pinnedSource: `https://github.com/example/analysis@${"c".repeat(40)}`,
    installedSource: "repo",
    digest: newDigest,
    skills: [
      { name: "report", description: "Reports" },
      { name: "audit", description: "Audit checks" },
    ],
    mcpServers: [
      {
        name: "Audit MCP",
        transport: "streamable_http",
        endpoint: "https://audit.example.org/mcp",
        staticHeaderKeys: [],
        oauthClientRequired: true,
      },
    ],
    skipped: [],
  };
  replies["capabilities/upgrade"] = Response.json(
    { json: { defined: false, code: "CONFLICT", status: 409, message: "Version conflict" } },
    { status: 409 },
  );

  await mount("type=skills&spaceId=a");
  await click("检查更新");
  expect(calls.filter((call) => call.path === "capabilities/pluginPreview")).toEqual([
    { path: "capabilities/pluginPreview", space: "a", input: { source: "repo" } },
  ]);

  const rowText = () => action("Analysis").closest("li")?.textContent ?? "";
  for (const text of [
    "检测到新版本：1.2 → 2.0",
    "权限变更需重审",
    "新增技能（audit）",
    "新增 MCP 连接（1 项）",
    "需核对 OAuth 或凭据请求头授权",
  ])
    expect(rowText()).toContain(text);

  const upgradeButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "确认升级",
    )!;
  expect(upgradeButton().disabled).toBe(true);
  await click("确认升级");
  expect(calls.filter((call) => call.path === "capabilities/upgrade")).toHaveLength(0);

  const checkbox = document.querySelector<HTMLElement>('[role="checkbox"]')!;
  await act(async () => checkbox.click());
  await settle();
  expect(upgradeButton().disabled).toBe(false);

  await click("确认升级");
  const upgradeCalls = calls.filter((call) => call.path === "capabilities/upgrade");
  expect(upgradeCalls).toHaveLength(1);
  expect(calls.filter((call) => call.path === "capabilities/install")).toHaveLength(0);
  expect(upgradeCalls[0]).toMatchObject({
    path: "capabilities/upgrade",
    space: "a",
    input: {
      installId: "installed-pack",
      expectedDigest: oldDigest,
      expectedVersion: "1.2",
      targetSource: `https://github.com/example/analysis@${"c".repeat(40)}`,
      targetDigest: newDigest,
      approvedPermissionChanges: true,
      parts: ["skills"],
      requestId: expect.stringMatching(/^upgrade:installed-pack:/),
    },
  });
  expect(rowText()).toContain("升级发生版本冲突");
  expect(rowText()).toContain("已保留旧版本正常运行（1.2）");
  expect(upgradeButton().disabled).toBe(true);

  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "2.0",
      digest: newDigest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  await click("重新检查");
  expect(calls.filter((call) => call.path === "capabilities/pluginPreview")).toHaveLength(2);
  expect(rowText()).toContain("当前已是最新版本（2.0），已锁版正常运行");
});

it("keeps the old version running when update check fails and recovers on re-check", async () => {
  const digest = `sha256:${"d".repeat(64)}`;
  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "1.2",
      digest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  replies["capabilities/pluginPreview"] = new Response(null, { status: 500 });

  await mount("type=skills&spaceId=a");
  await click("检查更新");
  const rowText = () => action("Analysis").closest("li")?.textContent ?? "";
  expect(rowText()).toContain("检查更新失败");
  expect(rowText()).toContain("已保留旧版本正常运行（1.2）");

  replies["capabilities/pluginPreview"] = {
    format: "agent-plugins",
    name: "Analysis",
    version: "1.2",
    description: "Reports",
    author: null,
    homepage: null,
    repository: null,
    license: null,
    keywords: [],
    resolvedSha: "e".repeat(40),
    digest,
    skills: [{ name: "report", description: "Reports" }],
    mcpServers: [],
    skipped: [],
  };
  await click("重新检查");
  expect(rowText()).toContain("当前已是最新版本（1.2），已锁版正常运行");
});

it("upgrades via capabilities.upgrade and rolls back to the previous stable revision via capabilities.rollback", async () => {
  const oldDigest = `sha256:${"a".repeat(64)}`;
  const newDigest = `sha256:${"b".repeat(64)}`;
  const shaV2 = "b".repeat(40);
  const previousRevisionId = "rev_1234567890abcdef";

  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "1.2",
      digest: oldDigest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  replies["capabilities/pluginPreview"] = {
    format: "agent-plugins",
    name: "Analysis",
    version: "2.0",
    description: "Reports v2",
    author: null,
    homepage: null,
    repository: null,
    license: null,
    keywords: [],
    resolvedSha: shaV2,
    pinnedSource: `https://github.com/example/analysis@${shaV2}`,
    installedSource: "repo",
    digest: newDigest,
    skills: [
      { name: "report", description: "Reports" },
      { name: "audit", description: "Audit checks" },
    ],
    mcpServers: [],
    skipped: [],
  };
  replies["capabilities/upgrade"] = {
    install: {
      id: "installed-pack",
      kind: "plugin",
      name: "Analysis",
      source: "repo",
      version: "2.0",
      digest: newDigest,
      secretConfigured: false,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
      createdAt: new Date(0).toISOString(),
    },
    previousRevisionId,
    upgraded: true,
  };
  replies["capabilities/rollback"] = {
    install: {
      id: "installed-pack",
      kind: "plugin",
      name: "Analysis",
      source: "repo",
      version: "1.2",
      digest: oldDigest,
      secretConfigured: false,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
      createdAt: new Date(0).toISOString(),
    },
    rolledBackFromDigest: newDigest,
  };

  await mount("type=skills&spaceId=a");
  await click("检查更新");

  const rowText = () => action("Analysis").closest("li")?.textContent ?? "";
  expect(rowText()).toContain("检测到新版本：1.2 → 2.0");
  const checkbox = document.querySelector<HTMLElement>('[role="checkbox"]')!;
  await act(async () => checkbox.click());
  await settle();

  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "2.0",
      digest: newDigest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  const listCallsBeforeUpgrade = calls.filter((call) => call.path === "capabilities/list").length;
  await click("确认升级");

  const upgradeCalls = calls.filter((call) => call.path === "capabilities/upgrade");
  expect(upgradeCalls).toHaveLength(1);
  expect(calls.filter((call) => call.path === "capabilities/install")).toHaveLength(0);
  expect(upgradeCalls[0]).toMatchObject({
    path: "capabilities/upgrade",
    space: "a",
    input: {
      installId: "installed-pack",
      expectedDigest: oldDigest,
      expectedVersion: "1.2",
      targetSource: `https://github.com/example/analysis@${shaV2}`,
      targetDigest: newDigest,
      approvedPermissionChanges: true,
      parts: ["skills"],
      requestId: expect.stringMatching(/^upgrade:installed-pack:/),
    },
  });
  expect(calls.filter((call) => call.path === "capabilities/list").length).toBeGreaterThan(
    listCallsBeforeUpgrade,
  );
  expect(rowText()).toContain("已升级至版本 2.0 并更新锁版");
  expect(rowText()).toContain("回退到上一版本");

  replies["capabilities/list"] = [
    {
      kind: "plugin",
      name: "Analysis",
      id: "installed-pack",
      source: "repo",
      version: "1.2",
      digest: oldDigest,
      config: { skills: [{ name: "report", description: "Reports" }], parts: ["skills"] },
    },
  ];
  const listCallsBeforeRollback = calls.filter((call) => call.path === "capabilities/list").length;
  await click("回退到上一版本");

  const rollbackCalls = calls.filter((call) => call.path === "capabilities/rollback");
  expect(rollbackCalls).toHaveLength(1);
  expect(rollbackCalls[0]).toMatchObject({
    path: "capabilities/rollback",
    space: "a",
    input: {
      installId: "installed-pack",
      targetRevisionId: previousRevisionId,
      expectedDigest: newDigest,
      requestId: expect.stringMatching(/^rollback:installed-pack:/),
    },
  });
  expect(calls.filter((call) => call.path === "capabilities/list").length).toBeGreaterThan(
    listCallsBeforeRollback,
  );
  expect(rowText()).toContain("已回退到稳定版本，未恢复已撤销权限（1.2）");
});
