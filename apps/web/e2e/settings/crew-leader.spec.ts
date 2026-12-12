import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { chooseOption, completeOnboarding, rpc, signup } from "../helpers/helpers";

const crewName = "巡展执行小队";

async function submit(
  page: Page,
  button: Locator,
  path: "groups/create" | "groups/update",
  expected: (RpcInput<"groups/create"> | RpcInput<"groups/update">) & { leaderBotId: string },
) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (reply) =>
        new URL(reply.url()).pathname === `/rpc/${path}` && reply.request().method() === "POST",
    ),
    button.click(),
  ]);
  expect(response.request().postDataJSON().json).toMatchObject(expected);
  expect(response.ok()).toBe(true);
  const saved: RpcOutput<"groups/create"> = (await response.json()).json;
  expect(saved).toMatchObject({
    name: crewName,
    leaderBotId: expected.leaderBotId,
    leaderConfirmed: true,
  });
  return saved;
}

test("小队设置可指定第二名成员为队长，刷新后改选并重载仍保留明确选择", async ({ page }) => {
  await signup(page, `crew-leader-${randomUUID()}@rakazo.test`, randomUUID(), "巡展负责人");
  await completeOnboarding(page);
  const addAgent = (name: string) =>
    rpc<RpcOutput<"bots/create">>(page, "bots/create", { name, computerMode: "team" });
  const first = await addAgent("场地勘查员");
  const second = await addAgent("展务协调员");
  const botIds = [first.id, second.id];
  await page.evaluate(() => localStorage.setItem("rakazo.uiLocale", "zh-CN"));
  await page.goto("/app/board/settings/crews");
  const settings = page.getByTestId("org-settings-shell");
  const row = settings
    .getByRole("listitem")
    .filter({ has: page.getByText(crewName, { exact: true }) });
  const dialog = page.getByRole("dialog");
  const leader = dialog.getByRole("combobox", { name: "小队队长" });

  await settings.getByRole("button", { name: "新建小队", exact: true }).click();
  await dialog.getByRole("textbox", { name: "名称", exact: true }).fill(crewName);
  await expect(leader).toBeDisabled();
  for (const agent of [first, second]) {
    await dialog.getByRole("checkbox", { name: `把 ${agent.name} 加入群组`, exact: true }).click();
    await expect(
      dialog.getByRole("checkbox", { name: `把 ${agent.name} 移出群组`, exact: true }),
    ).toBeChecked();
  }
  const create = dialog.getByRole("button", { name: "创建群组", exact: true });
  await expect(create).toBeDisabled();
  await chooseOption(leader, second.name);
  await expect(leader).toHaveText(second.name);
  const created = await submit(page, create, "groups/create", {
    name: crewName,
    botIds,
    leaderBotId: second.id,
  });
  expect(created.spaceId).toBe(first.spaceId);
  expect(created.members.map((member) => member.botId)).toEqual(botIds);
  await expect(dialog).toBeHidden();

  async function reloadAndOpen(expected: { id: string; name: string }) {
    await page.reload();
    await expect(row.getByText("（队长）", { exact: true })).toBeVisible();
    await expect(row).toContainText(`${expected.name}（队长）`);
    const stored = await rpc<RpcOutput<"groups/get">>(page, "groups/get", { groupId: created.id });
    expect(stored).toMatchObject({
      id: created.id,
      spaceId: first.spaceId,
      leaderBotId: expected.id,
      leaderConfirmed: true,
    });
    expect(stored.members.map((member) => member.botId)).toEqual(botIds);
    await row.getByRole("button", { name: "设置", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "小队名称" })).toHaveValue(crewName);
    await expect(leader).toHaveText(expected.name);
    await expect(dialog.getByRole("button", { name: "确认队长" })).toHaveCount(0);
    return stored;
  }

  const before = await reloadAndOpen(second);
  await chooseOption(leader, first.name);
  await expect(leader).toHaveText(first.name);
  const save = dialog.getByRole("button", { name: "保存小队设置", exact: true });
  const updated = await submit(page, save, "groups/update", {
    groupId: created.id,
    leaderBotId: first.id,
    expectedUpdatedAt: before.updatedAt,
    expectedBotIds: botIds,
  });
  expect(updated.id).toBe(created.id);
  await expect(dialog).toBeHidden();
  await reloadAndOpen(first);
});
