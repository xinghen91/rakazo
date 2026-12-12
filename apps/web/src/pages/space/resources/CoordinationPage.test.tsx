// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { RpcOutput, Space } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import { evaluateCoordinationPlan, validateCoordinationPlan } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter, useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { CoordinationPage } from "./CoordinationPage";
import type { PlanDraft } from "./CoordinationReview";

const spaces: Space[] = [
  { id: "a", name: "家具厂" },
  { id: "b", name: "印刷厂" },
].map((space) => ({
  ...space,
  isDefault: space.id === "a",
  hasContent: true,
  bots: [],
  groups: [],
  externalConversations: [],
  botSections: [],
}));
const business =
  "家具厂接到 120 把餐椅的订单，每把需要 4 个脚垫，本周产能为 130 把。请制定交付方案。";
const rules = "脚垫不足时采购，交付方案需经理批准。";
const question = "仓库现有多少个脚垫？";
const plan = {
  title: "餐椅交付计划",
  summary: "并行核对脚垫缺口与生产能力，再汇总交付安排。",
  facts: [
    { key: "order", type: "number", unit: "把", value: 120, source: "餐椅订单" },
    { key: "perChair", type: "number", unit: "个", value: 4, source: "单把用量" },
    { key: "stock", type: "number", unit: "个", value: null, source: "脚垫库存", question },
    { key: "capacity", type: "number", unit: "把", value: 130, source: "本周产能" },
  ],
  rules: [
    {
      id: "shortage",
      description: "库存少于订单所需脚垫时补货",
      source: "采购规则",
      test: {
        op: "lt",
        args: [{ fact: "stock" }, { op: "mul", args: [{ fact: "order" }, { fact: "perChair" }] }],
      },
    },
  ],
  nodes: [
    {
      key: "buy",
      title: "采购脚垫",
      role: "采购员",
      output: "补货单",
      needs: [],
      condition: "shortage",
    },
    {
      key: "schedule",
      title: "核对产能",
      role: "生产主管",
      output: "排产表",
      needs: [],
      inputs: ["capacity", "order"],
    },
    {
      key: "merge",
      title: "汇总交付安排",
      role: "跟单员",
      output: "餐椅交付方案",
      needs: ["buy", "schedule"],
      approval: "经理批准",
    },
  ],
  deliverables: ["餐椅交付方案"],
  questions: [question],
  assumptions: ["本周无其他订单"],
} satisfies CoordinationPlan;
const summary = {
  id: "order-a",
  revision: 1,
  updatedAt: "2026-01-02T03:04:05Z",
  title: plan.title,
};
const draft: PlanDraft = {
  ...summary,
  business,
  rules,
  plan,
  decisions: evaluateCoordinationPlan(plan).decisions,
};

const ticketUrl = "/app/board/settings/coordination?spaceId=a&ticketId=x";
const version = { id: "x", updatedAt: "2026-01-01T08:00:00Z" };
const ticket = { ...version, ref: "FO-120" };
const source: RpcOutput<"coordination/ticket"> = {
  ...ticket,
  title: "餐椅订单",
  description: business,
  planId: null,
  triage: true,
};
const ticketRead = { path: "coordination/ticket", space: "a", input: { id: "x" } };
let ticketReply: () => Response;
let proposal: PlanDraft;

