import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { completeOnboarding, openBotSettings, rpc, signup } from "../helpers/helpers";

test("a new agent can disable learning search, reload and enable it again", async ({ page }) => {
  await signup(page, `learning-tools-${randomUUID()}@rakazo.test`, randomUUID(), "Learning QA");
  await completeOnboarding(page);
  const agent = await rpc<RpcOutput<"bots/create">>(page, "bots/create", {
    name: "Learning Scout",
    computerMode: "team",
  });
  expect(agent.disabledBuiltinTools).toEqual([]);

  await page.evaluate(() => localStorage.setItem("rakazo.uiLocale", "zh-CN"));
  await page.goto(`/app/${agent.id}`);
  const tools = page.getByTestId("bot-settings-tools");
  const picker = tools.getByRole("combobox", { name: "禁用工具" });
  const option = page.getByRole("option", { name: "搜索学习资产", exact: true });
  const enable = tools.getByRole("button", { name: "启用 搜索学习资产", exact: true });

  async function openSettings() {
    await openBotSettings(page);
    await expect(page.getByTestId("bot-profile-header")).toContainText(agent.name);
    await expect(picker).toBeEnabled();
  }

  async function saveAndVerify(action: () => Promise<void>, disabledBuiltinTools: string[]) {
    const [response] = await Promise.all([
      page.waitForResponse((result) => {
        const request = result.request();
        return (
          new URL(result.url()).pathname === "/rpc/bots/update" &&
          request.method() === "POST" &&
          Array.isArray(request.postDataJSON().json.disabledBuiltinTools)
        );
      }),
      action(),
    ]);
    expect(response.request().postDataJSON().json).toMatchObject({
      botId: agent.id,
      disabledBuiltinTools,
    });
    expect(response.ok()).toBe(true);
    const expected = { id: agent.id, spaceId: agent.spaceId, disabledBuiltinTools };
    expect((await response.json()).json).toMatchObject(expected);
    const stored = await rpc<RpcOutput<"bots/get">>(page, "bots/get", { botId: agent.id });
    expect(stored).toMatchObject(expected);
  }

  await openSettings();
  await expect(enable).toHaveCount(0);
  await picker.click();
  await saveAndVerify(() => option.click(), ["search_learning_assets"]);
  await expect(enable).toBeVisible();

  await page.reload();
  await openSettings();
  await expect(enable).toBeVisible();
  await picker.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(option).toHaveCount(0);
  await page.keyboard.press("Escape");
  await saveAndVerify(() => enable.click(), []);

  await page.reload();
  await openSettings();
  await expect(enable).toHaveCount(0);
  await picker.click();
  await expect(option).toBeVisible();
});
