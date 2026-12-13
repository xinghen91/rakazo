// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { spaceChanged } from "../../lib/query/space-changes";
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
let client: QueryClient;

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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

const assignment = {
  nodeKey: "buy",
  round: 2,
  ticketId: "hidden-child",
  ref: "PO-12",
  botName: "采购助手",
  status: "completed",
  evidence: { version: "a".repeat(64), text: "采购明细原文\napi_key=hidden-credential" },
};
const execution = {
  rootTicketId: "hidden-root",
  ref: "PO-11",
  phase: "active",
  revision: 7,
  blocked: null,
  assignments: [assignment],
  waiting: [{ nodeKey: "review", reason: "capabilities", missing: ["skill-id:hidden-skill"] }],
  history: [{ action: "start", at: summary.updatedAt, reason: "" }],
};
function action(label: string) {
  return (
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label) ??
    null
  );
}
async function savedPlan(
  reply: () => unknown,
  command: (path: string, input: unknown) => Response | Promise<Response>,
) {
  coordination = (path, space, input) => {
    if (path === "coordination/list")
      return Response.json({ json: space === "b" ? [summary] : [] });
    if (path === "coordination/get") return Response.json({ json: reply() });
    return command(path, input);
  };
  const host = await mount("coordination?spaceId=b");
  await click(
    [...host.querySelectorAll<HTMLButtonElement>("main button")].find((item) =>
      item.textContent?.includes(summary.title),
    ) ?? null,
  );
  return host;
}
async function explain(label: string, confirm: string) {
  await click(action(label));
  expect(action(confirm)?.disabled).toBe(true);
  await fill(document.body, "reason", " 核对资源 ");
  await click(action(confirm));
}
it("configures a finite retry window before the board starts and never grants reassignment by default", async () => {
  const writes: unknown[] = [];
  await savedPlan(
    () => draft,
    (_path, input) => {
      writes.push(input);
      return Response.json({ json: { ...draft, execution } });
    },
  );
  await click(action("启动计划"));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await click(dialog.querySelector('[role="checkbox"]'));
  expect(action("确认启动")?.hasAttribute("disabled")).toBe(true);
  async function enter(name: string, value: string) {
    const field = dialog.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await enter("maxRetries", "1.5");
  await enter("minutes", "60");
  expect(action("确认启动")?.hasAttribute("disabled")).toBe(true);
  await enter("maxRetries", "2");
  await click(action("确认启动"));
  expect(writes).toMatchObject([
    { retryPolicy: { maxRetries: 2, minutes: 60, allowReassignment: false } },
  ]);
});

it("confirms the shared board before starting and uses control revisions for subsequent actions", async () => {
  const writes: unknown[] = [];
  const phases = ["active", "paused", "active", "active", "canceled"];
  const host = await savedPlan(
    () => draft,
    (path, input) => {
      writes.push(input);
      if (writes.length === 1 && path !== "coordination/start") throw new Error(path);
      return Response.json({
        json: {
          ...draft,
          execution: {
            ...execution,
            revision: 6 + writes.length,
            phase: phases[writes.length - 1],
          },
        },
      });
    },
  );
  await click(action("启动计划"));
  expect(writes).toEqual([]);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Engineering");
  expect(dialog?.textContent).toContain("共享看板");
  expect(dialog?.textContent).toContain("必要输入");
  await click(action("确认启动"));
  expect(writes[0]).toEqual({
    id: draft.id,
    requestId: expect.any(String),
    confirmed: true,
    revision: 1,
  });
  expect(host.textContent).toContain("PO-11");
  expect(action("预览交付")).toBeTruthy();
  expect(host.textContent).toContain("PO-12 拟定清单");
  expect(host.textContent).toContain("采购助手");
  expect(host.textContent).toContain("待验收");
  expect(host.textContent).toContain("能力授权不足或已撤销，已阻断派工");
  expect(host.textContent).not.toContain("hidden-");
  await explain("暂停调度", "确认暂停");
  expect(action("重新派发未分配节点")).toBeNull();
  expect(action("验收")).toBeNull();
  await explain("恢复调度", "确认恢复");
  await explain("重新派发未分配节点", "确认重新派发");
  await explain("取消调度", "确认取消调度");
  expect(action("恢复调度")).toBeNull();
  expect(action("启动计划")).toBeNull();
  expect(writes.slice(1)).toEqual(
    ["pause", "resume", "dispatch", "cancel"].map((action, index) => ({
      id: draft.id,
      requestId: expect.any(String),
      revision: 7 + index,
      reason: "核对资源",
      action,
    })),
  );
  expect(
    sent.filter(({ procedure }) => procedure === "coordination/control").map(({ space }) => space),
  ).toEqual(["b", "b", "b", "b"]);
});

it.each([
  ["通过验收", "accepted"],
  ["退回", "rejected"],
])(
  "submits %s using only server evidence identifiers and a required opinion",
  async (label, decision) => {
    const writes: unknown[] = [];
    const host = await savedPlan(
      () => ({ ...draft, execution }),
      (path, input) => {
        writes.push({ path, input });
        return Response.json({
          json: {
            ...draft,
            execution: {
              ...execution,
              revision: 8,
              assignments: [{ ...assignment, review: decision }],
              history: [
                { action: "review", nodeKey: "buy", reason: "逐项核实", at: summary.updatedAt },
              ],
            },
          },
        });
      },
    );
    await click(action("验收"));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("采购明细原文");
    expect(dialog.textContent).toContain("采购金额不得超过预算");
    expect(dialog.textContent).toContain("放行");
    expect(document.body.textContent).not.toContain("hidden-");
    expect(dialog.textContent).not.toContain(assignment.evidence.version);
    await fill(document.body, "reason", "  ");
    expect(action(label)?.disabled).toBe(true);
    await fill(document.body, "reason", "逐项核实");
    await click(action(label));
    expect(writes).toEqual([
      {
        path: "coordination/review",
        input: {
          id: draft.id,
          requestId: expect.any(String),
          revision: 7,
          nodeKey: "buy",
          round: 2,
          version: assignment.evidence.version,
          reason: "逐项核实",
          decision,
        },
      },
    ]);
    expect(action("验收")).toBeNull();
    expect(host.textContent).toContain(decision === "accepted" ? "验收通过" : "已退回");
    await click(action("调度历史"));
    expect(host.textContent).toContain("逐项核实");
    expect(host.textContent).toContain("验收 拟定清单");
  },
);

const evidenceFile = {
  artifactId: "hidden-file",
  botId: "hidden-agent",
  name: "采购清单.csv",
  fileVersion: 3,
  size: 3,
  // SHA-256 of the three bytes "abc".
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};
const withFile = {
  ...assignment,
  evidence: { ...assignment.evidence, files: [evidenceFile] },
};

function captureDownloads() {
  const rpc = globalThis.fetch;
  const request = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    typeof input === "string" && input.startsWith("/api/artifacts/")
      ? request(input, init)
      : rpc(input, init),
  );
  const create = vi.fn(() => "blob:reviewed");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = vi.fn();
    },
  );
  const downloads: string[] = [];
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  onTestFinished(() => {
    anchor.mockRestore();
  });
  return { request, create, downloads };
}

