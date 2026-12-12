import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { taskStatusStageKey } from "@rakazo/contracts";
import { chooseOption, completeOnboarding, rpc, signup } from "../helpers/helpers";

const settings = "/app/board/settings";
const coordination = `${settings}/coordination`;

async function setup(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(page, `coordination-${randomUUID()}@rakazo.test`, randomUUID(), "Coordination QA");
  await completeOnboarding(page);
  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  const { current: home } = await rpc<RpcOutput<"spaces/list">>(page, "spaces/list", {});
  const team = await rpc<RpcOutput<"spaces/create">>(page, "spaces/create", {
    name: "Assembly QA",
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      /^\/rpc\/(coordination\/(propose|start|review|control)|tickets\/(create|update|summon|move|moveSpace))$/.test(
        path,
      )
    )
      writes.push(path);
  });
  return { home, team, userId: me.userId, writes };
}

async function inSpace<
  Path extends
    | "boards/saveTaskStatus"
    | "boards/saveTypeStatuses"
    | "tickets/create"
    | "tickets/get"
    | "tickets/timeline"
    | "tickets/conversations",
>(page: Page, spaceId: string, path: Path, json: RpcInput<Path>): Promise<RpcOutput<Path>> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { "x-rakazo-space-id": spaceId },
    data: { json },
  });
  await expect(response).toBeOK();
  return (await response.json()).json;
}

test("the board opens an empty plan in the selected space and settings keep that target", async ({
  page,
}) => {
  const { home, team, writes } = await setup(page);
  await page.goto("/app/board");
  const space = page.getByRole("combobox", { name: "切换空间" });
  await expect(space).toHaveText(home.name);
  await chooseOption(space, team.name);
  const entry = page.getByRole("link", { name: "发起协同" });
  await expect(entry).toHaveAttribute("href", `${coordination}?spaceId=${team.id}`);
  const history = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rpc/coordination/list",
  );
  await entry.click();
  const response = await history;
  expect(response.ok()).toBe(true);
  expect(response.request().headers()["x-rakazo-space-id"]).toBe(team.id);
  await expect(page).toHaveURL(`${coordination}?spaceId=${team.id}`);
  await expect(page.getByRole("combobox", { name: "目标空间" })).toHaveText(team.name);
  await expect(page.getByLabel("业务描述", { exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: "生成计划" })).toBeDisabled();

  const nav = page.getByTestId("org-settings-shell").getByRole("navigation");
  await nav.getByRole("link", { name: "Agent 配置", exact: true }).click();
  await expect(page).toHaveURL(`${settings}/agents?spaceId=${team.id}`);
  await expect(page.getByTestId("agent-management").locator("header")).toContainText(team.name);
  await nav.getByRole("link", { name: "行业与调度" }).click();
  await expect(page).toHaveURL(`${coordination}?spaceId=${team.id}`);
  await expect(page.getByRole("combobox", { name: "目标空间" })).toHaveText(team.name);
  expect(writes).toEqual([]);
});

async function checkStage(detail: Locator) {
  await detail.getByRole("button", { name: /Ticket type/ }).click();
  await expect(detail.getByLabel("Stage", { exact: true })).toHaveText("待复检");
}

test("a title edit keeps the Chinese stage and handing off reads the saved ticket without dispatch", async ({
  page,
}) => {
  const { home, team, userId, writes } = await setup(page);
  const first = await inSpace(page, home.id, "boards/saveTaskStatus", {
    name: "待初检",
    category: "unstarted",
  });
  const second = await inSpace(page, home.id, "boards/saveTaskStatus", {
    name: "待复检",
    category: "unstarted",
  });
  await inSpace(page, home.id, "boards/saveTypeStatuses", {
    settings: { name: "质检", description: "", active: true, isDefault: true },
    statusIds: [first.id, second.id],
    defaultStatusId: first.id,
  });
  // A human assignee lets the test observe assignment changes without starting a model run.
  const ticket = await inSpace(page, home.id, "tickets/create", {
    title: "核对餐椅订单",
    description: "检查十二把餐椅的脚垫数量。",
    priority: "normal",
    stageKey: taskStatusStageKey(second.id),
    assigneeUserId: userId,
  });
  expect(ticket).toMatchObject({
    status: "todo",
    statusId: second.id,
    stageKey: taskStatusStageKey(second.id),
    createdByUserId: userId,
    assigneeUserId: userId,
  });
  const read = () => inSpace(page, home.id, "tickets/get", { id: ticket.id });
  const activity = () =>
    Promise.all([
      inSpace(page, home.id, "tickets/timeline", { ticketId: ticket.id }),
      inSpace(page, home.id, "tickets/conversations", { ticketId: ticket.id }),
    ]);
  const before = await activity();
  await page.goto("/app/board");
  const card = page.getByTestId(`board-card-${ticket.id}`);
  await card.click();
  const detail = page.getByRole("dialog", { name: ticket.title, exact: true });
  await checkStage(detail);
  const title = "复核餐椅订单";
  await detail.getByLabel("Title", { exact: true }).fill(title);
  await expect(detail.getByRole("button", { name: "保存后发起协同" })).toBeDisabled();
  await expect(detail.getByRole("link", { name: "交给小队" })).toHaveCount(0);
  const saved = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rpc/tickets/update",
  );
  await detail.getByRole("button", { name: "Save", exact: true }).click();
  const update = await saved;
  expect(update.ok()).toBe(true);
  expect(update.request().postDataJSON().json).toEqual({ id: ticket.id, title });
  await expect(card).toContainText(title);
  const original = await read();
  expect(original).toEqual({ ...ticket, title, updatedAt: expect.any(String) });
  expect(await activity()).toEqual(before);

  await card.click();
  const reopened = page.getByRole("dialog", { name: title, exact: true });
  await checkStage(reopened);
  const handoff = reopened.getByRole("link", { name: "交给小队" });
  const url = `${coordination}?spaceId=${home.id}&ticketId=${ticket.id}`;
  await expect(handoff).toHaveAttribute("href", url);
  const target = page.getByRole("combobox", { name: "目标空间" });
  const business = page.getByLabel("业务描述", { exact: true });
  async function checkSource(open: () => Promise<unknown>) {
    const [response] = await Promise.all([
      page.waitForResponse((reply) => new URL(reply.url()).pathname === "/rpc/coordination/ticket"),
      open(),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().headers()["x-rakazo-space-id"]).toBe(home.id);
    expect(response.request().postDataJSON().json).toEqual({ id: ticket.id });
    expect((await response.json()).json).toMatchObject({
      id: ticket.id,
      updatedAt: original.updatedAt,
      planId: null,
    });
    await expect(page).toHaveURL(url);
    await expect(target).toHaveText(home.name);
    await expect(page.getByRole("status").filter({ hasText: ticket.ref })).toBeVisible();
    await expect(business).toHaveValue(`${title}\n\n${ticket.description}`);
  }
  await checkSource(() => handoff.click());
  await business.fill("仅修改本地计划草稿");
  await checkSource(() => page.reload());
  await chooseOption(target, team.name);
  await expect(page).toHaveURL(`${coordination}?spaceId=${team.id}`);
  await expect(target).toHaveText(team.name);
  await expect(business).toHaveValue("");
  await expect(page.getByRole("status").filter({ hasText: ticket.ref })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "生成计划" })).toBeDisabled();
  expect(await read()).toEqual(original);
  expect(await activity()).toEqual(before);
  expect(writes).toEqual(["/rpc/tickets/update"]);
});
