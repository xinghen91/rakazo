import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Button, FieldError, OptionSelect, Spinner } from "@rakazo/ui-web";
import { Notice } from "../../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../../components/settings/SettingsRows";
import type {
  AssetKind,
  RolloutPlan,
  RolloutStage,
  SafetySignal,
  StageFilter,
  TriggerReason,
} from "./helpers";
import {
  formatPercent,
  formatSignedPercent,
  formatTimestamp,
  parseAssetKind,
  stageBadgeVariant,
} from "./helpers";

export function RolloutPlanList({
  loading,
  busy,
  stageFilter,
  stageFilterOptions,
  plans,
  selectedRolloutId,
  assetKindLabels,
  stageLabels,
  triggerReasonLabels,
  safetySignalLabels,
  onStageFilterChange,
  onRefresh,
  onSelectPlan,
}: {
  loading: boolean;
  busy: boolean;
  stageFilter: StageFilter;
  stageFilterOptions: { value: StageFilter; label: string }[];
  plans: RolloutPlan[];
  selectedRolloutId: string | null;
  assetKindLabels: Record<AssetKind, string>;
  stageLabels: Record<RolloutStage, string>;
  triggerReasonLabels: Record<TriggerReason, string>;
  safetySignalLabels: Record<SafetySignal, string>;
  onStageFilterChange: (next: StageFilter) => void;
  onRefresh: () => void;
  onSelectPlan: (rolloutId: string) => void;
}) {
  const { t } = useLingui();

  return (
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
            onValueChange={onStageFilterChange}
          />
          <Button type="button" variant="secondary" disabled={loading || busy} onClick={onRefresh}>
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
          const isSelected = selectedRolloutId === plan.rolloutId;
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
              description={
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  <span>
                    <Trans>资产 {plan.assetKey}</Trans>
                  </span>
                  <span>
                    <Trans>
                      基线 {plan.baselineRevisionId} → 目标 {plan.candidateRevisionId}
                    </Trans>
                  </span>
                  <span>
                    <Trans>修订 #{plan.revision}</Trans>
                  </span>
                  <span>
                    <Trans>
                      试点比例 {formatPercent(plan.canaryRatio)}（渐进{" "}
                      {formatPercent(plan.gradualRatio)}）
                    </Trans>
                  </span>
                  <span>
                    <Trans>试点空间 {plan.canarySpaceIds.join(", ") || t`未指定`}</Trans>
                  </span>
                </div>
              }
              control={
                <Button
                  type="button"
                  variant={isSelected ? "default" : "secondary"}
                  onClick={() => onSelectPlan(plan.rolloutId)}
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
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
                      <span>
                        <Trans>
                          成功率 {formatPercent(evaluation.baselineRates.successRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.successRate)}（
                          {formatSignedPercent(evaluation.deltas.successRateDelta)}）
                        </Trans>
                      </span>
                      <span>
                        <Trans>
                          返工率 {formatPercent(evaluation.baselineRates.reworkRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.reworkRate)}（
                          {formatSignedPercent(evaluation.deltas.reworkRateDelta)}）
                        </Trans>
                      </span>
                      <span>
                        <Trans>
                          介入/超时率{" "}
                          {formatPercent(evaluation.baselineRates.interventionOrTimeoutRate)} →{" "}
                          {formatPercent(evaluation.candidateRates.interventionOrTimeoutRate)}（
                          {formatSignedPercent(evaluation.deltas.interventionRateDelta)}）
                        </Trans>
                      </span>
                    </div>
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
  );
}
