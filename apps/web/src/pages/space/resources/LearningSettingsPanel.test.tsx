// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spaceQueries } from "../../../lib/query/query";
import { selectSpace } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningSettingsPanel } from "./LearningSettingsPanel";

const available = "models/organizationConnections/available";
const models = {
  connections: [
    { id: "one", provider: "test", modelId: "first", label: "Review model" },
    { id: "two", provider: "test", modelId: "second", label: "Second model" },
  ],
  selectedId: "one",
  canManage: true,
};
const input = {
  purpose: "learning" as const,
  connectionId: "one",
  conversations: true,
  documents: false,
  memories: false,
  retentionDays: 30,
  startsAt: null,
};
const stamp = "2024-04-05T06:07:08.123Z";
const policy = { ...input, revision: 1, enabled: true, startsAt: stamp, updatedAt: stamp };
const preview = {
  revision: 0,
  previewKey: "a".repeat(64),
  effectiveFrom: stamp,
  conversations: 0,
  documents: 0,
  memories: 0,
  excluded: ["private", "generated", "external", "unsupported", "expired"],
};
const calls: { path: string; space: string | null; input: unknown }[] = [];
let replies: Record<string, unknown>;
let client: QueryClient;
let root: Root;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  calls.length = 0;
  replies = {
    [available]: models,
    "learning/get": null,
    "learning/progress": null,
    "learning/automation": { revision: 1, sources: [] },
    "learning/preview": preview,
    "learning/enable": policy,
    "learning/pause": { ...policy, revision: 2, enabled: false },
  };
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    calls.push({ path, space, input: body ? JSON.parse(body).json : undefined });
    if (!Object.hasOwn(replies, path)) throw new Error(path);
    const result = await replies[path];
    if ((path === "learning/enable" || path === "learning/pause") && !(result instanceof Response))
      replies["learning/get"] = result;
    return result instanceof Response ? result : Response.json({ json: result });
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function show(space = "a", organizationId = "org") {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={space}>
          <LearningSettingsPanel organizationId={organizationId} />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

function button(label: string) {
  return [...document.querySelectorAll("button")].find((element) => element.textContent === label);
}

async function click(element: HTMLElement | undefined | null) {
  expect(element).toBeTruthy();
  await act(async () => element!.click());
  await settle();
}

function toggle(index = 0) {
  return click(document.querySelectorAll<HTMLElement>('[role="switch"]')[index]);
}

async function enter(type: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(label: string) {
  await click(document.querySelector('[role="combobox"]'));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === label,
    ),
  );
}

function failure(code: string, status: number) {
  return Response.json({ json: { defined: false, code, status, message: code } }, { status });
}

it("previews the exact selection before enabling, then pauses with the saved revision", async () => {
  await show("b");
  expect(button("预览范围")?.disabled).toBe(true);
  expect(progressCalls()).toHaveLength(0);
  await toggle();
  await click(button("预览范围"));
  expect(calls.at(-1)).toEqual({ path: "learning/preview", space: "b", input });
  expect(document.body.textContent).toContain("私人内容");
  expect(document.body.textContent).toContain("超过保留期");
  expect(document.body.textContent).toContain("会话消息 0 条");
  await click(button("启用授权"));
  expect(calls.find(({ path }) => path === "learning/enable")).toEqual({
    path: "learning/enable",
    space: "b",
    input: { ...input, expectedRevision: 0, previewKey: preview.previewKey },
  });
  expect(button("启用授权")).toBeUndefined();
  expect(progressCalls()).toEqual([{ path: "learning/progress", space: "b", input: undefined }]);
  await click(button("暂停授权"));
  expect(calls.find(({ path }) => path === "learning/pause")).toEqual({
    path: "learning/pause",
    space: "b",
    input: { expectedRevision: 1 },
  });
  expect(button("暂停授权")).toBeUndefined();
  expect(button("刷新进度")).toBeUndefined();
  expect(progressCalls()).toHaveLength(1);
  expect(calls.every((call) => call.space === "b")).toBe(true);
});

