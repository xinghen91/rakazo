// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { selectSpace } from "../../../lib/query/rpc";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { CoordinationDelivery } from "./CoordinationDelivery";
import type { ExecutionProps } from "./CoordinationExecution";

const draft: ExecutionProps["draft"] = {
  id: "internal-draft",
  revision: 1,
  title: "核实库存",
  business: "库存",
  updatedAt: "2026-12-12T00:00:00Z",
  execution: {
    revision: 4,
    rootTicketId: "internal-root",
    ref: "T-10",
    phase: "active",
    blocked: null,
    assignments: [],
    waiting: [],
    history: [],
  },
  plan: {
    title: "库存",
    summary: "库存",
    facts: [],
    rules: [],
    deliverables: ["盘点表"],
    nodes: ["仓库盘点", "复核出库"].map((title, i) => ({
      key: `internal-node-${i}`,
      title,
      role: "执行人",
      output: title,
      needs: [],
    })),
  },
  decisions: {},
};
const digest = "f".repeat(64);
const preview = {
  revision: 4,
  version: 3,
  versions: [1, 2],
  status: "needs_confirmation",
  digest,
  deliverables: ["盘点表"],
  sources: draft.plan.nodes.map(({ key, output }) => ({
    nodeKey: key,
    output,
    round: 1,
    text: `盘点记录 token=private-value artifact:hidden-file ${digest} storageKey=private-path`,
  })),
  conflicts: ["field:库存", "file:清单.csv"].map((key, index) => ({
    key,
    alternatives: draft.plan.nodes.map(({ key: nodeKey }, i) => ({
      nodeKey,
      ref: `artifact:internal-${index}-${i}`,
      value: index ? String(i).repeat(64) : i + 10,
      unit: index ? null : "件",
    })),
  })),
  merged: [],
};
const delivered = {
  ...preview,
  status: "delivered",
  revision: 5,
  reason: "核实后采用",
  conflicts: [],
  merged: [{ key: "field:可用", value: false, nodeKey: "internal-node-0", unit: null }],
};
const read = "coordination/delivery";
const write = "coordination/confirmDelivery";
const refresh = vi.fn();
const calls: { path: string; space: string | null; input: Record<string, unknown> }[] = [];
let replies: Record<string, unknown>;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  calls.length = 0;
  refresh.mockClear();
  replies = { [read]: preview, [write]: delivered };
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    calls.push({ path, space, input: (await request.json()).json });
    const data = await replies[path];
    return data instanceof Response ? data : Response.json({ json: data });
  });
  client = new QueryClient();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(space = "current", current = draft) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={space}>
          <CoordinationDelivery draft={current} spaceName="制造中心" refresh={refresh} />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
}
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);

async function click(target: HTMLElement | undefined) {
  expect(target).toBeTruthy();
  await act(async () => target!.click());
  await act(flush);
}
const choose = (index: number) =>
  click(document.querySelectorAll<HTMLElement>('[role="radio"]')[index]);
