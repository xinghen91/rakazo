// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrgTaskSettingsPage } from "./OrgTaskSettings";

const rootPath = "/app/board/settings";
const spaces = [
  { id: "a", name: "Design" },
  { id: "b", name: "Engineering" },
];
const sent: { procedure: string; space: string | null }[] = [];
let coordination: (
  procedure: string,
  space: string | null,
  input: unknown,
) => Response | Promise<Response>;
let cleanup: () => void;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.setItem("rakazo:space-id", "a");
  sent.length = 0;
  coordination = (procedure) => {
    throw new Error(`Unexpected RPC ${procedure}`);
  };
  const responses: Record<string, unknown> = {
    "spaces/list": { spaces, current: spaces[0] },
    "spaces/members/list": { members: [], canManage: false },
    "bots/list": [],
    "bots/listArchived": [],
    "models/list": [],
    "models/organizationConnections/available": {
      canManage: true,
      connections: [],
      selectedId: null,
    },
    "learning/get": null,
    "spacePolicy/get": null,
    "agentSkills/list": [],
    "capabilities/list": [],
    "mcp/servers/list": [],
    "mcp/assignments/all": [],
    "spaceTaskSettings/get": {
      canManage: false,
      purpose: "",
      estimateUnit: "hour",
      sprintMode: "manual",
    },
    "boards/workflows": { workflows: [], canManage: false },
    "workspaceSettings/labels/list": { labels: [], canManage: false },
    "workspaceSettings/git/get": {
      repositories: [],
      canManage: false,
      committerName: "",
      committerEmail: "",
    },
  };
  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const procedure = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    sent.push({ procedure, space });
    if (procedure.startsWith("coordination/")) {
      const input = request.body ? (await request.clone().json()).json : undefined;
      return coordination(procedure, space, input);
    }
    if (procedure === "notifications/subscribe")
      return new Response(null, { headers: { "content-type": "text/event-stream" } });
    if (procedure === "me") return Response.json({ json: { spaceId: space, userId: "member" } });
    if (!(procedure in responses)) throw new Error(`Unexpected RPC ${procedure}`);
    return Response.json({ json: responses[procedure] });
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await flush();
  });
  await act(flush);
}

async function mount(path: string, boardEnabled = true) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanup = () => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`${rootPath}/${path}`]}>
          <Routes>
            <Route
              path={`${rootPath}/*`}
              element={<OrgTaskSettingsPage boardEnabled={boardEnabled} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
  return host;
}

const resources = [
  ["agents", "bots/listArchived"],
  ["skills", "agentSkills/list"],
  ["mcp", "mcp/servers/list"],
  ["learning", "learning/get"],
] as const;

it.each(resources)(
  "opens %s for the inspected space even without the board",
  async (page, procedure) => {
    const host = await mount("spaces/b/members", false);
    expect(host.querySelector(`a[href="${rootPath}/statuses"]`)).toBeNull();
    expect(host.querySelector(`a[href="${rootPath}/spaces/b/tasks"]`)).toBeNull();
    expect(host.querySelector(".org-settings-back")?.getAttribute("href")).toBe("/app");
    const menu = host.querySelector<HTMLButtonElement>('button[aria-controls="settings-menu"]');
    await act(async () => menu?.click());
    expect(menu?.getAttribute("aria-expanded")).toBe("true");
    const link = host.querySelector<HTMLAnchorElement>(`a[href="${rootPath}/${page}?spaceId=b"]`);
    expect(link).toBeTruthy();
    await act(async () => link?.click());
    await settle();
    expect(link?.getAttribute("aria-current")).toBe("page");
    expect(menu?.getAttribute("aria-expanded")).toBe("false");
    expect(sent).toContainEqual({ procedure, space: "b" });
    expect(localStorage.getItem("rakazo:space-id")).toBe("a");
  },
);

it.each(resources)("loads the current space on a direct %s link", async (page, procedure) => {
  const host = await mount(page);
  await settle();
  expect(sent).toContainEqual({ procedure, space: "a" });
  expect(host.querySelector("nav a[aria-current]")?.getAttribute("href")).toBe(
    `${rootPath}/${page}`,
  );
});

it("never falls back to the selected space for an inaccessible resource link", async () => {
  const host = await mount("mcp?spaceId=missing");
  expect(host.querySelector("main")?.textContent).toContain("unavailable");
  expect(sent.some(({ procedure }) => procedure === "me")).toBe(false);
});

it("keeps all five space sections scoped to B while A remains selected", async () => {
  const host = await mount("spaces/b/general");
  for (const tab of ["general", "members", "tasks", "git", "danger"]) {
    const link = host.querySelector<HTMLAnchorElement>(
      `main a[href="${rootPath}/spaces/b/${tab}"]`,
    );
    expect(link).toBeTruthy();
    await act(async () => link?.click());
    await settle();
    expect(link?.getAttribute("aria-current")).toBe("page");
  }
  for (const procedure of [
    "spaceTaskSettings/get",
    "spaces/members/list",
    "boards/workflows",
    "workspaceSettings/git/get",
  ]) {
    expect(sent).toContainEqual({ procedure, space: "b" });
  }
  expect(
    sent.filter(({ procedure }) => procedure !== "spaces/list").every(({ space }) => space === "b"),
  ).toBe(true);
  expect(localStorage.getItem("rakazo:space-id")).toBe("a");
});

