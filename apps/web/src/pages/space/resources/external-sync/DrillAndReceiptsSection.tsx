import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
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
import { SettingsGroup, SettingsRow } from "../../../../components/settings/SettingsRows";
import type { ProviderFilter, ReceiptStatus, StatusFilter, SyncReceipt } from "./types";
import { receiptBadgeVariant } from "./types";

export function DrillTestingGroup({
  id,
  isReadOnly,
  isWorking,
  hasGitLab,
  hasWeCom,
  drillingGitLab,
  drillingWeComNotice,
  drillingWeComInbound,
  drillTicketTitle,
  drillNoticeTitle,
  drillNoticeBody,
  drillNoticeLink,
  drillInboundText,
  onChangeTicketTitle,
  onChangeNoticeTitle,
  onChangeNoticeBody,
  onChangeNoticeLink,
  onChangeInboundText,
  onDrillGitLab,
  onDrillWeComNotice,
  onDrillWeComInbound,
}: {
  id: string;
  isReadOnly: boolean;
  isWorking: boolean;
  hasGitLab: boolean;
  hasWeCom: boolean;
  drillingGitLab: boolean;
  drillingWeComNotice: boolean;
  drillingWeComInbound: boolean;
  drillTicketTitle: string;
  drillNoticeTitle: string;
  drillNoticeBody: string;
  drillNoticeLink: string;
  drillInboundText: string;
  onChangeTicketTitle: (value: string) => void;
  onChangeNoticeTitle: (value: string) => void;
  onChangeNoticeBody: (value: string) => void;
  onChangeNoticeLink: (value: string) => void;
  onChangeInboundText: (value: string) => void;
  onDrillGitLab: () => void;
  onDrillWeComNotice: () => void;
  onDrillWeComInbound: () => void;
}) {
  const { t } = useLingui();

  return (
    <SettingsGroup title={t`快捷联调测试区`}>
      <SettingsRow
        label={t`1. GitLab 双向同步演练`}
        labelFor={`${id}-drill-gl-title`}
        description={t`推送演练工单到 GitLab 并模拟入站状态回写，结果实时写入下方回执表。`}
        control={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isReadOnly || isWorking || !hasGitLab}
            onClick={onDrillGitLab}
          >
            {drillingGitLab ? t`正在演练…` : t`触发 GitLab 双向同步演练`}
          </Button>
        }
      >
        <div className="mt-2">
          <Input
            id={`${id}-drill-gl-title`}
            value={drillTicketTitle}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChangeTicketTitle(event.target.value)}
          />
        </div>
      </SettingsRow>

      <SettingsRow
        label={t`2. 发送企业微信授权通知`}
        labelFor={`${id}-drill-wc-title`}
        description={t`发送附带工单/巡检链接的授权通知并追踪消息回执。`}
        control={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isReadOnly || isWorking || !hasWeCom}
            onClick={onDrillWeComNotice}
          >
            {drillingWeComNotice ? t`正在发送…` : t`发送企业微信授权通知`}
          </Button>
        }
      >
        <div className="mt-2 space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              id={`${id}-drill-wc-title`}
              aria-label={t`通知标题`}
              value={drillNoticeTitle}
              disabled={isReadOnly || isWorking}
              onChange={(event) => onChangeNoticeTitle(event.target.value)}
            />
            <Input
              aria-label={t`工单或巡检链接`}
              value={drillNoticeLink}
              disabled={isReadOnly || isWorking}
              onChange={(event) => onChangeNoticeLink(event.target.value)}
            />
          </div>
          <Textarea
            aria-label={t`通知正文`}
            rows={2}
            value={drillNoticeBody}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChangeNoticeBody(event.target.value)}
          />
        </div>
      </SettingsRow>

      <SettingsRow
        label={t`3. 模拟入站回调关联`}
        labelFor={`${id}-drill-wc-inbound`}
        description={t`模拟企业微信入站消息（包含工单号 OPS-100 将关联工单，否则自动建分拣项）。`}
        control={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isReadOnly || isWorking || !hasWeCom}
            onClick={onDrillWeComInbound}
          >
            {drillingWeComInbound ? t`正在接入…` : t`模拟入站回调关联`}
          </Button>
        }
      >
        <div className="mt-2">
          <Input
            id={`${id}-drill-wc-inbound`}
            value={drillInboundText}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChangeInboundText(event.target.value)}
          />
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}

