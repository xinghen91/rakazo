import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";

test("O1 & W2: 组织巡检看板全链路交互与收件箱通道诊断回归（零 pageerror）", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.stack ?? error.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(
    page,
    `evolution-inspection-smoke-${randomUUID()}@rakazo.test`,
    randomUUID(),
    "Evolution Smoke Owner",
  );
  await completeOnboarding(page);

  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  await page.evaluate(() => window.localStorage.setItem("rakazo.uiLocale", "zh-CN"));

  await page.goto("/app/board");
  const workspace = page.getByTestId("workspace-shell");
  await expect(workspace).toBeVisible();

  // 1. 从工作区侧边栏进入组织巡检看板，等待初始演示快照与经营指标卡片渲染完成
  const [initialSnapshotsResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/listSnapshots" &&
        response.request().method() === "POST",
    ),
    workspace.getByRole("link", { name: "组织巡检看板", exact: true }).click(),
  ]);
  await expect(page).toHaveURL(/\/app\/board\/inspections$/);
  expect(initialSnapshotsResponse.status()).toBe(200);
  const initialSnapshots: RpcOutput<"inspections/listSnapshots"> = (
    await initialSnapshotsResponse.json()
  ).json;
  expect(initialSnapshots.items.length).toBeGreaterThanOrEqual(1);
  const initialSnapshotCount = initialSnapshots.items.length;

  await expect(
    page.getByRole("heading", { name: "组织巡检与经营看板", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("演示样例", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("数据覆盖率", { exact: true })).toBeVisible();
  await expect(page.getByText("可排产比例", { exact: true }).first()).toBeVisible();
  const snapshotSelector = page.getByRole("combobox", { name: "选择历史快照版本" });
  await expect(snapshotSelector).toContainText("第 1 版");

  // 2. 点击「一键运行巡检」，验证 POST /rpc/inspections/run 返回 200、版本数增长并展示趋势对比标签
  const [runResponse, refreshedSnapshotsResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/run" &&
        response.request().method() === "POST",
    ),
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/listSnapshots" &&
        response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "一键运行巡检", exact: true }).click(),
  ]);
  expect(runResponse.status()).toBe(200);
  const runPayload: RpcOutput<"inspections/run"> = (await runResponse.json()).json;
  expect(runPayload.snapshot.revision).toBeGreaterThanOrEqual(2);
  expect(runPayload.comparison).not.toBeNull();

  expect(refreshedSnapshotsResponse.status()).toBe(200);
  const refreshedSnapshots: RpcOutput<"inspections/listSnapshots"> = (
    await refreshedSnapshotsResponse.json()
  ).json;
  expect(refreshedSnapshots.items.length).toBeGreaterThan(initialSnapshotCount);

  await expect(page.getByText(/已完成第 \d+ 版组织巡检/)).toBeVisible();
  await expect(snapshotSelector).toContainText(`第 ${runPayload.snapshot.revision} 版`);
  await expect(page.getByText(/数据补齐|业务变化|范围变化|口径变更/).first()).toBeVisible();

  // 3. 点击指标卡片「穿透明细」，验证弹出 metric-drill-dialog、展示真实明细行并干净关闭无残留遮罩
  const [drillResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/drillMetric" &&
        response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "穿透明细：可排产比例", exact: true }).click(),
  ]);
  expect(drillResponse.status()).toBe(200);
  const drillPayload: RpcOutput<"inspections/drillMetric"> = (await drillResponse.json()).json;
  expect(drillPayload.rows.length).toBeGreaterThan(0);

  const drillDialog = page.getByTestId("metric-drill-dialog");
  await expect(drillDialog).toBeVisible();
  await expect(drillDialog.getByRole("table")).toBeVisible();
  expect(await drillDialog.getByRole("row").count()).toBeGreaterThan(1);
  await expect(drillDialog).toContainText(
    drillPayload.rows[0]!.evidenceRef ?? drillPayload.rows[0]!.objectId,
  );

  await drillDialog.getByRole("button", { name: /^(关闭|Close)$/ }).click();
  await expect(drillDialog).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);

  // 4. 在风险异常列表对一条待处置异常执行状态流转，验证 POST /rpc/inspections/transitionFinding 返回 200
  const startHandleButton = page.getByRole("button", { name: "开始处理", exact: true }).first();
  await expect(startHandleButton).toBeVisible();
  const [inProgressResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/transitionFinding" &&
        response.request().method() === "POST",
    ),
    startHandleButton.click(),
  ]);
  expect(inProgressResponse.status()).toBe(200);
  const inProgressFinding: RpcOutput<"inspections/transitionFinding"> = (
    await inProgressResponse.json()
  ).json;
  expect(inProgressFinding.status).toBe("in_progress");
  await expect(page.getByText("处理中", { exact: true }).first()).toBeVisible();

  const submitReviewButton = page.getByRole("button", { name: "提交待复核", exact: true }).first();
  await expect(submitReviewButton).toBeVisible();
  const [pendingReviewResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/inspections/transitionFinding" &&
        response.request().method() === "POST",
    ),
    submitReviewButton.click(),
  ]);
  expect(pendingReviewResponse.status()).toBe(200);
  const pendingReviewFinding: RpcOutput<"inspections/transitionFinding"> = (
    await pendingReviewResponse.json()
  ).json;
  expect(pendingReviewFinding.status).toBe("pending_review");
  await expect(page.getByText("待复核", { exact: true }).first()).toBeVisible();

  // 5. 从侧边栏进入「收件箱」，验证 InboxDiagnosticsBanner 可见并展开核对逐通道诊断与设置链接
  await workspace.locator('a[href="/app/inbox"]').click();
  await expect(page).toHaveURL(/\/app\/inbox$/);

  const diagnosticsBanner = page.getByTestId("inbox-diagnostics-banner");
  await expect(diagnosticsBanner).toBeVisible();
  await expect(diagnosticsBanner).toContainText("通知通道诊断");

  const notificationsLink = diagnosticsBanner.getByRole("link", {
    name: "通知设置",
    exact: true,
  });
  await expect(notificationsLink).toBeVisible();
  await expect(notificationsLink).toHaveAttribute("href", "/app/board/settings/notifications");

  await diagnosticsBanner.getByRole("button", { name: "展开逐通道诊断", exact: true }).click();
  const diagnosticsDetails = diagnosticsBanner.getByTestId("inbox-diagnostics-details");
  await expect(diagnosticsDetails).toBeVisible();
  await expect(diagnosticsDetails.getByTestId("channel-diagnostic-inbox")).toContainText("可投递");
  await expect(diagnosticsDetails.getByTestId("channel-diagnostic-email")).toContainText(
    "USER_SWITCH_OFF",
  );
  await expect(diagnosticsDetails).toContainText("收件箱定位路径：");

  await diagnosticsBanner.getByRole("button", { name: "收起通道诊断", exact: true }).click();
  await expect(diagnosticsDetails).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
