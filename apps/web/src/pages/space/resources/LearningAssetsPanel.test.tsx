// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { LearningAssetsPanel } from "./LearningAssetsPanel";

const stamp = "2026-01-01T00:00:00.000Z";
const revisionId = "internal-revision";
const digests = {
  contentDigest: "1".repeat(64),
  permissionDigest: "2".repeat(64),
  evidenceDigest: "3".repeat(64),
};
const receipt = { revisionId, version: 2, manifestVersion: 4 };
const draft = {
  ...receipt,
  ...digests,
  assetId: "internal-asset",
  parentRevisionId: "internal-parent",
  kind: "knowledge",
  status: "draft",
  topicDigest: "4".repeat(64),
  policyRevision: 3,
  audience: "organization",
  validFrom: null,
  validUntil: null,
  dependencyIds: ["internal-dependency"],
  submittedAt: null,
  reviewId: null,
  decision: null,
  publicationId: null,
  withdrawnAt: null,
};
const pending = { ...draft, submittedAt: stamp };
const approved = { ...pending, reviewId: "internal-review", decision: "approve" };
const publication = {
  ...receipt,
  reviewId: approved.reviewId,
  publicationId: "internal-publication",
  audience: draft.audience,
  publishedAt: stamp,
};
const published = { ...approved, publicationId: publication.publicationId };
const evidence = {
  revisionId,
  sourceId: "dfd718e1-9380-478a-afc4-c30e88d63f0f",
  role: "support",
  kind: "document",
  businessAt: stamp,
  startOffset: 5,
  endOffset: 39,
};
const common = {
  revisionId,
  ...digests,
  expectedVersion: 2,
  expectedManifestVersion: 4,
  confirmed: true,
  requestId: expect.any(String),
  audience: "organization",
};
const calls: { space: string | null; path: string; input: unknown }[] = [];
let replies: Record<string, unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;
function candidate(row: object, edition = "核对可用库存") {
  replies["assets/candidates"] = { items: [row], nextCursor: null };
  replies["assets/compare"] = {
    candidate: row,
    baseRevisionId: draft.parentRevisionId,
    redactedEdition: edition,
    changes: ["permissions", "content"],
    applicability: "交货评估",
    affectedBindings: 7,
  };
}
function failure(code: string, status: number) {
  return Response.json(
    { json: { defined: false, code, status, message: "internal-failure" } },
    { status },
  );
}
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;
  replies = {
    "organizations/list": { organizations: [{ id: "org", role: "admin", spaceIds: ["a", "b"] }] },
    "assets/evidence": { items: [evidence], nextCursor: null },
    "assets/submit": { ...receipt, submittedAt: stamp },
    "assets/review": {
      ...receipt,
      reviewId: approved.reviewId,
      decision: "approve",
      decidedAt: stamp,
    },
    "assets/publish": publication,
    "assets/withdraw": { ...publication, withdrawnAt: stamp, affectedBindings: 9 },
  };
  candidate(draft);
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    calls.push({ path, space, input: body ? JSON.parse(body).json : undefined });
    if (!Object.hasOwn(replies, path)) throw new Error(path);
    const data = await replies[path];
    return data instanceof Response ? data : Response.json({ json: data });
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
  await act(flush);
}
async function show(space = "a", organizationId = "org") {
  await act(async () =>
    root.render(
      <SpaceRpcProvider spaceId={space}>
        <LearningAssetsPanel organizationId={organizationId} />
      </SpaceRpcProvider>,
    ),
  );
  await settle();
}
function button(text: string) {
  return [...document.querySelectorAll("button")].find((element) => element.textContent === text);
}
async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}
async function open() {
  await click(
    [...host.querySelectorAll("button")].find((item) => item.textContent?.includes("知识 第 2 版")),
  );
}
async function reason(value: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function inputs(name: string) {
  return calls.filter(({ path }) => path === `assets/${name}`).map((call) => call.input);
}
async function confirm(action: string) {
  await click(button(action));
  await click(button(`确认${action}`));
}

it("compares the parent and visible evidence and advances only after confirmed server receipts", async () => {
  await show();
  expect(inputs("evidence")).toEqual([]);
  await open();
  expect(inputs("compare")).toEqual([{ revisionId }]);
  expect(host.textContent).toContain("核对可用库存");
  expect(host.textContent).toContain("权限、内容");
  expect(host.textContent).toContain("片段位置 5 至 39");
  expect(host.textContent).not.toContain("internal-");
  expect(host.textContent).not.toContain(evidence.sourceId);
  expect(host.textContent).not.toContain(draft.contentDigest);
  await click(button("提交审核"));
  expect(inputs("submit")).toEqual([]);
  candidate(pending);
  await click(button("确认提交审核"));
  expect(inputs("submit")).toEqual([common]);
  await open();
  expect(button("通过审核")?.disabled).toBe(true);
  await reason("  已核验范围与依据  ");
  await click(button("通过审核"));
  expect(button("确认通过审核")?.disabled).toBe(true);
  await click(document.querySelector('[role="alertdialog"] [role="checkbox"]'));
  candidate(approved);
  const submit = button("确认通过审核")!;
  await act(async () => {
    submit.click();
    submit.click();
  });
  await settle();
  expect(inputs("review")).toEqual([
    { ...common, reason: "已核验范围与依据", decision: "approve", redistributionConfirmed: true },
  ]);
  expect(inputs("publish")).toEqual([]);
  await open();
  candidate(published);
  await confirm("发布");
  expect(inputs("publish")).toEqual([{ ...common, reviewId: approved.reviewId }]);
  await open();
  await click(button("撤回发布"));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("7 个绑定");
  candidate({ ...published, withdrawnAt: stamp });
  await click(button("确认撤回发布"));
  expect(inputs("withdraw")).toEqual([{ ...common, publicationId: published.publicationId }]);
  expect(host.textContent).toContain("9 个绑定");
  await open();
  expect(button("发布")).toBeUndefined();
  expect(button("撤回发布")).toBeUndefined();
  expect(calls.every((call) => call.space === "a")).toBe(true);
});

it.each([
  ["退回", "reject"],
  ["要求补证", "request_evidence"],
])("records %s without redistribution or publication", async (label, decision) => {
  candidate({ ...pending, status: "conflict" });
  replies["assets/review"] = {
    ...receipt,
    decision,
    reviewId: "internal-review",
    decidedAt: stamp,
  };
  await show();
  await open();
  await reason("   ");
  expect(button(label!)?.disabled).toBe(true);
  await reason("补充反例");
  expect(button("通过审核")?.disabled).toBe(true);
  await confirm(label!);
  expect(inputs("review")).toEqual([
    { ...common, decision, reason: "补充反例", redistributionConfirmed: false },
  ]);
  expect(inputs("publish")).toEqual([]);
});

it("does not fetch candidates for members or mismatched organizations", async () => {
  replies["organizations/list"] = {
    organizations: [{ id: "org", role: "member", spaceIds: ["a"] }],
  };
  await show();
  replies["organizations/list"] = {
    organizations: [{ id: "org", role: "owner", spaceIds: ["b"] }],
  };
  await show("b", "other");
  expect(inputs("candidates")).toHaveLength(0);
});

it("discards a late comparison across spaces and hides the edition on denied evidence", async () => {
  const late = deferred<unknown>();
  const original = replies["assets/compare"];
  replies["assets/compare"] = late.promise;
  await show();
  await open();
  candidate(pending, "新空间版本");
  await show("b");
  await open();
  late.resolve(original);
  await settle();
  expect(host.textContent).toContain("新空间版本");
  expect(host.textContent).not.toContain("核对可用库存");
  replies["assets/evidence"] = failure("FORBIDDEN", 403);
  await click(button("刷新候选"));
  await open();
  expect(host.textContent).not.toContain("新空间版本");
  expect(host.textContent).not.toContain("internal-failure");
  expect(host.querySelector("textarea")).toBeNull();
});

it("keeps the request key for an uncertain retry and blocks stale writes on conflict", async () => {
  replies["assets/submit"] = failure("INTERNAL_SERVER_ERROR", 500);
  await show();
  await open();
  await confirm("提交审核");
  replies["assets/submit"] = failure("CONFLICT", 409);
  await confirm("提交审核");
  expect(inputs("submit")).toHaveLength(2);
  expect(inputs("submit")[0]).toEqual(inputs("submit")[1]);
  expect(button("提交审核")).toBeUndefined();
  expect(host.textContent).not.toContain("internal-failure");
});

it("does not approve a missing edition, stale comparison or conflicting evidence", async () => {
  candidate(pending, "");
  await show();
  await open();
  await reason("核实");
  expect(button("通过审核")?.disabled).toBe(true);
  candidate(pending);
  replies["assets/evidence"] = { items: [{ ...evidence, role: "conflict" }], nextCursor: null };
  await click(button("刷新候选"));
  await open();
  await reason("核实");
  expect(button("通过审核")?.disabled).toBe(true);
  candidate({ ...pending, manifestVersion: 5 });
  replies["assets/candidates"] = { items: [pending], nextCursor: null };
  await click(button("刷新候选"));
  await open();
  expect(button("通过审核")).toBeUndefined();
  expect(host.textContent).not.toContain("核对可用库存");
});

it("isolates candidate and evidence cursors and keeps conflicts visible across evidence pages", async () => {
  replies["assets/candidates"] = { items: [], nextCursor: "page.2" };
  await show();
  candidate(pending);
  await click(button("下一页"));
  expect(inputs("candidates").at(-1)).toEqual({ cursor: "page.2", limit: 20 });
  replies["assets/evidence"] = {
    items: [{ ...evidence, role: "conflict" }],
    nextCursor: "evidence.2",
  };
  await open();
  replies["assets/evidence"] = {
    items: [{ ...evidence, role: "supplement", startOffset: 42, endOffset: 93 }],
    nextCursor: null,
  };
  await click(button("加载更多证据"));
  expect(inputs("evidence").at(-1)).toEqual({ revisionId, cursor: "evidence.2", limit: 20 });
  expect(host.textContent).toContain("42 至 93");
  expect(host.textContent).toContain("知识文档（冲突）");
  await reason("需澄清");
  expect(button("通过审核")?.disabled).toBe(true);
  expect(host.textContent).not.toContain("evidence.2");
  await click(button("上一页"));
  expect(inputs("candidates").at(-1)).toEqual({ limit: 20 });
  expect(host.querySelector("textarea")).toBeNull();
});

it("does not claim redistribution for space approval and hides rejected access immediately", async () => {
  candidate({ ...pending, audience: "space" });
  replies["assets/review"] = failure("FORBIDDEN", 403);
  await show();
  await open();
  await reason("仅限本空间");
  await click(button("通过审核"));
  expect(document.querySelector('[role="alertdialog"] [role="checkbox"]')).toBeNull();
  await click(button("确认通过审核"));
  expect(inputs("review")).toEqual([
    {
      ...common,
      audience: "space",
      decision: "approve",
      redistributionConfirmed: false,
      reason: "仅限本空间",
    },
  ]);
  expect(host.textContent).not.toContain("核对可用库存");
  expect(host.querySelector("textarea")).toBeNull();
});

it("presents the current edition even if the previous revision is no longer visible", async () => {
  candidate(
    draft,
    JSON.stringify({
      title: "盘点校验",
      kind: "knowledge",
      scope: "库房",
      body: { rule: "只计算可用库存", exceptions: [] },
      exclusions: ["损坏库存"],
      counterexamples: [{ when: "数量不足", expected: "通知负责人" }],
    }),
  );
  replies["assets/compare"] = {
    ...(replies["assets/compare"] as object),
    baseRevisionId: null,
    changes: [],
  };
  await show();
  await open();
  expect(host.textContent).toContain("上版依据已不可见");
  expect(host.textContent).toContain("通知负责人");
  expect(host.textContent).toContain("只计算可用库存");
  expect(host.textContent).not.toContain('"rule"');
});

it("renders redacted edition fields, not implementation references, and supports an inaccessible parent", async () => {
  candidate(
    pending,
    JSON.stringify({
      title: "齐套核对",
      kind: "knowledge",
      scope: "交付",
      exclusions: ["临时订单"],
      body: { rule: "扣除冻结库存", exceptions: ["另有约定"], contractId: "internal-contract" },
      counterexamples: [{ when: "缺货", expected: "先核实", sourceIds: ["internal-source"] }],
    }),
  );
  replies["assets/compare"] = {
    ...Object(replies["assets/compare"]),
    baseRevisionId: null,
    changes: [],
  };
  await show();
  await open();
  expect(host.textContent).toContain("上版依据已不可见");
  expect(host.textContent).toContain("齐套核对");
  expect(host.textContent).toContain("扣除冻结库存");
  expect(host.textContent).toContain("先核实");
  expect(host.textContent).not.toContain("internal-");
  expect(host.textContent).not.toContain("counterexamples");
});
