import { Trans, useLingui } from "@lingui/react/macro";
import type {
  InspectionSource,
  RemediationCase,
  RemediationStatus,
  RemediationTriggerKind,
} from "@rakazo/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Switch,
  Textarea,
} from "@rakazo/ui-web";
import { AlertTriangle, CheckCircle2, ShieldCheck, UserCheck } from "lucide-react";
import { useId } from "react";
import type { ActiveCaseAction, CaseStatusFilter } from "./shared";
import { caseStatusBadgeVariant, formatTimestamp } from "./shared";

type CasesSectionProps = {
  canManage: boolean;
  busyAction: string | null;
  cases: readonly RemediationCase[];
  spaceNameMap: ReadonlyMap<string, string>;
  sourceDomainLabels: Record<InspectionSource, string>;
  caseStatusLabels: Record<RemediationStatus, string>;
  triggerLabels: Record<RemediationTriggerKind, string>;
  caseStatusFilter: CaseStatusFilter;
  caseStatusFilterOptions: readonly { value: CaseStatusFilter; label: string }[];
  requireIndependentReviewer: boolean;
  activeCaseAction: ActiveCaseAction;
  handoffToOwner: string;
  handoffReason: string;
  remediationSummary: string;
  remediationEvidenceText: string;
  remediationNotes: string;
  onRequireIndependentReviewerChange: (next: boolean) => void;
  onCaseStatusFilterChange: (next: CaseStatusFilter) => void;
  onOpenHandoff: (caseId: string) => void;
  onOpenSubmit: (caseId: string) => void;
  onCloseAction: () => void;
  onHandoffToOwnerChange: (next: string) => void;
  onHandoffReasonChange: (next: string) => void;
  onRemediationSummaryChange: (next: string) => void;
  onRemediationEvidenceTextChange: (next: string) => void;
  onRemediationNotesChange: (next: string) => void;
  onSubmitHandoff: (caseId: string) => void;
  onSubmitEvidence: (caseId: string) => void;
  onVerifyAndClose: (item: RemediationCase) => void;
};

