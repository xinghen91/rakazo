import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";

const settings = "/app/board/settings/skills";
const name = "reconcile-parts";

async function inSpace<
  Path extends
    | "bots/create"
    | "agentSkills/create"
    | "agentSkills/update"
    | "agentSkills/assignment",
>(page: Page, spaceId: string, path: Path, json: RpcInput<Path>): Promise<RpcOutput<Path>> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { "x-rakazo-space-id": spaceId },
    data: { json },
  });
  await expect(response).toBeOK();
  return (await response.json()).json;
}

test("skill grants and revoking the last agent stay in the selected settings space", async ({
  page,
}) => {
  await signup(page, `skill-scope-${Date.now()}@rakazo.test`, randomUUID(), "Skill Owner");
  await completeOnboarding(page);
  const { current: home } = await rpc<RpcOutput<"spaces/list">>(page, "spaces/list", {});
  const team = await rpc<RpcOutput<"spaces/create">>(page, "spaces/create", { name: "Warehouse" });
  const planner = await inSpace(page, home.id, "bots/create", {
    name: "Planner",
    computerMode: "team",
  });
  const reviewer = await inSpace(page, home.id, "bots/create", {
    name: "Reviewer",
    computerMode: "team",
  });
  const scout = await inSpace(page, team.id, "bots/create", {
    name: "Scout",
    computerMode: "team",
  });
  const { id: skillId } = await inSpace(page, home.id, "agentSkills/create", {
    name,
    description: "Reconcile stock and reservations",
    body: "Compare units before adding.",
  });
  await inSpace(page, home.id, "agentSkills/update", {
    skillId,
    file: { path: "example.txt", content: "Reserve three units." },
  });

  const read = (spaceId: string) => inSpace(page, spaceId, "agentSkills/assignment", { skillId });
  const dialog = page.getByTestId("skill-assignment");
  const agent = (label: string) => dialog.getByRole("checkbox", { name: label, exact: true });
  const row = (space: string) =>
    page
      .getByRole("table", { name: `${space} 的普通技能` })
      .getByRole("row")
      .filter({
        has: page.getByRole("button", { name, exact: true }),
      });
  async function open(space: string) {
    await row(space)
      .getByRole("button", { name: `管理 ${name} 的 Agent 授权` })
      .click();
    await expect(dialog).toContainText(space);
    await expect(dialog.getByRole("combobox")).toBeEnabled();
  }
  async function selectAgents(space: string) {
    await expect(row(space)).toContainText("继承空间权限");
    await open(space);
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: "仅指定的 Agent", exact: true }).click();
  }
  async function save(spaceId: string, expectedRevision: number, botIds: string[]) {
    const response = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/rpc/agentSkills/assign" &&
        res.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "保存授权" }).click();
    const saved = await response;
    expect(saved.request().headers()["x-rakazo-space-id"]).toBe(spaceId);
    expect(saved.request().postDataJSON().json).toEqual({
      skillId,
      mode: "selected",
      expectedRevision,
      botIds,
    });
    expect(saved.ok()).toBe(true);
    await expect(dialog).toHaveCount(0);
    expect(await read(spaceId)).toMatchObject({
      skillId,
      mode: "selected",
      revision: expectedRevision + 1,
      botIds,
    });
  }

  await page.goto(settings);
  await selectAgents(home.name);
  await agent(planner.name).click();
  await expect(agent(planner.name)).toBeChecked();
  await expect(agent(reviewer.name)).not.toBeChecked();
  await expect(agent(scout.name)).toHaveCount(0);
  await save(home.id, 0, [planner.id]);
  await page.reload();
  await expect(row(home.name)).toContainText(planner.name);

  await page.getByRole("combobox", { name: "目标空间" }).click();
  await page.getByRole("option", { name: team.name, exact: true }).click();
  await selectAgents(team.name);
  await agent(scout.name).click();
  await expect(agent(planner.name)).toHaveCount(0);
  await expect(agent(reviewer.name)).toHaveCount(0);
  await save(team.id, 0, [scout.id]);
  await page.reload();
  await expect(row(team.name)).toContainText(scout.name);

  // The global selection is still Warehouse. The explicit settings link must own the write.
  await page.goto(`${settings}?spaceId=${encodeURIComponent(home.id)}`);
  await open(home.name);
  await expect(agent(planner.name)).toBeChecked();
  await expect(agent(reviewer.name)).not.toBeChecked();
  await dialog.getByRole("button", { name: "全部取消" }).click();
  await expect(agent(planner.name)).not.toBeChecked();
  await save(home.id, 1, []);
  await page.reload();
  await expect(row(home.name)).toContainText("无人获权");

  await page.goto(`${settings}?spaceId=${encodeURIComponent(team.id)}`);
  await open(team.name);
  await expect(agent(scout.name)).toBeChecked();
  expect(await read(team.id)).toMatchObject({
    skillId,
    mode: "selected",
    revision: 1,
    botIds: [scout.id],
  });
});