it("downloads only the reviewed bytes in the inspected space and preserves the review version", async () => {
  const { request, create, downloads } = captureDownloads();
  const writes: unknown[] = [];
  await savedPlan(
    () => ({ ...draft, execution: { ...execution, assignments: [withFile] } }),
    (_path, input) => {
      writes.push(input);
      return Response.json({ json: { ...draft, execution: { ...execution, revision: 8 } } });
    },
  );
  await click(action("验收"));
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("采购明细原文");
  expect(dialog.textContent).toContain(evidenceFile.name);
  expect(dialog.textContent).toMatch(/版本\s*3/);
  expect(dialog.textContent).toContain("3 B");
  expect(dialog.textContent).not.toContain(evidenceFile.sha256);
  expect(dialog.textContent).not.toContain("hidden-");
  expect(request).not.toHaveBeenCalled();
  await fill(document.body, "reason", "核对清单");
  request.mockResolvedValueOnce(new Response("abd"));
  await click(action("下载"));
  await vi.waitFor(() => expect(action("重新下载")).toBeTruthy());
  expect(request.mock.calls[0]?.[0]).toBe("/api/artifacts/hidden-file?botId=hidden-agent");
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("x-rakazo-space-id")).toBe("b");
  expect(create).not.toHaveBeenCalled();
  expect(action("通过验收")?.disabled).toBe(true);
  expect(action("退回")?.disabled).toBe(true);
  request.mockResolvedValueOnce(Response.json({ error: "hidden-storage-path" }, { status: 403 }));
  await click(action("重新下载"));
  expect(dialog.textContent).not.toContain("hidden-");
  expect(dialog.textContent).toContain("未能核验文件");
  expect(downloads).toEqual([]);
  request.mockResolvedValueOnce(new Response("abc"));
  await click(action("重新下载"));
  await vi.waitFor(() => expect(downloads).toEqual([evidenceFile.name]));
  expect(create).toHaveBeenCalledOnce();
  expect(action("通过验收")?.disabled).toBe(false);
  await click(action("通过验收"));
  expect(writes).toEqual([
    {
      id: draft.id,
      revision: 7,
      requestId: expect.any(String),
      nodeKey: "buy",
      round: 2,
      version: assignment.evidence.version,
      decision: "accepted",
      reason: "核对清单",
    },
  ]);
});

