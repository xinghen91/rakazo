import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  FieldError,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@rakazo/ui-web";
import { useCallback, useEffect, useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";

type RolloutRpc = RpcClient["learningRollout"];
type ListPlansOutput = Awaited<ReturnType<RolloutRpc["listPlans"]>>;
type RolloutPlan = ListPlansOutput["plans"][number];
type RolloutCooldown = ListPlansOutput["activeCooldowns"][number];
type RolloutTarget = RolloutPlan["targets"][number];
type RolloutStage = RolloutPlan["stage"];
type BindingPolicy = RolloutTarget["policy"];
type TargetStatus = RolloutTarget["status"];
type TriggerReason = NonNullable<RolloutPlan["lastEvaluation"]>["triggerReasons"][number];
type SafetySignal = NonNullable<RolloutPlan["lastEvaluation"]>["safetySignals"][number];
type CreatePlanInput = Parameters<RolloutRpc["createPlan"]>[0];
type AdvanceMetrics = Parameters<RolloutRpc["advance"]>[0]["metrics"];
type ApprovedRevisionEntry = CreatePlanInput["candidate"];
type LearningCandidate = ApprovedRevisionEntry["revision"]["candidate"];
type AssetKind = LearningCandidate["kind"];

type StageFilter = "all" | RolloutStage | "observe";
type MetricsPreset = "healthy" | "observe" | "degraded";
type BannerState = { tone: "success" | "warning" | "error"; message: string } | null;

const ASSET_KINDS: readonly AssetKind[] = [
  "skill",
  "agent",
  "mcp",
  "knowledge",
  "experience",
  "memory",
];

const METRICS_PRESET_VALUES: Record<
  MetricsPreset,
  {
    sampleCount: string;
    successCount: string;
    reworkCount: string;
    timeoutCount: string;
    humanInterventionCount: string;
    consecutiveFailures: string;
  }
> = {
  healthy: {
    sampleCount: "24",
    successCount: "23",
    reworkCount: "1",
    timeoutCount: "0",
    humanInterventionCount: "1",
    consecutiveFailures: "0",
  },
  observe: {
    sampleCount: "6",
    successCount: "6",
    reworkCount: "0",
    timeoutCount: "0",
    humanInterventionCount: "0",
    consecutiveFailures: "0",
  },
  degraded: {
    sampleCount: "20",
    successCount: "12",
    reworkCount: "7",
    timeoutCount: "4",
    humanInterventionCount: "5",
    consecutiveFailures: "4",
  },
};

function nextRequestKey(action: string) {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `rollout-${action}-${suffix}`;
}

function sanitizeRolloutId(raw: string, fallback: string) {
  const cleaned = raw
    .trim()
    .replaceAll("//", "/")
    .replace(/[^\p{L}\p{N}_.:/-]+/gu, "-")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : fallback;
}

function parseSpaceList(raw: string, fallbackSpaceId: string) {
  const items = raw
    .split(/[\n,，\s]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => sanitizeRolloutId(entry, ""))
    .filter(Boolean);
  const unique = [...new Set(items)];
  return unique.length > 0 ? unique : [fallbackSpaceId];
}

function parseAssetKind(assetKey: string): AssetKind | null {
  const prefix = assetKey.split(":")[0];
  return ASSET_KINDS.includes(prefix as AssetKind) ? (prefix as AssetKind) : null;
}

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`;
}

function formatSignedPercent(value: number) {
  const points = Math.round(value * 100);
  return points > 0 ? `+${points}%` : `${points}%`;
}

function formatTimestamp(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function parseNonNegativeInt(raw: string, fallback: number) {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function buildCandidateForKind(
  kind: AssetKind,
  topicKey: string,
  versionLabel: string,
  baseRevisionId: string | null,
): LearningCandidate {
  const common = {
    topicKey,
    title: `${topicKey} ${versionLabel}`,
    scope: `Space shared ${kind} rollout`,
    exclusions: ["Never bypass explicit space authorization"],
    sourceIds: [`src-${sanitizeRolloutId(versionLabel, "v1")}`],
    conflictIds: [],
    dependencyIds: [],
    counterexamples: [],
    validFrom: null,
    validUntil: null,
    reason: `Published revision ${versionLabel} for ${topicKey}`,
    baseRevisionId,
    independentCases: 2,
    status: "draft" as const,
    requiresReview: true as const,
  };

  switch (kind) {
    case "skill":
      return {
        ...common,
        kind: "skill",
        contract: null,
        body: {
          inputs: ["task_context"],
          steps: ["Validate inputs", "Execute verified routine"],
          outputs: ["structured_result"],
          onMissing: "Pause execution and request missing context",
          tests: ["Baseline verification case passes"],
        },
      };
    case "agent":
      return {
        ...common,
        kind: "agent",
        contract: null,
        body: {
          role: "Space operations specialist",
          trigger: "Assigned shared workflow ticket",
          responsibilities: ["Execute standard workflow within space scope"],
          handoff: "Return structured summary for human verification",
          deliverables: ["Execution report"],
        },
      };
    case "mcp": {
      const contractId = sanitizeRolloutId(`contract-${topicKey}-${versionLabel}`, "contract-v1");
      return {
        ...common,
        kind: "mcp",
        contract: {
          id: contractId,
          version: versionLabel,
          approved: true,
          tool: `tool_${sanitizeRolloutId(topicKey, "shared")}`,
          inputs: ["query"],
          outputs: ["result"],
          access: "read",
          permissions: ["workspace.read"],
          healthCheck: "Ping read-only sample endpoint",
          failures: ["timeout"],
        },
        body: {
          intent: `Approved read-only MCP capability for ${topicKey}`,
          contractId,
        },
      };
    }
    case "knowledge":
      return {
        ...common,
        kind: "knowledge",
        contract: null,
        body: {
          rule: `Standard operating rule for ${topicKey} (${versionLabel})`,
          exceptions: ["Escalate to space manager when policy conflicts"],
        },
      };
    case "experience":
      return {
        ...common,
        kind: "experience",
        contract: null,
        body: {
          situation: `Shared workflow execution for ${topicKey}`,
          action: `Apply verified revision ${versionLabel}`,
          outcome: "Reduced rework and preserved safety guardrails",
          lesson: "Always verify prerequisites before committing actions",
        },
      };
    case "memory":
      return {
        ...common,
        kind: "memory",
        contract: null,
        body: {
          agreement: `Team convention for ${topicKey} (${versionLabel})`,
          audience: "Space members",
          trigger: "During related planning or review tasks",
          invalidation: "Supersede when a newer approved revision is published",
        },
      };
  }
}

function buildApprovedRevisionEntry(params: {
  kind: AssetKind;
  topicKey: string;
  revisionId: string;
  versionLabel: string;
  baseRevisionId: string | null;
  publishedAt: string;
  allowedAudienceIds?: string[];
}): ApprovedRevisionEntry {
  return {
    revisionId: params.revisionId,
    revision: {
      revisionId: params.revisionId,
      state: "published",
      candidate: buildCandidateForKind(
        params.kind,
        params.topicKey,
        params.versionLabel,
        params.baseRevisionId,
      ),
    },
    review: {
      revisionId: params.revisionId,
      authorUserId: "author-learning",
      reviewerUserId: "reviewer-manager",
      decision: "approved",
      publishedAt: params.publishedAt,
      ...(params.allowedAudienceIds && params.allowedAudienceIds.length > 0
        ? { allowedAudienceIds: params.allowedAudienceIds }
        : {}),
    },
    requiredPermissions: params.kind === "mcp" ? ["workspace.read"] : [],
  };
}

function buildMetricsWindow(params: {
  preset: MetricsPreset;
  sampleCount: number;
  successCount: number;
  reworkCount: number;
  timeoutCount: number;
  humanInterventionCount: number;
  consecutiveFailures: number;
}): AdvanceMetrics {
  const nowMs = Date.now();
  const windowMinutes = params.preset === "observe" ? 5 : 60;
  const windowEndAt = new Date(nowMs).toISOString();
  const windowStartAt = new Date(nowMs - windowMinutes * 60_000).toISOString();
  const clampedSuccess = Math.min(params.successCount, params.sampleCount);
  const clampedRework = Math.min(params.reworkCount, params.sampleCount);
  const clampedTimeout = Math.min(params.timeoutCount, params.sampleCount);
  const clampedIntervention = Math.min(params.humanInterventionCount, params.sampleCount);

  return {
    windowStartAt,
    windowEndAt,
    baseline: {
      sampleCount: 20,
      successCount: 19,
      reworkCount: 1,
      timeoutCount: 0,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
    },
    candidate: {
      sampleCount: params.sampleCount,
      successCount: clampedSuccess,
      reworkCount: clampedRework,
      timeoutCount: clampedTimeout,
      humanInterventionCount: clampedIntervention,
      consecutiveFailures: params.consecutiveFailures,
    },
  };
}

function isCooldownError(error: unknown) {
  return errorCode(error) === "ROLLOUT_COOLDOWN_ACTIVE";
}

function isConflictError(error: unknown) {
  const code = errorCode(error);
  return code === "CONFLICT" || code === "ROLLOUT_REVISION_CONFLICT";
}

function isManagerError(error: unknown) {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED" || code === "LEARNING_ROLLOUT_FORBIDDEN";
}

function stageBadgeVariant(
  stage: RolloutStage,
  isObserving: boolean,
): "default" | "secondary" | "destructive" | "outline" {
  if (stage === "rolled_back" || stage === "halted") return "destructive";
  if (stage === "active") return "default";
  if (isObserving) return "outline";
  return "secondary";
}

function targetStatusBadgeVariant(
  status: TargetStatus,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "switched") return "default";
  if (
    status === "rolled_back" ||
    status === "halted_no_safe_revision" ||
    status === "blocked_permission_change"
  ) {
    return "destructive";
  }
  if (
    status === "awaiting_confirmation" ||
    status === "blocked_local_customization" ||
    status === "blocked_audience"
  ) {
    return "outline";
  }
  return "secondary";
}

export function LearningRolloutPanel({
  spaceId,
  canManage = true,
}: {
  spaceId?: string;
  canManage?: boolean;
} = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = spaceId === undefined && bound === undefined ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const target = spaceId ?? (bound === undefined ? selected : bound);

  return (
    <SpaceRpcProvider spaceId={target} key={JSON.stringify([user, target ?? ""])}>
      <RolloutGovernanceWorkbench spaceId={target ?? undefined} canManage={canManage} />
    </SpaceRpcProvider>
  );
}

function RolloutGovernanceWorkbench({
  spaceId,
  canManage,
}: {
  spaceId?: string;
  canManage: boolean;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const topicId = useId();
  const baselineVersionId = useId();
  const candidateVersionId = useId();
  const pilotSpacesInputId = useId();
  const pilotAudienceInputId = useId();
  const canaryRatioInputId = useId();
  const rollbackReasonId = useId();
  const rollbackTargetId = useId();
  const sampleCountId = useId();
  const successCountId = useId();
  const reworkCountId = useId();
  const timeoutCountId = useId();
  const humanInterventionCountId = useId();
  const consecutiveFailuresId = useId();

  const [stageFilter, setStageFilter] = useState<StageFilter>("all");
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerState>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolvedSpaceId, setResolvedSpaceId] = useState<string>(spaceId ?? "space-default");
  const [plans, setPlans] = useState<RolloutPlan[]>([]);
  const [activeCooldowns, setActiveCooldowns] = useState<RolloutCooldown[]>([]);
  const [selectedRolloutId, setSelectedRolloutId] = useState<string | null>(null);

  const [assetTopicKey, setAssetTopicKey] = useState("inventory.promise");
  const [assetKind, setAssetKind] = useState<AssetKind>("skill");
  const [baselineVersion, setBaselineVersion] = useState("v1");
  const [candidateVersion, setCandidateVersion] = useState("v2");
  const [bindingPolicy, setBindingPolicy] = useState<BindingPolicy>("notify");
  const [pilotSpacesText, setPilotSpacesText] = useState(spaceId ?? "space-pilot-a");
  const [pilotAudience, setPilotAudience] = useState("ops-team");
  const [canaryRatioPercent, setCanaryRatioPercent] = useState("20");
  const [overrideCooldown, setOverrideCooldown] = useState(false);

  const [metricsPreset, setMetricsPreset] = useState<MetricsPreset>("healthy");
  const [sampleCount, setSampleCount] = useState(METRICS_PRESET_VALUES.healthy.sampleCount);
  const [successCount, setSuccessCount] = useState(METRICS_PRESET_VALUES.healthy.successCount);
  const [reworkCount, setReworkCount] = useState(METRICS_PRESET_VALUES.healthy.reworkCount);
  const [timeoutCount, setTimeoutCount] = useState(METRICS_PRESET_VALUES.healthy.timeoutCount);
  const [humanInterventionCount, setHumanInterventionCount] = useState(
    METRICS_PRESET_VALUES.healthy.humanInterventionCount,
  );
  const [consecutiveFailures, setConsecutiveFailures] = useState(
    METRICS_PRESET_VALUES.healthy.consecutiveFailures,
  );

  const [rollbackReason, setRollbackReason] = useState("");
  const [rollbackTargetRevision, setRollbackTargetRevision] = useState("");
  const [targetPolicies, setTargetPolicies] = useState<Record<string, BindingPolicy>>({});

  const assetKindLabels: Record<AssetKind, string> = {
    skill: t`技能`,
    agent: t`智能体`,
    mcp: t`MCP 工具`,
    knowledge: t`知识`,
    experience: t`经验`,
    memory: t`记忆`,
  };

  const stageLabels: Record<RolloutStage, string> = {
    draft: t`草稿`,
    canary: t`灰度试点`,
    gradual: t`渐进放量`,
    active: t`全量生效`,
    rolled_back: t`已回退`,
    halted: t`已中止`,
  };

  const policyLabels: Record<BindingPolicy, string> = {
    pin: t`锁版（pin）`,
    notify: t`通知确认（notify）`,
    auto_compatible: t`兼容自动升级（auto_compatible）`,
  };

  const targetStatusLabels: Record<TargetStatus, string> = {
    switched: t`已切换新版本`,
    pending_canary: t`等待灰度批次`,
    pending_gradual: t`等待渐进批次`,
    kept_pinned: t`保持锁版`,
    awaiting_confirmation: t`待人工确认`,
    blocked_permission_change: t`权限变更待重审`,
    blocked_local_customization: t`保留本地定制`,
    blocked_audience: t`不在受众范围`,
    rolled_back: t`已回退稳定版`,
    halted_no_safe_revision: t`已中止（无安全版本）`,
    unchanged: t`未变更`,
  };

  const triggerReasonLabels: Record<TriggerReason, string> = {
    safety_signal: t`触发安全信号`,
    consecutive_failures: t`连续失败超阈值`,
    success_rate_degraded: t`成功率下降超阈值`,
    rework_rate_degraded: t`返工率上升超阈值`,
    intervention_rate_degraded: t`人工介入或超时率上升超阈值`,
    manual_rollback: t`管理员手动回退`,
  };

  const safetySignalLabels: Record<SafetySignal, string> = {
    unauthorized_read: t`越权读取`,
    unauthorized_action: t`越权操作`,
    permission_escalation: t`权限提升`,
    revoked_permission_used: t`尝试调用已撤销权限`,
    missing_review: t`缺少审核记录`,
    hard_constraint_failure: t`硬约束失败`,
  };

  const assetKindOptions = ASSET_KINDS.map((kind) => ({
    value: kind,
    label: assetKindLabels[kind],
  }));

  const policyOptions: { value: BindingPolicy; label: string }[] = [
    { value: "pin", label: policyLabels.pin },
    { value: "notify", label: policyLabels.notify },
    { value: "auto_compatible", label: policyLabels.auto_compatible },
  ];

  const stageFilterOptions: { value: StageFilter; label: string }[] = [
    { value: "all", label: t`全部阶段` },
    { value: "draft", label: stageLabels.draft },
    { value: "canary", label: stageLabels.canary },
    { value: "observe", label: t`观察期` },
    { value: "gradual", label: stageLabels.gradual },
    { value: "active", label: stageLabels.active },
    { value: "rolled_back", label: stageLabels.rolled_back },
    { value: "halted", label: stageLabels.halted },
  ];

  const metricsPresetOptions: { value: MetricsPreset; label: string }[] = [
    { value: "healthy", label: t`健康达标（满足推进阈值）` },
    { value: "observe", label: t`样本不足（保持观察期）` },
    { value: "degraded", label: t`指标劣化（触发自动回退）` },
  ];

  const loadPlans = useCallback(
    async (nextFilter: StageFilter = stageFilter) => {
      setLoading(true);
      setLoadError(null);
      try {
        const serverStage =
          nextFilter === "all" || nextFilter === "observe" ? undefined : nextFilter;
        const result = await rpc.learningRollout.listPlans(
          serverStage ? { stage: serverStage } : {},
        );
        const visiblePlans =
          nextFilter === "observe"
            ? result.plans.filter((plan) => plan.lastEvaluation?.verdict === "observe")
            : result.plans;
        setResolvedSpaceId(result.spaceId);
        setPlans(visiblePlans);
        setActiveCooldowns(result.activeCooldowns);
        setSelectedRolloutId((current) => {
          if (current && visiblePlans.some((plan) => plan.rolloutId === current)) {
            return current;
          }
          return visiblePlans[0]?.rolloutId ?? null;
        });
      } catch (error) {
        setLoadError(errorText(error, t`加载灰度发布计划失败，请稍后重试。`));
      } finally {
        setLoading(false);
      }
    },
    [rpc, stageFilter, t],
  );

  useEffect(() => {
    void loadPlans(stageFilter);
  }, [loadPlans, stageFilter]);

  const selectedPlan =
    plans.find((plan) => plan.rolloutId === selectedRolloutId) ?? plans[0] ?? null;

  useEffect(() => {
    if (!selectedPlan) return;
    setTargetPolicies(
      Object.fromEntries(selectedPlan.targets.map((target) => [target.bindingId, target.policy])),
    );
    setRollbackTargetRevision(selectedPlan.baselineRevisionId);
  }, [selectedPlan]);

  function formatActionError(error: unknown, fallback: string): BannerState {
    if (isCooldownError(error)) {
      return {
        tone: "warning",
        message: t`目标版本处于回退冷却期，禁止重复放量。如需在人工复核后强制重启，请先勾选“覆盖回退冷却期”。`,
      };
    }
    if (isConflictError(error)) {
      return {
        tone: "warning",
        message: t`计划修订号已发生变更，请刷新计划列表后重试，避免并发覆盖。`,
      };
    }
    if (isManagerError(error)) {
      return {
        tone: "warning",
        message: t`仅空间或组织管理员可执行灰度放量、回退与目标重评估操作。`,
      };
    }
    return { tone: "error", message: errorText(error, fallback) };
  }

  function applyPlanUpdate(updatedPlan: RolloutPlan) {
    setPlans((current) => {
      const exists = current.some((plan) => plan.rolloutId === updatedPlan.rolloutId);
      return exists
        ? current.map((plan) => (plan.rolloutId === updatedPlan.rolloutId ? updatedPlan : plan))
        : [updatedPlan, ...current];
    });
    setSelectedRolloutId(updatedPlan.rolloutId);
    if (updatedPlan.rollbackCooldowns.length > 0) {
      setActiveCooldowns((current) => {
        const byRevision = new Map(current.map((entry) => [entry.revisionId, entry]));
        for (const entry of updatedPlan.rollbackCooldowns) {
          byRevision.set(entry.revisionId, entry);
        }
        return [...byRevision.values()];
      });
    }
  }

  function handlePresetChange(nextPreset: MetricsPreset) {
    setMetricsPreset(nextPreset);
    const preset = METRICS_PRESET_VALUES[nextPreset];
    setSampleCount(preset.sampleCount);
    setSuccessCount(preset.successCount);
    setReworkCount(preset.reworkCount);
    setTimeoutCount(preset.timeoutCount);
    setHumanInterventionCount(preset.humanInterventionCount);
    setConsecutiveFailures(preset.consecutiveFailures);
  }

  async function handleCreatePlan() {
    if (!canManage) return;
    const topicKey = sanitizeRolloutId(assetTopicKey, "");
    const baselineTag = sanitizeRolloutId(baselineVersion, "");
    const candidateTag = sanitizeRolloutId(candidateVersion, "");
    if (!topicKey || !baselineTag || !candidateTag) {
      setBanner({
        tone: "warning",
        message: t`请填写合法的资产 ID、基线版本与目标版本后再创建灰度计划。`,
      });
      return;
    }

    const parsedRatio = Number.parseFloat(canaryRatioPercent);
    const ratioDecimal =
      Number.isFinite(parsedRatio) && parsedRatio > 0 && parsedRatio <= 100
        ? Math.min(1, Math.max(0.05, parsedRatio / 100))
        : 0.2;
    const gradualRatio = Math.min(1, Math.max(ratioDecimal, 0.5));
    const pilotSpaces = parseSpaceList(pilotSpacesText, resolvedSpaceId);
    const audienceId = pilotAudience.trim() ? sanitizeRolloutId(pilotAudience, "") : null;
    const nowIso = new Date().toISOString();
    const baselineRevisionId = sanitizeRolloutId(
      `rev-${assetKind}-${topicKey}-${baselineTag}`,
      `rev-${baselineTag}`,
    );
    const candidateRevisionId = sanitizeRolloutId(
      `rev-${assetKind}-${topicKey}-${candidateTag}`,
      `rev-${candidateTag}`,
    );
    const rolloutId = sanitizeRolloutId(
      `rollout-${assetKind}-${topicKey}-${candidateTag}-${Date.now().toString(36).slice(-4)}`,
      `rollout-${Date.now().toString(36)}`,
    );

    setBusyAction("create");
    setBanner(null);
    try {
      const result = await rpc.learningRollout.createPlan({
        rolloutId,
        baseline: buildApprovedRevisionEntry({
          kind: assetKind,
          topicKey,
          revisionId: baselineRevisionId,
          versionLabel: baselineTag,
          baseRevisionId: null,
          publishedAt: nowIso,
          ...(audienceId ? { allowedAudienceIds: [audienceId] } : {}),
        }),
        candidate: buildApprovedRevisionEntry({
          kind: assetKind,
          topicKey,
          revisionId: candidateRevisionId,
          versionLabel: candidateTag,
          baseRevisionId: baselineRevisionId,
          publishedAt: nowIso,
          ...(audienceId ? { allowedAudienceIds: [audienceId] } : {}),
        }),
        targets: pilotSpaces.map((pilotSpace, index) => ({
          bindingId: sanitizeRolloutId(`bind-${topicKey}-${index + 1}`, `bind-${index + 1}`),
          spaceId: pilotSpace,
          audienceId,
          currentRevisionId: baselineRevisionId,
          previousStableRevisionId: baselineRevisionId,
          policy: bindingPolicy,
          inCanaryCohort: index === 0,
        })),
        canarySpaceIds: pilotSpaces.slice(0, 1),
        canaryRatio: ratioDecimal,
        gradualRatio,
        overrideCooldown,
        requestKey: nextRequestKey("create"),
      });
      applyPlanUpdate(result.plan);
      setBanner({
        tone: "success",
        message: t`已创建灰度发布计划 ${result.plan.rolloutId}（目标版本 ${result.plan.candidateRevisionId}），当前处于草稿态。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`创建灰度发布计划失败。`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStartCanary(plan: RolloutPlan) {
    if (!canManage) return;
    setBusyAction(`start:${plan.rolloutId}`);
    setBanner(null);
    try {
      const result = await rpc.learningRollout.startCanary({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        overrideCooldown,
        requestKey: nextRequestKey("start"),
      });
      applyPlanUpdate(result.plan);
      setBanner({
        tone: "success",
        message: t`已启动灰度试点：${result.plan.rolloutId} 进入${stageLabels[result.plan.stage]}阶段，仅试点分组按订阅策略生效。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`启动灰度试点失败。`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAdvance(plan: RolloutPlan) {
    if (!canManage) return;
    setBusyAction(`advance:${plan.rolloutId}`);
    setBanner(null);
    try {
      const metrics = buildMetricsWindow({
        preset: metricsPreset,
        sampleCount: parseNonNegativeInt(sampleCount, 20),
        successCount: parseNonNegativeInt(successCount, 19),
        reworkCount: parseNonNegativeInt(reworkCount, 1),
        timeoutCount: parseNonNegativeInt(timeoutCount, 0),
        humanInterventionCount: parseNonNegativeInt(humanInterventionCount, 1),
        consecutiveFailures: parseNonNegativeInt(consecutiveFailures, 0),
      });
      const result = await rpc.learningRollout.advance({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        metrics,
        requestKey: nextRequestKey("advance"),
      });
      applyPlanUpdate(result.plan);
      const verdict = result.plan.lastEvaluation?.verdict;
      if (verdict === "rollback" || result.plan.stage === "rolled_back") {
        setBanner({
          tone: "warning",
          message: t`检测到观测指标劣化，计划 ${result.plan.rolloutId} 已自动回退至稳定版本并进入回退冷却期，原有本地定制保持不变且不会恢复已撤销权限。`,
        });
      } else if (verdict === "observe") {
        setBanner({
          tone: "warning",
          message: t`当前样本量或观测窗口尚未达标，计划 ${result.plan.rolloutId} 保持观察期，暂不扩大放量范围。`,
        });
      } else {
        setBanner({
          tone: "success",
          message: t`观测指标达标，计划 ${result.plan.rolloutId} 已推进至${stageLabels[result.plan.stage]}阶段。`,
        });
      }
    } catch (error) {
      setBanner(formatActionError(error, t`推进灰度阶段失败。`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRollback(plan: RolloutPlan) {
    if (!canManage) return;
    const reason = rollbackReason.trim();
    if (!reason) {
      setBanner({
        tone: "warning",
        message: t`请填写回退原因后再执行手动回退，以便记录审计与冷却说明。`,
      });
      return;
    }
    const targetRevision = rollbackTargetRevision.trim();
    setBusyAction(`rollback:${plan.rolloutId}`);
    setBanner(null);
    try {
      const result = await rpc.learningRollout.rollback({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        ...(targetRevision ? { targetRevisionId: targetRevision } : {}),
        reason,
        requestKey: nextRequestKey("rollback"),
      });
      applyPlanUpdate(result.plan);
      setRollbackReason("");
      setBanner({
        tone: "warning",
        message: t`已手动回退计划 ${result.plan.rolloutId} 至稳定版本并写入回退冷却期，本地定制已保留且未恢复已撤销权限。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`手动回退失败。`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleReevaluateTarget(
    plan: RolloutPlan,
    target: RolloutTarget,
    confirmUpgrade: boolean,
  ) {
    if (!canManage) return;
    const chosenPolicy = targetPolicies[target.bindingId] ?? target.policy;
    setBusyAction(`reevaluate:${target.bindingId}`);
    setBanner(null);
    try {
      const result = await rpc.learningRollout.reevaluateTarget({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        bindingId: target.bindingId,
        updatedBinding: {
          policy: chosenPolicy,
          ...(confirmUpgrade ? { confirmedUpgrade: true } : {}),
        },
        requestKey: nextRequestKey("reevaluate"),
      });
      applyPlanUpdate(result.plan);
      const updatedTarget = result.plan.targets.find((item) => item.bindingId === target.bindingId);
      const statusText = updatedTarget ? targetStatusLabels[updatedTarget.status] : t`已更新`;
      setBanner({
        tone: "success",
        message: confirmUpgrade
          ? t`已确认目标 ${target.bindingId} 切换评估，最新状态为「${statusText}」。`
          : t`已按策略「${policyLabels[chosenPolicy]}」重新评估目标 ${target.bindingId}，最新状态为「${statusText}」。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`重新评估绑定目标失败。`));
    } finally {
      setBusyAction(null);
    }
  }

  const canStartSelected =
    selectedPlan !== null &&
    (selectedPlan.stage === "draft" ||
      selectedPlan.stage === "rolled_back" ||
      selectedPlan.stage === "halted");
  const canAdvanceSelected =
    selectedPlan !== null && (selectedPlan.stage === "canary" || selectedPlan.stage === "gradual");
  const canRollbackSelected =
    selectedPlan !== null &&
    (selectedPlan.stage === "canary" ||
      selectedPlan.stage === "gradual" ||
      selectedPlan.stage === "active");

  return (
    <div className={`${SETTINGS_CONTENT_WIDTH} space-y-6`}>
      {!canManage ? (
        <Notice tone="warning">
          <Trans>当前为只读视图，仅空间或组织管理员可创建灰度计划、推进放量或执行回退。</Trans>
        </Notice>
      ) : null}

      {activeCooldowns.length > 0 ? (
        <div data-testid="rollout-cooldown-banner">
          <Notice tone="warning">
            <Trans>
              存在 {activeCooldowns.length} 项生效中的回退冷却期：
              {activeCooldowns
                .map(
                  (entry) =>
                    `${entry.revisionId}（冷却至 ${formatTimestamp(entry.cooldownUntil)}，原因：${entry.reasonSummary}）`,
                )
                .join("；")}
            </Trans>
          </Notice>
        </div>
      ) : null}

      {loadError ? (
        <Notice tone="error">
          {loadError}{" "}
          <Button type="button" variant="text" onClick={() => void loadPlans(stageFilter)}>
            <Trans>重新加载</Trans>
          </Button>
        </Notice>
      ) : null}

      {banner ? <Notice tone={banner.tone}>{banner.message}</Notice> : null}

      <SettingsGroup
        data-testid="rollout-plans-group"
        title={t`共性能力灰度发布计划`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <OptionSelect
              aria-label={t`按阶段筛选`}
              className="w-36"
              value={stageFilter}
              options={stageFilterOptions}
              disabled={loading}
              onValueChange={setStageFilter}
            />
            <Button
              type="button"
              variant="secondary"
              disabled={loading || busyAction !== null}
              onClick={() => void loadPlans(stageFilter)}
            >
              <Trans>刷新列表</Trans>
            </Button>
          </div>
        }
      >
        {loading ? (
          <SettingsRow
            label={t`正在读取灰度计划`}
            description={t`正在获取当前空间的共性能力灰度计划与回退冷却状态。`}
            control={<Spinner />}
          />
        ) : plans.length === 0 ? (
          <SettingsRow
            label={t`暂无符合条件的灰度发布计划`}
            description={t`可在下方新建计划，先对试点空间灰度验证，再按观测指标逐步放量。`}
          />
        ) : (
          plans.map((plan) => {
            const kind = parseAssetKind(plan.assetKey);
            const isObserving = plan.lastEvaluation?.verdict === "observe";
            const isSelected = selectedPlan?.rolloutId === plan.rolloutId;
            const evaluation = plan.lastEvaluation;
            return (
              <SettingsRow
                key={plan.rolloutId}
                label={
                  <div
                    data-testid={`rollout-plan-${plan.rolloutId}`}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <span className="font-mono text-body font-medium">{plan.rolloutId}</span>
                    <Badge variant="outline">{kind ? assetKindLabels[kind] : t`共性资产`}</Badge>
                    <Badge variant={stageBadgeVariant(plan.stage, isObserving)}>
                      {stageLabels[plan.stage]}
                    </Badge>
                    {isObserving ? <Badge variant="outline">{t`观察期`}</Badge> : null}
                    {plan.rollbackCooldowns.length > 0 ? (
                      <Badge variant="destructive">{t`回退冷却中`}</Badge>
                    ) : null}
                    {plan.requiresReauthorization ? (
                      <Badge variant="outline">{t`需重新授权`}</Badge>
                    ) : null}
                  </div>
                }
                description={t`资产 ${plan.assetKey} · 基线 ${plan.baselineRevisionId} → 目标 ${plan.candidateRevisionId} · 修订 #${plan.revision} · 试点比例 ${formatPercent(plan.canaryRatio)}（渐进 ${formatPercent(plan.gradualRatio)}）· 试点空间 ${plan.canarySpaceIds.join(", ") || t`未指定`}`}
                control={
                  <Button
                    type="button"
                    variant={isSelected ? "default" : "secondary"}
                    onClick={() => setSelectedRolloutId(plan.rolloutId)}
                  >
                    {isSelected ? <Trans>当前选中</Trans> : <Trans>管理计划</Trans>}
                  </Button>
                }
              >
                <div className="mt-2 space-y-2 text-body-sm">
                  {evaluation ? (
                    <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
                      <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                        <span>
                          <Trans>最近观测评估</Trans>
                        </span>
                        <Badge
                          variant={
                            evaluation.verdict === "rollback"
                              ? "destructive"
                              : evaluation.verdict === "advance"
                                ? "default"
                                : "outline"
                          }
                        >
                          {evaluation.verdict === "advance"
                            ? t`可推进`
                            : evaluation.verdict === "observe"
                              ? t`继续观察`
                              : t`触发回退`}
                        </Badge>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        <Trans>
                          成功率 {formatPercent(evaluation.baselineRates.successRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.successRate)}（
                          {formatSignedPercent(evaluation.deltas.successRateDelta)}） · 返工率{" "}
                          {formatPercent(evaluation.baselineRates.reworkRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.reworkRate)}（
                          {formatSignedPercent(evaluation.deltas.reworkRateDelta)}） · 介入/超时率{" "}
                          {formatPercent(evaluation.baselineRates.interventionOrTimeoutRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.interventionOrTimeoutRate)}（
                          {formatSignedPercent(evaluation.deltas.interventionRateDelta)}）
                        </Trans>
                      </p>
                      {evaluation.triggerReasons.length > 0 ? (
                        <FieldError className="mt-1 text-body-sm">
                          <Trans>
                            退化触发原因：
                            {evaluation.triggerReasons
                              .map((reason) => triggerReasonLabels[reason])
                              .join("、")}
                          </Trans>
                        </FieldError>
                      ) : null}
                      {evaluation.safetySignals.length > 0 ? (
                        <FieldError className="mt-1 text-body-sm">
                          <Trans>
                            安全信号：
                            {evaluation.safetySignals
                              .map((signal) => safetySignalLabels[signal])
                              .join("、")}
                          </Trans>
                        </FieldError>
                      ) : null}
                      {evaluation.summary ? (
                        <p className="mt-1 text-muted-foreground">{evaluation.summary}</p>
                      ) : null}
                    </div>
                  ) : null}

                  {plan.rollbackReason ? (
                    <Notice tone="error">
                      <Trans>
                        回退记录：{plan.rollbackReason.summary}（目标稳定版本{" "}
                        {plan.rollbackReason.targetRevisionId ?? plan.baselineRevisionId}，时间{" "}
                        {formatTimestamp(plan.rollbackReason.at)}）
                      </Trans>
                    </Notice>
                  ) : null}

                  {plan.rollbackCooldowns.length > 0 ? (
                    <div className="text-muted-foreground">
                      <Trans>
                        冷却期状态：
                        {plan.rollbackCooldowns
                          .map(
                            (item) =>
                              `${item.revisionId} 冷却至 ${formatTimestamp(item.cooldownUntil)}`,
                          )
                          .join("；")}
                      </Trans>
                    </div>
                  ) : null}
                </div>
              </SettingsRow>
            );
          })
        )}
      </SettingsGroup>

      {selectedPlan ? (
        <SettingsGroup
          data-testid="rollout-selected-controls"
          title={t`灰度放量控制：${selectedPlan.rolloutId}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                disabled={!canManage || !canStartSelected || busyAction !== null}
                onClick={() => void handleStartCanary(selectedPlan)}
              >
                {busyAction === `start:${selectedPlan.rolloutId}` ? (
                  <Trans>正在启动灰度…</Trans>
                ) : (
                  <Trans>启动灰度试点</Trans>
                )}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={!canManage || !canAdvanceSelected || busyAction !== null}
                onClick={() => void handleAdvance(selectedPlan)}
              >
                {busyAction === `advance:${selectedPlan.rolloutId}` ? (
                  <Trans>正在评估推进…</Trans>
                ) : (
                  <Trans>评估指标并推进阶段</Trans>
                )}
              </Button>
            </div>
          }
        >
          <SettingsRow
            label={t`观测指标预设`}
            description={t`用于提交当前观测窗口内的候选样本指标，触发阶段推进、保持观察或自动回退。`}
            control={
              <OptionSelect
                aria-label={t`观测指标预设`}
                className="w-56"
                value={metricsPreset}
                options={metricsPresetOptions}
                disabled={!canManage || busyAction !== null}
                onValueChange={handlePresetChange}
              />
            }
          >
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={sampleCountId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>候选样本数</Trans>
                </FieldLabel>
                <Input
                  id={sampleCountId}
                  aria-label={t`候选样本数`}
                  type="number"
                  min={0}
                  value={sampleCount}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setSampleCount(event.target.value)}
                />
              </div>
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={successCountId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>成功次数</Trans>
                </FieldLabel>
                <Input
                  id={successCountId}
                  aria-label={t`成功次数`}
                  type="number"
                  min={0}
                  value={successCount}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setSuccessCount(event.target.value)}
                />
              </div>
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={reworkCountId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>返工次数</Trans>
                </FieldLabel>
                <Input
                  id={reworkCountId}
                  aria-label={t`返工次数`}
                  type="number"
                  min={0}
                  value={reworkCount}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setReworkCount(event.target.value)}
                />
              </div>
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={timeoutCountId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>超时次数</Trans>
                </FieldLabel>
                <Input
                  id={timeoutCountId}
                  aria-label={t`超时次数`}
                  type="number"
                  min={0}
                  value={timeoutCount}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setTimeoutCount(event.target.value)}
                />
              </div>
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={humanInterventionCountId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>人工介入次数</Trans>
                </FieldLabel>
                <Input
                  id={humanInterventionCountId}
                  aria-label={t`人工介入次数`}
                  type="number"
                  min={0}
                  value={humanInterventionCount}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setHumanInterventionCount(event.target.value)}
                />
              </div>
              <div className="space-y-1 text-body-sm">
                <FieldLabel
                  htmlFor={consecutiveFailuresId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>连续失败次数</Trans>
                </FieldLabel>
                <Input
                  id={consecutiveFailuresId}
                  aria-label={t`连续失败次数`}
                  type="number"
                  min={0}
                  value={consecutiveFailures}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setConsecutiveFailures(event.target.value)}
                />
              </div>
            </div>
          </SettingsRow>

          <SettingsRow
            label={t`目标空间订阅策略与重新评估`}
            description={t`支持对 notify 与 pin 目标确认切换或调整策略，本地定制字段与已撤销权限均会被保留。`}
          >
            <div className="mt-3 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>绑定与空间</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>生效版本与状态</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>订阅策略</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>操作</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {selectedPlan.targets.map((target) => {
                    const currentPolicy = targetPolicies[target.bindingId] ?? target.policy;
                    const needsConfirm =
                      target.status === "awaiting_confirmation" || target.policy === "notify";
                    const isBusy = busyAction === `reevaluate:${target.bindingId}`;
                    return (
                      <TableRow
                        key={target.bindingId}
                        data-testid={`rollout-target-${target.bindingId}`}
                      >
                        <TableCell>
                          <div className="font-mono text-body-sm">{target.bindingId}</div>
                          <div className="text-caption text-muted-foreground">
                            {target.spaceId}
                            {target.inCanaryCohort ? ` · ${t`试点组`}` : ""}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={targetStatusBadgeVariant(target.status)}>
                              {targetStatusLabels[target.status]}
                            </Badge>
                            <span className="font-mono text-caption text-muted-foreground">
                              {target.effectiveRevisionId}
                            </span>
                          </div>
                          {target.preservedLocalCustomizationKeys.length > 0 ? (
                            <div className="mt-1 text-caption text-muted-foreground">
                              <Trans>
                                保留本地定制：{target.preservedLocalCustomizationKeys.join(", ")}
                              </Trans>
                            </div>
                          ) : null}
                          {target.revokedPermissionsKeptRevoked.length > 0 ? (
                            <div className="mt-1 text-caption text-muted-foreground">
                              <Trans>
                                保持撤销权限：{target.revokedPermissionsKeptRevoked.join(", ")}
                              </Trans>
                            </div>
                          ) : null}
                          {target.reason ? (
                            <div className="mt-1 text-caption text-muted-foreground">
                              {target.reason}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <OptionSelect
                            aria-label={t`目标策略 ${target.bindingId}`}
                            className="w-44"
                            value={currentPolicy}
                            options={policyOptions}
                            disabled={!canManage || busyAction !== null}
                            onValueChange={(nextPolicy) =>
                              setTargetPolicies((prev) => ({
                                ...prev,
                                [target.bindingId]: nextPolicy,
                              }))
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-2">
                            {needsConfirm ? (
                              <Button
                                type="button"
                                size="sm"
                                disabled={!canManage || busyAction !== null}
                                onClick={() =>
                                  void handleReevaluateTarget(selectedPlan, target, true)
                                }
                              >
                                {isBusy ? <Trans>处理中…</Trans> : <Trans>确认切换新版本</Trans>}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={!canManage || busyAction !== null}
                              onClick={() =>
                                void handleReevaluateTarget(selectedPlan, target, false)
                              }
                            >
                              {isBusy ? <Trans>评估中…</Trans> : <Trans>重新评估目标</Trans>}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </SettingsRow>

          <SettingsRow
            label={t`手动回退至稳定版本`}
            labelFor={rollbackReasonId}
            description={t`回退会立即切回稳定版本并进入冷却期，同时完整保留各空间的本地定制且不会恢复已撤销权限。`}
          >
            <div className="mt-2 space-y-3">
              <Input
                id={rollbackTargetId}
                aria-label={t`回退目标版本`}
                placeholder={t`可选：指定目标稳定版本 ID，默认回退至 ${selectedPlan.baselineRevisionId}`}
                value={rollbackTargetRevision}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setRollbackTargetRevision(event.target.value)}
              />
              <Textarea
                id={rollbackReasonId}
                aria-label={t`回退原因`}
                rows={2}
                placeholder={t`请说明异常现象或人工回退原因（必填，最多 500 字）`}
                value={rollbackReason}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setRollbackReason(event.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-caption text-muted-foreground">
                  <Trans>回退后保留本地定制，且不会恢复已撤销权限。</Trans>
                </span>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!canManage || !canRollbackSelected || busyAction !== null}
                  onClick={() => void handleRollback(selectedPlan)}
                >
                  {busyAction === `rollback:${selectedPlan.rolloutId}` ? (
                    <Trans>正在回退…</Trans>
                  ) : (
                    <Trans>执行手动回退</Trans>
                  )}
                </Button>
              </div>
            </div>
          </SettingsRow>
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        data-testid="rollout-create-group"
        title={t`新建灰度发布计划`}
        action={
          <Button
            type="button"
            disabled={!canManage || busyAction !== null}
            onClick={() => void handleCreatePlan()}
          >
            {busyAction === "create" ? <Trans>正在创建…</Trans> : <Trans>创建灰度计划</Trans>}
          </Button>
        }
      >
        <SettingsRow
          label={t`资产 ID`}
          labelFor={topicId}
          description={t`标识同一共性能力主题，例如 inventory.promise 或 erp.query。`}
          control={
            <Input
              id={topicId}
              aria-label={t`资产 ID`}
              className="w-56"
              value={assetTopicKey}
              disabled={!canManage || busyAction !== null}
              onChange={(event) => setAssetTopicKey(event.target.value)}
            />
          }
        />
        <SettingsRow
          label={t`资产类型`}
          description={t`支持技能、智能体、MCP 工具、知识、经验与记忆六类共性资产。`}
          control={
            <OptionSelect
              aria-label={t`资产类型`}
              className="w-48"
              value={assetKind}
              options={assetKindOptions}
              disabled={!canManage || busyAction !== null}
              onValueChange={setAssetKind}
            />
          }
        />
        <SettingsRow
          label={t`基线版本与目标版本`}
          labelFor={candidateVersionId}
          description={t`填写已发布的稳定基线版本标签与待灰度放量的目标版本标签。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={baselineVersionId}
                aria-label={t`基线版本`}
                className="w-28"
                value={baselineVersion}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setBaselineVersion(event.target.value)}
              />
              <span className="text-muted-foreground">→</span>
              <Input
                id={candidateVersionId}
                aria-label={t`目标版本`}
                className="w-28"
                value={candidateVersion}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setCandidateVersion(event.target.value)}
              />
            </div>
          }
        />
        <SettingsRow
          label={t`默认订阅策略`}
          description={t`决定试点与放量空间在收到新版本时的切换行为：锁版、通知确认或兼容自动升级。`}
          control={
            <OptionSelect
              aria-label={t`默认订阅策略`}
              className="w-56"
              value={bindingPolicy}
              options={policyOptions}
              disabled={!canManage || busyAction !== null}
              onValueChange={setBindingPolicy}
            />
          }
        />
        <SettingsRow
          label={t`试点空间分组`}
          labelFor={pilotSpacesInputId}
          description={t`多个空间 ID 请使用逗号分隔，首个空间将默认加入首批灰度试点队列。`}
          control={
            <Input
              id={pilotSpacesInputId}
              aria-label={t`试点空间分组`}
              className="w-64"
              value={pilotSpacesText}
              disabled={!canManage || busyAction !== null}
              onChange={(event) => setPilotSpacesText(event.target.value)}
            />
          }
        />
        <SettingsRow
          label={t`试点受众分组与比例`}
          labelFor={pilotAudienceInputId}
          description={t`设置受众标签以及灰度试点比例（百分比，例如 20 表示 20%）。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={pilotAudienceInputId}
                aria-label={t`试点受众分组`}
                className="w-36"
                value={pilotAudience}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setPilotAudience(event.target.value)}
              />
              <Input
                id={canaryRatioInputId}
                aria-label={t`试点比例`}
                type="number"
                min={5}
                max={100}
                className="w-24"
                value={canaryRatioPercent}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => setCanaryRatioPercent(event.target.value)}
              />
              <span className="text-body-sm text-muted-foreground">%</span>
            </div>
          }
        />
        <SettingsSwitchRow
          label={t`覆盖回退冷却期`}
          description={t`仅在完成异常复盘并确认修复后开启，允许对处于回退冷却期的版本重新创建或启动灰度。`}
          checked={overrideCooldown}
          disabled={!canManage || busyAction !== null}
          onCheckedChange={setOverrideCooldown}
        />
      </SettingsGroup>
    </div>
  );
}
