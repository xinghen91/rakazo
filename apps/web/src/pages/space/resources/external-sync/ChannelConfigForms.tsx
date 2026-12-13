import { Trans, useLingui } from "@lingui/react/macro";
import { Badge, Button, Input, OptionSelect } from "@rakazo/ui-web";
import { Notice } from "../../../../components/Notice";
import {
  SettingsCard,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../../components/settings/SettingsRows";
import type {
  GitLabChannel,
  GitLabFormState,
  PublicChannel,
  WeComChannel,
  WeComFormState,
} from "./types";

function ChannelStateBadge({ channel }: { channel?: PublicChannel }) {
  if (!channel) {
    return (
      <Badge variant="secondary">
        <Trans>未配置</Trans>
      </Badge>
    );
  }
  if (!channel.enabled) {
    return (
      <Badge variant="destructive">
        <Trans>已停用</Trans>
      </Badge>
    );
  }
  return (
    <Badge variant="default">
      <Trans>已启用</Trans>
    </Badge>
  );
}

export function ChannelOverviewCards({
  gitlabChannel,
  wecomChannel,
  isReadOnly,
  isWorking,
  refreshing,
  onRefresh,
  onDisable,
}: {
  gitlabChannel?: GitLabChannel;
  wecomChannel?: WeComChannel;
  isReadOnly: boolean;
  isWorking: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onDisable: (channel: PublicChannel) => void;
}) {
  const { t } = useLingui();

  return (
    <SettingsGroup
      title={t`外部应用集成通道`}
      action={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={refreshing || isWorking}
          onClick={onRefresh}
        >
          {refreshing ? t`正在刷新…` : t`刷新状态`}
        </Button>
      }
    >
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <SettingsCard data-testid="gitlab-channel-card" className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-foreground">
                {gitlabChannel?.name ?? t`GitLab Issues`}
              </div>
              {gitlabChannel ? (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted-foreground">
                  <span className="truncate">{gitlabChannel.config.baseUrl}</span>
                  <span className="font-mono text-caption">{gitlabChannel.config.projectId}</span>
                </div>
              ) : (
                <div className="mt-0.5 truncate text-body-sm text-muted-foreground">
                  <Trans>尚未配置 GitLab Issues 双向同步</Trans>
                </div>
              )}
            </div>
            <ChannelStateBadge channel={gitlabChannel} />
          </div>

          <div className="flex flex-wrap gap-1.5 text-label text-muted-foreground">
            <Badge variant="outline">
              {gitlabChannel?.hasAccessToken ? t`Access Token 已配置` : t`Access Token 未配置`}
            </Badge>
            <Badge variant="outline">
              {gitlabChannel?.hasWebhookSecret
                ? t`Webhook Secret 已配置`
                : t`Webhook Secret 未配置`}
            </Badge>
          </div>

          {gitlabChannel && !gitlabChannel.enabled ? (
            <Notice tone="warning">
              <Trans>通道已停用，出站与入站工单同步已阻断。</Trans>
            </Notice>
          ) : null}

          {gitlabChannel?.enabled && !isReadOnly ? (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isWorking}
                onClick={() => onDisable(gitlabChannel)}
              >
                <Trans>停用 GitLab 通道</Trans>
              </Button>
            </div>
          ) : null}
        </SettingsCard>

        <SettingsCard data-testid="wecom-channel-card" className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-foreground">{wecomChannel?.name ?? t`企业微信`}</div>
              {wecomChannel ? (
                wecomChannel.config.mode === "webhook" ? (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted-foreground">
                    <span>
                      <Trans>Webhook 机器人</Trans>
                    </span>
                    <span className="truncate font-mono text-caption">
                      {wecomChannel.config.webhookUrl ?? t`未配置`}
                    </span>
                  </div>
                ) : (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted-foreground">
                    <span>
                      <Trans>企业应用</Trans>
                    </span>
                    <span className="font-mono text-caption">
                      CorpId {wecomChannel.config.corpId ?? t`未配置`} / AgentId{" "}
                      {wecomChannel.config.agentId ?? t`未配置`}
                    </span>
                  </div>
                )
              ) : (
                <div className="mt-0.5 truncate text-body-sm text-muted-foreground">
                  <Trans>尚未配置企业微信通知与入站通道</Trans>
                </div>
              )}
            </div>
            <ChannelStateBadge channel={wecomChannel} />
          </div>

          <div className="flex flex-wrap gap-1.5 text-label text-muted-foreground">
            <Badge variant="outline">
              {wecomChannel?.config.mode === "app"
                ? wecomChannel.hasCorpSecret
                  ? t`Corp Secret 已配置`
                  : t`Corp Secret 未配置`
                : wecomChannel?.hasWebhookKey
                  ? t`Webhook Key 已配置`
                  : t`Webhook Key 未配置`}
            </Badge>
            <Badge variant="outline">
              {wecomChannel?.hasCallbackToken ? t`回调 Token 已配置` : t`回调 Token 未配置`}
            </Badge>
            {wecomChannel ? (
              <Badge variant="outline">
                {wecomChannel.config.authorizedNoticesEnabled
                  ? t`授权通知已开启`
                  : t`授权通知已关闭`}
              </Badge>
            ) : null}
          </div>

          {wecomChannel && !wecomChannel.enabled ? (
            <Notice tone="warning">
              <Trans>通道已停用，授权通知发送与入站回调已阻断。</Trans>
            </Notice>
          ) : null}

          {wecomChannel?.enabled && !isReadOnly ? (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isWorking}
                onClick={() => onDisable(wecomChannel)}
              >
                <Trans>停用企业微信通道</Trans>
              </Button>
            </div>
          ) : null}
        </SettingsCard>
      </div>
    </SettingsGroup>
  );
}