it("closes an obsolete review and cancels the pending download on an artifact signal", async () => {
  const { request, create } = captureDownloads();
  const pending = deferred<Response>();
  request.mockReturnValueOnce(pending.promise);
  let current: unknown = withFile;
  const write = vi.fn();
  const host = await savedPlan(
    () => ({ ...draft, execution: { ...execution, assignments: [current] } }),
    write,
  );
  await click(action("验收"));
  await fill(document.body, "reason", "核对清单");
  await click(action("下载"));
  expect(action("通过验收")?.disabled).toBe(true);
  current = { ...withFile, filesInvalid: true };
  await act(async () => spaceChanged("artifacts", client));
  await settle();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  pending.resolve(new Response("abc"));
  await settle();
  expect(create).not.toHaveBeenCalled();
  expect(host.textContent).toContain("附件无法核验");
  expect(host.textContent).not.toContain(evidenceFile.name);
  expect(action("验收")?.disabled).toBe(true);
  await click(action("验收"));
  expect(action("通过验收")).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it("refreshes blocked and non-reviewable runs without exposing evidence or offering approval", async () => {
  let state: unknown = { ...execution, blocked: "triage" };
  const host = await savedPlan(
    () => ({ ...draft, execution: state }),
    () => {
      throw new Error("Unexpected write");
    },
  );
  expect(host.textContent).toContain("等待分拣");
  expect(action("重新派发未分配节点")).toBeNull();
  expect(action("验收")).toBeNull();
  for (const patch of [
    { status: "running" },
    { evidence: undefined },
    { review: "stale" },
    { review: "accepted" },
    { review: "rejected" },
  ]) {
    state = { ...execution, assignments: [{ ...assignment, ...patch }] };
    await click(action("刷新"));
    expect(action("验收")).toBeNull();
    expect(host.textContent).not.toContain("采购明细原文");
  }
});

it("reloads on a conflicting review and never resubmits the obsolete evidence", async () => {
  let latest: unknown = { ...draft, execution };
  const writes: unknown[] = [];
  await savedPlan(
    () => latest,
    (_path, input) => {
      writes.push(input);
      latest = { ...draft, execution: { ...execution, revision: 8, phase: "paused" } };
      return Response.json(
        { json: { defined: false, code: "CONFLICT", status: 409, message: "Stale" } },
        { status: 409 },
      );
    },
  );
  await explain("验收", "通过验收");
  expect(action("验收")).toBeNull();
  expect(action("恢复调度")).toBeTruthy();
  expect(writes).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps the latest control revision and retries an uncertain command with the same request id", async () => {
  const writes: unknown[] = [];
  await savedPlan(
    () => ({ ...draft, execution }),
    (_path, input) => {
      writes.push(input);
      if (writes.length === 1) return new Response(null, { status: 503 });
      return Response.json({
        json: { ...draft, execution: { ...execution, revision: 8, phase: "paused" } },
      });
    },
  );
  await explain("暂停调度", "确认暂停");
  await click(action("确认暂停"));
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  await click(action("刷新"));
  expect(action("恢复调度")).toBeTruthy();
  expect(action("验收")).toBeNull();
});

it("ignores a late start after leaving the plan and switching spaces", async () => {
  const pending = deferred<Response>();
  const host = await savedPlan(
    () => draft,
    () => pending.promise,
  );
  await click(action("启动计划"));
  await click(action("确认启动"));
  expect(sent.at(-1)).toEqual({ procedure: "coordination/start", space: "b" });
  await click(host.querySelector('[data-testid="settings-back"]'));
  await click(host.querySelector('main [role="combobox"]'));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === "Design",
    ) ?? null,
  );
  pending.resolve(Response.json({ json: { ...draft, execution } }));
  await settle();
  expect(sent).toContainEqual({ procedure: "coordination/list", space: "a" });
  expect(host.querySelector("main")?.textContent).not.toContain("PO-11");
  expect(host.querySelector("textarea")?.value).toBe("");
});

it.each([
  ["ticket_get", "撤权阻断", "工单读取权限已禁用"],
  ["ticket_comment", "撤权阻断", "工单回报权限已禁用"],
  ["due_elapsed", "未分配", "已超过交付期限"],
  ["due_unresolved", "未分配", "交付时间不明确"],
])(
  "explains a disabled %s on the affected node without displaying the tool key",
  async (reason, status, message) => {
    const host = await savedPlan(
      () => ({
        ...draft,
        execution: { ...execution, waiting: [{ nodeKey: "review", reason, missing: [] }] },
      }),
      () => {
        throw new Error("Unexpected write");
      },
    );
    const row = [...host.querySelectorAll("main [data-slot=settings-row]")].find((item) =>
      item.textContent?.includes(status),
    );
    expect(row?.textContent).toContain("核对金额");
    expect(row?.textContent).toContain(message);
    expect(host.textContent).not.toContain(reason);
  },
);