export function SyncReceiptsTable({
  receipts,
  providerFilter,
  statusFilter,
  statusLabels,
  refreshing,
  onChangeProviderFilter,
  onChangeStatusFilter,
  onRefresh,
}: {
  receipts: readonly SyncReceipt[];
  providerFilter: ProviderFilter;
  statusFilter: StatusFilter;
  statusLabels: Record<ReceiptStatus, string>;
  refreshing: boolean;
  onChangeProviderFilter: (value: ProviderFilter) => void;
  onChangeStatusFilter: (value: StatusFilter) => void;
  onRefresh: () => void;
}) {
  const { t, i18n } = useLingui();

  return (
    <SettingsGroup
      title={t`同步与通知回执记录`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <OptionSelect
            aria-label={t`按通道筛选回执`}
            size="sm"
            className="w-32"
            value={providerFilter}
            options={[
              { value: "all", label: t`全部通道` },
              { value: "gitlab_issues", label: "GitLab Issues" },
              { value: "wecom", label: t`企业微信` },
            ]}
            onValueChange={onChangeProviderFilter}
          />
          <OptionSelect
            aria-label={t`按状态筛选回执`}
            size="sm"
            className="w-32"
            value={statusFilter}
            options={[
              { value: "all", label: t`全部状态` },
              { value: "succeeded", label: t`成功` },
              { value: "deduplicated", label: t`已去重` },
              { value: "conflict", label: t`并发冲突` },
              { value: "failed_retryable", label: t`断连待重试` },
              { value: "failed_permanent", label: t`失败` },
              { value: "channel_disabled", label: t`通道已停用` },
            ]}
            onValueChange={onChangeStatusFilter}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={onRefresh}
          >
            <Trans>刷新回执</Trans>
          </Button>
        </div>
      }
    >
      {receipts.length === 0 ? (
        <SettingsRow label={t`暂无符合条件的同步或通知回执。`} />
      ) : (
        <Table aria-label={t`同步与通知回执列表`} className="text-body-sm">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">
                <Trans>时间</Trans>
              </TableHead>
              <TableHead>
                <Trans>通道 / 方向</Trans>
              </TableHead>
              <TableHead>
                <Trans>状态</Trans>
              </TableHead>
              <TableHead>
                <Trans>冲突 / 错误码</Trans>
              </TableHead>
              <TableHead className="pr-4">
                <Trans>摘要与关联</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {receipts.map((receipt) => {
              const refs = [
                receipt.ticketId ? `ticket:${receipt.ticketId}` : null,
                receipt.externalId ? `ext:${receipt.externalId}` : null,
                receipt.externalMessageId ? `msg:${receipt.externalMessageId}` : null,
              ].filter((ref): ref is string => Boolean(ref));

              return (
                <TableRow key={receipt.receiptId}>
                  <TableCell className="pl-4 whitespace-nowrap tabular-nums text-muted-foreground">
                    {i18n.date(new Date(receipt.createdAt), {
                      dateStyle: "short",
                      timeStyle: "medium",
                    })}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div>
                      {receipt.provider === "gitlab_issues" ? "GitLab Issues" : t`企业微信`}
                    </div>
                    <div className="text-label text-muted-foreground">
                      {receipt.direction === "outbound" ? t`出站` : t`入站`}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={receiptBadgeVariant(receipt.status)}>
                      {statusLabels[receipt.status]}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {receipt.conflict ? (
                      <div className="space-y-0.5">
                        <Badge variant="destructive">
                          <Trans>冲突：{receipt.conflict.reason}</Trans>
                        </Badge>
                        <div className="text-label text-muted-foreground">
                          v{receipt.conflict.localVersion} / v{receipt.conflict.remoteVersion}
                        </div>
                      </div>
                    ) : null}
                    {receipt.errorCode ? (
                      <Badge variant="destructive" className="font-mono">
                        {receipt.errorCode}
                      </Badge>
                    ) : null}
                    {!receipt.conflict && !receipt.errorCode ? (
                      <span className="text-muted-foreground">—</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="pr-4">
                    <div className="text-foreground">{receipt.summary}</div>
                    {receipt.errorMessage ? (
                      <div className="mt-0.5 text-label text-muted-foreground">
                        {receipt.errorMessage}
                      </div>
                    ) : null}
                    {refs.length > 0 ? (
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-label text-muted-foreground">
                        {refs.map((ref) => (
                          <span key={ref}>{ref}</span>
                        ))}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </SettingsGroup>
  );
}