it("invalidates every edited scope, time window and model even after reverting", async () => {
  await show();
  await toggle();
  const check = async () => {
    await click(button("预览范围"));
    expect(button("启用授权")).toBeTruthy();
  };
  for (const index of [0, 1, 2]) {
    await check();
    await toggle(index);
    await toggle(index);
    expect(button("启用授权")).toBeUndefined();
  }
  await check();
  for (const invalid of ["", "0", "2.5", "3651"]) {
    await enter("number", invalid);
    expect(button("启用授权")).toBeUndefined();
    expect(button("预览范围")?.disabled).toBe(true);
  }
  await enter("number", "60");
  await check();
  await enter("datetime-local", "2999-01-02T03:04");
  expect(button("预览范围")?.disabled).toBe(true);
  expect(button("启用授权")).toBeUndefined();
  await enter("datetime-local", "2024-01-02T03:04");
  await check();
  await choose("Second model");
  expect(button("启用授权")).toBeUndefined();
  replies["learning/preview"] = { ...preview, conversations: 17 };
  await check();
  expect(calls.at(-1)?.input).toEqual({
    ...input,
    connectionId: "two",
    retentionDays: 60,
    startsAt: new Date("2024-01-02T03:04").toISOString(),
  });
  expect(document.body.textContent).toContain("会话消息 17 条");
});

it("ignores late previews and clears a ready preview on organization or space change", async () => {
  const pending = deferred<typeof preview>();
  replies["learning/preview"] = pending.promise;
  await show();
  await toggle();
  await click(button("预览范围"));
  await toggle(1);
  await toggle(1);
  pending.resolve(preview);
  await settle();
  expect(button("启用授权")).toBeUndefined();
  await click(button("预览范围"));
  expect(button("启用授权")).toBeTruthy();
  await show("a", "other");
  expect(button("启用授权")).toBeUndefined();
  await toggle();
  await click(button("预览范围"));
  expect(button("启用授权")).toBeTruthy();
  await show("b", "other");
  expect(button("启用授权")).toBeUndefined();
  expect(calls.at(-1)?.space).toBe("b");
});

it("does not read or offer policy controls for ordinary members", async () => {
  replies[available] = { ...models, canManage: false };
  await show();
  expect(calls.map((call) => call.path)).toEqual([available]);
  expect(document.querySelector('[role="switch"]')).toBeNull();
});

it("allows pause after removal without silently replacing the recipient", async () => {
  replies["learning/get"] = { ...policy, connectionId: null };
  replies[available] = { ...models, connections: [] };
  await show();
  expect(button("预览范围")?.disabled).toBe(true);
  await act(async () =>
    client.setQueryData(
      spaceQueries(null, "a").models.organizationConnections.available.queryKey(),
      models,
    ),
  );
  await settle();
  expect(button("预览范围")?.disabled).toBe(true);
  await click(button("暂停授权"));
  expect(calls.find(({ path }) => path === "learning/pause")?.input).toEqual({
    expectedRevision: 1,
  });
});

it("drops preview when the available connection is removed or access revoked", async () => {
  await show();
  await toggle();
  await click(button("预览范围"));
  expect(button("启用授权")).toBeTruthy();
  const key = spaceQueries(null, "a").models.organizationConnections.available.queryKey();
  await act(async () =>
    client.setQueryData(key, { ...models, connections: models.connections.slice(1) }),
  );
  await settle();
  expect(button("启用授权")).toBeUndefined();
  await act(async () => client.setQueryData(key, { ...models, canManage: false }));
  await settle();
  expect(document.querySelector('[role="switch"]')).toBeNull();
});

it("reloads a conflicting policy and preserves exact timestamps for the next preview", async () => {
  await show();
  await toggle();
  await click(button("预览范围"));
  replies["learning/get"] = policy;
  replies["learning/enable"] = failure("CONFLICT", 409);
  await click(button("启用授权"));
  expect(button("更新授权")).toBeUndefined();
  expect(button("暂停授权")).toBeTruthy();
  expect(document.body.textContent).toContain("重新预览");
  replies["learning/preview"] = { ...preview, revision: 1 };
  await click(button("预览范围"));
  expect(calls.at(-1)?.input).toEqual({ ...input, startsAt: stamp });
  expect(button("更新授权")).toBeTruthy();
});