const summary = {
  id: "draft-1",
  title: "采购计划",
  revision: 1,
  updatedAt: "2026-01-02T00:00:00Z",
};
const draft = {
  ...summary,
  business: "采购设备",
  rules: "核对预算",
  plan: {
    title: summary.title,
    summary: "核对预算后拟定清单",
    deliverables: ["设备清单"],
    facts: [{ key: "budget", value: null, source: "采购单", question: "预算上限是多少？" }],
    rules: [{ id: "limit", description: "采购金额不得超过预算", source: "预算管理办法" }],
    nodes: [
      {
        key: "review",
        title: "核对金额",
        role: "财务",
        output: "预算表",
        guards: ["limit"],
        needs: [],
      },
      {
        key: "buy",
        title: "拟定清单",
        role: "采购",
        output: "明细",
        needs: ["review"],
        checks: ["limit"],
      },
    ],
  },
  decisions: {
    review: { status: "waiting", reason: "unknown_guard", missing: ["budget"], ruleId: "limit" },
    buy: { status: "waiting", reason: "dependencies", dependencies: ["review"] },
  },
};

async function fill(host: HTMLElement, field: string, value: string) {
  const area = host.querySelector<HTMLTextAreaElement>(`textarea[name="${field}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement | null) {
  expect(element).toBeTruthy();
  await act(async () => element!.click());
  await settle();
}

it("retries only an unchanged brief with the same key and validates the returned plan", async () => {
  const attempts: unknown[] = [];
  const validations: unknown[] = [];
  coordination = (path, _space, input) => {
    if (path === "coordination/list")
      return Response.json({ json: attempts.length === 3 ? [summary] : [] });
    if (path === "coordination/propose") {
      attempts.push(input);
      if (attempts.length < 3) return Response.json({ message: "Try again" }, { status: 409 });
      return Response.json({ json: draft });
    }
    if (path === "coordination/validate") {
      validations.push(input);
      return Response.json({
        json: [{ path: "nodes[1].checks", code: "test", message: "需确认验收条件" }],
      });
    }
    throw new Error(path);
  };
  const host = await mount("coordination?spaceId=b");
  const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
  await fill(host, "business", "  ");
  expect(submit.disabled).toBe(true);
  await fill(host, "business", " 采购设备 ");
  await fill(host, "rules", "初稿");
  await click(submit);
  await click(submit);
  expect(attempts[0]).toEqual({
    business: draft.business,
    rules: "初稿",
    requestId: expect.any(String),
  });
  expect(attempts[1]).toEqual(attempts[0]);
  await fill(host, "rules", draft.rules);
  await click(submit);
  expect(attempts[2]).toMatchObject({ rules: draft.rules });
  expect(attempts[2]).not.toMatchObject({
    requestId: (attempts[0] as { requestId: string }).requestId,
  });
  const rows = host.querySelectorAll("main [data-slot=settings-row]");
  expect(rows[0]?.textContent).toContain("预算上限是多少？");
  expect(rows[0]?.textContent).toContain("预算管理办法");
  expect(rows[1]?.textContent).toContain("核对金额");
  expect(rows[1]?.textContent).toContain("采购金额不得超过预算");
  await click(
    [...host.querySelectorAll<HTMLButtonElement>("main button")].find(
      (button) => button.textContent === "校验计划",
    ) ?? null,
  );
  expect(validations).toEqual([{ plan: JSON.stringify(draft.plan) }]);
  expect(host.textContent).toMatch(/拟定清单[。\s]+需确认验收条件/);
  await click(host.querySelector('[data-testid="settings-back"]'));
  expect(host.querySelector("main")?.textContent).toContain(summary.title);
  expect(
    sent
      .filter(({ procedure }) => procedure.startsWith("coordination/"))
      .every(({ space }) => space === "b"),
  ).toBe(true);
});

it("opens a saved plan and discards the previous space's pending proposal on switch", async () => {
  const pending = deferred<Response>();
  const reads: unknown[] = [];
  coordination = (path, space, input) => {
    if (path === "coordination/list")
      return Response.json({ json: space === "a" ? [summary] : [] });
    if (path === "coordination/get") {
      reads.push(input);
      return Response.json({ json: draft });
    }
    if (path === "coordination/propose") return pending.promise;
    throw new Error(path);
  };
  const host = await mount("coordination");
  await click(
    [...host.querySelectorAll<HTMLButtonElement>("main button")].find((item) =>
      item.textContent?.includes(summary.title),
    ) ?? null,
  );
  expect(reads).toEqual([{ id: summary.id }]);
  expect(host.textContent).toContain(draft.plan.summary);
  await click(host.querySelector('[data-testid="settings-back"]'));
  await fill(host, "business", "空间 A 的业务");
  await click(host.querySelector('form button[type="submit"]'));
  await click(host.querySelector('main [role="combobox"]'));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "Engineering",
    ) ?? null,
  );
  pending.resolve(Response.json({ json: draft }));
  await settle();
  expect(sent).toContainEqual({ procedure: "coordination/list", space: "b" });
  expect(host.querySelector("main")?.textContent).not.toContain(summary.title);
  expect(host.querySelector("textarea")?.value).toBe("");
  expect(localStorage.getItem("rakazo:space-id")).toBe("a");
});

it("keeps planning behind the board feature while resource settings stay available", async () => {
  const host = await mount("spaces/b/members", false);
  expect(host.querySelector('nav a[href*="/coordination"]')).toBeNull();
  expect(host.querySelector('nav a[href*="/agents"]')).toBeTruthy();
});
