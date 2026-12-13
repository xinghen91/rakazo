import { Trans, useLingui } from "@lingui/react/macro";
import type { ExternalMemorySyncState, RemediationTriggerKind } from "@rakazo/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Switch,
} from "@rakazo/ui-web";
import { Clock, History, Play } from "lucide-react";
import { useId } from "react";
import type { RunSummaryState } from "./shared";

type RunSectionProps = {
  canManage: boolean;
  busyAction: string | null;
  selectedSourceId: string;
  activeSourceOptions: readonly { value: string; label: string }[];
  useSyntheticDemo: boolean;
  windowStart: string;
  windowEnd: string;
  escalationOwnerId: string;
  escalationStepMinutes: string;
  runSummary: RunSummaryState | null;
  triggerLabels: Record<RemediationTriggerKind, string>;
  formatMemorySyncLabel: (state: ExternalMemorySyncState) => string;
  onSelectedSourceIdChange: (next: string) => void;
  onUseSyntheticDemoChange: (next: boolean) => void;
  onWindowStartChange: (next: string) => void;
  onWindowEndChange: (next: string) => void;
  onEscalationOwnerIdChange: (next: string) => void;
  onEscalationStepMinutesChange: (next: string) => void;
  onTriggerInspection: (trigger: "event" | "calendar") => void;
  onBackfill: () => void;
  onCheckEscalations: () => void;
};

export function RunSection(props: RunSectionProps) {
  const { t } = useLingui();
  const syntheticDemoSwitchId = useId();
  const windowStartId = useId();
  const windowEndId = useId();
  const escalationOwnerInputId = useId();
  const escalationStepInputId = useId();
  const { canManage, busyAction, selectedSourceId, runSummary, triggerLabels } = props;

  return (
    <section className="flex flex-col gap-3" data-testid="remediation-run-section">
      <div className="flex items-center gap-2">
        <Play className="size-4 text-muted-foreground" />
        <SectionHeading as="h2" variant="title">
          <Trans>巡检触发、窗口补算与超时升级</Trans>
        </SectionHeading>
      </div>

      <Card size="sm">
        <CardContent className="flex flex-col gap-4 pt-4 text-body-sm">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1 space-y-1">
              <span className="block text-muted-foreground">
                <Trans>目标生效经营源</Trans>
              </span>
              {props.activeSourceOptions.length > 0 ? (
                <OptionSelect
                  aria-label={t`目标生效经营源`}
                  value={selectedSourceId}
                  options={props.activeSourceOptions}
                  disabled={!canManage || busyAction !== null}
                  onValueChange={props.onSelectedSourceIdChange}
                />
              ) : (
                <div className="rounded-lg border border-border px-3 py-2 text-muted-foreground">
                  <Trans>暂无生效中的经营源</Trans>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 pb-1.5">
              <Switch
                id={syntheticDemoSwitchId}
                aria-label={t`使用合成演示数据`}
                checked={props.useSyntheticDemo}
                disabled={!canManage || busyAction !== null}
                onCheckedChange={props.onUseSyntheticDemoChange}
              />
              <FieldLabel
                htmlFor={syntheticDemoSwitchId}
                className="text-body-sm font-normal text-muted-foreground"
              >
                <Trans>使用合成演示数据</Trans>
              </FieldLabel>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={!canManage || !selectedSourceId || busyAction !== null}
                onClick={() => props.onTriggerInspection("event")}
              >
                <Trans>事件巡检</Trans>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canManage || !selectedSourceId || busyAction !== null}
                onClick={() => props.onTriggerInspection("calendar")}
              >
                <Trans>日历巡检</Trans>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-border pt-3 lg:grid-cols-12">
            <div className="flex flex-wrap items-end gap-2 lg:col-span-7">
              <div className="min-w-44 flex-1 space-y-1">
                <FieldLabel
                  htmlFor={windowStartId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>补算开始时间</Trans>
                </FieldLabel>
                <Input
                  id={windowStartId}
                  aria-label={t`补算开始时间`}
                  value={props.windowStart}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onWindowStartChange(event.target.value)}
                />
              </div>
              <div className="min-w-44 flex-1 space-y-1">
                <FieldLabel
                  htmlFor={windowEndId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>补算结束时间</Trans>
                </FieldLabel>
                <Input
                  id={windowEndId}
                  aria-label={t`补算结束时间`}
                  value={props.windowEnd}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onWindowEndChange(event.target.value)}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canManage || !selectedSourceId || busyAction !== null}
                onClick={props.onBackfill}
              >
                <History className="size-3.5" />
                <Trans>窗口补算</Trans>
              </Button>
            </div>

            <div className="flex flex-wrap items-end gap-2 lg:col-span-5">
              <div className="min-w-28 flex-1 space-y-1">
                <FieldLabel
                  htmlFor={escalationOwnerInputId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>升级接管人</Trans>
                </FieldLabel>
                <Input
                  id={escalationOwnerInputId}
                  aria-label={t`升级接管人`}
                  value={props.escalationOwnerId}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onEscalationOwnerIdChange(event.target.value)}
                />
              </div>
              <div className="w-24 space-y-1">
                <FieldLabel
                  htmlFor={escalationStepInputId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>步长(分)</Trans>
                </FieldLabel>
                <Input
                  id={escalationStepInputId}
                  aria-label={t`升级步长`}
                  type="number"
                  min={1}
                  value={props.escalationStepMinutes}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onEscalationStepMinutesChange(event.target.value)}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canManage || busyAction !== null}
                onClick={props.onCheckEscalations}
              >
                <Clock className="size-3.5" />
                <Trans>执行超时升级检查</Trans>
              </Button>
            </div>
          </div>

          {runSummary ? (
            <div
              data-testid="remediation-run-summary"
              className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-3"
            >
              <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                <span>
                  <Trans>最近{triggerLabels[runSummary.mode]}结果</Trans>
                </span>
                <span className="font-normal text-muted-foreground">
                  <Trans>快照 {runSummary.snapshotId}</Trans>
                </span>
                <Badge
                  variant={
                    runSummary.memorySync.status === "degraded" ? "destructive" : "secondary"
                  }
                >
                  {props.formatMemorySyncLabel(runSummary.memorySync)}
                </Badge>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                <span>
                  <Trans>命中发现 {runSummary.findingsCount} 条</Trans>
                </span>
                <span>
                  <Trans>新建工单 {runSummary.createdCount} 条</Trans>
                </span>
                <span>
                  <Trans>去重更新 {runSummary.updatedCount} 条</Trans>
                </span>
                <span>
                  <Trans>发送通知 {runSummary.notificationsCount} 条</Trans>
                </span>
                <span>
                  <Trans>跳过自产记录 {runSummary.skippedFromInspection} 条</Trans>
                </span>
                {runSummary.filteredOutOfWindow !== undefined ? (
                  <span>
                    <Trans>窗口外过滤 {runSummary.filteredOutOfWindow} 条</Trans>
                  </span>
                ) : null}
              </div>
              <div className="text-muted-foreground">
                <Trans>
                  脱敏剔除字段：
                  {runSummary.strippedFields.length > 0
                    ? runSummary.strippedFields.join(", ")
                    : t`无`}
                </Trans>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}