it("removes all controls when permission is denied during preview", async () => {
  replies["learning/preview"] = failure("FORBIDDEN", 403);
  await show();
  await toggle();
  await click(button("预览范围"));
  expect(document.querySelector('[role="switch"]')).toBeNull();
  expect(button("启用授权")).toBeUndefined();
});

it("follows selection changes on the standalone route and discards the old preview", async () => {
  selectSpace("a");
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <LearningSettingsPanel />
      </QueryClientProvider>,
    ),
  );
  await settle();
  await toggle();
  await click(button("预览范围"));
  expect(button("启用授权")).toBeTruthy();
  await act(async () => {
    selectSpace("b");
  });
  await settle();
  expect(button("启用授权")).toBeUndefined();
  expect(calls.at(-1)).toMatchObject({ space: "b", path: "learning/get" });
});

it("requires a new preview after an enable request loses its model", async () => {
  await show();
  await toggle();
  await click(button("预览范围"));
  replies[available] = { ...models, connections: models.connections.slice(1), selectedId: null };
  replies["learning/enable"] = failure("NOT_FOUND", 404);
  await click(button("启用授权"));
  expect(button("启用授权")).toBeUndefined();
  expect(button("预览范围")?.disabled).toBe(true);
  expect(document.body.textContent).toContain("重新选择");
});