const calls: { path: string; space: string | null; input: unknown }[] = [];
let host: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;
let historyRead: Promise<Response>;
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
  ticketReply = () => Response.json({ json: source });
  proposal = draft;
  historyRead = Promise.resolve(Response.json({ json: draft }));
  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    const input = request.body ? (await request.json()).json : undefined;
    calls.push({ path, space, input });
    if (path === "coordination/ticket") return ticketReply();
    if (path === "coordination/list")
      return Response.json({ json: space === "a" ? [summary] : [] });
    if (path === "coordination/get") return historyRead;
    if (path === "coordination/propose") return Response.json({ json: proposal });
    if (path === "coordination/validate")
      return Response.json({ json: validateCoordinationPlan(JSON.parse(input.plan)) });
    throw new Error(path);
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function Page() {
  const [params] = useSearchParams();
  return <CoordinationPage spaces={spaces} spaceId={params.get("spaceId") ?? "a"} />;
}
async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}
async function show(url = "/") {
  await act(async () =>
    root.render(
      <QueryUserProvider value="planner">
        <MemoryRouter initialEntries={[url]}>
          <Page />
        </MemoryRouter>
      </QueryUserProvider>,
    ),
  );
  await settle();
}
async function click(target: HTMLElement | null | undefined) {
  if (!target) throw new Error(`Missing control: ${host.textContent}`);
  await act(async () => target.click());
  await settle();
}
function button(text: string) {
  return [...host.querySelectorAll("button")].find((el) => el.textContent?.includes(text));
}
function field(name: string) {
  return host.querySelector<HTMLTextAreaElement>(`textarea[name="${name}"]`)!;
}
async function fill(name: string, value: string) {
  const el = field(name);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function row(title: string) {
  return [...host.querySelectorAll("[data-slot=settings-row]")].find((el) =>
    el.textContent?.startsWith(title),
  )?.textContent;
}

it("submits only the business and optional rules and shows the reviewable draft without dispatch", async () => {
  await show();
  const submit = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
  expect(submit?.disabled).toBe(true);
  await fill("business", `  ${business}  `);
  expect(submit?.disabled).toBe(false);
  await fill("rules", ` ${rules} `);
  await click(submit);
  expect(calls).toContainEqual({
    path: "coordination/propose",
    space: "a",
    input: { business, rules, requestId: expect.any(String) },
  });
  expect(host.textContent).toContain("计划草案第 1 版");
  expect(host.textContent).toContain(plan.title);
  expect(host.textContent).toContain(plan.summary);
  expect(host.textContent).toContain("餐椅交付方案");
  await click(button("查看业务原文、规则与假设"));
  expect(host.textContent).toContain(business);
  expect(host.textContent).toContain(rules);
  expect(host.textContent).toMatch(/餐椅订单\s*120\s*把/);
  expect(host.textContent).toContain("本周无其他订单");
  expect(
    calls.filter((call) => call.path !== "coordination/list").map((call) => call.path),
  ).toEqual(["coordination/propose"]);
});

it("keeps capacity ready when missing stock blocks purchasing and its dependent delivery review", async () => {
  await show();
  await click(button(plan.title));
  const purchase = row("采购脚垫");
  expect(purchase).toContain("待确认");
  expect(purchase).toContain("缺少判断适用条件所需的信息");
  expect(purchase).toContain(question);
  expect(purchase).toContain("库存少于订单所需脚垫时补货");
  expect(purchase).toContain("采购规则");
  const capacity = row("核对产能");
  expect(capacity).toContain("条件满足");
  expect(capacity).toContain("生产主管");
  expect(capacity).toContain("排产表");
  expect(capacity).not.toContain(question);
  const merge = row("汇总交付安排");
  expect(merge).toContain("等待前置节点的结果");
  expect(merge).toContain("采购脚垫、核对产能");
  expect(merge).toContain("经理批准");
  await click(button("校验计划"));
  expect(calls).toContainEqual({
    path: "coordination/validate",
    space: "a",
    input: { plan: JSON.stringify(plan) },
  });
  expect(host.textContent).toContain("计划结构校验通过");
});

it("clears both inputs and ignores a late history read after switching spaces", async () => {
  const late = deferred<Response>();
  historyRead = late.promise;
  await show();
  await fill("business", business);
  await fill("rules", rules);
  await click(button(plan.title));
  expect(calls).toContainEqual({ path: "coordination/get", space: "a", input: { id: summary.id } });
  await click(host.querySelector('[role="combobox"]'));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent === "印刷厂",
    ),
  );
  expect(calls).toContainEqual(expect.objectContaining({ path: "coordination/list", space: "b" }));
  expect(field("business").value).toBe("");
  expect(field("rules").value).toBe("");
  await fill("business", "印刷厂排版");
  late.resolve(Response.json({ json: draft }));
  await settle();
  expect(field("business").value).toBe("印刷厂排版");
  expect(host.textContent).not.toContain(plan.title);
  expect(host.textContent).not.toContain(plan.summary);
});

