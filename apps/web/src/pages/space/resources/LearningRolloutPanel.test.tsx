// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { LearningRolloutPanel } from "./LearningRolloutPanel";

const calls: { space: string | null; path: string; input: unknown }[] = [];
let replies: Record<string, unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;

const defaultThresholds = {
  minBaselineSamples: 10,
  minCandidateSamples: 10,
  minWindowMs: 1_800_000,
  maxSuccessRateDrop: 0.05,
  maxReworkRateIncrease: 0.05,
  maxInterventionRateIncrease: 0.05,
  maxConsecutiveFailures: 3,
  rollbackCooldownMs: 3_600_000,
};

const cooldownEntry = {
  revisionId: "rev-skill-inventory-v2-hotfix",
  rolledBackAt: "2026-12-13T08:00:00Z",
  cooldownUntil: "2026-12-13T10:00:00Z",
  reasons: ["rework_rate_degraded" as const],
  reasonSummary: "候选版本返工率上升超阈值，已自动回退",
};

const draftPlan = {
  rolloutId: "rollout-skill-draft",
  assetKey: "skill:inventory.promise",
  revision: 1,
  stage: "draft" as const,
  baselineRevisionId: "rev-skill-v1",
  candidateRevisionId: "rev-skill-v2",
  canarySpaceIds: ["space-alpha"],
  canaryRatio: 0.2,
  gradualRatio: 0.5,
  thresholds: defaultThresholds,
  requiresReauthorization: false,
  addedPermissions: [],
  targets: [
    {
      bindingId: "bind-pilot-notify",
      spaceId: "space-alpha",
      audienceId: "ops-team",
      policy: "notify" as const,
      previousRevisionId: "rev-skill-v1",
      previousStableRevisionId: "rev-skill-v1",
      effectiveRevisionId: "rev-skill-v1",
      status: "awaiting_confirmation" as const,
      confirmedUpgrade: false,
      hasLocalCustomization: true,
      preservedLocalCustomizationKeys: ["custom_prompt_prefix"],
      revokedPermissionsKeptRevoked: ["erp.write"],
      inCanaryCohort: true,
      reason: "等待空间管理员确认切换至 rev-skill-v2",
    },
    {
      bindingId: "bind-pinned-beta",
      spaceId: "space-beta",
      audienceId: "ops-team",
      policy: "pin" as const,
      previousRevisionId: "rev-skill-v1",
      previousStableRevisionId: "rev-skill-v1",
      effectiveRevisionId: "rev-skill-v1",
      status: "kept_pinned" as const,
      confirmedUpgrade: false,
      hasLocalCustomization: false,
      preservedLocalCustomizationKeys: [],
      revokedPermissionsKeptRevoked: [],
      inCanaryCohort: false,
    },
  ],
  lastEvaluation: null,
  rollbackCooldowns: [],
  rollbackReason: null,
  processedRequestKeys: ["rollout-create-init"],
  history: [
    {
      revision: 1,
      requestKey: "rollout-create-init",
      action: "create" as const,
      fromStage: "draft" as const,
      toStage: "draft" as const,
      at: "2026-12-13T07:30:00Z",
      actorUserId: "user-manager",
      reasons: [],
      summary: "Created draft rollout plan",
    },
  ],
  createdAt: "2026-12-13T07:30:00Z",
  updatedAt: "2026-12-13T07:30:00Z",
};