const progress = {
  revision: 1,
  sources: [
    { kind: "conversation", pending: 0, processed: 14, fragments: 7 },
    { kind: "document", pending: 2, processed: 3, fragments: 0 },
    { kind: "memory", pending: 1, processed: 9, fragments: 5 },
  ],
};
function progressCalls() {
  return calls.filter(({ path }) => path === "learning/progress");
}
function rows() {
  return [...document.querySelectorAll("tbody tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent),
  );
}

it("does not query progress for a paused policy", async () => {
  replies["learning/get"] = { ...policy, enabled: false };
  await show();
  expect(progressCalls()).toHaveLength(0);
  expect(button("刷新进度")).toBeUndefined();
});

it("shows actual zeroes by source and refreshes without resetting a draft", async () => {
  replies["learning/get"] = { ...policy, documents: true, memories: true };
  replies["learning/progress"] = progress;
  await show();
  expect(progressCalls()).toEqual([{ path: "learning/progress", space: "a", input: undefined }]);
  expect(rows()).toEqual([
    ["工作会话", "0", "14", "7"],
    ["知识文档", "2", "3", "0"],
    ["共享记忆", "1", "9", "5"],
  ]);
  await enter("number", "42");
  replies["learning/progress"] = {
    revision: 1,
    sources: [{ kind: "conversation", pending: 3, processed: 27, fragments: 13 }],
  };
  await click(button("刷新进度"));
  expect(rows()).toEqual([["工作会话", "3", "27", "13"]]);
  expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe("42");
  expect(progressCalls()).toHaveLength(2);
});

it("never presents empty, failed or different-revision reads as counts", async () => {
  replies["learning/get"] = policy;
  await show();
  expect(rows()).toEqual([]);
  replies["learning/progress"] = progress;
  await click(button("刷新进度"));
  expect(rows()).toHaveLength(3);
  replies["learning/progress"] = failure("INTERNAL_SERVER_ERROR", 500);
  await click(button("刷新进度"));
  expect(rows()).toEqual([]);
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  replies["learning/progress"] = { ...progress, revision: 2 };
  await click(button("刷新进度"));
  expect(rows()).toEqual([]);
  replies["learning/get"] = { ...policy, revision: 2 };
  await click(button("刷新进度"));
  expect(rows()).toHaveLength(3);
  replies["learning/progress"] = { revision: 2, sources: [] };
  await click(button("刷新进度"));
  expect(rows()).toEqual([]);
});

it("keeps a late progress response out of another space with the same policy revision", async () => {
  replies["learning/get"] = policy;
  replies["learning/progress"] = progress;
  await show("a");
  expect(rows()).toHaveLength(3);
  const late = deferred<typeof progress>();
  replies["learning/progress"] = late.promise;
  await click(button("刷新进度"));
  replies["learning/progress"] = { revision: 1, sources: [progress.sources[1]] };
  await show("b");
  expect(rows()).toEqual([["知识文档", "2", "3", "0"]]);
  late.resolve(progress);
  await settle();
  expect(rows()).toEqual([["知识文档", "2", "3", "0"]]);
  expect(progressCalls().map((call) => call.space)).toEqual(["a", "a", "b"]);
});

it("reads a new revision while an older request is still pending and hides rows on pause", async () => {
  const late = deferred<typeof progress>();
  replies["learning/get"] = policy;
  replies["learning/progress"] = late.promise;
  await show();
  expect(progressCalls()).toHaveLength(1);
  replies["learning/progress"] = { revision: 2, sources: [progress.sources[0]] };
  const key = spaceQueries(null, "a").learning.get.queryKey();
  await act(async () =>
    client.setQueryData(key, (current) => (current ? { ...current, revision: 2 } : current)),
  );
  await settle();
  expect(rows()).toEqual([["工作会话", "0", "14", "7"]]);
  late.resolve(progress);
  await settle();
  expect(rows()).toEqual([["工作会话", "0", "14", "7"]]);
  await act(async () =>
    client.setQueryData(key, (current) =>
      current ? { ...current, revision: 3, enabled: false } : current,
    ),
  );
  await settle();
  expect(rows()).toEqual([]);
  expect(progressCalls()).toHaveLength(2);
});

const nextCursor = `4.${"a".repeat(64)}`;
const compiled = {
  revision: 1,
  kind: "conversation",
  status: "compiled",
  nextCursor,
  candidates: [
    { kind: "experience", status: "needs_evidence", independentCases: 2, requiresReview: true },
  ],
  decisions: [{ raw: "private-decision" }],
  issues: [{ code: "insufficient_evidence" }],
};
const compileInput = { kind: "conversation", expectedRevision: 1, confirmed: true };
function compileCalls() {
  return calls.filter((call) => call.path === "learning/compile");
}
async function ready() {
  replies["learning/get"] = policy;
  replies["learning/progress"] = progress;
  replies["learning/compile"] = compiled;
  await show();
}
async function confirmCompile(label = "预览提炼结果") {
  await click(button(label));
  await click(button("确认发送并预览"));
}

it("uses only saved model and source grants and requires confirmation on every page", async () => {
  await ready();
  await choose("Second model");
  await toggle(2);
  expect(document.querySelector('[aria-label="提炼来源"]')).toBeNull();
  await click(button("预览提炼结果"));
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("Review model");
  expect(dialog?.textContent).not.toContain("Second model");
  expect(dialog?.textContent).toContain("可能产生费用");
  expect(dialog?.textContent).toContain("不保存成品");
  expect(dialog?.textContent).toContain("不发布");
  await click(button("Cancel"));
  expect(compileCalls()).toHaveLength(0);
  await confirmCompile();
  expect(compileCalls()).toEqual([{ path: "learning/compile", space: "a", input: compileInput }]);
  expect(document.body.textContent).toContain("需补充证据");
  expect(document.body.textContent).toContain("独立案例 2 个");
  expect(document.body.textContent).not.toContain("private-decision");
  expect(document.body.textContent).not.toContain(nextCursor);
  await click(button("预览下一页"));
  expect(compileCalls()).toHaveLength(1);
  replies["learning/compile"] = failure("INTERNAL_SERVER_ERROR", 500);
  await click(button("确认发送并预览"));
  expect(document.body.textContent).not.toContain("独立案例 2 个");
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  replies["learning/compile"] = {
    ...compiled,
    status: "empty",
    candidates: [],
    issues: [],
    nextCursor: null,
  };
  await confirmCompile("重试预览");
  expect(
    compileCalls()
      .slice(1)
      .map((call) => call.input),
  ).toEqual([
    { ...compileInput, cursor: nextCursor },
    { ...compileInput, cursor: nextCursor },
  ]);
  expect(document.body.textContent).toContain("本页没有可提炼的内容");
  expect(button("预览下一页")).toBeUndefined();
});

it("excludes zero fragments and clears results and the server cursor when changing sources", async () => {
  replies["learning/get"] = { ...policy, documents: true, memories: true };
  replies["learning/progress"] = progress;
  replies["learning/compile"] = compiled;
  await show();
  await confirmCompile();
  await click(document.querySelector('[aria-label="提炼来源"]'));
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((item) => item.textContent)).toEqual(["工作会话", "共享记忆"]);
  await click(options[1]);
  expect(button("预览下一页")).toBeUndefined();
  expect(document.body.textContent).not.toContain("独立案例 2 个");
  replies["learning/compile"] = { ...compiled, kind: "memory", nextCursor: null };
  await confirmCompile();
  expect(compileCalls().at(-1)?.input).toEqual({ ...compileInput, kind: "memory" });
  await click(button("暂停授权"));
  expect(button("重新预览")).toBeUndefined();
  expect(document.body.textContent).not.toContain("独立案例 2 个");
});

