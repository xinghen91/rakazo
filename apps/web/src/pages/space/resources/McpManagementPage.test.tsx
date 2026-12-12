// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { McpManagementPage } from "./McpManagementPage";

const spaceId = "space-x";
const server = {
  id: "inventory",
  spaceId,
  name: "Inventory",
  slug: "warehouse",
  description: "Warehouse stock",
  enabled: true,
  allBots: false,
  manageable: true,
  transport: "streamable_http",
  endpoint: "https://inventory.example.test/mcp",
  headerKeys: ["X-Api-Key"],
  envKeys: [],
  fileKeys: [],
  hasSecret: true,
  health: { status: "ok", checkedAt: "2026-01-01T00:00:00Z", toolCount: 2, message: null },
  revision: 7,
  oauthStatus: "none",
  oauthClientId: null,
  verbatimResults: false,
};
const assignment = {
  id: "entry",
  serverId: server.id,
  botId: "a",
  allowAllTools: true,
  allowedTools: [],
  updatedAt: "2026-01-01T00:00:00Z",
};
const other = {
  ...assignment,
  id: "another-entry",
  serverId: "another",
  allowAllTools: false,
  allowedTools: ["view"],
};
const target = { scope: "space", spaceId };
const sent: { procedure: string; input: unknown; space: string | null }[] = [];
let responses: Record<string, unknown>;
let cleanup: (() => Promise<void>) | undefined;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.setItem("rakazo:space-id", "space-y");
  responses = {
    me: { spaceId, userId: "member", mcpStdioEnabled: false },
    "spaces/list": { spaces: [{ id: spaceId, name: "Warehouse" }] },
    "bots/list": [
      { id: "a", name: "Analyst", color: "blue", spaceId },
      { id: "b", name: "Assistant", color: "green", spaceId },
      { id: "c", name: "Other space", color: "blue", spaceId: "space-y" },
    ],
    "mcp/servers/list": [server],
    "mcp/assignments/all": [assignment, other],
    "mcp/assignments/list": [assignment, other],
    "mcp/assignments/replace": [],
    "mcp/servers/agents": { server, assignments: [] },
    "mcp/servers/update": server,
    "mcp/servers/tools": ["lookup", "edit"].map((name) => ({
      name,
      description: name,
      readOnly: name === "lookup",
      approvalKey: `mcp__warehouse__${name}`,
    })),
    "approvalRules/effective": { rules: [], mode: "auto", target },
    "approvalRules/set": { ok: true },
    "capabilities/list": [],
    "capabilities/sourcePresets": [
      { id: "notes", name: "Notes", url: "https://notes.example.test/mcp", noAuth: true },
    ],
    "mcp/servers/createForBots": { id: "notes" },
    "availability/set": { ok: true },
  };
  sent.length = 0;
  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const procedure = new URL(request.url).pathname.slice("/rpc/".length);
    if (procedure === "notifications/subscribe")
      return new Response(null, { headers: { "content-type": "text/event-stream" } });
    const input = request.body ? (await request.clone().json()).json : undefined;
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    sent.push({ procedure, input, space });
    if (!(procedure in responses)) throw new Error(`Unexpected RPC ${procedure}`);
    const result = responses[procedure];
    return result instanceof Response ? result : Response.json({ json: result });
  });
});

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  localStorage.clear();
  vi.unstubAllGlobals();
  expect(sent.filter(({ procedure }) => !(procedure in responses))).toEqual([]);
  expect(sent.filter(({ space }) => space !== spaceId)).toEqual([]);
});

function inputs(name: string) {
  return sent.filter(({ procedure }) => name === procedure).map(({ input }) => input);
}

async function mount(query = "?server=inventory") {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanup = async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={spaceId}>
          <MemoryRouter initialEntries={[`/app/board/settings/mcp${query}`]}>
            <McpManagementPage />
          </MemoryRouter>
        </SpaceRpcProvider>
      </QueryClientProvider>,
    );
  });
  await settle();
}

