import { Trans, useLingui } from "@lingui/react/macro";
import type { RpcOutput } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import { Notice } from "../../../../components/Notice";
import { OverlayDialog } from "../../../../components/OverlayDialog";
import { errorText } from "../../../../lib/query/user-error";
import type { StoredSnapshot } from "./helpers";
import { formatMetricValue, isPermissionError } from "./helpers";

type DrillOutput = RpcOutput<"inspections/drillMetric">;

export function MetricDrillDialog({
  drillMetricKey,
  metricLabelText,
  activeSnapshot,
  drillAfter,
  isPending,
  isError,
  error,
  data,
  spaceNameMap,
  onClose,
  onResetPage,
  onNextPage,
}: {
  drillMetricKey: string | null;
  metricLabelText: string;
  activeSnapshot: StoredSnapshot | null;
  drillAfter: string | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data: DrillOutput | undefined;
  spaceNameMap: ReadonlyMap<string, string>;
  onClose: () => void;
  onResetPage: () => void;
  onNextPage: (cursor: string | undefined) => void;
}) {
  const { t } = useLingui();

  const exclusionReasonLabel = (reason: NonNullable<DrillOutput["rows"][number]["reason"]>) => {
    switch (reason) {
      case "missing_field":
        return t`缺少必要字段`;
      case "missing_object":
        return t`缺失对象记录`;
      case "withdrawn":
        return t`单据已撤回`;
      case "conflicting_version":
        return t`版本冲突`;
      case "invalid_field":
        return t`字段值无效`;
      case "incompatible_unit":
        return t`计量单位不兼容`;
      case "not_applicable":
        return t`不适用该指标`;
      case "invalid_formula":
        return t`公式计算异常`;
      case "unknown_roster":
        return t`未知基准对象清单`;
    }
  };

  return (
    <OverlayDialog
      open={drillMetricKey !== null}
      onClose={onClose}
      testId="metric-drill-dialog"
      title={
        drillMetricKey ? (
          <Trans>指标穿透明细（{metricLabelText}）</Trans>
        ) : (
          <Trans>指标穿透明细</Trans>
        )
      }
      description={
        activeSnapshot ? (
          <Trans>
            快照 v{activeSnapshot.snapshot.revision}，仅展示当前账号可访问空间范围内的明细证据
          </Trans>
        ) : undefined
      }
    >
      {isPending ? (
        <div className="flex items-center justify-center p-10">
          <Spinner aria-label={t`正在加载穿透明细`} />
        </div>
      ) : isError ? (
        <Notice tone={isPermissionError(error) ? "warning" : "error"}>
          {isPermissionError(error) ? (
            <Trans>当前角色仅支持查看汇总指标，无权穿透查看明细证据记录。</Trans>
          ) : (
            errorText(error, t`加载指标穿透明细失败`)
          )}
        </Notice>
      ) : !data || data.rows.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              <Trans>暂无可展示的明细证据记录</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>当前可访问空间范围内没有匹配该指标的底层明细样本。</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted-foreground">
            <div className="flex flex-wrap gap-x-3 gap-y-0.5">
              <span>
                <Trans>指标值：{formatMetricValue(data.card)}</Trans>
              </span>
              <span>
                <Trans>本页 {data.rows.length} 条证据记录</Trans>
              </span>
            </div>
            <div className="flex items-center gap-2">
              {drillAfter ? (
                <Button size="sm" variant="outline" onClick={onResetPage}>
                  <Trans>返回首页</Trans>
                </Button>
              ) : null}
              {data.next ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onNextPage(data.next ?? undefined)}
                >
                  <Trans>下一页</Trans>
                </Button>
              ) : null}
            </div>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>对象 / 证据编号</Trans>
                </TableHead>
                <TableHead>
                  <Trans>空间</Trans>
                </TableHead>
                <TableHead>
                  <Trans>责任人</Trans>
                </TableHead>
                <TableHead>
                  <Trans>分子 / 分母</Trans>
                </TableHead>
                <TableHead>
                  <Trans>计入状态与缺口说明</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((row, index) => {
                const spaceName = spaceNameMap.get(row.spaceId) ?? row.spaceId;
                return (
                  <TableRow key={`${row.objectId}-${row.evidenceRef ?? index}`}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium text-foreground">{row.objectId}</span>
                        <span className="text-label text-muted-foreground">
                          {row.evidenceRef ?? "—"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>{spaceName}</TableCell>
                    <TableCell>{row.ownerId ?? "—"}</TableCell>
                    <TableCell>
                      {row.numerator !== null || row.denominator !== null
                        ? `${row.numerator ?? "—"} / ${row.denominator ?? "—"}`
                        : "—"}
                    </TableCell>
                    <TableCell>
                      {row.reason ? (
                        <div className="flex flex-col gap-0.5">
                          <Badge variant="destructive">{exclusionReasonLabel(row.reason)}</Badge>
                          {row.missingFields.length > 0 ? (
                            <span className="text-label text-warning">
                              <Trans>缺失字段：{row.missingFields.join(", ")}</Trans>
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <Badge variant="secondary">
                          <Trans>已计入</Trans>
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </OverlayDialog>
  );
}