export function GitLabConfigForm({
  id,
  form,
  channel,
  isReadOnly,
  isWorking,
  saving,
  onChange,
  onSave,
}: {
  id: string;
  form: GitLabFormState;
  channel?: GitLabChannel;
  isReadOnly: boolean;
  isWorking: boolean;
  saving: boolean;
  onChange: (next: GitLabFormState) => void;
  onSave: () => void;
}) {
  const { t } = useLingui();

  return (
    <SettingsGroup
      title={t`GitLab Issues 通道配置`}
      action={
        <Button type="button" size="sm" disabled={isReadOnly || isWorking} onClick={onSave}>
          {saving ? t`正在保存…` : t`保存 GitLab 配置`}
        </Button>
      }
    >
      <SettingsRow
        label={t`通道名称`}
        labelFor={`${id}-gl-name`}
        control={
          <Input
            id={`${id}-gl-name`}
            className="w-64"
            value={form.name}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, name: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`GitLab 实例地址`}
        labelFor={`${id}-gl-base-url`}
        description={t`仅支持 http(s) 地址，禁止在 URL 中内嵌账号密码。`}
        control={
          <Input
            id={`${id}-gl-base-url`}
            className="w-64"
            placeholder="https://gitlab.example.com"
            value={form.baseUrl}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, baseUrl: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`GitLab 项目标识`}
        labelFor={`${id}-gl-project-id`}
        description={t`支持命名空间路径（如 ops/platform）或数字项目 ID。`}
        control={
          <Input
            id={`${id}-gl-project-id`}
            className="w-64"
            placeholder="ops/platform"
            value={form.projectId}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, projectId: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`出站状态映射（进行中 / 已完成）`}
        description={t`定义内部工单状态推送至 GitLab Issue 时的目标状态。`}
        control={
          <div className="flex flex-wrap gap-2">
            <OptionSelect
              aria-label={t`进行中映射状态`}
              className="w-28"
              value={form.inProgressExternalState}
              disabled={isReadOnly || isWorking}
              options={[
                { value: "opened", label: "opened" },
                { value: "closed", label: "closed" },
              ]}
              onValueChange={(value) => onChange({ ...form, inProgressExternalState: value })}
            />
            <OptionSelect
              aria-label={t`已完成映射状态`}
              className="w-28"
              value={form.doneExternalState}
              disabled={isReadOnly || isWorking}
              options={[
                { value: "opened", label: "opened" },
                { value: "closed", label: "closed" },
              ]}
              onValueChange={(value) => onChange({ ...form, doneExternalState: value })}
            />
          </div>
        }
      />
      <SettingsRow
        label={t`入站状态映射（opened / closed）`}
        description={t`GitLab 回调更新回写到内部工单时映射的目标状态名。`}
        control={
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label={t`opened 映射内部状态`}
              className="w-28"
              value={form.openedInternalStatus}
              disabled={isReadOnly || isWorking}
              onChange={(event) => onChange({ ...form, openedInternalStatus: event.target.value })}
            />
            <Input
              aria-label={t`closed 映射内部状态`}
              className="w-28"
              value={form.closedInternalStatus}
              disabled={isReadOnly || isWorking}
              onChange={(event) => onChange({ ...form, closedInternalStatus: event.target.value })}
            />
          </div>
        }
      />
      <SettingsRow
        label={t`标签映射`}
        labelFor={`${id}-gl-labels`}
        description={t`格式为 内部标签=外部标签，多个映射用逗号分隔。`}
        control={
          <Input
            id={`${id}-gl-labels`}
            className="w-64"
            placeholder="sev1=priority::high"
            value={form.labelMappingText}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, labelMappingText: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`GitLab Access Token`}
        labelFor={`${id}-gl-token`}
        description={
          channel?.hasAccessToken
            ? t`已保存密钥；仅在需要轮换时输入新 Token，界面永不回显明文。`
            : t`仅用于提交保存，界面永不回显明文。`
        }
        control={
          <Input
            id={`${id}-gl-token`}
            type="password"
            autoComplete="new-password"
            className="w-64"
            placeholder={channel?.hasAccessToken ? t`留空保持已保存 Token` : t`输入 Access Token`}
            value={form.accessToken}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, accessToken: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`GitLab Webhook Secret`}
        labelFor={`${id}-gl-webhook-secret`}
        description={
          channel?.hasWebhookSecret
            ? t`已保存 Webhook 校验密钥；留空则沿用当前密钥。`
            : t`用于校验入站 Webhook 来源，仅提交时不回显。`
        }
        control={
          <Input
            id={`${id}-gl-webhook-secret`}
            type="password"
            autoComplete="new-password"
            className="w-64"
            placeholder={channel?.hasWebhookSecret ? t`留空保持已保存密钥` : t`输入 Webhook Secret`}
            value={form.webhookSecret}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, webhookSecret: event.target.value })}
          />
        }
      />
      <SettingsSwitchRow
        label={t`启用 GitLab 通道`}
        description={t`关闭后将拒绝双向同步并写入 channel_disabled 回执。`}
        checked={form.enabled}
        disabled={isReadOnly || isWorking}
        onCheckedChange={(checked) => onChange({ ...form, enabled: checked })}
      />
    </SettingsGroup>
  );
}

