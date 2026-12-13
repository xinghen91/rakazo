import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { completeOnboarding, rpc, signup } from "../helpers/helpers";

type SettingsItemSpec = {
  id: string;
  label: string;
  verifyContent: (main: Locator) => Promise<void>;
};

type SettingsGroupSpec = {
  groupLabel: string;
  items: SettingsItemSpec[];
};

const SETTINGS_GROUPS: readonly SettingsGroupSpec[] = [
  {
    groupLabel: "管理",
    items: [
      {
        id: "general",
        label: "组织设置",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("组织设置");
          await expect(
            main.getByRole("heading", { level: 3, name: "组织资料", exact: true }),
          ).toBeVisible();
        },
      },
      {
        id: "spaces",
        label: "空间",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-spaces")).toBeVisible();
        },
      },
      {
        id: "people",
        label: "成员",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-page-title")).toHaveText(/^(Members|成员)$/);
        },
      },
      {
        id: "models",
        label: "模型与连接",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-page-title")).toHaveText(
            /^(Models|模型与连接|模型)$/,
          );
        },
      },
      {
        id: "learning",
        label: "能力提炼授权",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 3, name: "能力提炼授权", exact: true }),
          ).toBeVisible();
        },
      },
      {
        id: "external-sync",
        label: "外部同步与通道",
        verifyContent: async (main) => {
          await expect(main.getByTestId("gitlab-channel-card")).toBeVisible();
          await expect(main.getByTestId("wecom-channel-card")).toBeVisible();
        },
      },
    ],
  },
  {
    groupLabel: "Agent 和资源",
    items: [
      {
        id: "agents",
        label: "Agent 配置",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(Agents|Agent 配置|智能体)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "skills",
        label: "Skill 配置",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(技能配置|Skills|Skill 配置)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "mcp",
        label: "MCP 配置",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 3, name: /^(MCP 配置|MCP)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "crews",
        label: "小队",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", {
              level: 2,
              name: /^(People and resources|成员与资源|小队)$/,
            }),
          ).toBeVisible();
        },
      },
      {
        id: "computers",
        label: "机器",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText(/^(机器|Computers)$/);
        },
      },
      {
        id: "coordination",
        label: "行业与调度",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: "行业与调度", exact: true }),
          ).toBeVisible();
        },
      },
    ],
  },
  {
    groupLabel: "全局默认设置",
    items: [
      {
        id: "labels",
        label: "任务标签",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("任务标签");
        },
      },
      {
        id: "types",
        label: "任务类型",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(Task types|任务类型)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "statuses",
        label: "任务状态",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(Statuses|任务状态|状态)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "fields",
        label: "自定义字段",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(Fields|自定义字段|字段)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "links",
        label: "任务关联类型",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: /^(Link types|任务关联类型|关联类型)$/ }),
          ).toBeVisible();
        },
      },
      {
        id: "git",
        label: "Git 仓库与 Git 设置",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 2, name: "Git 仓库与 Git 设置", exact: true }),
          ).toBeVisible();
        },
      },
    ],
  },
  {
    groupLabel: "我的设置",
    items: [
      {
        id: "profile",
        label: "个人资料",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("个人资料");
        },
      },
      {
        id: "preferences",
        label: "偏好设置",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("偏好设置");
        },
      },
      {
        id: "notifications",
        label: "通知",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("通知");
        },
      },
      {
        id: "tokens",
        label: "个人访问令牌",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("个人访问令牌");
        },
      },
      {
        id: "shortcuts",
        label: "快捷键",
        verifyContent: async (main) => {
          await expect(main.getByTestId("settings-section-title")).toHaveText("快捷键");
        },
      },
    ],
  },
  {
    groupLabel: "其他",
    items: [
      {
        id: "about",
        label: "关于与服务状态",
        verifyContent: async (main) => {
          await expect(
            main.getByRole("heading", { level: 3, name: "关于 Rakazo", exact: true }),
          ).toBeVisible();
          await expect(main.getByText("已连接", { exact: true })).toBeVisible();
        },
      },
    ],
  },
];

function settingsLink(nav: Locator, id: string): Locator {
  return nav.locator(`a[href="/app/board/settings/${id}"], a[href^="/app/board/settings/${id}?"]`);
}

async function setupSettingsCenter(page: Page) {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.stack ?? error.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(
    page,
    `settings-center-parity-${randomUUID()}@rakazo.test`,
    randomUUID(),
    "设置中心验收员",
  );
  await completeOnboarding(page);

  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  await page.evaluate(() => window.localStorage.setItem("rakazo.uiLocale", "zh-CN"));

  await page.goto("/app/board/settings");
  const shell = page.getByTestId("org-settings-shell");
  await expect(shell).toBeVisible();
  await expect(
    shell.getByRole("heading", { level: 1, name: "全部设置", exact: true }),
  ).toBeVisible();

  const nav = shell.locator("nav.org-settings-nav");
  const main = shell.locator("main.org-settings-content");
  return { shell, nav, main, pageErrors };
}

