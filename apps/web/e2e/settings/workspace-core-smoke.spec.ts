import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import { chooseOption, completeOnboarding, rpc, signup } from "../helpers/helpers";

async function setupWorkspace(
  page: Page,
  options: {
    viewport?: { width: number; height: number };
    enableSprintAndTriage?: boolean;
  } = {},
) {
  const { viewport = { width: 1440, height: 900 }, enableSprintAndTriage = false } = options;
  await page.setViewportSize(viewport);

  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.stack ?? error.message);
  });

  await signup(page, `workspace-smoke-${randomUUID()}@rakazo.test`, randomUUID(), "工作区验收员");
  await completeOnboarding(page);

  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }

  const { current: space } = await rpc<RpcOutput<"spaces/list">>(page, "spaces/list", {});
  if (enableSprintAndTriage) {
    await rpc<RpcOutput<"spaceTaskSettings/save">>(page, "spaceTaskSettings/save", {
      ...DEFAULT_SPACE_TASK_SETTINGS,
      spaceId: space.id,
      sprintEnabled: true,
      triageEnabled: true,
    });
  }

  await page.evaluate(() => localStorage.setItem("rakazo.uiLocale", "zh-CN"));
  return { space, pageErrors };
}

test("看板新建工单并在详情页新增评论、子任务与更新状态，刷新后持久化保留", async ({ page }) => {
  const { pageErrors } = await setupWorkspace(page);
  const ticketTitle = "核对季度工作区交付清单";
  const ticketDescription = "确认看板建单、评论、子任务与状态变更在刷新后完整保留。";
  const commentBody = "已完成首轮桌面与 Web 冒烟路径核对。";
  const subtaskTitle = "补充窄窗口弹窗关闭交互检查";

  await page.goto("/app/board");
  await expect(page.getByTestId("board-columns")).toBeVisible();

  await page.getByRole("button", { name: "新建工单", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "新建工单", exact: true });
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel("标题", { exact: true }).fill(ticketTitle);
  await createDialog.getByLabel("描述", { exact: true }).fill(ticketDescription);

  const [createResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/tickets/create" &&
        response.request().method() === "POST",
    ),
    createDialog.getByRole("button", { name: "创建", exact: true }).click(),
  ]);
  expect(createResponse.ok()).toBe(true);
  const createdTicket: RpcOutput<"tickets/create"> = (await createResponse.json()).json;
  expect(createdTicket).toMatchObject({
    title: ticketTitle,
    description: ticketDescription,
    status: "todo",
  });
  await expect(createDialog).toBeHidden();

  const card = page.getByTestId(`board-card-${createdTicket.id}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(createdTicket.ref);
  await expect(card).toContainText(ticketTitle);

  await card.click();
  const detail = page.getByRole("dialog", { name: ticketTitle, exact: true });
  await expect(detail).toBeVisible();
  await expect(detail.getByLabel("标题", { exact: true })).toHaveValue(ticketTitle);
  await expect(detail.getByTestId("ticket-description")).toHaveValue(ticketDescription);

  const comments = detail.getByTestId("ticket-comments");
  const commentInput = comments.getByRole("textbox", { name: "评论", exact: true });
  await commentInput.fill(commentBody);
  const [commentResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/tickets/comment" &&
        response.request().method() === "POST",
    ),
    comments.getByRole("button", { name: "评论", exact: true }).click(),
  ]);
  expect(commentResponse.ok()).toBe(true);
  await expect(comments).toContainText(commentBody);
  await expect(commentInput).toHaveValue("");

  const subtasks = detail.getByTestId("ticket-subtasks");
  await subtasks.getByRole("button", { name: "添加子任务", exact: true }).click();
  const subtaskInput = subtasks.getByRole("textbox", { name: "子任务标题", exact: true });
  await subtaskInput.fill(subtaskTitle);
  const [subtaskCreateResponse, subtaskLinkResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/tickets/create" &&
        response.request().method() === "POST",
    ),
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/tickets/changeLink" &&
        response.request().method() === "POST",
    ),
    subtasks.getByRole("button", { name: "添加", exact: true }).click(),
  ]);
  expect(subtaskCreateResponse.ok()).toBe(true);
  expect(subtaskLinkResponse.ok()).toBe(true);
  const createdSubtask: RpcOutput<"tickets/create"> = (await subtaskCreateResponse.json()).json;
  await expect(subtasks).toContainText(subtaskTitle);
  await expect(subtaskInput).toHaveCount(0);

  const statusSelect = detail.getByLabel("状态", { exact: true });
  const [statusResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/tickets/update" &&
        response.request().method() === "POST",
    ),
    chooseOption(statusSelect, "进行中"),
  ]);
  expect(statusResponse.ok()).toBe(true);
  await expect(statusSelect).toHaveText("进行中");

  await detail.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(detail).toBeHidden();

  const inProgressColumn = page
    .getByTestId("board-columns")
    .getByRole("region", { name: "进行中", exact: true });
  await expect(inProgressColumn.getByTestId(`board-card-${createdTicket.id}`)).toBeVisible();

  await page.reload();
  await expect(inProgressColumn.getByTestId(`board-card-${createdTicket.id}`)).toBeVisible();
  await inProgressColumn.getByTestId(`board-card-${createdTicket.id}`).click();

  const reopened = page.getByRole("dialog", { name: ticketTitle, exact: true });
  await expect(reopened).toBeVisible();
  await expect(reopened.getByLabel("标题", { exact: true })).toHaveValue(ticketTitle);
  await expect(reopened.getByTestId("ticket-description")).toHaveValue(ticketDescription);
  await expect(reopened.getByLabel("状态", { exact: true })).toHaveText("进行中");
  await expect(reopened.getByTestId("ticket-comments")).toContainText(commentBody);
  await expect(reopened.getByTestId("ticket-subtasks")).toContainText(subtaskTitle);

  const storedTicket = await rpc<RpcOutput<"tickets/get">>(page, "tickets/get", {
    id: createdTicket.id,
  });
  expect(storedTicket).toMatchObject({
    id: createdTicket.id,
    title: ticketTitle,
    description: ticketDescription,
    status: "doing",
  });
  const storedComments = await rpc<RpcOutput<"tickets/comments">>(page, "tickets/comments", {
    ticketId: createdTicket.id,
  });
  expect(storedComments.some((item) => item.body === commentBody)).toBe(true);
  const storedLinks = await rpc<RpcOutput<"tickets/links">>(page, "tickets/links", {
    ticketId: createdTicket.id,
  });
  expect(
    storedLinks.some((link) => link.direction === "child" && link.target.id === createdSubtask.id),
  ).toBe(true);

  await reopened.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(reopened).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("连续切换核心导航页面无未捕获异常且交互元素保持可点击", async ({ page }) => {
  const { pageErrors } = await setupWorkspace(page, { enableSprintAndTriage: true });

  await page.goto("/app/board");
  const workspaceShell = page.getByTestId("workspace-shell");
  const workspaceNav = workspaceShell.getByRole("navigation", { name: "工作空间导航" });
  await expect(workspaceShell).toBeVisible();
  await expect(page.getByTestId("board-columns")).toBeVisible();

  await page.getByRole("button", { name: "列表", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\?view=table$/);
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "看板", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board$/);
  await expect(page.getByTestId("board-columns")).toBeVisible();

  await workspaceNav.getByRole("link", { name: "迭代", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/sprints$/);
  await expect(page.getByRole("heading", { name: "迭代", exact: true })).toBeVisible();
  const activeSprintsTab = page.getByRole("button", { name: "进行中", exact: true });
  await activeSprintsTab.click();
  await expect(activeSprintsTab).toHaveAttribute("data-active", "true");
  await page.getByRole("button", { name: "新建迭代", exact: true }).click();
  const sprintDialog = page.getByRole("dialog", { name: "新建迭代", exact: true });
  await expect(sprintDialog).toBeVisible();
  await sprintDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(sprintDialog).toBeHidden();
  const allSprintsTab = page.getByRole("button", { name: "全部", exact: true });
  await allSprintsTab.click();
  await expect(allSprintsTab).toHaveAttribute("data-active", "true");

  await workspaceNav.getByRole("link", { name: "分拣台", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/triage$/);
  await expect(page.getByRole("heading", { name: "分拣台", exact: true })).toBeVisible();
  const snoozedTab = page.getByRole("button", { name: "已稍后", exact: true });
  await snoozedTab.click();
  await expect(page).toHaveURL(/\/app\/board\/triage\?tab=snoozed$/);
  await expect(snoozedTab).toHaveAttribute("data-active", "true");
  const readyTab = page.getByRole("button", { name: "待分拣", exact: true });
  await readyTab.click();
  await expect(page).toHaveURL(/\/app\/board\/triage$/);
  await expect(readyTab).toHaveAttribute("data-active", "true");

  await workspaceNav.getByRole("link", { name: "文档库", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/documents$/);
  await expect(page.getByRole("heading", { name: "文档库", exact: true })).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "新建文档库", exact: true }).click();
  const documentDialog = page.getByRole("dialog", { name: "新建文档库", exact: true });
  await expect(documentDialog).toBeVisible();
  await documentDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(documentDialog).toBeHidden();

  await workspaceNav.getByRole("link", { name: "统一市场", exact: true }).click();
  const marketplace = page.getByTestId("marketplace");
  await expect(page).toHaveURL(/\/app\/board\/marketplace\?/);
  await expect(marketplace).toBeVisible();
  await expect(marketplace.getByRole("heading", { name: "统一市场", exact: true })).toBeVisible();
  const skillTab = marketplace.getByRole("tab", { name: "技能", exact: true });
  await skillTab.click();
  await expect(skillTab).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/type=skills/);
  const mcpTab = marketplace.getByRole("tab", { name: "MCP", exact: true });
  await mcpTab.click();
  await expect(mcpTab).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/type=mcp/);
  await marketplace.getByRole("link", { name: "返回来源页面", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/documents$/);

  await workspaceShell.getByRole("link", { name: "全部设置", exact: true }).click();
  const settingsShell = page.getByTestId("org-settings-shell");
  await expect(page).toHaveURL(/\/app\/board\/settings\/general$/);
  await expect(settingsShell).toBeVisible();
  await expect(settingsShell.getByRole("heading", { name: "全部设置", exact: true })).toBeVisible();
  await expect(settingsShell.getByRole("heading", { name: "组织设置", exact: true })).toBeVisible();

  const settingsNav = settingsShell.getByRole("navigation", { name: "设置分区" });
  await settingsNav.getByRole("link", { name: "空间", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/settings\/spaces$/);
  await expect(settingsShell.getByTestId("settings-spaces")).toBeVisible();

  await settingsNav.getByRole("link", { name: "行业与调度", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/settings\/coordination/);
  await expect(
    settingsShell.getByRole("heading", { name: "行业与调度", exact: true }),
  ).toBeVisible();
  const businessInput = settingsShell.getByLabel("业务描述", { exact: true });
  const generatePlanButton = settingsShell.getByRole("button", { name: "生成计划", exact: true });
  await expect(generatePlanButton).toBeDisabled();
  await businessInput.fill("核对季度工作区交付任务分工与验收排期");
  await expect(generatePlanButton).toBeEnabled();
  await businessInput.fill("");
  await expect(generatePlanButton).toBeDisabled();

  await settingsShell.getByRole("link", { name: "返回看板", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board$/);
  await expect(page.getByTestId("board-columns")).toBeVisible();
  await page.getByRole("button", { name: "新建工单", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "新建工单", exact: true });
  await expect(createDialog).toBeVisible();
  await createDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(createDialog).toBeHidden();

  expect(pageErrors).toEqual([]);
});

test("窄窗口视口下打开并关闭对话框后主界面与导航仍可点击交互", async ({ page }) => {
  const { pageErrors } = await setupWorkspace(page, { viewport: { width: 900, height: 760 } });
  const seededTicket = await rpc<RpcOutput<"tickets/create">>(page, "tickets/create", {
    title: "窄窗口交互复核工单",
    description: "验证 900x760 视口下关闭弹窗后页面仍可继续点击。",
    priority: "normal",
  });

  await page.goto("/app/board");
  await expect(page.getByTestId("board-columns")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  const dialogOverlay = page.locator('[data-slot="dialog-overlay"]');

  await page.getByRole("button", { name: "新建工单", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "新建工单", exact: true });
  await expect(createDialog).toBeVisible();
  const createClose = createDialog.getByRole("button", { name: "关闭", exact: true });
  await expect(createClose).toBeInViewport();
  await createClose.click();
  await expect(createDialog).toBeHidden();
  await expect(dialogOverlay).toHaveCount(0);

  await page.getByRole("button", { name: "已保存的视图", exact: true }).click();
  const viewsDialog = page.getByRole("dialog", { name: "已保存的视图", exact: true });
  await expect(viewsDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewsDialog).toBeHidden();
  await expect(dialogOverlay).toHaveCount(0);

  const seededCard = page.getByTestId(`board-card-${seededTicket.id}`);
  await expect(seededCard).toBeVisible();
  await seededCard.click();
  const detailDialog = page.getByRole("dialog", { name: seededTicket.title, exact: true });
  await expect(detailDialog).toBeVisible();
  await detailDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(detailDialog).toBeHidden();
  await expect(dialogOverlay).toHaveCount(0);

  await page.getByRole("button", { name: "列表", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\?view=table$/);
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "看板", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board$/);
  await expect(page.getByTestId("board-columns")).toBeVisible();

  const workspaceNav = page
    .getByTestId("workspace-shell")
    .getByRole("navigation", { name: "工作空间导航" });
  await workspaceNav.getByRole("link", { name: "文档库", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/documents$/);
  await page.getByRole("banner").getByRole("button", { name: "新建文档库", exact: true }).click();
  const documentDialog = page.getByRole("dialog", { name: "新建文档库", exact: true });
  await expect(documentDialog).toBeVisible();
  await documentDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(documentDialog).toBeHidden();
  await expect(dialogOverlay).toHaveCount(0);

  await workspaceNav.getByRole("link", { name: "任务", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board$/);
  await page.getByRole("button", { name: "新建工单", exact: true }).click();
  await expect(createDialog).toBeVisible();
  await createDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(createDialog).toBeHidden();

  expect(pageErrors).toEqual([]);
});