const canaryObservePlan = {
  ...draftPlan,
  rolloutId: "rollout-mcp-observe",
  assetKey: "mcp:erp.inventory",
  revision: 3,
  stage: "canary" as const,
  baselineRevisionId: "rev-mcp-v1",
  candidateRevisionId: "rev-mcp-v2",
  canaryRatio: 0.25,
  gradualRatio: 0.6,
  requiresReauthorization: true,
  addedPermissions: ["inventory.audit"],
  targets: [
    {
      bindingId: "bind-mcp-notify",
      spaceId: "space-alpha",
      audienceId: "ops-team",
      policy: "notify" as const,
      previousRevisionId: "rev-mcp-v1",
      previousStableRevisionId: "rev-mcp-v1",
      effectiveRevisionId: "rev-mcp-v1",
      status: "awaiting_confirmation" as const,
      confirmedUpgrade: false,
      hasLocalCustomization: true,
      preservedLocalCustomizationKeys: ["warehouse_filter"],
      revokedPermissionsKeptRevoked: ["erp.commit"],
      inCanaryCohort: true,
      reason: "通知确认策略等待人工放行",
    },
  ],
  lastEvaluation: {
    verdict: "observe" as const,
    sampleSufficient: false,
    windowSatisfied: false,
    baselineRates: {
      sampleCount: 20,
      successRate: 0.95,
      reworkRate: 0.05,
      timeoutRate: 0,
      humanInterventionRate: 0.05,
      interventionOrTimeoutRate: 0.05,
    },
    candidateRates: {
      sampleCount: 6,
      successRate: 0.92,
      reworkRate: 0.08,
      timeoutRate: 0,
      humanInterventionRate: 0.08,
      interventionOrTimeoutRate: 0.08,
    },
    deltas: {
      successRateDelta: -0.03,
      reworkRateDelta: 0.03,
      interventionRateDelta: 0.03,
    },
    triggerReasons: [],
    safetySignals: [],
    summary: "样本量不足 10 条，继续停留在观察期",
  },
  rollbackCooldowns: [cooldownEntry],
};

function failure(code: string, status: number, message = "Operation failed") {
  return Response.json({ json: { defined: false, code, status, message } }, { status });
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;
  replies = {
    "learningRollout/listPlans": {
      organizationId: "org-1",
      spaceId: "space-alpha",
      plans: [draftPlan, canaryObservePlan],
      activeCooldowns: [cooldownEntry],
    },
    "learningRollout/createPlan": {
      plan: {
        ...draftPlan,
        rolloutId: "rollout-created-v3",
        candidateRevisionId: "rev-skill-inventory.promise-v3",
      },
      idempotent: false,
    },
    "learningRollout/startCanary": {
      plan: {
        ...draftPlan,
        revision: 2,
        stage: "canary" as const,
      },
      idempotent: false,
    },
    "learningRollout/advance": {
      plan: {
        ...draftPlan,
        revision: 3,
        stage: "gradual" as const,
        lastEvaluation: {
          verdict: "advance" as const,
          sampleSufficient: true,
          windowSatisfied: true,
          baselineRates: {
            sampleCount: 20,
            successRate: 0.95,
            reworkRate: 0.05,
            timeoutRate: 0,
            humanInterventionRate: 0.05,
            interventionOrTimeoutRate: 0.05,
          },
          candidateRates: {
            sampleCount: 24,
            successRate: 0.96,
            reworkRate: 0.04,
            timeoutRate: 0,
            humanInterventionRate: 0.04,
            interventionOrTimeoutRate: 0.04,
          },
          deltas: {
            successRateDelta: 0.01,
            reworkRateDelta: -0.01,
            interventionRateDelta: -0.01,
          },
          triggerReasons: [],
          safetySignals: [],
          summary: "指标优于基线，进入渐进放量阶段",
        },
      },
      idempotent: false,
    },
    "learningRollout/reevaluateTarget": {
      plan: {
        ...draftPlan,
        revision: 2,
        stage: "canary" as const,
        targets: [
          {
            ...draftPlan.targets[0],
            effectiveRevisionId: "rev-skill-v2",
            status: "switched" as const,
            confirmedUpgrade: true,
          },
          draftPlan.targets[1],
        ],
      },
      idempotent: false,
    },
    "learningRollout/rollback": {
      plan: {
        ...canaryObservePlan,
        revision: 4,
        stage: "rolled_back" as const,
        rollbackReason: {
          reasons: ["manual_rollback" as const],
          summary: "返工率异常偏高，手动切回稳定版",
          at: "2026-12-13T09:10:00Z",
          targetRevisionId: "rev-mcp-v1",
        },
        rollbackCooldowns: [cooldownEntry],
      },
      idempotent: false,
    },
  };

  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    calls.push({ path, space, input: body ? JSON.parse(body).json : undefined });
    if (!Object.hasOwn(replies, path)) throw new Error(`Unexpected RPC path: ${path}`);
    const data = await replies[path];
    return data instanceof Response ? data : Response.json({ json: data });
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function renderPanel(props: { spaceId?: string; canManage?: boolean } = {}) {
  await act(async () =>
    root.render(<LearningRolloutPanel spaceId={props.spaceId ?? "space-alpha"} {...props} />),
  );
  await settle();
}

function findButton(label: string, container: ParentNode = host) {
  return [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes(label),
  );
}

async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}