async function settle() {
  await act(async () => {
    await flush();
  });
  await act(async () => {
    await flush();
  });
}

function control(name: string) {
  const element = [
    ...document.querySelectorAll<HTMLElement>("button,[role=menuitemcheckbox],[role=option]"),
  ].find((item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name);
  if (!element) throw new Error(`Missing ${name} in ${document.body.textContent}`);
  return element;
}

async function click(target: string | HTMLElement) {
  await act(async () => (typeof target === "string" ? control(target) : target).click());
  await settle();
}

async function enter(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("stops before querying connections when the loaded identity is in another space", async () => {
  responses.me = { spaceId: "space-y", userId: "member" };
  await mount();
  expect(sent.map((item) => item.procedure)).toEqual(["me"]);
  expect(document.querySelector("[role=switch]")).toBeNull();
});

it("keeps organization connections read-only for members", async () => {
  responses["mcp/servers/list"] = [{ ...server, organization: true, manageable: false }];
  await mount();
  expect(document.body.textContent).toContain(server.name);
  expect(document.body.textContent).not.toMatch(/工具权限|编辑|测试连接|移除连接/);
  await click("使用者");
  expect(document.querySelector('[data-testid="agent-access"]')).toBeNull();
  expect(inputs("mcp/servers/tools")).toEqual([]);
});

it("creates a disabled server for nobody in the bound space only, even after a double click", async () => {
  await mount("");
  await click("从市场安装");
  await click("配置连接");
  expect(document.querySelector<HTMLInputElement>("#mcp-endpoint")?.value).toBe(
    "https://notes.example.test/mcp",
  );
  expect(document.body.textContent).not.toContain("STDIO");
  await act(async () => {
    control("Add server").click();
    control("Add server").click();
  });
  await settle();
  expect(inputs("mcp/servers/createForBots")).toMatchObject([
    { config: { name: "Notes", enabled: false, transport: "streamable_http" }, botIds: [] },
  ]);
  expect(inputs("availability/set")).toEqual([
    { id: "notes", kind: "mcpServer", allSpaces: false, spaceIds: [spaceId] },
  ]);
  expect(inputs("mcp/servers/agents")).toEqual([]);
  expect(inputs("mcp/servers/test")).toEqual([]);
});

it("queries the public catalog only on request and opens the existing endpoint without reinstalling", async () => {
  responses["capabilities/catalogSearch"] = {
    enabled: true,
    results: [
      { name: "Inventory", surfaces: [{ kind: "mcp", source: server.endpoint }] },
      { name: "Unrelated", surfaces: [{ kind: "skill", source: server.endpoint }] },
      { name: "Insecure", surfaces: [{ kind: "mcp", source: "http://example.test/mcp" }] },
    ],
  };
  await mount("?market=mcp");
  await enter('input[type="search"]', "Inventory");
  expect(inputs("capabilities/catalogSearch")).toEqual([]);
  await click("搜索公共目录");
  expect(inputs("capabilities/catalogSearch")).toEqual([
    { query: "Inventory", usePublicCatalog: true },
  ]);
  expect(document.body.textContent).not.toMatch(/Unrelated|Insecure/);
  await click("打开配置");
  expect(control("测试连接")).toBeDefined();
  expect(inputs("mcp/servers/createForBots")).toEqual([]);
});

it("retains the revision, slug and stored header when disabling a server", async () => {
  await mount();
  await click(document.querySelector<HTMLElement>('[role="switch"]')!);
  expect(inputs("mcp/servers/update")).toMatchObject([
    {
      id: server.id,
      expectedRevision: 7,
      config: {
        enabled: false,
        slug: server.slug,
        description: server.description,
        headers: { "X-Api-Key": "" },
      },
    },
  ]);
  expect(inputs("mcp/servers/agents")).toEqual([]);
});

it("checks the selected connection and re-reads health without calling tools", async () => {
  const checked = {
    ...server,
    health: { ...server.health, checkedAt: "2026-01-02T00:00:00Z", toolCount: 11 },
  };
  responses["mcp/servers/test"] = checked;
  await mount();
  responses["mcp/servers/list"] = [checked];
  await click("测试连接");
  await click("诊断");
  expect(inputs("mcp/servers/test")).toEqual([{ id: server.id }]);
  expect(inputs("mcp/servers/list")).toHaveLength(2);
  expect(document.body.textContent).toContain("11");
  expect(inputs("mcp/servers/tools")).toEqual([]);
});

it("pins a new account to the displayed parent and address", async () => {
  responses["mcp/servers/addAccount"] = { id: "secondary" };
  await mount();
  await click("添加账号");
  await enter("#mcp-account-name", "Second");
  await click("Add account");
  expect(inputs("mcp/servers/addAccount")).toMatchObject([
    {
      id: server.id,
      name: "Second",
      expectedEndpoint: server.endpoint,
      expectedTransport: server.transport,
    },
  ]);
});

it("revokes the last assigned Agent without switching to all agents", async () => {
  await mount();
  await click("使用者");
  await click(document.querySelector<HTMLElement>('[data-testid="agent-access"] button')!);
  expect(document.body.textContent).not.toContain("Other space");
  await click(document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')[1]!);
  expect(inputs("mcp/servers/agents")).toEqual([{ id: server.id, botIds: [], allBots: false }]);
});

it.each([false, true])(
  "preserves other assignments and refuses stale writes (stale=%s)",
  async (stale) => {
    await mount();
    expect(inputs("mcp/servers/tools")).toEqual([]);
    await click("工具权限");
    expect(inputs("mcp/servers/tools")).toEqual([{ id: server.id }]);
    await click("按 Agent 限制工具");
    await click(document.querySelector<HTMLElement>('[role="checkbox"]')!);
    await click(document.querySelectorAll<HTMLElement>('[role="checkbox"]')[1]!);
    if (stale) responses["mcp/assignments/list"] = [assignment, { ...other, allowedTools: [] }];
    await click("保存工具范围");
    expect(inputs("mcp/assignments/list")).toEqual([{ botId: "a" }]);
    expect(inputs("mcp/assignments/replace")).toEqual(
      stale
        ? []
        : [
            {
              botId: "a",
              assignments: [
                { serverId: "another", allowAllTools: false, allowedTools: ["view"] },
                { serverId: server.id, allowAllTools: false, allowedTools: ["lookup"] },
              ],
            },
          ],
    );
  },
);

it("saves an individual approval with its effective scope and the server tool key", async () => {
  await mount();
  await click("工具权限");
  await click(
    document.querySelector<HTMLElement>('[data-testid="connection-tools"] [aria-label="Edit" i]')!,
  );
  await click("Block");
  expect(inputs("approvalRules/set")).toEqual([
    {
      expectedTarget: target,
      effect: "deny",
      matchKind: "tool",
      matchValue: "mcp__warehouse__edit",
    },
  ]);
});

it("does not infer all tools from a failed assignment read and recovers on retry", async () => {
  responses["mcp/servers/list"] = [{ ...server, allBots: true }];
  responses["mcp/assignments/all"] = new Response(null, { status: 503 });
  await mount();
  await click("使用者");
  expect(document.body.textContent).not.toContain("全部工具");
  expect(document.querySelector('[data-testid="agent-access"]')).toBeNull();
  responses["mcp/assignments/all"] = [
    { ...assignment, allowAllTools: false, allowedTools: ["lookup"] },
  ];
  await click("重试");
  expect(document.body.textContent).toContain("指定工具 1 项");
});

it("blocks an edited tool grant when sign-in expires before save", async () => {
  await mount();
  await click("工具权限");
  await click("按 Agent 限制工具");
  await click(document.querySelector<HTMLElement>('[role="checkbox"]')!);
  responses["mcp/servers/list"] = [{ ...server, oauthStatus: "reconnect" }];
  await click("保存工具范围");
  expect(inputs("mcp/assignments/list")).toHaveLength(1);
  expect(inputs("mcp/assignments/replace")).toEqual([]);
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
});
