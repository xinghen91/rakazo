import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  FieldLabel,
  Input,
  OptionSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@rakazo/ui-web";
import { useId } from "react";
import { SettingsGroup, SettingsRow } from "../../../../components/settings/SettingsRows";
import type {
  BindingPolicy,
  MetricsPreset,
  RolloutPlan,
  RolloutTarget,
  TargetStatus,
} from "./helpers";
import { targetStatusBadgeVariant } from "./helpers";

export function RolloutControlsSection({
  plan,
  canManage,
  busy,
  starting,
  advancing,
  rollingBack,
  reevaluatingBindingId,
  metricsPreset,
  metricsPresetOptions,
  sampleCount,
  successCount,
  reworkCount,
  timeoutCount,
  humanInterventionCount,
  consecutiveFailures,
  targetPolicies,
  policyOptions,
  targetStatusLabels,
  rollbackReason,
  rollbackTargetRevision,
  onStartCanary,
  onAdvance,
  onPresetChange,
  onSampleCountChange,
  onSuccessCountChange,
  onReworkCountChange,
  onTimeoutCountChange,
  onHumanInterventionCountChange,
  onConsecutiveFailuresChange,
  onTargetPolicyChange,
  onReevaluateTarget,
  onRollbackReasonChange,
  onRollbackTargetRevisionChange,
  onRollback,
}: {
  plan: RolloutPlan;
  canManage: boolean;
  busy: boolean;
  starting: boolean;
  advancing: boolean;
  rollingBack: boolean;
  reevaluatingBindingId: string | null;
  metricsPreset: MetricsPreset;
  metricsPresetOptions: { value: MetricsPreset; label: string }[];
  sampleCount: string;
  successCount: string;
  reworkCount: string;
  timeoutCount: string;
  humanInterventionCount: string;
  consecutiveFailures: string;
  targetPolicies: Record<string, BindingPolicy>;
  policyOptions: { value: BindingPolicy; label: string }[];
  targetStatusLabels: Record<TargetStatus, string>;
  rollbackReason: string;
  rollbackTargetRevision: string;
  onStartCanary: () => void;
  onAdvance: () => void;
  onPresetChange: (preset: MetricsPreset) => void;
  onSampleCountChange: (value: string) => void;
  onSuccessCountChange: (value: string) => void;
  onReworkCountChange: (value: string) => void;
  onTimeoutCountChange: (value: string) => void;
  onHumanInterventionCountChange: (value: string) => void;
  onConsecutiveFailuresChange: (value: string) => void;
  onTargetPolicyChange: (bindingId: string, policy: BindingPolicy) => void;
  onReevaluateTarget: (target: RolloutTarget, confirmUpgrade: boolean) => void;
  onRollbackReasonChange: (value: string) => void;
  onRollbackTargetRevisionChange: (value: string) => void;
  onRollback: () => void;
}) {
  const { t } = useLingui();
  const rollbackReasonId = useId();
  const rollbackTargetId = useId();
  const sampleCountId = useId();
  const successCountId = useId();
  const reworkCountId = useId();
  const timeoutCountId = useId();
  const humanInterventionCountId = useId();
  const consecutiveFailuresId = useId();

  const canStart =
    plan.stage === "draft" || plan.stage === "rolled_back" || plan.stage === "halted";
  const canAdvance = plan.stage === "canary" || plan.stage === "gradual";
  const canRollback =
    plan.stage === "canary" || plan.stage === "gradual" || plan.stage === "active";

  return (
    <SettingsGroup
      data-testid="rollout-selected-controls"
      title={t`灰度放量控制：${plan.rolloutId}`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={!canManage || !canStart || busy} onClick={onStartCanary}>
            {starting ? <Trans>正在启动灰度…</Trans> : <Trans>启动灰度试点</Trans>}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!canManage || !canAdvance || busy}
            onClick={onAdvance}
          >
            {advancing ? <Trans>正在评估推进…</Trans> : <Trans>评估指标并推进阶段</Trans>}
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
            disabled={!canManage || busy}
            onValueChange={onPresetChange}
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
              disabled={!canManage || busy}
              onChange={(event) => onSampleCountChange(event.target.value)}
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
              disabled={!canManage || busy}
              onChange={(event) => onSuccessCountChange(event.target.value)}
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
              disabled={!canManage || busy}
              onChange={(event) => onReworkCountChange(event.target.value)}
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
              disabled={!canManage || busy}
              onChange={(event) => onTimeoutCountChange(event.target.value)}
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
              disabled={!canManage || busy}
              onChange={(event) => onHumanInterventionCountChange(event.target.value)}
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
              disabled={!canManage || busy}
              onChange={(event) => onConsecutiveFailuresChange(event.target.value)}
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
              {plan.targets.map((target) => {
                const currentPolicy = targetPolicies[target.bindingId] ?? target.policy;
                const needsConfirm =
                  target.status === "awaiting_confirmation" || target.policy === "notify";
                const isTargetBusy = reevaluatingBindingId === target.bindingId;
                return (
                  <TableRow
                    key={target.bindingId}
                    data-testid={`rollout-target-${target.bindingId}`}
                  >
                    <TableCell>
                      <div className="font-mono text-body-sm">{target.bindingId}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                        <span>{target.spaceId}</span>
                        {target.inCanaryCohort ? (
                          <Badge variant="outline">
                            <Trans>试点组</Trans>
                          </Badge>
                        ) : null}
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
                        disabled={!canManage || busy}
                        onValueChange={(nextPolicy) =>
                          onTargetPolicyChange(target.bindingId, nextPolicy)
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {needsConfirm ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={!canManage || busy}
                            onClick={() => onReevaluateTarget(target, true)}
                          >
                            {isTargetBusy ? <Trans>处理中…</Trans> : <Trans>确认切换新版本</Trans>}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={!canManage || busy}
                          onClick={() => onReevaluateTarget(target, false)}
                        >
                          {isTargetBusy ? <Trans>评估中…</Trans> : <Trans>重新评估目标</Trans>}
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
            placeholder={t`可选：指定目标稳定版本 ID，默认回退至 ${plan.baselineRevisionId}`}
            value={rollbackTargetRevision}
            disabled={!canManage || busy}
            onChange={(event) => onRollbackTargetRevisionChange(event.target.value)}
          />
          <Textarea
            id={rollbackReasonId}
            aria-label={t`回退原因`}
            rows={2}
            placeholder={t`请说明异常现象或人工回退原因（必填，最多 500 字）`}
            value={rollbackReason}
            disabled={!canManage || busy}
            onChange={(event) => onRollbackReasonChange(event.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-caption text-muted-foreground">
              <Trans>回退后保留本地定制，且不会恢复已撤销权限。</Trans>
            </span>
            <Button
              type="button"
              variant="destructive"
              disabled={!canManage || !canRollback || busy}
              onClick={onRollback}
            >
              {rollingBack ? <Trans>正在回退…</Trans> : <Trans>执行手动回退</Trans>}
            </Button>
          </div>
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}