it("requires matching progress, fragments and a live authorized model", async () => {
  replies["learning/get"] = policy;
  replies["learning/progress"] = { ...progress, revision: 2 };
  await show();
  expect(button("预览提炼结果")).toBeUndefined();
  replies["learning/progress"] = {
    revision: 1,
    sources: [{ ...progress.sources[0], fragments: 0 }, progress.sources[2]],
  };
  await show("b");
  expect(button("预览提炼结果")).toBeUndefined();
  replies["learning/progress"] = progress;
  replies[available] = { ...models, connections: models.connections.slice(1) };
  await show("c");
  expect(button("预览提炼结果")).toBeUndefined();
  expect(compileCalls()).toHaveLength(0);
});

it("discards an in-flight preview after switching spaces and when the revision changes", async () => {
  await ready();
  const late = deferred<typeof compiled>();
  replies["learning/compile"] = late.promise;
  await click(button("预览提炼结果"));
  const submit = button("确认发送并预览")!;
  await act(async () => {
    submit.click();
    submit.click();
  });
  await settle();
  expect(compileCalls()).toHaveLength(1);
  await show("b");
  late.resolve(compiled);
  await settle();
  expect(document.body.textContent).not.toContain("独立案例 2 个");
  replies["learning/compile"] = compiled;
  await confirmCompile();
  expect(document.body.textContent).toContain("独立案例 2 个");
  replies["learning/progress"] = { ...progress, revision: 2 };
  await act(async () =>
    client.setQueryData(spaceQueries(null, "b").learning.get.queryKey(), (current) =>
      current ? { ...current, revision: 2 } : current,
    ),
  );
  await settle();
  expect(document.body.textContent).not.toContain("独立案例 2 个");
  expect(button("预览下一页")).toBeUndefined();
  await confirmCompile();
  expect(compileCalls().at(-1)?.input).toEqual({ ...compileInput, expectedRevision: 2 });
  expect(document.body.textContent).not.toContain("独立案例 2 个");
});

it("removes manual preview and settings when the compile request loses permission", async () => {
  await ready();
  replies["learning/compile"] = failure("FORBIDDEN", 403);
  await confirmCompile();
  expect(document.querySelector('[role="switch"]')).toBeNull();
  expect(button("重试预览")).toBeUndefined();
});

it("keeps a confirmed request in flight across a same-revision policy refresh", async () => {
  await ready();
  const late = deferred<typeof compiled>();
  replies["learning/compile"] = late.promise;
  await confirmCompile();
  const reread = deferred<typeof policy>();
  replies["learning/get"] = reread.promise;
  const key = spaceQueries(null, "a").learning.get.queryKey();
  await act(async () => {
    void client.invalidateQueries({ queryKey: key });
  });
  await settle();
  reread.resolve(policy);
  await settle();
  expect(button("正在提炼…")?.disabled).toBe(true);
  late.resolve(compiled);
  await settle();
  expect(compileCalls()).toHaveLength(1);
  expect(button("预览下一页")).toBeTruthy();
});

