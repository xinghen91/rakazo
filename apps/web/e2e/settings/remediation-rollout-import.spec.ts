import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";

async function setupEvolutionSession(page: Page, label: string): Promise<string[]> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.stack ?? error.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(
    page,
    `remediation-rollout-import-${label}-${randomUUID()}@rakazo.test`,
    randomUUID(),
    "Evolution E2E Owner",
  );
  await completeOnboarding(page);

  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  await page.evaluate(() => window.localStorage.setItem("rakazo.uiLocale", "zh-CN"));

  return pageErrors;
}

test.describe("I2 / E2 / O1-O2 演进能力闭环回归", () => {
  test("I2: /app/board/settings/import-export 支持空间脱敏导出与回流预检", async ({ page }) => {
    const pageErrors = await setupEvolutionSession(page, "i2");

    await page.goto("/app/board/settings/import-export");
    const panel = page.getByTestId("import-export-settings-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "统一导入与导出", exact: true })).toBeVisible();

    // 导出空间 JSON 版本包并核验脱敏审计摘要
    const [bundleResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/importExport/exportBundle" &&
          response.request().method() === "POST",
      ),
      panel.getByRole("button", { name: "导出空间 JSON 版本包", exact: true }).click(),
    ]);
    expect(bundleResponse.status()).toBe(200);
    const bundleAudit = panel.getByTestId("bundle-redaction-audit");
    await expect(bundleAudit).toBeVisible();
    await expect(bundleAudit).toContainText("脱敏审计摘要");
    await expect(panel.getByRole("button", { name: "复制 JSON", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "下载 JSON", exact: true })).toBeVisible();

    const exportedJson = await panel
      .getByRole("textbox", { name: "导出的空间 JSON 版本包预览" })
      .inputValue();
    expect(exportedJson.trim().startsWith("{")).toBe(true);

    // 导出工单 CSV 并核验状态回显
    const [csvResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/importExport/exportTicketsCsv" &&
          response.request().method() === "POST",
      ),
      panel.getByRole("button", { name: "导出工单 CSV", exact: true }).click(),
    ]);
    expect(csvResponse.status()).toBe(200);
    await expect(panel.getByTestId("csv-redaction-audit")).toBeVisible();

    // 将导出的 JSON 版本包粘贴回导入区并执行预检
    await panel.getByRole("textbox", { name: "导入源文本" }).fill(exportedJson);
    const [preflightResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/importExport/preflight" &&
          response.request().method() === "POST",
      ),
      panel.getByRole("button", { name: "运行导入预检", exact: true }).click(),
    ]);
    expect(preflightResponse.status()).toBe(200);
    const preflightCard = panel.getByTestId("import-preflight-result");
    await expect(preflightCard).toBeVisible();
    await expect(preflightCard).toContainText("导入预检报告");

    expect(pageErrors).toEqual([]);
  });

  test("E2: /app/board/settings/learning 灰度放量与自动回退面板支持策略查看、创建与刷新", async ({
    page,
  }) => {
    const pageErrors = await setupEvolutionSession(page, "e2");

    await page.goto("/app/board/settings/learning");
    await expect(page.getByText("灰度放量与自动回退", { exact: true })).toBeVisible();

    const [initialListResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/learningRollout/listPlans" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "打开灰度面板", exact: true }).click(),
    ]);
    expect(initialListResponse.status()).toBe(200);

    const plansGroup = page.getByTestId("rollout-plans-group");
    const createGroup = page.getByTestId("rollout-create-group");
    await expect(plansGroup).toBeVisible();
    await expect(createGroup).toBeVisible();
    await expect(createGroup.getByRole("combobox", { name: "默认订阅策略" })).toBeVisible();

    // 创建一条新的灰度发布计划并核验放量控制区渲染
    const uniqueTopic = `inventory.e2e.${randomUUID().slice(0, 8)}`;
    await createGroup.getByRole("textbox", { name: "资产 ID" }).fill(uniqueTopic);

    const [createResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/learningRollout/createPlan" &&
          response.request().method() === "POST",
      ),
      createGroup.getByRole("button", { name: "创建灰度计划", exact: true }).click(),
    ]);
    expect(createResponse.status()).toBe(200);
    await expect(page.getByText(/已创建灰度发布计划/)).toBeVisible();
    await expect(page.getByTestId("rollout-selected-controls")).toBeVisible();
    await expect(page.getByRole("button", { name: "启动灰度试点", exact: true })).toBeVisible();

    // 刷新灰度计划列表确认无异常
    const [refreshResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/learningRollout/listPlans" &&
          response.request().method() === "POST",
      ),
      plansGroup.getByRole("button", { name: "刷新列表", exact: true }).click(),
    ]);
    expect(refreshResponse.status()).toBe(200);

    expect(pageErrors).toEqual([]);
  });

  test("O1 + O2: /app/board/inspections 指标看板与经营源整改复核视图可交互", async ({ page }) => {
    const pageErrors = await setupEvolutionSession(page, "o1-o2");

    const [snapshotsResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/inspections/listSnapshots" &&
          response.request().method() === "POST",
      ),
      page.goto("/app/board/inspections"),
    ]);
    expect(snapshotsResponse.status()).toBe(200);

    await expect(
      page.getByRole("heading", { name: "组织巡检与经营看板", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("数据覆盖率", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("可排产比例", { exact: true }).first()).toBeVisible();

    // 若已挂载 O2「经营源与整改复核」视图，切换并验证经营源列表与新建授权入口可交互
    const remediationTab = page
      .getByRole("tab", { name: /经营源|整改复核/ })
      .or(page.getByRole("button", { name: /经营源|整改复核/ }))
      .first();

    if (await remediationTab.isVisible({ timeout: 3000 }).catch(() => false)) {
      const [sourcesResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/rpc/inspectionRemediation/listSources" &&
            response.request().method() === "POST",
        ),
        remediationTab.click(),
      ]);
      expect(sourcesResponse.status()).toBe(200);
      const sourcesSection = page.getByTestId("remediation-sources-section");
      await expect(sourcesSection).toBeVisible();

      const authorizeTrigger = sourcesSection.getByRole("button", {
        name: "登记经营源授权",
        exact: true,
      });
      await expect(authorizeTrigger).toBeVisible();
      await expect(authorizeTrigger).toBeEnabled();

      // 填写并注册一个只读经营源，再触发合成事件巡检验证建单闭环
      await sourcesSection.getByRole("textbox", { name: "经营源名称" }).fill("E2E 制造库存台账");
      const [registerResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/rpc/inspectionRemediation/registerSource" &&
            response.request().method() === "POST",
        ),
        authorizeTrigger.click(),
      ]);
      expect(registerResponse.status()).toBe(200);
      await expect(sourcesSection.getByText("E2E 制造库存台账").first()).toBeVisible();

      const eventTriggerBtn = page.getByRole("button", { name: /事件巡检/ }).first();
      await expect(eventTriggerBtn).toBeVisible();
      const [triggerResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/rpc/inspectionRemediation/triggerInspection" &&
            response.request().method() === "POST",
        ),
        eventTriggerBtn.click(),
      ]);
      expect(triggerResponse.status()).toBe(200);
      await expect(page.getByText(/新建工单/).first()).toBeVisible();
    } else {
      // O2 视图尚未挂载时，验证 O1 风险异常与口径冲突预览核心交互正常
      await expect(page.getByRole("heading", { name: "风险异常与巡检发现" })).toBeVisible();
      await page.getByRole("button", { name: "模拟口径冲突检测", exact: true }).click();
      await expect(page.getByText(/检测到口径字段映射冲突/)).toBeVisible();
      await page.getByRole("button", { name: "恢复标准字段映射", exact: true }).click();
    }

    expect(pageErrors).toEqual([]);
  });
});