test("S3: 全设置中心 5 大分组 24 项逐项切换与核心配置刷新持久化（零 pageerror）", async ({
  page,
}) => {
  const { nav, main, pageErrors } = await setupSettingsCenter(page);

  // 1. 验证左侧设置导航分组与全部 24 项逐项切换无 pageerror、无崩溃、无错误态
  for (const group of SETTINGS_GROUPS) {
    await test.step(`逐项切换分组「${group.groupLabel}」`, async () => {
      await expect(
        nav.locator(".org-settings-group-label", { hasText: group.groupLabel }),
      ).toBeVisible();

      for (const item of group.items) {
        const link = settingsLink(nav, item.id);
        await expect(link).toBeVisible();
        await expect(link).toHaveText(item.label);
        await link.click();

        await expect(page).toHaveURL(new RegExp(`/app/board/settings/${item.id}(?:\\?.*)?$`));
        await expect(link).toHaveAttribute("aria-current", "page");

        await item.verifyContent(main);
        await expect(main.locator('[role="alert"]')).toHaveCount(0);
        expect(((await main.textContent()) ?? "").trim().length).toBeGreaterThan(0);
      }
    });
  }

  // 2. 真实写入与刷新持久化校验（1）：任务标签新增并 reload 后保留
  await test.step("任务标签写入并刷新持久化校验", async () => {
    const labelName = `S3验收标签-${randomUUID().slice(0, 6)}`;
    const labelDescription = "验证全局默认任务标签写入数据库并在刷新后保持";

    await settingsLink(nav, "labels").click();
    await expect(main.getByTestId("settings-section-title")).toHaveText("任务标签");

    await main.getByRole("button", { name: "新建标签", exact: true }).click();
    await main.getByLabel("名称", { exact: true }).fill(labelName);
    await main.getByLabel("描述", { exact: true }).fill(labelDescription);

    const [saveLabelResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/workspaceSettings/labels/save" &&
          response.request().method() === "POST",
      ),
      main.getByRole("button", { name: "保存标签", exact: true }).click(),
    ]);
    expect(saveLabelResponse.status()).toBe(200);

    await expect(main.getByText(labelName, { exact: true })).toBeVisible();
    await expect(main.getByText(labelDescription, { exact: true })).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(/\/app\/board\/settings\/labels$/);
    await expect(main.getByTestId("settings-section-title")).toHaveText("任务标签");
    await expect(main.getByText(labelName, { exact: true })).toBeVisible();
    await expect(main.getByText(labelDescription, { exact: true })).toBeVisible();
    await expect(main.locator('[role="alert"]')).toHaveCount(0);
  });

  // 3. 真实写入与刷新持久化校验（2）：偏好设置主题与任务会话开关修改并 reload 后保留
  await test.step("偏好设置写入并刷新持久化校验", async () => {
    await settingsLink(nav, "preferences").click();
    await expect(main.getByTestId("settings-section-title")).toHaveText("偏好设置");

    const autoOpenAssign = main.locator("#pref-open-on-assign");
    await expect(autoOpenAssign).toBeVisible();
    const initialChecked = (await autoOpenAssign.getAttribute("aria-checked")) === "true";

    await main.getByRole("button", { name: /经典深色/ }).click();
    await autoOpenAssign.click();
    if (initialChecked) {
      await expect(autoOpenAssign).not.toBeChecked();
    } else {
      await expect(autoOpenAssign).toBeChecked();
    }

    const [savePreferencesResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/workspaceSettings/user/save" &&
          response.request().method() === "POST",
      ),
      main.getByRole("button", { name: "保存更改", exact: true }).click(),
    ]);
    expect(savePreferencesResponse.status()).toBe(200);

    await page.reload();
    await expect(page).toHaveURL(/\/app\/board\/settings\/preferences$/);
    await expect(main.getByTestId("settings-section-title")).toHaveText("偏好设置");
    await expect(main.locator('[role="alert"]')).toHaveCount(0);

    const reloadedAssign = main.locator("#pref-open-on-assign");
    if (initialChecked) {
      await expect(reloadedAssign).not.toBeChecked();
    } else {
      await expect(reloadedAssign).toBeChecked();
    }
    const savedPrefs = await rpc<RpcOutput<"workspaceSettings/user/get">>(
      page,
      "workspaceSettings/user/get",
      {},
    );
    expect(savedPrefs.theme).toBe("classic-dark");
    expect(savedPrefs.autoOpenSessionOnAssign).toBe(!initialChecked);
  });

  // 4. 真实写入与刷新持久化校验（3）：外部同步 GitLab 通道保存并 reload 后保留且不回显明文密钥
  await test.step("外部同步通道写入并刷新持久化校验", async () => {
    const projectId = `ops/parity-${randomUUID().slice(0, 6)}`;
    const secretToken = `glpat-parity-${randomUUID()}`;

    await settingsLink(nav, "external-sync").click();
    const gitlabCard = main.getByTestId("gitlab-channel-card");
    await expect(gitlabCard).toBeVisible();

    await main.getByLabel("GitLab 项目标识", { exact: true }).fill(projectId);
    await main.getByLabel("GitLab Access Token", { exact: true }).fill(secretToken);

    const [upsertChannelResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/rpc/externalSync/upsertChannel" &&
          response.request().method() === "POST",
      ),
      main.getByRole("button", { name: "保存 GitLab 配置", exact: true }).click(),
    ]);
    expect(upsertChannelResponse.status()).toBe(200);

    await expect(gitlabCard).toContainText(projectId);
    await expect(gitlabCard).toContainText("已启用");
    await expect(gitlabCard).toContainText("Access Token 已配置");
    await expect(main).not.toContainText(secretToken);

    await page.reload();
    await expect(page).toHaveURL(/\/app\/board\/settings\/external-sync$/);
    const reloadedGitlabCard = main.getByTestId("gitlab-channel-card");
    await expect(reloadedGitlabCard).toContainText(projectId);
    await expect(reloadedGitlabCard).toContainText("已启用");
    await expect(reloadedGitlabCard).toContainText("Access Token 已配置");
    await expect(main).not.toContainText(secretToken);
    await expect(main.locator('[role="alert"]')).toHaveCount(0);
  });

  expect(pageErrors).toEqual([]);
});