export function CasesSection(props: CasesSectionProps) {
  const { t } = useLingui();
  const independentReviewerSwitchId = useId();
  const {
    canManage,
    busyAction,
    cases,
    spaceNameMap,
    sourceDomainLabels,
    caseStatusLabels,
    triggerLabels,
    activeCaseAction,
  } = props;

  return (
    <section className="flex flex-col gap-3" data-testid="remediation-cases-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-muted-foreground" />
          <SectionHeading as="h2" variant="title">
            <Trans>整改工单闭环列表</Trans>
          </SectionHeading>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-body-sm">
            <Switch
              id={independentReviewerSwitchId}
              aria-label={t`核验要求独立复核人`}
              checked={props.requireIndependentReviewer}
              disabled={!canManage || busyAction !== null}
              onCheckedChange={props.onRequireIndependentReviewerChange}
            />
            <FieldLabel
              htmlFor={independentReviewerSwitchId}
              className="text-body-sm font-normal text-muted-foreground"
            >
              <Trans>要求独立复核人</Trans>
            </FieldLabel>
          </div>
          <div className="w-36">
            <OptionSelect
              aria-label={t`筛选整改单状态`}
              value={props.caseStatusFilter}
              options={props.caseStatusFilterOptions}
              onValueChange={props.onCaseStatusFilterChange}
              size="sm"
            />
          </div>
        </div>
      </div>

      {cases.length === 0 ? (
        <Empty className="border border-border">
          <EmptyHeader>
            <EmptyTitle>
              <Trans>当前条件下暂无整改工单</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>触发巡检发现风险异常后，将自动去重并生成带 SLA 的整改工单。</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {cases.map((item) => {
            const spaceLabel = spaceNameMap.get(item.spaceId) ?? item.spaceId;
            const latestRecheck = item.rechecks.at(-1);
            const latestHandoff = item.handoffs.at(-1);
            const latestSubmission = item.submissions.at(-1);
            const isHandoffOpen =
              activeCaseAction?.caseId === item.id && activeCaseAction.kind === "handoff";
            const isSubmitOpen =
              activeCaseAction?.caseId === item.id && activeCaseAction.kind === "submit";

            return (
              <Card key={item.id} size="sm" data-testid={`remediation-case-${item.id}`}>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{item.ticketId}</span>
                    <Badge variant={caseStatusBadgeVariant(item.status)}>
                      {caseStatusLabels[item.status]}
                    </Badge>
                    <Badge variant="outline">{sourceDomainLabels[item.source]}</Badge>
                  </CardTitle>
                  <CardDescription className="flex flex-wrap gap-x-3 gap-y-1">
                    <span>
                      <Trans>指纹 {item.fingerprint}</Trans>
                    </span>
                    <span>
                      <Trans>空间 {spaceLabel}</Trans>
                    </span>
                    <span>
                      <Trans>责任人 {item.ownerId}</Trans>
                    </span>
                    <span>
                      <Trans>SLA {formatTimestamp(item.dueAt)}</Trans>
                    </span>
                    <span>
                      <Trans>周期 #{item.cycle}</Trans>
                    </span>
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-body-sm">
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                    <span>
                      <Trans>
                        指标 {item.fingerprintParts.metricKey} / 对象{" "}
                        {item.fingerprintParts.entityKey}
                      </Trans>
                    </span>
                    <span>
                      <Trans>复查 {item.rechecks.length} 次</Trans>
                    </span>
                    <span>
                      <Trans>移交 {item.handoffs.length} 次</Trans>
                    </span>
                    {item.verificationSnapshotId ? (
                      <span>
                        <Trans>核验快照 {item.verificationSnapshotId}</Trans>
                      </span>
                    ) : null}
                  </div>

                  {latestRecheck ? (
                    <div className="text-muted-foreground">
                      <Trans>
                        最近复查：{triggerLabels[latestRecheck.trigger]}（快照{" "}
                        {latestRecheck.snapshotId}，
                        {latestRecheck.stillExceedsThreshold ? t`仍超阈值` : t`已达标`}）
                      </Trans>
                    </div>
                  ) : null}

                  {latestHandoff ? (
                    <div className="text-muted-foreground">
                      <Trans>
                        最近移交：{latestHandoff.fromOwnerId ?? "未指定"} →{" "}
                        {latestHandoff.toOwnerId}
                        （原因：{latestHandoff.reason}）
                      </Trans>
                    </div>
                  ) : null}

                  {item.escalations.length > 0 ? (
                    <div className="flex items-center gap-1.5 text-warning">
                      <AlertTriangle className="size-3.5 shrink-0" />
                      <span>
                        <Trans>
                          已升级至 L{item.escalations.at(-1)?.level}（接管人{" "}
                          {item.escalations.at(-1)?.escalatedTo}，超时{" "}
                          {item.escalations.at(-1)?.overdueMinutes} 分钟）
                        </Trans>
                      </span>
                    </div>
                  ) : null}

                  {latestSubmission ? (
                    <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-muted-foreground">
                      <Trans>
                        最新整改提交：{latestSubmission.summary}（证据：
                        {latestSubmission.evidenceRefs.join(", ")}）
                      </Trans>
                    </div>
                  ) : null}

                  {isHandoffOpen ? (
                    <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Input
                          aria-label={t`目标责任人`}
                          placeholder={t`目标责任人 ID`}
                          value={props.handoffToOwner}
                          disabled={busyAction !== null}
                          onChange={(event) => props.onHandoffToOwnerChange(event.target.value)}
                        />
                        <Input
                          aria-label={t`移交原因`}
                          placeholder={t`移交原因`}
                          value={props.handoffReason}
                          disabled={busyAction !== null}
                          onChange={(event) => props.onHandoffReasonChange(event.target.value)}
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyAction !== null}
                          onClick={props.onCloseAction}
                        >
                          <Trans>取消</Trans>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyAction !== null}
                          onClick={() => props.onSubmitHandoff(item.id)}
                        >
                          <Trans>确认移交</Trans>
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {isSubmitOpen ? (
                    <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                      <Textarea
                        aria-label={t`整改说明`}
                        rows={2}
                        placeholder={t`说明采取的整改措施`}
                        value={props.remediationSummary}
                        disabled={busyAction !== null}
                        onChange={(event) => props.onRemediationSummaryChange(event.target.value)}
                      />
                      <Input
                        aria-label={t`证据引用`}
                        placeholder={t`证据引用编号（逗号分隔，例如 erp-patch-001, log-002）`}
                        value={props.remediationEvidenceText}
                        disabled={busyAction !== null}
                        onChange={(event) =>
                          props.onRemediationEvidenceTextChange(event.target.value)
                        }
                      />
                      <Input
                        aria-label={t`验收备注`}
                        placeholder={t`验收备注（可选）`}
                        value={props.remediationNotes}
                        disabled={busyAction !== null}
                        onChange={(event) => props.onRemediationNotesChange(event.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyAction !== null}
                          onClick={props.onCloseAction}
                        >
                          <Trans>取消</Trans>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyAction !== null}
                          onClick={() => props.onSubmitEvidence(item.id)}
                        >
                          <Trans>确认提交证据</Trans>
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
                <CardFooter className="flex-wrap justify-end gap-2">
                  {item.status !== "closed" ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!canManage || busyAction !== null}
                        onClick={() => props.onOpenHandoff(item.id)}
                      >
                        <UserCheck className="size-3.5" />
                        <Trans>移交责任人</Trans>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!canManage || busyAction !== null}
                        onClick={() => props.onOpenSubmit(item.id)}
                      >
                        <Trans>提交整改证据</Trans>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!canManage || busyAction !== null}
                        onClick={() => props.onVerifyAndClose(item)}
                      >
                        <CheckCircle2 className="size-3.5" />
                        <Trans>复算核验并结案</Trans>
                      </Button>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-body-sm text-success">
                      <CheckCircle2 className="size-3.5" />
                      <Trans>已通过复算核验闭环</Trans>
                    </span>
                  )}
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
