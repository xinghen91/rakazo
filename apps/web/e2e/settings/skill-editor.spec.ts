import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import {
  ACCOUNT_EXPORT_PAGE_PATH,
  AccountExportRecordSchema,
  accountExportPaths,
} from "@rakazo/contracts";
import { openAgentImportArchive } from "@rakazo/core";
import { clickAndWaitForRpc, completeOnboarding, rpc, signup } from "../helpers/helpers";

// agentSkills/get returns SKILL.md only. Read the persisted file map through the
// synthetic owner's account export, independently of the editor and its cache.
async function exportedSkill(page: Page, password: string, spaceId: string, skillId: string) {
  await page.goto(ACCOUNT_EXPORT_PAGE_PATH);
  await page.getByRole("button", { name: "Export data" }).click();
  const confirm = page.getByRole("dialog", { name: "Confirm it's you" });
  await confirm.getByLabel("Password", { exact: true }).fill(password);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    confirm.getByRole("button", { name: "Continue" }).click(),
  ]);
  const archive = openAgentImportArchive(await readFile(await download.path()), undefined, {
    findHome: false,
  });
  const records = archive.read(accountExportPaths.records(spaceId));
  for (const line of records.trim().split("\n")) {
    const record = JSON.parse(line);
    if (record.type === "agent_skill" && record.id === skillId)
      return AccountExportRecordSchema.parse(record);
  }
  throw new Error("Created skill missing from the owner's space export");
}

test("a custom skill keeps its edited document and replacement text file without a market lookup", async ({
  page,
}) => {
  const password = randomUUID();
  await signup(page, `skill-editor-${randomUUID()}@rakazo.test`, password, "Skill Editor");
  await completeOnboarding(page);
  const { current } = await rpc<RpcOutput<"spaces/list">>(page, "spaces/list", {});
  const lookups: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/rpc/marketplace/") || path === "/rpc/capabilities/catalogSearch")
      lookups.push(path);
  });
  await page.goto(`/app/board/settings/skills?spaceId=${encodeURIComponent(current.id)}`);
  const document = page.getByTestId("skill-document");
  const button = (name: string) => document.getByRole("button", { name, exact: true });
  const original = "stock-review";
  const renamed = "stock-reconciliation";
  const description = "Check available stock before reserving parts.";
  const initial = "Count all units.";
  const revised = "Count units by location.\nExclude frozen stock before reserving parts.";
  const path = "references/reservations.txt";
  const replacement = "仓库 A：预留 3 件。\n仓库 B：冻结 2 件。";
  await page.getByRole("button", { name: "新建技能", exact: true }).click();
  await document.getByLabel("技能名称").fill(original);
  await document.getByLabel("适用场景").fill(description);
  await document.getByLabel("执行说明").fill(initial);
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/agentSkills/create" &&
        response.request().method() === "POST",
    ),
    button("保存技能").click(),
  ]);
  expect(created.ok()).toBe(true);
  const { json: skill }: { json: RpcOutput<"agentSkills/create"> } = await created.json();
  expect(skill.name).toBe(original);
  await expect(document.locator("pre")).toContainText(initial);

  async function writeFile(text: string) {
    await button("新增或替换文件").click();
    await document.getByLabel("相对路径").fill(path);
    await document.getByLabel("纯文本内容").fill(text);
    await button("保存文件").click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toContainText(path);
    await clickAndWaitForRpc(
      page,
      confirmation.getByRole("button", { name: "确认写入" }),
      "agentSkills/update",
    );
    await expect(confirmation).toHaveCount(0);
    await expect(button("编辑")).toBeEnabled();
  }

  await writeFile("Reserve one unit.");
  await button("编辑").click();
  await expect(document.getByLabel("技能名称")).toHaveValue(original);
  await document.getByLabel("技能名称").fill(renamed);
  await document.getByLabel("执行说明").fill(revised);
  await clickAndWaitForRpc(page, button("保存技能"), "agentSkills/update");
  await expect(document.locator("pre")).toContainText(revised);
  await writeFile(replacement);

  await page.reload();
  const table = page.getByRole("table", { name: `${current.name} 的普通技能` });
  await table.getByRole("button", { name: renamed, exact: true }).click();
  await expect(document.locator("pre")).toContainText(revised);
  await expect(document.locator("pre")).not.toContainText(initial);
  await expect(document.getByText(description, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(document).toHaveCount(0);
  await expect(table.getByRole("button", { name: original, exact: true })).toHaveCount(0);
  expect(lookups).toEqual([]);

  const saved = await exportedSkill(page, password, current.id, skill.id);
  expect(saved).toMatchObject({
    name: renamed,
    description,
    content: expect.stringContaining(revised),
    files: { [path]: replacement },
  });
});
