import { Trans, useLingui } from "@lingui/react/macro";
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
  OptionSelect,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import { AlertTriangle, CheckCircle2, ShieldAlert } from "lucide-react";
import { Notice } from "../../../../components/Notice";
import { errorText } from "../../../../lib/query/user-error";
import type {
  FindingFilter,
  FindingStatus,
  InspectionFinding,
  OpenFindingStatus,
  StoredSnapshot,
} from "./helpers";
import { isPermissionError } from "./helpers";

export function InspectionFindingsSection({
  findingStatusFilter,
  findingFilterOptions,
  isPending,
  isError,
  error,
  items,
  activeSnapshot,
  spaceNameMap,
  busy,
  onFilterChange,
  onTransition,
  onVerify,
}: {
  findingStatusFilter: FindingFilter;
  findingFilterOptions: readonly { value: FindingFilter; label: string }[];
  isPending: boolean;
  isError: boolean;
  error: unknown;
  items: readonly InspectionFinding[];
  activeSnapshot: StoredSnapshot | null;
  spaceNameMap: ReadonlyMap<string, string>;
  busy: boolean;
  onFilterChange: (next: FindingFilter) => void;
  onTransition: (findingKey: string, status: OpenFindingStatus) => void;
  onVerify: (findingKey: string, snapshotId: string) => void;
}) {
  const { t } = useLingui();

  const ruleMeta = (
    rule: InspectionFinding["risk"]["rule"],
  ): { label: string; severity: string; variant: "destructive" | "outline" | "secondary" } => {
    switch (rule) {
      case "missing_data":
        return { label: t`关键字段缺失`, severity: t`中风险`, variant: "outline" };
      case "overdue_unaccepted":
        return { label: t`任务逾期未接单`, severity: t`高风险`, variant: "destructive" };
      case "material_shortage":
        return { label: t`物料短缺风险`, severity: t`高风险`, variant: "destructive" };
      case "capacity_shortage":
        return { label: t`产能不足风险`, severity: t`高风险`, variant: "destructive" };
      case "late_response":
        return { label: t`首次响应超时`, severity: t`中风险`, variant: "outline" };
      case "unassigned_service":
        return { label: t`未分派服务工单`, severity: t`中风险`, variant: "outline" };
      case "unapproved_commitment":
        return { label: t`未经审批承诺`, severity: t`高风险`, variant: "destructive" };
    }
  };

  const findingStatusMeta = (
    status: FindingStatus,
  ): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    switch (status) {
      case "new":
        return { label: t`新发现`, variant: "destructive" };
      case "assigned":
        return { label: t`已分派`, variant: "outline" };
      case "in_progress":
        return { label: t`处理中`, variant: "default" };
      case "pending_review":
        return { label: t`待复核`, variant: "secondary" };
      case "resolved":
        return { label: t`已验证闭环`, variant: "secondary" };
    }
  };

  return (
    <section className="flex flex-col gap-3 xl:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-4 text-muted-foreground" />
          <SectionHeading as="h2" variant="title">
            <Trans>风险异常与巡检发现</Trans>
          </SectionHeading>
        </div>
        <div className="w-36">
          <OptionSelect
            aria-label={t`筛选异常状态`}
            value={findingStatusFilter}
            options={findingFilterOptions}
            onValueChange={onFilterChange}
            size="sm"
          />
        </div>
      </div>

      {isPending ? (
        <div className="flex items-center justify-center rounded-xl border border-border p-8">
          <Spinner aria-label={t`正在加载风险与异常发现`} />
        </div>
      ) : isError ? (
        <Notice tone={isPermissionError(error) ? "warning" : "error"}>
          {isPermissionError(error) ? (
            <Trans>当前账号无权查看或处置巡检异常明细，如需处理请联系空间管理员。</Trans>
          ) : (
            errorText(error, t`加载风险与异常发现失败`)
          )}
        </Notice>
      ) : items.length === 0 ? (
        <Empty className="border border-border">
          <EmptyHeader>
            <EmptyTitle>
              <Trans>当前条件下暂无待处理风险异常</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>所有已检出异常均已闭环或尚未命中异常规则。</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((finding) => {
            const rule = ruleMeta(finding.risk.rule);
            const status = findingStatusMeta(finding.status);
            const spaceName = spaceNameMap.get(finding.risk.spaceId) ?? finding.risk.spaceId;

            return (
              <Card key={finding.key} size="sm">
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span>{rule.label}</span>
                    <Badge variant={rule.variant}>{rule.severity}</Badge>
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </CardTitle>
                  <CardDescription>
                    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>
                        <Trans>对象 {finding.risk.objectId}</Trans>
                      </span>
                      <span>
                        <Trans>空间 {spaceName}</Trans>
                      </span>
                      <span>
                        <Trans>责任人 {finding.ownerId ?? t`未指定`}</Trans>
                      </span>
                      <span>
                        <Trans>周期 #{finding.cycle}</Trans>
                      </span>
                    </span>
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-body-sm">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                    <span>
                      <Trans>证据编号：{finding.risk.evidenceRef ?? "暂无"}</Trans>
                    </span>
                    <span>
                      <Trans>命中值：{finding.risk.value}</Trans>
                    </span>
                  </div>
                  {finding.risk.missingFields.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-warning">
                      <AlertTriangle className="size-3.5 shrink-0" />
                      <span>
                        <Trans>缺失字段：{finding.risk.missingFields.join(", ")}</Trans>
                      </span>
                    </div>
                  ) : null}
                </CardContent>
                <CardFooter className="flex-wrap justify-end gap-2">
                  {finding.status === "new" ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onTransition(finding.key, "assigned")}
                      >
                        <Trans>分派处理</Trans>
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => onTransition(finding.key, "in_progress")}
                      >
                        <Trans>开始处理</Trans>
                      </Button>
                    </>
                  ) : null}
                  {finding.status === "assigned" ? (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => onTransition(finding.key, "in_progress")}
                    >
                      <Trans>开始处理</Trans>
                    </Button>
                  ) : null}
                  {finding.status === "in_progress" ? (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => onTransition(finding.key, "pending_review")}
                    >
                      <Trans>提交待复核</Trans>
                    </Button>
                  ) : null}
                  {finding.status === "pending_review" ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onTransition(finding.key, "in_progress")}
                      >
                        <Trans>退回处理</Trans>
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy || !activeSnapshot}
                        onClick={() => {
                          if (!activeSnapshot) return;
                          onVerify(finding.key, activeSnapshot.id);
                        }}
                      >
                        <CheckCircle2 className="size-3.5" />
                        <Trans>复核关闭</Trans>
                      </Button>
                    </>
                  ) : null}
                  {finding.status === "resolved" ? (
                    <span className="inline-flex items-center gap-1 text-body-sm text-success">
                      <CheckCircle2 className="size-3.5" />
                      <Trans>已通过巡检快照复核闭环</Trans>
                    </span>
                  ) : null}
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