it("creates private candidates separately from preview and refreshes the current review list", async () => {
  replies["organizations/list"] = {
    organizations: [{ id: "org", role: "admin", spaceIds: ["a"] }],
  };
  replies["assets/candidates"] = { items: [], nextCursor: null };
  replies["learning/extract"] = {
    kind: "conversation",
    revision: 1,
    status: "compiled",
    nextCursor: null,
    created: 1,
    unchanged: 0,
    restricted: 0,
    supplemented: 0,
  };
  await ready();
  await click(button("查看候选"));
  const requests = () => calls.filter((call) => call.path === "assets/candidates");
  expect(requests()).toHaveLength(1);
  await click(button("生成候选"));
  await click(button("确认发送并生成"));
  expect(compileCalls()).toHaveLength(0);
  expect(calls.filter((call) => call.path === "learning/extract")).toEqual([
    { space: "a", path: "learning/extract", input: { ...compileInput, audience: "space" } },
  ]);
  expect(requests()).toHaveLength(2);
  await click(button("暂停授权"));
  expect(button("生成候选")).toBeUndefined();
  expect(button("刷新候选")).toBeUndefined();
});

const automatic = "learning/automation";
const configure = "learning/configureAutomation";
const historyPosition = "90071992547409931234";
const conversation = {
  kind: "conversation",
  enabled: false,
  completed: "0",
  captured: historyPosition,
  enabledAt: null,
};
const automation = { revision: 1, sources: [conversation] };
const running = { ...conversation, enabled: true, enabledAt: stamp };
function automaticSwitch(name = "工作会话") {
  const label = [...document.querySelectorAll("label")].find(
    (node) => node.textContent === `${name}自动生成`,
  );
  return (
    label?.closest('[data-slot="settings-row"]')?.querySelector<HTMLElement>('[role="switch"]') ??
    null
  );
}
function configured() {
  return calls.filter(({ path }) => path === configure);
}