describe("LearningRolloutPanel", () => {
  it("renders rollout plans, stages, metrics, cooldown banner and respects read-only mode", async () => {
    await renderPanel({ spaceId: "space-alpha", canManage: false });

    expect(calls[0]).toEqual({
      path: "learningRollout/listPlans",
      space: "space-alpha",
      input: {},
    });
    expect(host.textContent).toContain("当前为只读视图");
    expect(host.querySelector('[data-testid="rollout-cooldown-banner"]')?.textContent).toContain(
      "rev-skill-inventory-v2-hotfix",
    );
    expect(host.textContent).toContain("rollout-skill-draft");
    expect(host.textContent).toContain("rollout-mcp-observe");
    expect(host.textContent).toContain("技能");
    expect(host.textContent).toContain("MCP 工具");
    expect(host.textContent).toContain("观察期");
    expect(host.textContent).toContain("试点比例 20%");
    expect(host.textContent).toContain("样本量不足 10 条，继续停留在观察期");
    expect(host.textContent).toContain("custom_prompt_prefix");
    expect(host.textContent).toContain("erp.write");

    const startButton = findButton("启动灰度试点") as HTMLButtonElement | undefined;
    expect(startButton?.disabled).toBe(true);
  });

  it("starts canary rollout and advances stage with window metrics", async () => {
    await renderPanel({ spaceId: "space-alpha", canManage: true });

    await click(findButton("启动灰度试点"));

    const startCall = calls.find((call) => call.path === "learningRollout/startCanary");
    expect(startCall?.space).toBe("space-alpha");
    expect(startCall?.input).toMatchObject({
      rolloutId: "rollout-skill-draft",
      expectedRevision: 1,
      overrideCooldown: false,
    });
    expect(host.textContent).toContain("已启动灰度试点");

    await click(findButton("评估指标并推进阶段"));

    const advanceCall = calls.find((call) => call.path === "learningRollout/advance");
    expect(advanceCall?.space).toBe("space-alpha");
    expect(advanceCall?.input).toMatchObject({
      rolloutId: "rollout-skill-draft",
      expectedRevision: 2,
      metrics: {
        candidate: {
          sampleCount: 24,
          successCount: 23,
          reworkCount: 1,
          timeoutCount: 0,
          humanInterventionCount: 1,
          consecutiveFailures: 0,
        },
      },
    });
    expect(host.textContent).toContain("已推进至渐进放量阶段");
  });

  it("confirms and reevaluates a notify target binding", async () => {
    await renderPanel({ spaceId: "space-alpha", canManage: true });

    const targetRow = host.querySelector('[data-testid="rollout-target-bind-pilot-notify"]');
    expect(targetRow).toBeTruthy();
    await click(findButton("确认切换新版本", targetRow!));

    const reevaluateCall = calls.find((call) => call.path === "learningRollout/reevaluateTarget");
    expect(reevaluateCall?.space).toBe("space-alpha");
    expect(reevaluateCall?.input).toMatchObject({
      rolloutId: "rollout-skill-draft",
      expectedRevision: 1,
      bindingId: "bind-pilot-notify",
      updatedBinding: {
        policy: "notify",
        confirmedUpgrade: true,
      },
    });
    expect(host.textContent).toContain("已确认目标 bind-pilot-notify 切换评估");
    expect(host.textContent).toContain("已切换新版本");
  });

  it("handles degraded metrics auto-rollback, manual rollback, and cooldown rejection", async () => {
    replies["learningRollout/advance"] = {
      plan: {
        ...canaryObservePlan,
        revision: 4,
        stage: "rolled_back" as const,
        lastEvaluation: {
          verdict: "rollback" as const,
          sampleSufficient: true,
          windowSatisfied: true,
          baselineRates: {
            sampleCount: 20,
            successRate: 0.95,
            reworkRate: 0.05,
            timeoutRate: 0,
            humanInterventionRate: 0.05,
            interventionOrTimeoutRate: 0.05,
          },
          candidateRates: {
            sampleCount: 20,
            successRate: 0.6,
            reworkRate: 0.35,
            timeoutRate: 0.2,
            humanInterventionRate: 0.25,
            interventionOrTimeoutRate: 0.45,
          },
          deltas: {
            successRateDelta: -0.35,
            reworkRateDelta: 0.3,
            interventionRateDelta: 0.4,
          },
          triggerReasons: ["success_rate_degraded" as const, "consecutive_failures" as const],
          safetySignals: ["revoked_permission_used" as const],
          summary: "候选版本成功率大幅下降并触发安全信号，已自动回退",
        },
        rollbackReason: {
          reasons: ["success_rate_degraded" as const],
          summary: "自动回退至稳定版本 rev-mcp-v1",
          at: "2026-12-13T09:05:00Z",
          targetRevisionId: "rev-mcp-v1",
        },
        rollbackCooldowns: [cooldownEntry],
      },
      idempotent: false,
    };
    replies["learningRollout/startCanary"] = failure(
      "ROLLOUT_COOLDOWN_ACTIVE",
      409,
      "Candidate revision is still in rollback cooldown.",
    );

    await renderPanel({ spaceId: "space-alpha", canManage: true });

    const manageButtons = [...host.querySelectorAll("button")].filter((node) =>
      node.textContent?.includes("管理计划"),
    );
    await click(manageButtons[0]);

    await click(findButton("执行手动回退"));
    expect(host.textContent).toContain("请填写回退原因后再执行手动回退");

    const reasonInput = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="回退原因"]');
    expect(reasonInput).toBeTruthy();
    await act(async () => {
      setNativeValue(reasonInput!, "返工率异常偏高，手动切回稳定版");
    });
    await click(findButton("执行手动回退"));

    const rollbackCall = calls.find((call) => call.path === "learningRollout/rollback");
    expect(rollbackCall?.input).toMatchObject({
      rolloutId: "rollout-mcp-observe",
      expectedRevision: 3,
      targetRevisionId: "rev-mcp-v1",
      reason: "返工率异常偏高，手动切回稳定版",
    });
    expect(host.textContent).toContain("本地定制已保留且未恢复已撤销权限");

    await click(findButton("启动灰度试点"));
    expect(host.textContent).toContain("目标版本处于回退冷却期，禁止重复放量");

    replies["learningRollout/listPlans"] = {
      organizationId: "org-1",
      spaceId: "space-alpha",
      plans: [canaryObservePlan],
      activeCooldowns: [cooldownEntry],
    };
    await click(findButton("刷新列表"));
    await click(findButton("评估指标并推进阶段"));
    expect(host.textContent).toContain("检测到观测指标劣化");
    expect(host.textContent).toContain("成功率下降超阈值");
    expect(host.textContent).toContain("尝试调用已撤销权限");
  });

  it("creates a new rollout plan with configured asset metadata and pilot cohort", async () => {
    await renderPanel({ spaceId: "space-alpha", canManage: true });

    await click(findButton("创建灰度计划"));

    const createCall = calls.find((call) => call.path === "learningRollout/createPlan");
    expect(createCall?.space).toBe("space-alpha");
    expect(createCall?.input).toMatchObject({
      canarySpaceIds: ["space-alpha"],
      canaryRatio: 0.2,
      gradualRatio: 0.5,
      overrideCooldown: false,
      targets: [
        {
          spaceId: "space-alpha",
          audienceId: "ops-team",
          policy: "notify",
          inCanaryCohort: true,
        },
      ],
    });
    expect(host.textContent).toContain("已创建灰度发布计划 rollout-created-v3");
  });
});
