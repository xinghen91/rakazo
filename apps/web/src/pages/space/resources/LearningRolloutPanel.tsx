import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input, OptionSelect } from "@rakazo/ui-web";
import { useCallback, useEffect, useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import type {
  AssetKind,
  BannerState,
  BindingPolicy,
  MetricsPreset,
  RolloutCooldown,
  RolloutPlan,
  RolloutStage,
  RolloutTarget,
  SafetySignal,
  StageFilter,
  TargetStatus,
  TriggerReason,
} from "./learning-rollout/helpers";
import {
  ASSET_KINDS,
  buildApprovedRevisionEntry,
  buildMetricsWindow,
  formatTimestamp,
  isConflictError,
  isCooldownError,
  isManagerError,
  METRICS_PRESET_VALUES,
  nextRequestKey,
  parseNonNegativeInt,
  parseSpaceList,
  sanitizeRolloutId,
} from "./learning-rollout/helpers";
import { RolloutControlsSection } from "./learning-rollout/RolloutControlsSection";
import { RolloutPlanList } from "./learning-rollout/RolloutPlanList";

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

  const [stageFilter, setStageFilter] = useState<StageFilter>("all");
  const [loading, setLoading] = useState(true);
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

  const createPlanSave = useSave<
    { topicKey: string; baselineTag: string; candidateTag: string },
    RolloutPlan
  >({
    save: async ({ topicKey, baselineTag, candidateTag }, client) => {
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
      const result = await client.learningRollout.createPlan({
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
      return result.plan;
    },
    onSaved: (plan) => {
      applyPlanUpdate(plan);
      setBanner({
        tone: "success",
        message: t`已创建灰度发布计划 ${plan.rolloutId}（目标版本 ${plan.candidateRevisionId}），当前处于草稿态。`,
      });
    },
    onFailed: (error) => {
      setBanner(formatActionError(error, t`创建灰度发布计划失败。`));
    },
  });

  const startCanarySave = useSave<RolloutPlan, RolloutPlan>({
    save: async (plan, client) => {
      const result = await client.learningRollout.startCanary({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        overrideCooldown,
        requestKey: nextRequestKey("start"),
      });
      return result.plan;
    },
    onSaved: (plan) => {
      applyPlanUpdate(plan);
      setBanner({
        tone: "success",
        message: t`已启动灰度试点：${plan.rolloutId} 进入${stageLabels[plan.stage]}阶段，仅试点分组按订阅策略生效。`,
      });
    },
    onFailed: (error) => {
      setBanner(formatActionError(error, t`启动灰度试点失败。`));
    },
  });

  const advanceSave = useSave<RolloutPlan, RolloutPlan>({
    save: async (plan, client) => {
      const metrics = buildMetricsWindow({
        preset: metricsPreset,
        sampleCount: parseNonNegativeInt(sampleCount, 20),
        successCount: parseNonNegativeInt(successCount, 19),
        reworkCount: parseNonNegativeInt(reworkCount, 1),
        timeoutCount: parseNonNegativeInt(timeoutCount, 0),
        humanInterventionCount: parseNonNegativeInt(humanInterventionCount, 1),
        consecutiveFailures: parseNonNegativeInt(consecutiveFailures, 0),
      });
      const result = await client.learningRollout.advance({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        metrics,
        requestKey: nextRequestKey("advance"),
      });
      return result.plan;
    },
    onSaved: (plan) => {
      applyPlanUpdate(plan);
      const verdict = plan.lastEvaluation?.verdict;
      if (verdict === "rollback" || plan.stage === "rolled_back") {
        setBanner({
          tone: "warning",
          message: t`检测到观测指标劣化，计划 ${plan.rolloutId} 已自动回退至稳定版本并进入回退冷却期，原有本地定制保持不变且不会恢复已撤销权限。`,
        });
      } else if (verdict === "observe") {
        setBanner({
          tone: "warning",
          message: t`当前样本量或观测窗口尚未达标，计划 ${plan.rolloutId} 保持观察期，暂不扩大放量范围。`,
        });
      } else {
        setBanner({
          tone: "success",
          message: t`观测指标达标，计划 ${plan.rolloutId} 已推进至${stageLabels[plan.stage]}阶段。`,
        });
      }
    },
    onFailed: (error) => {
      setBanner(formatActionError(error, t`推进灰度阶段失败。`));
    },
  });

  const rollbackSave = useSave<
    { plan: RolloutPlan; reason: string; targetRevision: string },
    RolloutPlan
  >({
    save: async ({ plan, reason, targetRevision }, client) => {
      const result = await client.learningRollout.rollback({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        ...(targetRevision ? { targetRevisionId: targetRevision } : {}),
        reason,
        requestKey: nextRequestKey("rollback"),
      });
      return result.plan;
    },
    onSaved: (plan) => {
      applyPlanUpdate(plan);
      setRollbackReason("");
      setBanner({
        tone: "warning",
        message: t`已手动回退计划 ${plan.rolloutId} 至稳定版本并写入回退冷却期，本地定制已保留且未恢复已撤销权限。`,
      });
    },
    onFailed: (error) => {
      setBanner(formatActionError(error, t`手动回退失败。`));
    },
  });

  const reevaluateSave = useSave<
    {
      plan: RolloutPlan;
      target: RolloutTarget;
      chosenPolicy: BindingPolicy;
      confirmUpgrade: boolean;
    },
    RolloutPlan
  >({
    save: async ({ plan, target, chosenPolicy, confirmUpgrade }, client) => {
      const result = await client.learningRollout.reevaluateTarget({
        rolloutId: plan.rolloutId,
        expectedRevision: plan.revision,
        bindingId: target.bindingId,
        updatedBinding: {
          policy: chosenPolicy,
          ...(confirmUpgrade ? { confirmedUpgrade: true } : {}),
        },
        requestKey: nextRequestKey("reevaluate"),
      });
      return result.plan;
    },
    onSaved: (plan, { target, chosenPolicy, confirmUpgrade }) => {
      applyPlanUpdate(plan);
      const updatedTarget = plan.targets.find((item) => item.bindingId === target.bindingId);
      const statusText = updatedTarget ? targetStatusLabels[updatedTarget.status] : t`已更新`;
      setBanner({
        tone: "success",
        message: confirmUpgrade
          ? t`已确认目标 ${target.bindingId} 切换评估，最新状态为「${statusText}」。`
          : t`已按策略「${policyLabels[chosenPolicy]}」重新评估目标 ${target.bindingId}，最新状态为「${statusText}」。`,
      });
    },
    onFailed: (error) => {
      setBanner(formatActionError(error, t`重新评估绑定目标失败。`));
    },
  });

  const busy =
    createPlanSave.pending ||
    startCanarySave.pending ||
    advanceSave.pending ||
    rollbackSave.pending ||
    reevaluateSave.pending;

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

  function handleCreatePlan() {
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
    setBanner(null);
    createPlanSave.run({ topicKey, baselineTag, candidateTag });
  }

  function handleStartCanary(plan: RolloutPlan) {
    if (!canManage) return;
    setBanner(null);
    startCanarySave.run(plan);
  }

  function handleAdvance(plan: RolloutPlan) {
    if (!canManage) return;
    setBanner(null);
    advanceSave.run(plan);
  }

  function handleRollback(plan: RolloutPlan) {
    if (!canManage) return;
    const reason = rollbackReason.trim();
    if (!reason) {
      setBanner({
        tone: "warning",
        message: t`请填写回退原因后再执行手动回退，以便记录审计与冷却说明。`,
      });
      return;
    }
    setBanner(null);
    rollbackSave.run({ plan, reason, targetRevision: rollbackTargetRevision.trim() });
  }

  function handleReevaluateTarget(
    plan: RolloutPlan,
    target: RolloutTarget,
    confirmUpgrade: boolean,
  ) {
    if (!canManage) return;
    const chosenPolicy = targetPolicies[target.bindingId] ?? target.policy;
    setBanner(null);
    reevaluateSave.run({ plan, target, chosenPolicy, confirmUpgrade });
  }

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

      <RolloutPlanList
        loading={loading}
        busy={busy}
        stageFilter={stageFilter}
        stageFilterOptions={stageFilterOptions}
        plans={plans}
        selectedRolloutId={selectedPlan?.rolloutId ?? null}
        assetKindLabels={assetKindLabels}
        stageLabels={stageLabels}
        triggerReasonLabels={triggerReasonLabels}
        safetySignalLabels={safetySignalLabels}
        onStageFilterChange={setStageFilter}
        onRefresh={() => void loadPlans(stageFilter)}
        onSelectPlan={setSelectedRolloutId}
      />

      {selectedPlan ? (
        <RolloutControlsSection
          plan={selectedPlan}
          canManage={canManage}
          busy={busy}
          starting={
            startCanarySave.pending && startCanarySave.input?.rolloutId === selectedPlan.rolloutId
          }
          advancing={advanceSave.pending && advanceSave.input?.rolloutId === selectedPlan.rolloutId}
          rollingBack={
            rollbackSave.pending && rollbackSave.input?.plan.rolloutId === selectedPlan.rolloutId
          }
          reevaluatingBindingId={
            reevaluateSave.pending ? (reevaluateSave.input?.target.bindingId ?? null) : null
          }
          metricsPreset={metricsPreset}
          metricsPresetOptions={metricsPresetOptions}
          sampleCount={sampleCount}
          successCount={successCount}
          reworkCount={reworkCount}
          timeoutCount={timeoutCount}
          humanInterventionCount={humanInterventionCount}
          consecutiveFailures={consecutiveFailures}
          targetPolicies={targetPolicies}
          policyOptions={policyOptions}
          targetStatusLabels={targetStatusLabels}
          rollbackReason={rollbackReason}
          rollbackTargetRevision={rollbackTargetRevision}
          onStartCanary={() => handleStartCanary(selectedPlan)}
          onAdvance={() => handleAdvance(selectedPlan)}
          onPresetChange={handlePresetChange}
          onSampleCountChange={setSampleCount}
          onSuccessCountChange={setSuccessCount}
          onReworkCountChange={setReworkCount}
          onTimeoutCountChange={setTimeoutCount}
          onHumanInterventionCountChange={setHumanInterventionCount}
          onConsecutiveFailuresChange={setConsecutiveFailures}
          onTargetPolicyChange={(bindingId, nextPolicy) =>
            setTargetPolicies((prev) => ({ ...prev, [bindingId]: nextPolicy }))
          }
          onReevaluateTarget={(target, confirmUpgrade) =>
            handleReevaluateTarget(selectedPlan, target, confirmUpgrade)
          }
          onRollbackReasonChange={setRollbackReason}
          onRollbackTargetRevisionChange={setRollbackTargetRevision}
          onRollback={() => handleRollback(selectedPlan)}
        />
      ) : null}

      <SettingsGroup
        data-testid="rollout-create-group"
        title={t`新建灰度发布计划`}
        action={
          <Button type="button" disabled={!canManage || busy} onClick={handleCreatePlan}>
            {createPlanSave.pending ? <Trans>正在创建…</Trans> : <Trans>创建灰度计划</Trans>}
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
              disabled={!canManage || busy}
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
              disabled={!canManage || busy}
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
                disabled={!canManage || busy}
                onChange={(event) => setBaselineVersion(event.target.value)}
              />
              <span className="text-muted-foreground">→</span>
              <Input
                id={candidateVersionId}
                aria-label={t`目标版本`}
                className="w-28"
                value={candidateVersion}
                disabled={!canManage || busy}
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
              disabled={!canManage || busy}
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
              disabled={!canManage || busy}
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
                disabled={!canManage || busy}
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
                disabled={!canManage || busy}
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
          disabled={!canManage || busy}
          onCheckedChange={setOverrideCooldown}
        />
      </SettingsGroup>
    </div>
  );
}
