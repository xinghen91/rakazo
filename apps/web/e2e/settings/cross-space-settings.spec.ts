import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcInput, RpcOutput } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import { chooseOption, completeOnboarding, rpc, signup } from "../helpers/helpers";

type ScopedRpcPath =
  | "spaces/list"
  | "spaceTaskSettings/get"
  | "spaceTaskSettings/save"
  | "workspaceSettings/labels/list"
  | "workspaceSettings/labels/save"
  | "bots/create"
  | "bots/list"
  | "groups/create"
  | "groups/get"
  | "agentSkills/create"
  | "agentSkills/assign"
  | "agentSkills/assignment";

async function inSpace<Path extends ScopedRpcPath>(
  page: Page,
  spaceId: string,
  path: Path,
  json: RpcInput<Path>,
): Promise<RpcOutput<Path>> {
  const response = await page.request.post(`/rpc/${path}`, {
    headers: { "x-rakazo-space-id": spaceId },
    data: { json: json === undefined ? {} : json },
  });
  await expect(response).toBeOK();
  return (await response.json()).json;
}

async function selectedSpaceId(page: Page) {
  return page.evaluate(() => window.localStorage.getItem("rakazo:space-id"));
}

test("S1: 空间 A 进入全部设置修改空间 B 五类子页并刷新回读，空间 A 保持完全隔离", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(
    page,
    `cross-space-settings-${randomUUID()}@rakazo.test`,
    randomUUID(),
    "Space Isolation Owner",
  );
  await completeOnboarding(page);

  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  await page.evaluate(() => window.localStorage.setItem("rakazo.uiLocale", "en"));

  const spaceA = await rpc<RpcOutput<"spaces/create">>(page, "spaces/create", {
    name: "Alpha Studio",
  });
  const spaceB = await rpc<RpcOutput<"spaces/create">>(page, "spaces/create", {
    name: "Beta Lab",
  });

  const alphaBaselineTaskSettings = {
    ...DEFAULT_SPACE_TASK_SETTINGS,
    identifier: "ALPHA",
    purpose: "Alpha baseline purpose",
    isPublic: true,
    triageEnabled: false,
    allowMultipleAssignees: false,
    estimateUnit: "hour" as const,
    sprintEnabled: false,
  };
  await inSpace(page, spaceA.id, "spaceTaskSettings/save", {
    ...alphaBaselineTaskSettings,
    spaceId: spaceA.id,
  });
  const alphaBaselineLabel = "Alpha Baseline Label";
  await inSpace(page, spaceA.id, "workspaceSettings/labels/save", {
    spaceId: spaceA.id,
    groupId: null,
    name: alphaBaselineLabel,
    description: "",
    color: "#3d5afe",
  });

  const alphaLead = await inSpace(page, spaceA.id, "bots/create", {
    name: "Alpha Lead",
    description: "Alpha lead role",
    computerMode: "team",
  });
  const alphaHelper = await inSpace(page, spaceA.id, "bots/create", {
    name: "Alpha Helper",
    description: "Alpha helper role",
    computerMode: "team",
  });
  const alphaCrew = await inSpace(page, spaceA.id, "groups/create", {
    name: "Alpha Delivery Crew",
    botIds: [alphaLead.id, alphaHelper.id],
    leaderBotId: alphaLead.id,
  });
  expect(alphaCrew.sharedTaskDirectory).toBe(true);

  const skillName = "cross-space-audit";
  const skill = await inSpace(page, spaceA.id, "agentSkills/create", {
    name: skillName,
    description: "Audit space deliverables",
    body: "Verify each item before sign-off.",
  });
  await inSpace(page, spaceA.id, "agentSkills/assign", {
    skillId: skill.id,
    mode: "selected",
    expectedRevision: 0,
    botIds: [alphaLead.id],
  });

  const betaLead = await inSpace(page, spaceB.id, "bots/create", {
    name: "Beta Lead",
    description: "Initial beta lead",
    computerMode: "team",
  });
  const betaScout = await inSpace(page, spaceB.id, "bots/create", {
    name: "Beta Scout",
    description: "Initial beta scout",
    computerMode: "team",
  });
  const betaCrew = await inSpace(page, spaceB.id, "groups/create", {
    name: "Beta Ops Crew",
    botIds: [betaLead.id, betaScout.id],
    leaderBotId: betaLead.id,
  });

  // 在空间 A 上下文中进入“全部设置”
  await page.evaluate((id) => window.localStorage.setItem("rakazo:space-id", id), spaceA.id);
  await page.goto("/app/board");
  const workspace = page.getByTestId("workspace-shell");
  await expect(workspace).toBeVisible();
  await expect(workspace.locator(".rk-workspace-brand")).toContainText(spaceA.name);
  await workspace.getByRole("link", { name: "全部设置", exact: true }).click();

  const settings = page.getByTestId("org-settings-shell");
  await expect(settings).toBeVisible();
  await expect(settings.locator(".org-settings-brand-name")).toHaveText(spaceA.name);
  const settingsNav = settings.getByRole("navigation", { name: "Settings sections" });
  for (const group of ["管理", "Agent 和资源", "我的空间", "全局默认设置", "我的设置", "其他"]) {
    await expect(settingsNav).toContainText(group);
  }
  expect(await selectedSpaceId(page)).toBe(spaceA.id);

  const spaceSettingsNav = settings.getByRole("navigation", { name: "Space settings sections" });
  const taskSettingsForm = settings.getByTestId("space-task-settings");
  const agentRow = (spaceName: string, agentName: string) =>
    settings
      .getByRole("table", { name: `Agents in ${spaceName}` })
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: `Profile of ${agentName}`, exact: true }) });
  const skillRow = (spaceName: string) =>
    settings
      .getByRole("table", { name: `${spaceName} 的普通技能` })
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: skillName, exact: true }) });
  const crewRow = (crewName: string) =>
    settings.getByRole("listitem").filter({ has: page.getByText(crewName, { exact: true }) });

  async function switchWorkspaceSpace(targetSpace: { id: string; name: string }) {
    await settings.getByRole("link", { name: "Back to board", exact: true }).click();
    await expect(workspace).toBeVisible();
    await chooseOption(workspace.getByRole("combobox", { name: "切换空间" }), targetSpace.name);
    await expect.poll(() => selectedSpaceId(page)).toBe(targetSpace.id);
    await expect(workspace.locator(".rk-workspace-brand")).toContainText(targetSpace.name);
    await workspace.getByRole("link", { name: "全部设置", exact: true }).click();
    await expect(settings).toBeVisible();
    await expect(settings.locator(".org-settings-brand-name")).toHaveText(targetSpace.name);
  }

  // 子页 1：切换到空间 B 的常规设置并执行可见修改
  await settingsNav.getByRole("link", { name: spaceB.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/board/settings/spaces/${spaceB.id}/general$`));
  await expect(settings.getByRole("heading", { name: spaceB.name, exact: true })).toBeVisible();
  await expect(taskSettingsForm).toBeVisible();

  const betaIdentifier = "BETAS";
  const betaPurpose = "Beta cross-space operations";
  await taskSettingsForm.getByLabel("Identifier", { exact: true }).fill(betaIdentifier);
  await taskSettingsForm.getByLabel("Purpose", { exact: true }).fill(betaPurpose);
  await taskSettingsForm
    .getByRole("switch", { name: "Visible to everyone in the organization", exact: true })
    .click();
  await taskSettingsForm.getByRole("switch", { name: "Enable triage", exact: true }).click();
  await taskSettingsForm
    .getByRole("switch", { name: "Allow multiple assignees", exact: true })
    .click();
  await chooseOption(
    taskSettingsForm.getByRole("combobox", { name: "Estimate unit", exact: true }),
    "Day",
  );
  await taskSettingsForm.getByRole("switch", { name: "Enable sprints", exact: true }).click();

  const saveGeneralButton = taskSettingsForm.getByRole("button", {
    name: "Save changes",
    exact: true,
  });
  const [generalSave] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/spaceTaskSettings/save" &&
        response.request().method() === "POST",
    ),
    saveGeneralButton.click(),
  ]);
  expect(generalSave.ok()).toBe(true);
  expect(generalSave.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  expect(generalSave.request().postDataJSON().json).toMatchObject({
    spaceId: spaceB.id,
    identifier: betaIdentifier,
    purpose: betaPurpose,
    isPublic: false,
    triageEnabled: true,
    allowMultipleAssignees: true,
    estimateUnit: "day",
    sprintEnabled: true,
  });
  await expect(saveGeneralButton).toBeDisabled();
  expect(await selectedSpaceId(page)).toBe(spaceA.id);

  // 子页 2：空间 B 的任务配置（新增空间 B 专属标签）
  await spaceSettingsNav.getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/board/settings/spaces/${spaceB.id}/tasks$`));
  await expect(settings.locator("main")).not.toContainText(alphaBaselineLabel);

  const betaLabel = "Beta Release Label";
  await settings.getByRole("button", { name: "Add label", exact: true }).click();
  await settings.getByLabel("Label name", { exact: true }).fill(betaLabel);
  const [labelSave] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/workspaceSettings/labels/save" &&
        response.request().method() === "POST",
    ),
    settings.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  expect(labelSave.ok()).toBe(true);
  expect(labelSave.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  expect(labelSave.request().postDataJSON().json).toMatchObject({
    spaceId: spaceB.id,
    name: betaLabel,
  });
  await expect(settings.locator("main")).toContainText(betaLabel);
  expect(await selectedSpaceId(page)).toBe(spaceA.id);

  // 子页 3：空间 B 的 Agent 配置（保持 ?spaceId=spaceB.id，新增 Agent 并完善简介）
  await settingsNav.getByRole("link", { name: "Agent 配置", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(`/app/board/settings/agents\\?spaceId=${encodeURIComponent(spaceB.id)}$`),
  );
  const agentSection = settings.getByTestId("agent-management");
  await expect(agentSection).toBeVisible();
  await expect(agentRow(spaceB.name, betaLead.name)).toBeVisible();
  await expect(agentRow(spaceB.name, alphaLead.name)).toHaveCount(0);

  const betaExecutorName = "Beta Executor";
  const betaExecutorDescription = "Handles Space B workflows";
  await agentSection.getByRole("button", { name: "New agent", exact: true }).click();
  const createBotDialog = page.getByTestId("create-bot-dialog");
  await expect(createBotDialog).toBeVisible();
  await createBotDialog.getByPlaceholder("Name your Bot").fill(betaExecutorName);
  const [botCreate] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/bots/create" &&
        response.request().method() === "POST",
    ),
    createBotDialog.getByRole("button", { name: "Create", exact: true }).click(),
  ]);
  expect(botCreate.ok()).toBe(true);
  expect(botCreate.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  const betaExecutor: RpcOutput<"bots/create"> = (await botCreate.json()).json;
  expect(betaExecutor.spaceId).toBe(spaceB.id);

  const agentDrawer = page.getByRole("dialog");
  await expect(agentDrawer.getByLabel("Agent 名称")).toHaveValue(betaExecutorName);
  await agentDrawer.getByLabel("角色简介").fill(betaExecutorDescription);
  const [botUpdate] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/bots/update" &&
        response.request().method() === "POST",
    ),
    agentDrawer.getByRole("button", { name: "保存设置", exact: true }).click(),
  ]);
  expect(botUpdate.ok()).toBe(true);
  expect(botUpdate.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  await expect(agentDrawer).toHaveCount(0);
  await expect(agentRow(spaceB.name, betaExecutorName)).toContainText(betaExecutorDescription);
  expect(await selectedSpaceId(page)).toBe(spaceA.id);

  // 子页 4：空间 B 的 Skill 配置（仅给空间 B 新建的 Agent 授权，不影响空间 A 授权）
  await settingsNav.getByRole("link", { name: "Skill 配置", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(`/app/board/settings/skills\\?spaceId=${encodeURIComponent(spaceB.id)}$`),
  );
  await expect(skillRow(spaceB.name)).toContainText("继承空间权限");
  await skillRow(spaceB.name)
    .getByRole("button", { name: `管理 ${skillName} 的 Agent 授权` })
    .click();
  const assignmentDialog = page.getByTestId("skill-assignment");
  await expect(assignmentDialog).toContainText(spaceB.name);
  await expect(assignmentDialog.getByRole("combobox")).toBeEnabled();
  await chooseOption(assignmentDialog.getByRole("combobox"), "仅指定的 Agent");
  await expect(
    assignmentDialog.getByRole("checkbox", { name: alphaLead.name, exact: true }),
  ).toHaveCount(0);
  await expect(
    assignmentDialog.getByRole("checkbox", { name: alphaHelper.name, exact: true }),
  ).toHaveCount(0);
  const betaExecutorCheckbox = assignmentDialog.getByRole("checkbox", {
    name: betaExecutorName,
    exact: true,
  });
  await betaExecutorCheckbox.click();
  await expect(betaExecutorCheckbox).toBeChecked();
  const [skillAssign] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/agentSkills/assign" &&
        response.request().method() === "POST",
    ),
    assignmentDialog.getByRole("button", { name: "保存授权", exact: true }).click(),
  ]);
  expect(skillAssign.ok()).toBe(true);
  expect(skillAssign.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  expect(skillAssign.request().postDataJSON().json).toEqual({
    skillId: skill.id,
    mode: "selected",
    expectedRevision: 0,
    botIds: [betaExecutor.id],
  });
  await expect(assignmentDialog).toHaveCount(0);
  await expect(skillRow(spaceB.name)).toContainText(betaExecutorName);
  expect(await selectedSpaceId(page)).toBe(spaceA.id);

  // 子页 5：小队配置（先验证空间 A 上下文禁止跨空间编辑空间 B 小队，再切换到空间 B 执行修改）
  await settingsNav.getByRole("link", { name: "小队", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/settings\/crews$/);
  await expect(
    crewRow(alphaCrew.name).getByRole("button", { name: "设置", exact: true }),
  ).toBeVisible();
  await expect(crewRow(betaCrew.name)).toBeVisible();
  await expect(
    crewRow(betaCrew.name).getByRole("button", { name: "设置", exact: true }),
  ).toHaveCount(0);

  await switchWorkspaceSpace(spaceB);
  await settingsNav.getByRole("link", { name: "小队", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/board\/settings\/crews$/);
  await expect(
    crewRow(betaCrew.name).getByRole("button", { name: "设置", exact: true }),
  ).toBeVisible();
  await expect(
    crewRow(alphaCrew.name).getByRole("button", { name: "设置", exact: true }),
  ).toHaveCount(0);

  const betaCrewRenamed = "Beta Ops Crew Rev2";
  const betaCrewDescription = "Beta space squad description";
  await crewRow(betaCrew.name).getByRole("button", { name: "设置", exact: true }).click();
  const crewDialog = page.getByRole("dialog");
  await expect(crewDialog.getByRole("textbox", { name: "小队名称" })).toHaveValue(betaCrew.name);
  await expect(crewDialog).not.toContainText(alphaLead.name);
  await crewDialog.getByRole("textbox", { name: "小队名称" }).fill(betaCrewRenamed);
  await crewDialog.getByRole("textbox", { name: "小队职责描述" }).fill(betaCrewDescription);
  const betaExecutorMemberButton = crewDialog
    .getByRole("button")
    .filter({ has: page.getByText(betaExecutorName, { exact: true }) });
  await betaExecutorMemberButton.click();
  await expect(betaExecutorMemberButton).toHaveAttribute("aria-pressed", "true");
  await chooseOption(crewDialog.getByRole("combobox", { name: "小队队长" }), betaExecutorName);
  const sharedDirSwitch = crewDialog.getByRole("switch", {
    name: "共享任务工作目录（小队成员可访问同一任务产出文件）",
    exact: true,
  });
  await expect(sharedDirSwitch).toBeChecked();
  await sharedDirSwitch.click();
  await expect(sharedDirSwitch).not.toBeChecked();

  const [crewUpdate] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/groups/update" &&
        response.request().method() === "POST",
    ),
    crewDialog.getByRole("button", { name: "保存小队设置", exact: true }).click(),
  ]);
  expect(crewUpdate.ok()).toBe(true);
  expect(crewUpdate.request().headers()["x-rakazo-space-id"]).toBe(spaceB.id);
  expect((await crewUpdate.json()).json).toMatchObject({
    id: betaCrew.id,
    spaceId: spaceB.id,
    name: betaCrewRenamed,
    description: betaCrewDescription,
    leaderBotId: betaExecutor.id,
    leaderConfirmed: true,
    sharedTaskDirectory: false,
  });
  await expect(crewDialog).toHaveCount(0);

  // 刷新页面，逐页核对空间 B 的五类修改全部持久化可读
  await page.reload();
  await expect(crewRow(betaCrewRenamed)).toContainText(`${betaExecutorName}（队长）`);
  await expect(crewRow(betaCrewRenamed)).toContainText(betaCrewDescription);
  await expect(crewRow(betaCrewRenamed)).not.toContainText("Shared task directory");
  await crewRow(betaCrewRenamed).getByRole("button", { name: "设置", exact: true }).click();
  await expect(crewDialog.getByRole("textbox", { name: "小队名称" })).toHaveValue(betaCrewRenamed);
  await expect(crewDialog.getByRole("textbox", { name: "小队职责描述" })).toHaveValue(
    betaCrewDescription,
  );
  await expect(crewDialog.getByRole("combobox", { name: "小队队长" })).toHaveText(betaExecutorName);
  await expect(sharedDirSwitch).not.toBeChecked();
  await crewDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(crewDialog).toHaveCount(0);

  await page.goto(`/app/board/settings/spaces/${encodeURIComponent(spaceB.id)}/general`);
  await page.reload();
  await expect(taskSettingsForm.getByLabel("Identifier", { exact: true })).toHaveValue(
    betaIdentifier,
  );
  await expect(taskSettingsForm.getByLabel("Purpose", { exact: true })).toHaveValue(betaPurpose);
  await expect(
    taskSettingsForm.getByRole("switch", {
      name: "Visible to everyone in the organization",
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Enable triage", exact: true }),
  ).toBeChecked();
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Allow multiple assignees", exact: true }),
  ).toBeChecked();
  await expect(
    taskSettingsForm.getByRole("combobox", { name: "Estimate unit", exact: true }),
  ).toHaveText("Day");
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Enable sprints", exact: true }),
  ).toBeChecked();

  await page.goto(`/app/board/settings/spaces/${encodeURIComponent(spaceB.id)}/tasks`);
  await page.reload();
  await expect(settings.locator("main")).toContainText(betaLabel);
  await expect(settings.locator("main")).not.toContainText(alphaBaselineLabel);

  await page.goto(`/app/board/settings/agents?spaceId=${encodeURIComponent(spaceB.id)}`);
  await page.reload();
  await expect(agentRow(spaceB.name, betaExecutorName)).toContainText(betaExecutorDescription);

  await page.goto(`/app/board/settings/skills?spaceId=${encodeURIComponent(spaceB.id)}`);
  await page.reload();
  await expect(skillRow(spaceB.name)).toContainText(betaExecutorName);

  // 切回空间 A，逐项核对空间 A 的原有名称、任务配置开关、Agent、小队与资源完全未受影响
  await switchWorkspaceSpace(spaceA);

  await settingsNav.getByRole("link", { name: spaceA.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/board/settings/spaces/${spaceA.id}/general$`));
  await expect(settings.getByRole("heading", { name: spaceA.name, exact: true })).toBeVisible();
  await expect(taskSettingsForm.getByLabel("Identifier", { exact: true })).toHaveValue("ALPHA");
  await expect(taskSettingsForm.getByLabel("Purpose", { exact: true })).toHaveValue(
    alphaBaselineTaskSettings.purpose,
  );
  await expect(
    taskSettingsForm.getByRole("switch", {
      name: "Visible to everyone in the organization",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Enable triage", exact: true }),
  ).not.toBeChecked();
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Allow multiple assignees", exact: true }),
  ).not.toBeChecked();
  await expect(
    taskSettingsForm.getByRole("combobox", { name: "Estimate unit", exact: true }),
  ).toHaveText("Hour");
  await expect(
    taskSettingsForm.getByRole("switch", { name: "Enable sprints", exact: true }),
  ).not.toBeChecked();

  await spaceSettingsNav.getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(settings.locator("main")).toContainText(alphaBaselineLabel);
  await expect(settings.locator("main")).not.toContainText(betaLabel);

  await settingsNav.getByRole("link", { name: "Agent 配置", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(`/app/board/settings/agents\\?spaceId=${encodeURIComponent(spaceA.id)}$`),
  );
  await expect(agentRow(spaceA.name, alphaLead.name)).toBeVisible();
  await expect(agentRow(spaceA.name, alphaHelper.name)).toBeVisible();
  await expect(agentRow(spaceA.name, betaExecutorName)).toHaveCount(0);
  await expect(agentRow(spaceA.name, betaLead.name)).toHaveCount(0);

  await settingsNav.getByRole("link", { name: "Skill 配置", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(`/app/board/settings/skills\\?spaceId=${encodeURIComponent(spaceA.id)}$`),
  );
  await expect(skillRow(spaceA.name)).toContainText(alphaLead.name);
  await expect(skillRow(spaceA.name)).not.toContainText(betaExecutorName);

  await settingsNav.getByRole("link", { name: "小队", exact: true }).click();
  await expect(crewRow(alphaCrew.name)).toContainText(`${alphaLead.name}（队长）`);
  await expect(crewRow(alphaCrew.name)).toContainText("Shared task directory");
  await expect(
    crewRow(betaCrewRenamed).getByRole("button", { name: "设置", exact: true }),
  ).toHaveCount(0);
  await crewRow(alphaCrew.name).getByRole("button", { name: "设置", exact: true }).click();
  await expect(crewDialog.getByRole("textbox", { name: "小队名称" })).toHaveValue(alphaCrew.name);
  await expect(crewDialog.getByRole("combobox", { name: "小队队长" })).toHaveText(alphaLead.name);
  await expect(sharedDirSwitch).toBeChecked();
  await crewDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(crewDialog).toHaveCount(0);

  // 服务端持久化态交叉核验，确认空间 A 与空间 B 的存储数据严格隔离
  const listedSpaces = await inSpace(page, spaceA.id, "spaces/list", {});
  expect(listedSpaces.spaces.find((space) => space.id === spaceA.id)?.name).toBe(spaceA.name);
  expect(listedSpaces.spaces.find((space) => space.id === spaceB.id)?.name).toBe(spaceB.name);

  expect(
    await inSpace(page, spaceA.id, "spaceTaskSettings/get", { spaceId: spaceA.id }),
  ).toMatchObject(alphaBaselineTaskSettings);
  expect(
    await inSpace(page, spaceB.id, "spaceTaskSettings/get", { spaceId: spaceB.id }),
  ).toMatchObject({
    identifier: betaIdentifier,
    purpose: betaPurpose,
    isPublic: false,
    triageEnabled: true,
    allowMultipleAssignees: true,
    estimateUnit: "day",
    sprintEnabled: true,
  });

  const alphaLabels = await inSpace(page, spaceA.id, "workspaceSettings/labels/list", undefined);
  expect(
    alphaLabels.labels.filter((label) => label.spaceId === spaceA.id).map((label) => label.name),
  ).toEqual([alphaBaselineLabel]);
  const betaLabels = await inSpace(page, spaceB.id, "workspaceSettings/labels/list", undefined);
  expect(
    betaLabels.labels.filter((label) => label.spaceId === spaceB.id).map((label) => label.name),
  ).toEqual([betaLabel]);

  const alphaBots = await inSpace(page, spaceA.id, "bots/list", undefined);
  expect(alphaBots.map((bot) => bot.name).sort()).toEqual([alphaHelper.name, alphaLead.name]);
  const betaBots = await inSpace(page, spaceB.id, "bots/list", undefined);
  expect(betaBots.map((bot) => bot.name).sort()).toEqual([
    betaExecutorName,
    betaLead.name,
    betaScout.name,
  ]);

  expect(await inSpace(page, spaceA.id, "groups/get", { groupId: alphaCrew.id })).toMatchObject({
    id: alphaCrew.id,
    spaceId: spaceA.id,
    name: alphaCrew.name,
    leaderBotId: alphaLead.id,
    leaderConfirmed: true,
    sharedTaskDirectory: true,
  });
  expect(await inSpace(page, spaceB.id, "groups/get", { groupId: betaCrew.id })).toMatchObject({
    id: betaCrew.id,
    spaceId: spaceB.id,
    name: betaCrewRenamed,
    description: betaCrewDescription,
    leaderBotId: betaExecutor.id,
    leaderConfirmed: true,
    sharedTaskDirectory: false,
  });

  expect(
    await inSpace(page, spaceA.id, "agentSkills/assignment", { skillId: skill.id }),
  ).toMatchObject({
    skillId: skill.id,
    mode: "selected",
    revision: 1,
    botIds: [alphaLead.id],
  });
  expect(
    await inSpace(page, spaceB.id, "agentSkills/assignment", { skillId: skill.id }),
  ).toMatchObject({
    skillId: skill.id,
    mode: "selected",
    revision: 1,
    botIds: [betaExecutor.id],
  });
});