it("confirms automation against the saved model and source even without fragments", async () => {
  replies["learning/get"] = policy;
  replies[automatic] = {
    revision: 1,
    sources: [conversation, { ...conversation, kind: "document" }],
  };
  await show("b");
  expect(calls.filter(({ path }) => path === automatic)).toEqual([
    { path: automatic, space: "b", input: { expectedRevision: 1 } },
  ]);
  expect(button("预览提炼结果")).toBeUndefined();
  expect(automaticSwitch("知识文档")).toBeNull();
  expect(automaticSwitch()?.getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain(historyPosition);
  await choose("Second model");
  await toggle(1);
  await click(automaticSwitch());
  const dialog = document.querySelector('[role="alertdialog"]');
  for (const text of [
    "工作会话",
    "Review model",
    "历史内容",
    "新增内容",
    "可能产生费用",
    "当前空间",
    "不自动发布",
    "重新开启",
  ])
    expect(dialog?.textContent).toContain(text);
  expect(dialog?.textContent).not.toContain("Second model");
  await click(button("Cancel"));
  expect(configured()).toEqual([]);
  replies[configure] = { enabled: true };
  replies[automatic] = { revision: 1, sources: [running] };
  await click(automaticSwitch());
  await click(button("确认开启"));
  expect(configured()).toEqual([
    {
      path: configure,
      space: "b",
      input: { expectedRevision: 1, kind: "conversation", enabled: true, confirmed: true },
    },
  ]);
  expect(automaticSwitch()?.getAttribute("aria-checked")).toBe("true");
  expect(document.body.textContent).toContain("开启于");
  expect(compileCalls()).toHaveLength(0);
});

it("closes a single source after warning about in-flight requests and keeps other sources enabled", async () => {
  replies["learning/get"] = { ...policy, documents: true, memories: true };
  replies["learning/progress"] = failure("INTERNAL_SERVER_ERROR", 500);
  const doc = { ...running, kind: "document" };
  const memory = { ...running, kind: "memory" };
  replies[automatic] = { revision: 1, sources: [running, doc, memory] };
  await show();
  await click(automaticSwitch("知识文档"));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("无法撤回");
  expect(configured()).toHaveLength(0);
  replies[automatic] = {
    revision: 1,
    sources: [running, { ...doc, enabled: false, enabledAt: null }, memory],
  };
  replies[configure] = { enabled: false };
  await click(button("确认关闭"));
  expect(configured()).toEqual([
    {
      path: configure,
      space: "a",
      input: { expectedRevision: 1, kind: "document", enabled: false, confirmed: true },
    },
  ]);
  expect(automaticSwitch("知识文档")?.getAttribute("aria-checked")).toBe("false");
  expect(automaticSwitch("共享记忆")?.getAttribute("aria-checked")).toBe("true");
  expect(automaticSwitch()?.getAttribute("aria-checked")).toBe("true");
});

it("never opens automation on a removed model, paused grant or stale revision", async () => {
  replies["learning/get"] = { ...policy, enabled: false };
  await show();
  expect(calls.some(({ path }) => path === automatic)).toBe(false);
  replies["learning/get"] = policy;
  replies[automatic] = { ...automation, revision: 2 };
  await show("b");
  expect(document.body.textContent).not.toContain(historyPosition);
  expect(automaticSwitch()).toBeNull();
  replies[automatic] = automation;
  replies[available] = { ...models, connections: models.connections.slice(1) };
  await show("c");
  await click(automaticSwitch());
  expect(button("确认开启")).toBeUndefined();
  expect(configured()).toHaveLength(0);
});

it("discards old reads and confirmation when authorization changes in place", async () => {
  const late = deferred<typeof automation>();
  replies["learning/get"] = policy;
  replies[automatic] = late.promise;
  await show();
  const key = spaceQueries(null, "a").learning.get.queryKey();
  replies[automatic] = { revision: 2, sources: [{ ...conversation, captured: "17" }] };
  await act(async () =>
    client.setQueryData(key, (current) => (current ? { ...current, revision: 2 } : current)),
  );
  await settle();
  late.resolve(automation);
  await settle();
  expect(document.body.textContent).not.toContain(historyPosition);
  await click(automaticSwitch());
  expect(button("确认开启")).toBeTruthy();
  await act(async () =>
    client.setQueryData(key, (current) =>
      current ? { ...current, enabled: false, revision: 3 } : current,
    ),
  );
  await settle();
  expect(button("确认开启")).toBeUndefined();
  expect(automaticSwitch()).toBeNull();
  expect(configured()).toHaveLength(0);
});

it("keeps late writes and their refresh scoped to the original space", async () => {
  const late = deferred<{ enabled: boolean }>();
  replies["learning/get"] = policy;
  replies[automatic] = automation;
  replies[configure] = late.promise;
  await show();
  await click(automaticSwitch());
  await click(button("确认开启"));
  replies[automatic] = { revision: 1, sources: [{ ...conversation, captured: "19" }] };
  await show("b");
  late.resolve({ enabled: true });
  await settle();
  expect(configured().map((item) => item.space)).toEqual(["a"]);
  expect(calls.filter((item) => item.path === automatic).map((item) => item.space)).toEqual([
    "a",
    "b",
  ]);
  expect(document.body.textContent).not.toContain(historyPosition);
  expect(automaticSwitch()?.getAttribute("aria-checked")).toBe("false");
});

it.each([
  ["CONFLICT", 409],
  ["FORBIDDEN", 403],
] as const)("rejects automation writes after %s", async (code, status) => {
  replies["learning/get"] = policy;
  replies[automatic] = automation;
  replies[configure] = failure(code, status);
  await show();
  await click(automaticSwitch());
  replies["learning/get"] = { ...policy, revision: 2, enabled: false };
  await click(button("确认开启"));
  expect(automaticSwitch()).toBeNull();
  expect(document.body.textContent).toContain(
    status === 409 ? "授权或预览范围已变更" : "只有组织所有者",
  );
});

it("hides cached watermarks on read failure and requires a fresh confirmation after retry", async () => {
  replies["learning/get"] = policy;
  replies[automatic] = automation;
  await show();
  replies[automatic] = failure("INTERNAL_SERVER_ERROR", 500);
  await click(button("刷新自动生成设置"));
  expect(document.body.textContent).toContain("无法读取自动生成设置");
  expect(document.body.textContent).not.toContain(historyPosition);
  expect(automaticSwitch()).toBeNull();
  replies[automatic] = automation;
  await click(button("刷新自动生成设置"));
  replies[configure] = failure("INTERNAL_SERVER_ERROR", 500);
  await click(automaticSwitch());
  await click(button("确认开启"));
  expect(document.body.textContent).toContain("未能确认设置是否生效");
  expect(automaticSwitch()?.getAttribute("aria-checked")).toBe("false");
  await click(automaticSwitch());
  expect(configured()).toHaveLength(1);
  await click(button("Cancel"));
});