export function WeComConfigForm({
  id,
  form,
  channel,
  isReadOnly,
  isWorking,
  saving,
  onChange,
  onSave,
}: {
  id: string;
  form: WeComFormState;
  channel?: WeComChannel;
  isReadOnly: boolean;
  isWorking: boolean;
  saving: boolean;
  onChange: (next: WeComFormState) => void;
  onSave: () => void;
}) {
  const { t } = useLingui();

  return (
    <SettingsGroup
      title={t`企业微信通道配置`}
      action={
        <Button type="button" size="sm" disabled={isReadOnly || isWorking} onClick={onSave}>
          {saving ? t`正在保存…` : t`保存企业微信配置`}
        </Button>
      }
    >
      <SettingsRow
        label={t`通道名称`}
        labelFor={`${id}-wc-name`}
        control={
          <Input
            id={`${id}-wc-name`}
            className="w-64"
            value={form.name}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, name: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`接入模式`}
        labelFor={`${id}-wc-mode`}
        control={
          <OptionSelect
            id={`${id}-wc-mode`}
            aria-label={t`企业微信接入模式`}
            className="w-48"
            value={form.mode}
            disabled={isReadOnly || isWorking}
            options={[
              { value: "webhook", label: t`群机器人 Webhook` },
              { value: "app", label: t`企业自建应用` },
            ]}
            onValueChange={(mode) => onChange({ ...form, mode })}
          />
        }
      />
      {form.mode === "webhook" ? (
        <>
          <SettingsRow
            label={t`Webhook 地址`}
            labelFor={`${id}-wc-webhook-url`}
            description={t`服务端会自动脱敏保存后的 key 参数，不回显明文凭据。`}
            control={
              <Input
                id={`${id}-wc-webhook-url`}
                className="w-64"
                placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                value={form.webhookUrl}
                disabled={isReadOnly || isWorking}
                onChange={(event) => onChange({ ...form, webhookUrl: event.target.value })}
              />
            }
          />
          <SettingsRow
            label={t`Webhook Key（可选轮换）`}
            labelFor={`${id}-wc-webhook-key`}
            control={
              <Input
                id={`${id}-wc-webhook-key`}
                type="password"
                autoComplete="new-password"
                className="w-64"
                placeholder={channel?.hasWebhookKey ? t`留空保持已保存 Key` : t`输入 Webhook Key`}
                value={form.webhookKey}
                disabled={isReadOnly || isWorking}
                onChange={(event) => onChange({ ...form, webhookKey: event.target.value })}
              />
            }
          />
        </>
      ) : (
        <>
          <SettingsRow
            label={t`企业 ID（Corp ID）`}
            labelFor={`${id}-wc-corp-id`}
            control={
              <Input
                id={`${id}-wc-corp-id`}
                className="w-64"
                placeholder="ww1234567890"
                value={form.corpId}
                disabled={isReadOnly || isWorking}
                onChange={(event) => onChange({ ...form, corpId: event.target.value })}
              />
            }
          />
          <SettingsRow
            label={t`应用 AgentId`}
            labelFor={`${id}-wc-agent-id`}
            control={
              <Input
                id={`${id}-wc-agent-id`}
                className="w-64"
                placeholder="1000002"
                value={form.agentId}
                disabled={isReadOnly || isWorking}
                onChange={(event) => onChange({ ...form, agentId: event.target.value })}
              />
            }
          />
          <SettingsRow
            label={t`应用 Secret`}
            labelFor={`${id}-wc-corp-secret`}
            control={
              <Input
                id={`${id}-wc-corp-secret`}
                type="password"
                autoComplete="new-password"
                className="w-64"
                placeholder={
                  channel?.hasCorpSecret ? t`留空保持已保存 Secret` : t`输入 Corp Secret`
                }
                value={form.corpSecret}
                disabled={isReadOnly || isWorking}
                onChange={(event) => onChange({ ...form, corpSecret: event.target.value })}
              />
            }
          />
        </>
      )}
      <SettingsRow
        label={t`入站回调 Token`}
        labelFor={`${id}-wc-cb-token`}
        description={t`用于校验企业微信入站回调，不回显明文。`}
        control={
          <Input
            id={`${id}-wc-cb-token`}
            type="password"
            autoComplete="new-password"
            className="w-64"
            placeholder={channel?.hasCallbackToken ? t`留空保持已保存 Token` : t`输入回调 Token`}
            value={form.callbackToken}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, callbackToken: event.target.value })}
          />
        }
      />
      <SettingsSwitchRow
        label={t`开启授权通知`}
        description={t`允许向企业微信发送附带工单或巡检链接的授权通知。`}
        checked={form.authorizedNoticesEnabled}
        disabled={isReadOnly || isWorking}
        onCheckedChange={(checked) => onChange({ ...form, authorizedNoticesEnabled: checked })}
      />
      <SettingsSwitchRow
        label={t`未匹配入站消息自动建分拣项`}
        description={t`入站消息无法匹配已有工单号时自动进入指定分拣队列。`}
        checked={form.autoCreateTriageOnUnmatched}
        disabled={isReadOnly || isWorking}
        onCheckedChange={(checked) => onChange({ ...form, autoCreateTriageOnUnmatched: checked })}
      />
      <SettingsRow
        label={t`默认分拣队列`}
        labelFor={`${id}-wc-queue`}
        control={
          <Input
            id={`${id}-wc-queue`}
            className="w-48"
            value={form.defaultTriageQueue}
            disabled={isReadOnly || isWorking}
            onChange={(event) => onChange({ ...form, defaultTriageQueue: event.target.value })}
          />
        }
      />
      <SettingsSwitchRow
        label={t`启用企业微信通道`}
        description={t`关闭后将阻断通知发送与入站回调并记录回执。`}
        checked={form.enabled}
        disabled={isReadOnly || isWorking}
        onCheckedChange={(checked) => onChange({ ...form, enabled: checked })}
      />
    </SettingsGroup>
  );
}
