import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { chooseOption, completeOnboarding, rpc, signup } from "../helpers/helpers";

async function setup(page: Page) {
  await signup(page, `crew-conflict-${randomUUID()}@rakazo.test`, randomUUID(), "巡展负责人");
  await completeOnboarding(page);
  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  const addAgent = (name: string) =>
    rpc<RpcOutput<"bots/create">>(page, "bots/create", { name, computerMode: "team" });
  const original = await addAgent("现场协调员");
  const replacement = await addAgent("展务主管");
  const botIds = [original.id, replacement.id];
  const crew = await rpc<RpcOutput<"groups/create">>(page, "groups/create", {
    name: "巡展执行小队",
    botIds,
    leaderBotId: original.id,
  });
  expect(crew).toMatchObject({ leaderBotId: original.id, leaderConfirmed: true });
  await page.evaluate(() => localStorage.setItem("rakazo.uiLocale", "zh-CN"));

  const option = (name: string) => `${crew.name}（队长 ${name}）`;
  const assignment = (leaderBotId: string) => ({
    assigneeGroupId: crew.id,
    assigneeBotId: null,
    expectedLeaderBotId: leaderBotId,
  });

  // 只延迟第一次真实提交。等另一端改选队长后，原样放行已发出的旧请求。
  async function conflict(action: "create" | "update", submit: () => Promise<void>) {
    const path = `**/rpc/tickets/${action}`;
    const release = deferred();
    await page.route(
      path,
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const [request] = await Promise.all([page.waitForRequest(path), submit()]);
    try {
      expect(request.postDataJSON().json).toMatchObject(assignment(original.id));
      const changed = await rpc<RpcOutput<"groups/update">>(page, "groups/update", {
        groupId: crew.id,
        expectedUpdatedAt: crew.updatedAt,
        expectedBotIds: botIds,
        leaderBotId: replacement.id,
      });
      expect(changed).toMatchObject({
        id: crew.id,
        leaderBotId: replacement.id,
        leaderConfirmed: true,
      });
    } finally {
      release.resolve();
    }
    const response = await request.response();
    expect(response?.status()).toBe(409);
    expect(await response?.json()).toMatchObject({ json: { code: "CONFLICT" } });
  }

  async function retry(action: "create" | "update", submit: () => Promise<void>) {
    const [response] = await Promise.all([
      page.waitForResponse(`**/rpc/tickets/${action}`),
      submit(),
    ]);
    expect(response.request().postDataJSON().json).toMatchObject(assignment(replacement.id));
    expect(response.ok()).toBe(true);
    const saved: RpcOutput<"tickets/create"> = (await response.json()).json;
    expect(saved).toMatchObject({
      spaceId: crew.spaceId,
      assigneeGroupId: crew.id,
      assigneeBotId: null,
    });
    return saved;
  }

  const timeline = (ticketId: string) =>
    rpc<RpcOutput<"tickets/timeline">>(page, "tickets/timeline", { ticketId });
  async function checkDispatch(ticketId: string) {
    // 后台工单运行只在工单动态中记录，通用活动列表会过滤这类运行。
    await expect
      .poll(
        async () => {
          const events = await timeline(ticketId);
          return events.filter((event) => event.kind === "run_started");
        },
        { timeout: 30_000 },
      )
      .toEqual([
        expect.objectContaining({
          ticketId,
          actorType: "bot",
          actorId: replacement.id,
          metadata: expect.objectContaining({ runId: expect.any(String) }),
        }),
      ]);
  }

  return {
    conflict,
    retry,
    timeline,
    checkDispatch,
    oldOption: option(original.name),
    newOption: option(replacement.name),
  };
}

test("创建工单时队长被更换，旧提交不落单，保留草稿并重选后只派给新队长", async ({ page }) => {
  const { conflict, retry, checkDispatch, oldOption, newOption } = await setup(page);
  const title = "复核巡展运输通道";
  const description = "确认展柜能否通过卸货区。";
  const matches = async () =>
    (await rpc<RpcOutput<"tickets/list">>(page, "tickets/list", { scope: "board", q: title }))
      .tickets;
  await page.goto("/app/board");
  await page.getByRole("button", { name: "新建工单", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建工单" });
  const subject = dialog.getByLabel("标题", { exact: true });
  const body = dialog.getByLabel("描述", { exact: true });
  const crew = dialog.getByRole("combobox", { name: "执行小队" });
  const submit = () => dialog.getByRole("button", { name: "创建", exact: true }).click();
  await subject.fill(title);
  await body.fill(description);
  await chooseOption(crew, oldOption);
  await conflict("create", submit);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(subject).toHaveValue(title);
  await expect(body).toHaveValue(description);
  await expect(crew).toHaveText("未分配");
  expect(await matches()).toEqual([]);

  await chooseOption(crew, newOption);
  await expect(crew).toHaveText(newOption);
  const saved = await retry("create", submit);
  await expect(dialog).toBeHidden();
  expect(await matches()).toMatchObject([{ id: saved.id, title, description }]);
  await checkDispatch(saved.id);
});

test("已有工单指派遇到队长变更，保留原工单和动态，重选后仅新队长接单", async ({ page }) => {
  const { conflict, retry, timeline, checkDispatch, oldOption, newOption } = await setup(page);
  const ticket = await rpc<RpcOutput<"tickets/create">>(page, "tickets/create", {
    title: "核对巡展场地",
  });
  const before = await timeline(ticket.id);
  await page.goto("/app/board");
  await page.getByTestId(`board-card-${ticket.id}`).click();
  const dialog = page.getByRole("dialog", { name: ticket.title, exact: true });
  const crew = dialog.getByRole("combobox", { name: "执行小队" });
  await conflict("update", () => chooseOption(crew, oldOption));
  await expect(crew).toBeEnabled();
  await expect(crew).toHaveText("未分配");
  expect(await rpc(page, "tickets/get", { id: ticket.id })).toEqual(ticket);
  expect(await timeline(ticket.id)).toEqual(before);

  const saved = await retry("update", () => chooseOption(crew, newOption));
  expect(saved.id).toBe(ticket.id);
  await expect(crew).toHaveText(newOption);
  await checkDispatch(ticket.id);
  expect(
    (await timeline(ticket.id)).filter((event) => event.kind === "assignee_changed"),
  ).toHaveLength(1);
});
