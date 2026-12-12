// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningExtractCandidates } from "./LearningExtractCandidates";

const cursor = `4.${"e".repeat(64)}`;
const receipt = {
  revision: 3,
  kind: "document",
  nextCursor: cursor,
  status: "compiled",
  created: 3,
  unchanged: 2,
  supplemented: 1,
  restricted: 4,
};
const onCreated = vi.fn();
const changed = vi.fn();
const calls: unknown[] = [];
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;
let reply: unknown;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  calls.length = 0;
  onCreated.mockClear();
  changed.mockClear();
  reply = receipt;
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    calls.push({
      path: new URL(request.url).pathname,
      space: new Headers(init.headers).get("x-rakazo-space-id"),
      input: JSON.parse(await request.text()).json,
    });
    const result = await reply;
    return result instanceof Response ? result : Response.json({ json: result });
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});
async function settle() {
  await act(flush);
  await act(flush);
}
async function show(
  space = "a",
  overrides: Partial<ComponentProps<typeof LearningExtractCandidates>> = {},
) {
  await act(async () =>
    root.render(
      <SpaceRpcProvider spaceId={space}>
        <LearningExtractCandidates
          sources={[
            { value: "document", label: "知识文档" },
            { value: "memory", label: "共享记忆" },
          ]}
          model="Review model"
          revision={3}
          refreshing={false}
          onCreated={onCreated}
          changed={changed}
          {...overrides}
        />
      </SpaceRpcProvider>,
    ),
  );
  await settle();
}
function button(text: string) {
  return [...document.querySelectorAll("button")].find((item) => item.textContent === text);
}
async function click(node: HTMLElement | null | undefined) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}
async function choose(control: string, option: string) {
  await click(host.querySelector<HTMLElement>(`[aria-label="${control}"]`));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === option,
    ),
  );
}
async function send(label = "生成候选") {
  await click(button(label));
  await click(button("确认发送并生成"));
}
const first = {
  path: "/rpc/learning/extract",
  space: "a",
  input: { confirmed: true, kind: "document", expectedRevision: 3, audience: "space" },
};

it("requires explicit consent for the authorized model, source and audience before every page", async () => {
  await show();
  await choose("候选受众", "当前组织");
  await click(button("生成候选"));
  const text = document.querySelector('[role="alertdialog"]')?.textContent;
  for (const piece of ["Review model", "当前组织", "知识文档", "产生费用", "不会发布"])
    expect(text).toContain(piece);
  await click(button("Cancel"));
  expect(calls).toEqual([]);
  await click(button("生成候选"));
  const submit = button("确认发送并生成")!;
  await act(async () => {
    submit.click();
    submit.click();
  });
  await settle();
  const input = { ...first.input, audience: "organization" };
  expect(calls).toEqual([{ ...first, input }]);
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect([...host.querySelectorAll("dd")].map((item) => item.textContent)).toEqual([
    "3",
    "2",
    "1",
    "4",
  ]);
  expect(host.textContent).not.toContain(cursor);
  await click(button("生成下一页"));
  expect(calls).toHaveLength(1);
  reply = { ...receipt, created: 0, supplemented: 1, nextCursor: null, status: "evidence" };
  await click(button("确认发送并生成"));
  expect(calls[1]).toEqual({ ...first, input: { ...input, cursor } });
  expect(onCreated).toHaveBeenCalledTimes(2);
  expect(button("生成下一页")).toBeUndefined();
});

it("retries only the failed page after confirmation and never exposes an RPC error payload", async () => {
  await show();
  await send();
  reply = Response.json(
    {
      json: { defined: false, code: "SERVICE_UNAVAILABLE", status: 503, message: "private-error" },
    },
    { status: 503 },
  );
  await send("生成下一页");
  expect(host.textContent).not.toContain("private-error");
  expect(host.querySelector("dl")).toBeNull();
  expect(onCreated).toHaveBeenCalledTimes(1);
  reply = { ...receipt, created: 0, supplemented: 0, status: "empty", nextCursor: null };
  await send("重试本页");
  const page = { ...first, input: { ...first.input, cursor } };
  expect(calls).toEqual([first, page, page]);
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("没有可提炼");
});

it("drops continuation and receipts on audience, source, model or revision change", async () => {
  await show();
  await send();
  await choose("候选受众", "当前组织");
  expect(host.querySelector("dl")).toBeNull();
  await send();
  expect(calls[1]).toEqual({ ...first, input: { ...first.input, audience: "organization" } });
  await choose("候选来源", "共享记忆");
  reply = { ...receipt, kind: "memory" };
  await send();
  expect(calls[2]).toEqual({
    ...first,
    input: { ...first.input, kind: "memory", audience: "organization" },
  });
  await show("a", { model: "Changed" });
  expect(button("生成下一页")).toBeUndefined();
  await click(button("生成候选"));
  await show("a", { revision: 4 });
  expect(button("确认发送并生成")).toBeUndefined();
  expect(calls).toHaveLength(3);
});

it("rejects late responses across spaces and stale receipts from the same space", async () => {
  const late = deferred<typeof receipt>();
  reply = late.promise;
  await show();
  await send();
  await show("b");
  late.resolve(receipt);
  await settle();
  expect(host.querySelector("dl")).toBeNull();
  expect(onCreated).not.toHaveBeenCalled();
  reply = { ...receipt, revision: 4 };
  await send();
  expect(calls[1]).toEqual({ ...first, space: "b" });
  expect(changed).toHaveBeenCalledOnce();
  expect(onCreated).not.toHaveBeenCalled();
  expect(host.querySelector("dl")).toBeNull();
});

it("disables unconfirmed or ineligible inputs and asks the parent to recheck access on denial", async () => {
  await show("a", { sources: [] });
  expect(button("生成候选")).toBeUndefined();
  await show("a", { model: "" });
  expect(button("生成候选")).toBeUndefined();
  await show("a", { refreshing: true });
  expect(button("生成候选")?.disabled).toBe(true);
  await show();
  await click(button("生成候选"));
  await show("a", { refreshing: true });
  expect(button("确认发送并生成")?.disabled).toBe(true);
  expect(calls).toHaveLength(0);
  await show();
  reply = Response.json(
    { json: { defined: false, code: "FORBIDDEN", status: 403, message: "private-error" } },
    { status: 403 },
  );
  await click(button("确认发送并生成"));
  expect(changed).toHaveBeenCalledWith(expect.any(Error));
  expect(button("重试本页")).toBeUndefined();
  expect(onCreated).not.toHaveBeenCalled();
});