it("prefills the ticket brief and proposes against the original ticket version after edits", async () => {
  proposal = { ...draft, ticket };
  await show(ticketUrl);
  expect(calls[0]).toEqual(ticketRead);
  expect(field("business").value).toBe(`${source.title}\n\n${business}`);
  expect(field("rules").value).toBe("");
  expect(host.textContent).toContain(ticket.ref);
  expect(host.textContent).toContain("工单待分拣，暂不派工");
  await fill("business", business);
  await fill("rules", rules);
  await click(button("生成计划"));
  expect(calls.filter(({ path }) => path === "coordination/propose")).toEqual([
    {
      path: "coordination/propose",
      space: "a",
      input: { business, rules, ticket: version, requestId: expect.any(String) },
    },
  ]);
  expect(host.textContent).toContain("计划草案第 1 版");
  expect(host.textContent).toContain(plan.summary);
});

it("opens only the existing plan when the ticket already has a planId", async () => {
  ticketReply = () => Response.json({ json: { ...source, planId: draft.id } });
  historyRead = Promise.resolve(Response.json({ json: { ...draft, ticket } }));
  await show(ticketUrl);
  expect(calls).toEqual([
    ticketRead,
    { path: "coordination/get", space: "a", input: { id: draft.id } },
  ]);
  expect(host.textContent).toContain(plan.summary);
  expect(host.querySelector("textarea[name=business]")).toBeNull();
});

it("keeps ticket lookup failures and mismatched retries out of the ordinary planner", async () => {
  ticketReply = () => Response.json({ message: "Unavailable" }, { status: 403 });
  await show(ticketUrl);
  expect(host.textContent).toContain("无法核对原工单");
  expect(host.querySelector("form")).toBeNull();
  ticketReply = () => Response.json({ json: { ...source, id: "other" } });
  await click(button("重试"));
  expect(host.textContent).toContain("无法核对原工单");
  expect(host.querySelector("form")).toBeNull();
  expect(calls).toEqual([ticketRead, ticketRead]);
});

it("rejects an unlinked or outdated proposal and keeps the ticket version on retry", async () => {
  await show(ticketUrl);
  await click(button("生成计划"));
  expect(button("重试生成")).toBeDefined();
  expect(host.textContent).not.toContain(plan.summary);
  proposal = { ...draft, ticket: { ...ticket, updatedAt: "2026-01-01T09:00:00Z" } };
  await click(button("重试生成"));
  expect(button("重试生成")).toBeDefined();
  expect(host.textContent).not.toContain(plan.summary);
  expect(host.textContent).toContain(ticket.ref);
  const attempts = calls.filter(({ path }) => path === "coordination/propose");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({
    space: "a",
    input: { ticket: version, requestId: expect.any(String) },
  });
  expect(attempts[1]).toEqual(attempts[0]);
});

it("retries the linked plan without offering a new draft when the plan read fails", async () => {
  ticketReply = () => Response.json({ json: { ...source, planId: draft.id } });
  historyRead = Promise.resolve(Response.json({ message: "Unavailable" }, { status: 404 }));
  await show(ticketUrl);
  expect(host.querySelector("form")).toBeNull();
  historyRead = Promise.resolve(Response.json({ json: { ...draft, ticket } }));
  await click(button("重试"));
  const read = { path: "coordination/get", space: "a", input: { id: draft.id } };
  expect(calls).toEqual([ticketRead, read, read]);
  expect(host.textContent).toContain(plan.summary);
});
