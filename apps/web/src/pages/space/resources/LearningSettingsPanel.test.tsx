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