async function reason(value: string) {
  const field = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("loads only on demand, redacts source text and confirms each selection in the bound space", async () => {
  selectSpace("elsewhere");
  await show();
  expect(calls).toEqual([]);
  await click(button("预览交付"));
  expect(calls).toEqual([{ path: read, space: "current", input: { id: draft.id } }]);
  expect(document.body.textContent).toContain("制造中心");
  await click(button("查看来源（2）"));
  expect(document.body.textContent).toContain("盘点记录");
  expect(document.body.textContent).not.toMatch(
    /internal-|private-|hidden-file|[a-f0-9]{64}|field:|file:/,
  );
  await reason("核实后采用");
  await click(document.querySelectorAll<HTMLLabelElement>("label")[1]);
  expect(button("确认交付")?.disabled).toBe(true);
  await choose(2);
  await reason("token=private-value");
  expect(button("确认交付")?.disabled).toBe(true);
  await reason("   ");
  expect(button("确认交付")?.disabled).toBe(true);
  await reason(" 核实后采用 ");
  await click(button("确认交付"));
  expect(calls[1]).toEqual({
    path: write,
    space: "current",
    input: {
      id: draft.id,
      digest,
      revision: 4,
      reason: "核实后采用",
      requestId: expect.any(String),
      choices: [
        { key: "field:库存", nodeKey: "internal-node-1", ref: "artifact:internal-0-1" },
        { key: "file:清单.csv", nodeKey: "internal-node-0", ref: "artifact:internal-1-0" },
      ],
    },
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("已交付");
  expect(document.body.textContent).toContain("否");
  expect(button("确认交付")).toBeUndefined();
});

it("requests only the selected history, keeps it read-only and hides stale sources", async () => {
  await show();
  await click(button("预览交付"));
  await click(button("历史版本"));
  expect(calls).toHaveLength(1);
  replies[read] = { ...delivered, revision: 4, version: 1, reason: "历史核验" };
  await click(button("第 1 版"));
  expect(calls.at(-1)?.input).toEqual({ id: draft.id, version: 1 });
  expect(document.body.textContent).toContain("历史核验");
  expect(document.querySelector("textarea")).toBeNull();
  await click(button("历史版本"));
  replies[read] = { ...preview, version: 2, status: "stale", reason: "source_changed" };
  await click(button("第 2 版"));
  expect(document.body.textContent).toContain("已失效");
  expect(document.body.textContent).not.toMatch(/盘点记录|source_changed|盘点表/);
  replies[read] = preview;
  await click(button("查看当前交付"));
  expect(calls.at(-1)?.input).toEqual({ id: draft.id });
  expect(button("确认交付")?.disabled).toBe(true);
});

it("discards a late preview after a space switch and blocks a different revision", async () => {
  const late = deferred<typeof preview>();
  replies[read] = late.promise;
  await show();
  await click(button("预览交付"));
  await show("next");
  await act(async () => {
    late.resolve(preview);
    await flush();
  });
  expect(document.body.textContent).not.toContain("盘点表");
  expect(calls).toHaveLength(1);
  replies[read] = { ...preview, revision: 5 };
  await click(button("预览交付"));
  expect(calls.at(-1)?.space).toBe("next");
  expect(refresh).toHaveBeenCalledWith(true);
  expect(document.querySelector("textarea")).toBeNull();
});

it("keeps incomplete previews and ambiguous conflict keys read-only", async () => {
  await show();
  replies[read] = { ...preview, digest: undefined };
  await click(button("预览交付"));
  expect(button("确认交付")).toBeUndefined();
  replies[read] = { ...preview, conflicts: [preview.conflicts[0], preview.conflicts[0]] };
  await click(button("刷新预览"));
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.body.textContent).toContain("无法确认");
  expect(calls.map(({ path }) => path)).toEqual([read, read]);
});

it("requires a reason without conflicts and reuses the request ID after a failed confirmation", async () => {
  replies[read] = { ...preview, conflicts: [] };
  replies[write] = new Response(null, { status: 503 });
  await show();
  await click(button("预览交付"));
  expect(button("确认交付")?.disabled).toBe(true);
  await reason("复核通过");
  await click(button("确认交付"));
  expect(document.body.textContent).toContain("未能确认");
  replies[write] = delivered;
  await click(button("确认交付"));
  expect(calls[1]?.input.choices).toEqual([]);
  expect(calls[2]?.input).toEqual(calls[1]?.input);
});

it("clears a conflicting preview and never shows a server error or a blocked reason code", async () => {
  replies[read] = { ...preview, conflicts: [] };
  replies[write] = Response.json(
    { json: { defined: false, code: "CONFLICT", status: 409, message: "internal-path" } },
    { status: 409 },
  );
  await show();
  await click(button("预览交付"));
  await reason("复核");
  await click(button("确认交付"));
  expect(refresh).toHaveBeenCalledWith(true);
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.body.textContent).not.toContain("internal-path");
  replies[read] = { ...preview, status: "blocked", reason: "incomplete" };
  await click(button("预览交付"));
  expect(document.body.textContent).toContain("尚未全部通过验收");
  expect(document.body.textContent).not.toContain("incomplete");
});
