import { Trans, useLingui } from "@lingui/react/macro";
import type {
  NotificationChannel,
  NotificationEventKey,
  UserWorkspaceSettings,
} from "@rakazo/contracts";
import { NOTIFICATION_CHANNELS, NOTIFICATION_EVENTS } from "@rakazo/contracts";
import {
  Button,
  Checkbox,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

const CHANNEL_META: Record<NotificationChannel, { label: string; description: string }> = {
  desktop: { label: "桌面端", description: "Rakazo 桌面应用内的系统通知。" },
  mobile: { label: "移动端", description: "配对的手机与平板推送。" },
  browser: { label: "浏览器", description: "当前浏览器的网页通知。" },
  feishu: { label: "飞书", description: "通过飞书机器人发送消息。" },
  dingtalk: { label: "钉钉", description: "通过钉钉机器人发送消息。" },
  slack: { label: "Slack", description: "通过 Slack 应用发送消息。" },
  inbox: { label: "Rakazo 收件箱", description: "始终在收件箱内保留一条记录。" },
  email: { label: "邮件", description: "发送到账号绑定的邮箱。" },
};

const EVENT_META: Record<NotificationEventKey, { label: string; description: string }> = {
  assigned: { label: "任务分配", description: "有任务指派给我。" },
  mentioned: { label: "被提及", description: "在任务、评论或对话中被 @。" },
  commented: { label: "新评论", description: "我关注的任务有新评论。" },
  status_changed: { label: "状态变化", description: "任务状态发生变更。" },
  agent_blocked: { label: "Agent 受阻", description: "Agent 需要授权、补充信息或人工接管。" },
  automation_failed: { label: "自动化失败", description: "定时或事件自动化运行失败。" },
};

/** Which events reach this account on each of the eight channels. */
export function NotificationsSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.workspaceSettings.user.get.queryOptions());
  const [channels, setChannels] = useState<UserWorkspaceSettings["notificationChannels"] | null>(
    null,
  );
  useEffect(() => {
    if (query.data) setChannels(query.data.notificationChannels);
  }, [query.data]);
  const key = queries.workspaceSettings.user.get.queryKey();
  const save = useSave({
    save: (matrix: UserWorkspaceSettings["notificationChannels"], rpc) =>
      rpc.workspaceSettings.user.save({
        theme: query.data?.theme ?? "system",
        language: query.data?.language ?? "zh-CN",
        density: query.data?.density ?? "default",
        autoOpenSessionOnAssign: query.data?.autoOpenSessionOnAssign ?? true,
        autoOpenSessionOnCommand: query.data?.autoOpenSessionOnCommand ?? true,
        notificationChannels: matrix,
      }),
    stale: [key],
    failed: t`Could not save notification settings.`,
  });
  if (query.isPending || !channels) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  const dirty = JSON.stringify(channels) !== JSON.stringify(query.data.notificationChannels);
  const allEnabled = (channel: NotificationChannel) =>
    NOTIFICATION_EVENTS.every((eventKey) => channels[channel]?.[eventKey] ?? false);
  const setChannel = (channel: NotificationChannel, checked: boolean) =>
    setChannels({
      ...channels,
      [channel]: Object.fromEntries(NOTIFICATION_EVENTS.map((eventKey) => [eventKey, checked])),
    });
  const setCell = (
    channel: NotificationChannel,
    eventKey: NotificationEventKey,
    checked: boolean,
  ) =>
    setChannels({
      ...channels,
      [channel]: { ...channels[channel], [eventKey]: checked },
    });
  const columnEnabled = (eventKey: NotificationEventKey) =>
    NOTIFICATION_CHANNELS.every((channel) => channels[channel]?.[eventKey] ?? false);
  return (
    <SettingsSection
      title={<Trans>通知</Trans>}
      description={<Trans>选择每类事件通过哪些渠道通知你。</Trans>}
      actions={
        <>
          <Button
            variant="ghost"
            disabled={!dirty || save.pending}
            onClick={() => setChannels(query.data.notificationChannels)}
          >
            <Trans>还原</Trans>
          </Button>
          <Button disabled={!dirty || save.pending} onClick={() => save.run(channels)}>
            {save.pending ? <Trans>保存中…</Trans> : <Trans>保存更改</Trans>}
          </Button>
        </>
      }
    >
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      <SettingsCardBlock title={<Trans>通知矩阵</Trans>}>
        <Table className="min-w-[720px] border-separate border-spacing-0 text-left">
          <TableHeader>
            <TableRow className="border-b-0 hover:bg-transparent">
              <TableHead className="sticky left-0 z-10 h-auto bg-card px-3 py-2 text-caption font-medium text-muted-foreground">
                <Trans>渠道</Trans>
              </TableHead>
              {NOTIFICATION_EVENTS.map((eventKey) => (
                <TableHead
                  key={eventKey}
                  className="h-auto px-2 py-2 text-center text-caption font-medium text-muted-foreground"
                >
                  <span className="block">{EVENT_META[eventKey].label}</span>
                  <div className="mt-1 flex items-center justify-center gap-1 text-caption font-normal">
                    <Checkbox
                      aria-label={t`${EVENT_META[eventKey].label}全部渠道`}
                      checked={columnEnabled(eventKey)}
                      onCheckedChange={(checked) => {
                        const next = { ...channels };
                        for (const channel of NOTIFICATION_CHANNELS) {
                          next[channel] = { ...next[channel], [eventKey]: checked };
                        }
                        setChannels(next);
                      }}
                    />
                    <span aria-hidden="true">
                      <Trans>全选</Trans>
                    </span>
                  </div>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {NOTIFICATION_CHANNELS.map((channel) => (
              <TableRow key={channel} className="group border-b-0 hover:bg-transparent">
                <TableHead
                  scope="row"
                  className="sticky left-0 z-10 h-auto border-t border-border bg-card px-3 py-2.5 text-left align-top whitespace-normal"
                >
                  <p className="text-body font-medium">{CHANNEL_META[channel].label}</p>
                  <p className="mt-0.5 max-w-[180px] text-caption font-normal text-muted-foreground">
                    {CHANNEL_META[channel].description}
                  </p>
                  <div className="mt-1.5 flex items-center gap-1 text-caption font-normal">
                    <Checkbox
                      aria-label={t`启用 ${CHANNEL_META[channel].label}全部事件`}
                      checked={allEnabled(channel)}
                      onCheckedChange={(checked) => setChannel(channel, checked)}
                    />
                    <span aria-hidden="true">
                      <Trans>全部</Trans>
                    </span>
                  </div>
                </TableHead>
                {NOTIFICATION_EVENTS.map((eventKey) => (
                  <TableCell
                    key={eventKey}
                    className="border-t border-border px-2 py-2.5 text-center align-middle"
                  >
                    <Checkbox
                      aria-label={`${CHANNEL_META[channel].label} ${EVENT_META[eventKey].label}`}
                      checked={channels[channel]?.[eventKey] ?? false}
                      onCheckedChange={(checked) => setCell(channel, eventKey, checked)}
                    />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SettingsCardBlock>
      <SettingsCardBlock title={<Trans>事件说明</Trans>}>
        <dl className="grid gap-3 sm:grid-cols-2">
          {NOTIFICATION_EVENTS.map((eventKey) => (
            <div key={eventKey}>
              <dt className="text-body font-medium">{EVENT_META[eventKey].label}</dt>
              <dd className="mt-0.5 text-caption text-muted-foreground">
                {EVENT_META[eventKey].description}
              </dd>
            </div>
          ))}
        </dl>
      </SettingsCardBlock>
    </SettingsSection>
  );
}
