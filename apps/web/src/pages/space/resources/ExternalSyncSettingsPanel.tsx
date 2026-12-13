import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  Input,
  OptionSelect,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@rakazo/ui-web";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsCard,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";

type ExternalSyncRpc = RpcClient["externalSync"];
type PublicChannel = Awaited<ReturnType<ExternalSyncRpc["listChannels"]>>[number];
type GitLabChannel = Extract<PublicChannel, { provider: "gitlab_issues" }>;
type WeComChannel = Extract<PublicChannel, { provider: "wecom" }>;
type SyncReceipt = Awaited<ReturnType<ExternalSyncRpc["listReceipts"]>>[number];
type ReceiptStatus = SyncReceipt["status"];
type GitLabIssueState = "opened" | "closed";
type WeComMode = "webhook" | "app";
type ProviderFilter = "all" | "gitlab_issues" | "wecom";
type StatusFilter = "all" | ReceiptStatus;

const DEFAULT_GITLAB_CHANNEL_ID = "gitlab-issues-primary";
const DEFAULT_WECOM_CHANNEL_ID = "wecom-primary";

type GitLabFormState = {
  channelId: string;
  name: string;
  enabled: boolean;
  baseUrl: string;
  projectId: string;
  inProgressExternalState: GitLabIssueState;
  doneExternalState: GitLabIssueState;
  openedInternalStatus: string;
  closedInternalStatus: string;
  labelMappingText: string;
  accessToken: string;
  webhookSecret: string;
};

type WeComFormState = {
  channelId: string;
  name: string;
  enabled: boolean;
  mode: WeComMode;
  webhookUrl: string;
  corpId: string;
  agentId: string;
  authorizedNoticesEnabled: boolean;
  autoCreateTriageOnUnmatched: boolean;
  defaultTriageQueue: string;
  ticketRefPattern: string;
  corpSecret: string;
  webhookKey: string;
  callbackToken: string;
};

type FeedbackBanner = {
  tone: "success" | "warning" | "error";
  message: string;
};

function isAccessDeniedError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return [
    "UNAUTHORIZED",
    "FORBIDDEN",
    "SPACE_MEMBERSHIP_REQUIRED",
    "EXTERNAL_SYNC_FORBIDDEN",
  ].includes(code);
}

function isManagerRequiredError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return ["EXTERNAL_SYNC_MANAGER_REQUIRED", "FORBIDDEN", "UNAUTHORIZED"].includes(code);
}

function formatLabelMapping(mapping: Record<string, string>): string {
  return Object.entries(mapping)
    .map(([internal, external]) => `${internal}=${external}`)
    .join(", ");
}

function parseLabelMapping(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key && value) result[key] = value;
  }
  return result;
}

function gitlabFormFromChannel(channel?: GitLabChannel): GitLabFormState {
  if (!channel) {
    return {
      channelId: DEFAULT_GITLAB_CHANNEL_ID,
      name: "GitLab Issues",
      enabled: true,
      baseUrl: "https://gitlab.example.com",
      projectId: "",
      inProgressExternalState: "opened",
      doneExternalState: "closed",
      openedInternalStatus: "todo",
      closedInternalStatus: "done",
      labelMappingText: "sev1=priority::high",
      accessToken: "",
      webhookSecret: "",
    };
  }
  return {
    channelId: channel.channelId,
    name: channel.name,
    enabled: channel.enabled,
    baseUrl: channel.config.baseUrl,
    projectId: channel.config.projectId,
    inProgressExternalState: channel.config.statusMapping.toExternal.in_progress ?? "opened",
    doneExternalState: channel.config.statusMapping.toExternal.done ?? "closed",
    openedInternalStatus: channel.config.statusMapping.toInternal.opened,
    closedInternalStatus: channel.config.statusMapping.toInternal.closed,
    labelMappingText: formatLabelMapping(channel.config.labelMapping),
    accessToken: "",
    webhookSecret: "",
  };
}

function wecomFormFromChannel(channel?: WeComChannel): WeComFormState {
  if (!channel) {
    return {
      channelId: DEFAULT_WECOM_CHANNEL_ID,
      name: "企业微信通知通道",
      enabled: true,
      mode: "webhook",
      webhookUrl: "",
      corpId: "",
      agentId: "",
      authorizedNoticesEnabled: true,
      autoCreateTriageOnUnmatched: true,
      defaultTriageQueue: "triage",
      ticketRefPattern: "",
      corpSecret: "",
      webhookKey: "",
      callbackToken: "",
    };
  }
  return {
    channelId: channel.channelId,
    name: channel.name,
    enabled: channel.enabled,
    mode: channel.config.mode,
    webhookUrl: channel.config.webhookUrl ?? "",
    corpId: channel.config.corpId ?? "",
    agentId: channel.config.agentId ?? "",
    authorizedNoticesEnabled: channel.config.authorizedNoticesEnabled,
    autoCreateTriageOnUnmatched: channel.config.inboundRouting.autoCreateTriageOnUnmatched,
    defaultTriageQueue: channel.config.inboundRouting.defaultTriageQueue ?? "triage",
    ticketRefPattern: channel.config.inboundRouting.ticketRefPattern ?? "",
    corpSecret: "",
    webhookKey: "",
    callbackToken: "",
  };
}

function receiptBadgeVariant(
  status: ReceiptStatus,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "succeeded":
      return "default";
    case "deduplicated":
      return "secondary";
    case "conflict":
    case "failed_retryable":
    case "failed_permanent":
    case "channel_disabled":
      return "destructive";
  }
}

export function ExternalSyncSettingsPanel({
  spaceId,
  canManage,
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
      <ExternalSyncWorkbench canManage={canManage} />
    </SpaceRpcProvider>
  );
}

function ExternalSyncWorkbench({ canManage }: { canManage?: boolean }) {
  const { t, i18n } = useLingui();
  const rpc = useSpaceRpc();
  const id = useId();
  const deliveryCounter = useRef(0);

  const [channels, setChannels] = useState<PublicChannel[]>([]);
  const [receipts, setReceipts] = useState<SyncReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [managerDenied, setManagerDenied] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [gitlabForm, setGitlabForm] = useState<GitLabFormState>(() => gitlabFormFromChannel());
  const [wecomForm, setWecomForm] = useState<WeComFormState>(() => wecomFormFromChannel());

  const [drillTicketTitle, setDrillTicketTitle] = useState("联调演练：排查队列消费延迟");
  const [drillNoticeTitle, setDrillNoticeTitle] = useState("夜间巡检授权通知");
  const [drillNoticeBody, setDrillNoticeBody] = useState("巡检发现 1 项待复核工单，请前往处理。");
  const [drillNoticeLink, setDrillNoticeLink] = useState(
    "https://app.rakazo.local/inspections/insp-demo-1",
  );
  const [drillInboundText, setDrillInboundText] = useState("已核实 OPS-100 现场状态，申请关闭。");

  const [providerFilter, setProviderFilter] = useState<ProviderFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const isReadOnly = canManage === false || managerDenied;
  const gitlabChannel = channels.find(
    (channel): channel is GitLabChannel => channel.provider === "gitlab_issues",
  );
  const wecomChannel = channels.find(
    (channel): channel is WeComChannel => channel.provider === "wecom",
  );

  const nextDeliveryId = (prefix: string) => {
    deliveryCounter.current += 1;
    return `${prefix}-${Date.now()}-${deliveryCounter.current}`;
  };

  const loadAll = useCallback(
    async (options?: { syncForms?: boolean; silent?: boolean }) => {
      if (!options?.silent) setRefreshing(true);
      setLoadError(null);
      try {
        const [loadedChannels, loadedReceipts] = await Promise.all([
          rpc.externalSync.listChannels(),
          rpc.externalSync.listReceipts({ limit: 50 }),
        ]);
        setAccessDenied(false);
        setChannels(loadedChannels);
        setReceipts(loadedReceipts);
        if (options?.syncForms) {
          const gl = loadedChannels.find(
            (channel): channel is GitLabChannel => channel.provider === "gitlab_issues",
          );
          const wc = loadedChannels.find(
            (channel): channel is WeComChannel => channel.provider === "wecom",
          );
          setGitlabForm(gitlabFormFromChannel(gl));
          setWecomForm(wecomFormFromChannel(wc));
        }
      } catch (error) {
        if (isAccessDeniedError(error)) {
          setAccessDenied(true);
        } else {
          setLoadError(errorText(error, t`读取外部应用集成配置失败，请重试。`));
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [rpc, t],
  );

  useEffect(() => {
    void loadAll({ syncForms: true, silent: true });
  }, [loadAll]);

  const handleMutationError = (error: unknown, fallback: string) => {
    if (isManagerRequiredError(error)) {
      setManagerDenied(true);
      setBanner({
        tone: "warning",
        message: t`当前角色权限不足，仅空间所有者或组织管理员可修改配置、停用通道或执行联调。`,
      });
      return;
    }
    setBanner({
      tone: "error",
      message: errorText(error, fallback),
    });
  };

  const statusLabels: Record<ReceiptStatus, string> = {
    succeeded: t`成功`,
    deduplicated: t`已去重`,
    conflict: t`并发冲突`,
    failed_retryable: t`断连待重试`,
    failed_permanent: t`失败`,
    channel_disabled: t`通道已停用`,
  };

  const channelStateBadge = (channel?: PublicChannel) => {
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
  };

  async function handleSaveGitLab() {
    if (isReadOnly || busyAction) return;
    if (!gitlabForm.baseUrl.trim() || !gitlabForm.projectId.trim()) {
      setBanner({
        tone: "warning",
        message: t`请填写 GitLab 实例地址和项目标识。`,
      });
      return;
    }
    setBusyAction("save-gitlab");
    setBanner(null);
    try {
      const credentials: { accessToken?: string; webhookSecret?: string } = {};
      if (gitlabForm.accessToken.trim()) credentials.accessToken = gitlabForm.accessToken.trim();
      if (gitlabForm.webhookSecret.trim())
        credentials.webhookSecret = gitlabForm.webhookSecret.trim();

      const saved = await rpc.externalSync.upsertChannel({
        channelId: gitlabForm.channelId,
        provider: "gitlab_issues",
        name: gitlabForm.name.trim() || "GitLab Issues",
        enabled: gitlabForm.enabled,
        config: {
          baseUrl: gitlabForm.baseUrl.trim(),
          projectId: gitlabForm.projectId.trim(),
          statusMapping: {
            toExternal: {
              todo: "opened",
              in_progress: gitlabForm.inProgressExternalState,
              done: gitlabForm.doneExternalState,
            },
            toInternal: {
              opened: gitlabForm.openedInternalStatus.trim() || "todo",
              closed: gitlabForm.closedInternalStatus.trim() || "done",
            },
          },
          labelMapping: parseLabelMapping(gitlabForm.labelMappingText),
        },
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
      });
      if (saved.provider === "gitlab_issues") {
        setGitlabForm(gitlabFormFromChannel(saved));
      }
      await loadAll({ silent: true });
      setBanner({
        tone: "success",
        message: t`已保存 GitLab Issues 通道配置，凭据已安全托管且不会回显明文。`,
      });
    } catch (error) {
      handleMutationError(error, t`保存 GitLab Issues 配置失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveWeCom() {
    if (isReadOnly || busyAction) return;
    if (wecomForm.mode === "webhook" && !wecomForm.webhookUrl.trim()) {
      setBanner({
        tone: "warning",
        message: t`Webhook 模式需要填写企业微信机器人 Webhook 地址。`,
      });
      return;
    }
    if (wecomForm.mode === "app" && (!wecomForm.corpId.trim() || !wecomForm.agentId.trim())) {
      setBanner({
        tone: "warning",
        message: t`企业应用模式需要填写企业 ID（Corp ID）和应用 AgentId。`,
      });
      return;
    }
    setBusyAction("save-wecom");
    setBanner(null);
    try {
      const credentials: { corpSecret?: string; webhookKey?: string; callbackToken?: string } = {};
      if (wecomForm.corpSecret.trim()) credentials.corpSecret = wecomForm.corpSecret.trim();
      if (wecomForm.webhookKey.trim()) credentials.webhookKey = wecomForm.webhookKey.trim();
      if (wecomForm.callbackToken.trim())
        credentials.callbackToken = wecomForm.callbackToken.trim();

      const saved = await rpc.externalSync.upsertChannel({
        channelId: wecomForm.channelId,
        provider: "wecom",
        name: wecomForm.name.trim() || "企业微信通知通道",
        enabled: wecomForm.enabled,
        config: {
          mode: wecomForm.mode,
          ...(wecomForm.mode === "webhook"
            ? { webhookUrl: wecomForm.webhookUrl.trim() }
            : { corpId: wecomForm.corpId.trim(), agentId: wecomForm.agentId.trim() }),
          authorizedNoticesEnabled: wecomForm.authorizedNoticesEnabled,
          inboundRouting: {
            ...(wecomForm.ticketRefPattern.trim()
              ? { ticketRefPattern: wecomForm.ticketRefPattern.trim() }
              : {}),
            defaultTriageQueue: wecomForm.defaultTriageQueue.trim() || "triage",
            autoCreateTriageOnUnmatched: wecomForm.autoCreateTriageOnUnmatched,
          },
        },
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
      });
      if (saved.provider === "wecom") {
        setWecomForm(wecomFormFromChannel(saved));
      }
      await loadAll({ silent: true });
      setBanner({
        tone: "success",
        message: t`已保存企业微信通道配置，密钥仅用于服务端校验且不回显明文。`,
      });
    } catch (error) {
      handleMutationError(error, t`保存企业微信通道配置失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDisableChannel(channel: PublicChannel) {
    if (isReadOnly || busyAction) return;
    setBusyAction(`disable-${channel.channelId}`);
    setBanner(null);
    try {
      const disabled = await rpc.externalSync.disableChannel({ channelId: channel.channelId });
      if (disabled.provider === "gitlab_issues") {
        setGitlabForm(gitlabFormFromChannel(disabled));
      } else {
        setWecomForm(wecomFormFromChannel(disabled));
      }
      await loadAll({ silent: true });
      setBanner({
        tone: "warning",
        message: t`通道“${disabled.name}”已停用，后续出站同步与入站回调将被阻断并记录 channel_disabled 回执。`,
      });
    } catch (error) {
      handleMutationError(error, t`停用通道失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDrillGitLabSync() {
    if (isReadOnly || busyAction || !gitlabChannel) return;
    setBusyAction("drill-gitlab");
    setBanner(null);
    try {
      const nowIso = new Date().toISOString();
      const outbound = await rpc.externalSync.syncGitLabIssue({
        channelId: gitlabChannel.channelId,
        deliveryId: nextDeliveryId("drill-gl-out"),
        ticket: {
          ticketId: "ticket-ops-100",
          title: drillTicketTitle.trim() || "联调演练工单",
          description: "由外部应用集成面板发起的 GitLab 双向同步演练。",
          status: "in_progress",
          labels: ["sev1"],
          version: 1,
          updatedAt: nowIso,
        },
      });

      if (outbound.status === "channel_disabled") {
        await loadAll({ silent: true });
        setBanner({
          tone: "warning",
          message: t`GitLab 通道已停用，同步已被阻断（回执状态：channel_disabled）。`,
        });
        return;
      }

      if (outbound.status === "conflict") {
        await loadAll({ silent: true });
        setBanner({
          tone: "warning",
          message: t`检测到 GitLab 并发修改冲突，已保留远端内容并写入冲突回执。`,
        });
        return;
      }

      if (outbound.status !== "succeeded" && outbound.status !== "deduplicated") {
        await loadAll({ silent: true });
        setBanner({
          tone: "error",
          message: t`GitLab 出站同步未成功（${statusLabels[outbound.status]}）：${outbound.receipt.errorMessage ?? outbound.receipt.summary}`,
        });
        return;
      }

      const externalId = outbound.link?.externalId ?? "gl-drill-100";
      const externalIid = outbound.link?.externalIid ?? 100;
      const externalUrl =
        outbound.link?.externalUrl ??
        `${gitlabChannel.config.baseUrl}/${gitlabChannel.config.projectId}/-/issues/${externalIid}`;

      const inbound = await rpc.externalSync.ingestInboundEvent({
        provider: "gitlab_issues",
        channelId: gitlabChannel.channelId,
        deliveryId: nextDeliveryId("drill-gl-in"),
        issue: {
          externalId,
          iid: externalIid,
          webUrl: externalUrl,
          title: `${drillTicketTitle.trim() || "联调演练工单"}（远端已确认）`,
          description: "来自 GitLab 入站回调的双向状态同步验证。",
          state: "closed",
          labels: ["priority::high"],
          version: (outbound.link?.remoteVersion ?? 1) + 1,
          updatedAt: new Date(Date.now() + 1000).toISOString(),
        },
        localTicket: {
          ticketId: "ticket-ops-100",
          version: 1,
          updatedAt: nowIso,
        },
      });

      await loadAll({ silent: true });
      setBanner({
        tone: inbound.status === "succeeded" ? "success" : "warning",
        message:
          inbound.status === "succeeded"
            ? t`GitLab 双向同步演练完成：出站与入站回执均已记录。`
            : t`GitLab 演练已记录回执（入站状态：${statusLabels[inbound.status]}）。`,
      });
    } catch (error) {
      handleMutationError(error, t`执行 GitLab 双向同步演练失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDrillWeComNotice() {
    if (isReadOnly || busyAction || !wecomChannel) return;
    setBusyAction("drill-wecom-notice");
    setBanner(null);
    try {
      const result = await rpc.externalSync.sendWeComNotice({
        channelId: wecomChannel.channelId,
        deliveryId: nextDeliveryId("drill-wc-notice"),
        title: drillNoticeTitle.trim() || "企业微信授权通知",
        body: drillNoticeBody.trim() || "请查收最新工单与巡检状态。",
        ...(drillNoticeLink.trim() ? { linkUrl: drillNoticeLink.trim() } : {}),
        relatedTicketId: "ticket-ops-100",
        relatedInspectionId: "insp-demo-1",
      });
      await loadAll({ silent: true });
      if (result.status === "channel_disabled") {
        setBanner({
          tone: "warning",
          message: t`企业微信通道已停用，授权通知已被阻断（channel_disabled）。`,
        });
      } else if (result.status === "succeeded" || result.status === "deduplicated") {
        setBanner({
          tone: "success",
          message: t`企业微信授权通知已发送（消息 ID：${result.externalMessageId ?? "—"}），回执已刷新。`,
        });
      } else {
        setBanner({
          tone: "error",
          message: t`企业微信通知发送未成功（${statusLabels[result.status]}）：${result.receipt.errorMessage ?? result.receipt.summary}`,
        });
      }
    } catch (error) {
      handleMutationError(error, t`发送企业微信授权通知失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDrillWeComInbound() {
    if (isReadOnly || busyAction || !wecomChannel) return;
    setBusyAction("drill-wecom-inbound");
    setBanner(null);
    try {
      const messageId = nextDeliveryId("wx-msg");
      const result = await rpc.externalSync.ingestInboundEvent({
        provider: "wecom",
        channelId: wecomChannel.channelId,
        deliveryId: nextDeliveryId("drill-wc-in"),
        externalMessageId: messageId,
        senderExternalId: "wecom-ops-lead",
        text: drillInboundText.trim() || "已核实 OPS-100 现场状态。",
        knownTickets: [{ ticketId: "ticket-ops-100", ticketRef: "OPS-100" }],
      });
      await loadAll({ silent: true });
      if (result.provider === "wecom") {
        if (result.status === "channel_disabled") {
          setBanner({
            tone: "warning",
            message: t`企业微信通道已停用，入站回调已被阻断（channel_disabled）。`,
          });
        } else if (result.resolution?.kind === "linked_ticket") {
          setBanner({
            tone: "success",
            message: t`入站消息已关联至工单 ${result.resolution.ticketRef}（${result.resolution.ticketId}）。`,
          });
        } else if (result.resolution?.kind === "created_triage_item") {
          setBanner({
            tone: "success",
            message: t`未命中已有工单，已创建待分拣条目 ${result.resolution.triageItemId}（队列：${result.resolution.queue}）。`,
          });
        } else {
          setBanner({
            tone: "warning",
            message: t`入站回调已记录，但未匹配到工单。`,
          });
        }
      }
    } catch (error) {
      handleMutationError(error, t`模拟企业微信入站回调失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  const visibleReceipts = receipts.filter((receipt) => {
    if (providerFilter !== "all" && receipt.provider !== providerFilter) return false;
    if (statusFilter !== "all" && receipt.status !== statusFilter) return false;
    return true;
  });

  if (loading) {
    return <Spinner aria-label={t`正在读取外部应用集成配置`} />;
  }

  if (accessDenied) {
    return (
      <div className={`mx-auto ${SETTINGS_CONTENT_WIDTH}`}>
        <Notice tone="warning">
          <Trans>当前账号缺少当前空间的访问权限，无法查看或管理外部应用集成通道。</Trans>
        </Notice>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={`mx-auto ${SETTINGS_CONTENT_WIDTH}`}>
        <Notice tone="error">
          {loadError}{" "}
          <Button type="button" variant="text" onClick={() => void loadAll({ syncForms: true })}>
            <Trans>重新读取</Trans>
          </Button>
        </Notice>
      </div>
    );
  }

  return (
    <div className={`mx-auto space-y-6 ${SETTINGS_CONTENT_WIDTH}`}>
      {isReadOnly ? (
        <Notice tone="warning">
          <Trans>
            当前账号处于只读权限，仅可查看外部应用集成通道状态与同步回执；如需修改配置、停用通道或执行联调，请联系空间所有者或组织管理员。
          </Trans>
        </Notice>
      ) : null}

      {banner ? <Notice tone={banner.tone}>{banner.message}</Notice> : null}

      <SettingsGroup
        title={t`外部应用集成通道`}
        action={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={refreshing || Boolean(busyAction)}
            onClick={() => void loadAll({ syncForms: true })}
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
                <div className="mt-0.5 truncate text-body-sm text-muted-foreground">
                  {gitlabChannel
                    ? `${gitlabChannel.config.baseUrl} · ${gitlabChannel.config.projectId}`
                    : t`尚未配置 GitLab Issues 双向同步`}
                </div>
              </div>
              {channelStateBadge(gitlabChannel)}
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
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleDisableChannel(gitlabChannel)}
                >
                  <Trans>停用 GitLab 通道</Trans>
                </Button>
              </div>
            ) : null}
          </SettingsCard>

          <SettingsCard data-testid="wecom-channel-card" className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-foreground">
                  {wecomChannel?.name ?? t`企业微信`}
                </div>
                <div className="mt-0.5 truncate text-body-sm text-muted-foreground">
                  {wecomChannel
                    ? wecomChannel.config.mode === "webhook"
                      ? t`Webhook 机器人 · ${wecomChannel.config.webhookUrl ?? "—"}`
                      : t`企业应用 · CorpId ${wecomChannel.config.corpId ?? "—"} / AgentId ${wecomChannel.config.agentId ?? "—"}`
                    : t`尚未配置企业微信通知与入站通道`}
                </div>
              </div>
              {channelStateBadge(wecomChannel)}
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
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleDisableChannel(wecomChannel)}
                >
                  <Trans>停用企业微信通道</Trans>
                </Button>
              </div>
            ) : null}
          </SettingsCard>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t`GitLab Issues 通道配置`}
        action={
          <Button
            type="button"
            size="sm"
            disabled={isReadOnly || Boolean(busyAction)}
            onClick={() => void handleSaveGitLab()}
          >
            {busyAction === "save-gitlab" ? t`正在保存…` : t`保存 GitLab 配置`}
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
              value={gitlabForm.name}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setGitlabForm({ ...gitlabForm, name: event.target.value })}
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
              value={gitlabForm.baseUrl}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setGitlabForm({ ...gitlabForm, baseUrl: event.target.value })}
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
              value={gitlabForm.projectId}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setGitlabForm({ ...gitlabForm, projectId: event.target.value })}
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
                value={gitlabForm.inProgressExternalState}
                disabled={isReadOnly || Boolean(busyAction)}
                options={[
                  { value: "opened", label: "opened" },
                  { value: "closed", label: "closed" },
                ]}
                onValueChange={(value) =>
                  setGitlabForm({ ...gitlabForm, inProgressExternalState: value })
                }
              />
              <OptionSelect
                aria-label={t`已完成映射状态`}
                className="w-28"
                value={gitlabForm.doneExternalState}
                disabled={isReadOnly || Boolean(busyAction)}
                options={[
                  { value: "opened", label: "opened" },
                  { value: "closed", label: "closed" },
                ]}
                onValueChange={(value) =>
                  setGitlabForm({ ...gitlabForm, doneExternalState: value })
                }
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
                value={gitlabForm.openedInternalStatus}
                disabled={isReadOnly || Boolean(busyAction)}
                onChange={(event) =>
                  setGitlabForm({ ...gitlabForm, openedInternalStatus: event.target.value })
                }
              />
              <Input
                aria-label={t`closed 映射内部状态`}
                className="w-28"
                value={gitlabForm.closedInternalStatus}
                disabled={isReadOnly || Boolean(busyAction)}
                onChange={(event) =>
                  setGitlabForm({ ...gitlabForm, closedInternalStatus: event.target.value })
                }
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
              value={gitlabForm.labelMappingText}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) =>
                setGitlabForm({ ...gitlabForm, labelMappingText: event.target.value })
              }
            />
          }
        />
        <SettingsRow
          label={t`GitLab Access Token`}
          labelFor={`${id}-gl-token`}
          description={
            gitlabChannel?.hasAccessToken
              ? t`已保存密钥；仅在需要轮换时输入新 Token，界面永不回显明文。`
              : t`仅用于提交保存，界面永不回显明文。`
          }
          control={
            <Input
              id={`${id}-gl-token`}
              type="password"
              autoComplete="new-password"
              className="w-64"
              placeholder={
                gitlabChannel?.hasAccessToken ? t`留空保持已保存 Token` : t`输入 Access Token`
              }
              value={gitlabForm.accessToken}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) =>
                setGitlabForm({ ...gitlabForm, accessToken: event.target.value })
              }
            />
          }
        />
        <SettingsRow
          label={t`GitLab Webhook Secret`}
          labelFor={`${id}-gl-webhook-secret`}
          description={
            gitlabChannel?.hasWebhookSecret
              ? t`已保存 Webhook 校验密钥；留空则沿用当前密钥。`
              : t`用于校验入站 Webhook 来源，仅提交时不回显。`
          }
          control={
            <Input
              id={`${id}-gl-webhook-secret`}
              type="password"
              autoComplete="new-password"
              className="w-64"
              placeholder={
                gitlabChannel?.hasWebhookSecret ? t`留空保持已保存密钥` : t`输入 Webhook Secret`
              }
              value={gitlabForm.webhookSecret}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) =>
                setGitlabForm({ ...gitlabForm, webhookSecret: event.target.value })
              }
            />
          }
        />
        <SettingsSwitchRow
          label={t`启用 GitLab 通道`}
          description={t`关闭后将拒绝双向同步并写入 channel_disabled 回执。`}
          checked={gitlabForm.enabled}
          disabled={isReadOnly || Boolean(busyAction)}
          onCheckedChange={(checked) => setGitlabForm({ ...gitlabForm, enabled: checked })}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t`企业微信通道配置`}
        action={
          <Button
            type="button"
            size="sm"
            disabled={isReadOnly || Boolean(busyAction)}
            onClick={() => void handleSaveWeCom()}
          >
            {busyAction === "save-wecom" ? t`正在保存…` : t`保存企业微信配置`}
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
              value={wecomForm.name}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setWecomForm({ ...wecomForm, name: event.target.value })}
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
              value={wecomForm.mode}
              disabled={isReadOnly || Boolean(busyAction)}
              options={[
                { value: "webhook", label: t`群机器人 Webhook` },
                { value: "app", label: t`企业自建应用` },
              ]}
              onValueChange={(mode) => setWecomForm({ ...wecomForm, mode })}
            />
          }
        />
        {wecomForm.mode === "webhook" ? (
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
                  value={wecomForm.webhookUrl}
                  disabled={isReadOnly || Boolean(busyAction)}
                  onChange={(event) =>
                    setWecomForm({ ...wecomForm, webhookUrl: event.target.value })
                  }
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
                  placeholder={
                    wecomChannel?.hasWebhookKey ? t`留空保持已保存 Key` : t`输入 Webhook Key`
                  }
                  value={wecomForm.webhookKey}
                  disabled={isReadOnly || Boolean(busyAction)}
                  onChange={(event) =>
                    setWecomForm({ ...wecomForm, webhookKey: event.target.value })
                  }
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
                  value={wecomForm.corpId}
                  disabled={isReadOnly || Boolean(busyAction)}
                  onChange={(event) => setWecomForm({ ...wecomForm, corpId: event.target.value })}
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
                  value={wecomForm.agentId}
                  disabled={isReadOnly || Boolean(busyAction)}
                  onChange={(event) => setWecomForm({ ...wecomForm, agentId: event.target.value })}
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
                    wecomChannel?.hasCorpSecret ? t`留空保持已保存 Secret` : t`输入 Corp Secret`
                  }
                  value={wecomForm.corpSecret}
                  disabled={isReadOnly || Boolean(busyAction)}
                  onChange={(event) =>
                    setWecomForm({ ...wecomForm, corpSecret: event.target.value })
                  }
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
              placeholder={
                wecomChannel?.hasCallbackToken ? t`留空保持已保存 Token` : t`输入回调 Token`
              }
              value={wecomForm.callbackToken}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) =>
                setWecomForm({ ...wecomForm, callbackToken: event.target.value })
              }
            />
          }
        />
        <SettingsSwitchRow
          label={t`开启授权通知`}
          description={t`允许向企业微信发送附带工单或巡检链接的授权通知。`}
          checked={wecomForm.authorizedNoticesEnabled}
          disabled={isReadOnly || Boolean(busyAction)}
          onCheckedChange={(checked) =>
            setWecomForm({ ...wecomForm, authorizedNoticesEnabled: checked })
          }
        />
        <SettingsSwitchRow
          label={t`未匹配入站消息自动建分拣项`}
          description={t`入站消息无法匹配已有工单号时自动进入指定分拣队列。`}
          checked={wecomForm.autoCreateTriageOnUnmatched}
          disabled={isReadOnly || Boolean(busyAction)}
          onCheckedChange={(checked) =>
            setWecomForm({ ...wecomForm, autoCreateTriageOnUnmatched: checked })
          }
        />
        <SettingsRow
          label={t`默认分拣队列`}
          labelFor={`${id}-wc-queue`}
          control={
            <Input
              id={`${id}-wc-queue`}
              className="w-48"
              value={wecomForm.defaultTriageQueue}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) =>
                setWecomForm({ ...wecomForm, defaultTriageQueue: event.target.value })
              }
            />
          }
        />
        <SettingsSwitchRow
          label={t`启用企业微信通道`}
          description={t`关闭后将阻断通知发送与入站回调并记录回执。`}
          checked={wecomForm.enabled}
          disabled={isReadOnly || Boolean(busyAction)}
          onCheckedChange={(checked) => setWecomForm({ ...wecomForm, enabled: checked })}
        />
      </SettingsGroup>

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
              disabled={isReadOnly || Boolean(busyAction) || !gitlabChannel}
              onClick={() => void handleDrillGitLabSync()}
            >
              {busyAction === "drill-gitlab" ? t`正在演练…` : t`触发 GitLab 双向同步演练`}
            </Button>
          }
        >
          <div className="mt-2">
            <Input
              id={`${id}-drill-gl-title`}
              value={drillTicketTitle}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setDrillTicketTitle(event.target.value)}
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
              disabled={isReadOnly || Boolean(busyAction) || !wecomChannel}
              onClick={() => void handleDrillWeComNotice()}
            >
              {busyAction === "drill-wecom-notice" ? t`正在发送…` : t`发送企业微信授权通知`}
            </Button>
          }
        >
          <div className="mt-2 space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                id={`${id}-drill-wc-title`}
                aria-label={t`通知标题`}
                value={drillNoticeTitle}
                disabled={isReadOnly || Boolean(busyAction)}
                onChange={(event) => setDrillNoticeTitle(event.target.value)}
              />
              <Input
                aria-label={t`工单或巡检链接`}
                value={drillNoticeLink}
                disabled={isReadOnly || Boolean(busyAction)}
                onChange={(event) => setDrillNoticeLink(event.target.value)}
              />
            </div>
            <Textarea
              aria-label={t`通知正文`}
              rows={2}
              value={drillNoticeBody}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setDrillNoticeBody(event.target.value)}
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
              disabled={isReadOnly || Boolean(busyAction) || !wecomChannel}
              onClick={() => void handleDrillWeComInbound()}
            >
              {busyAction === "drill-wecom-inbound" ? t`正在接入…` : t`模拟入站回调关联`}
            </Button>
          }
        >
          <div className="mt-2">
            <Input
              id={`${id}-drill-wc-inbound`}
              value={drillInboundText}
              disabled={isReadOnly || Boolean(busyAction)}
              onChange={(event) => setDrillInboundText(event.target.value)}
            />
          </div>
        </SettingsRow>
      </SettingsGroup>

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
              onValueChange={setProviderFilter}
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
              onValueChange={setStatusFilter}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={refreshing}
              onClick={() => void loadAll()}
            >
              <Trans>刷新回执</Trans>
            </Button>
          </div>
        }
      >
        {visibleReceipts.length === 0 ? (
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
              {visibleReceipts.map((receipt) => (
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
                      <div className="font-mono text-label text-destructive">
                        {receipt.errorCode}
                      </div>
                    ) : null}
                    {!receipt.conflict && !receipt.errorCode ? (
                      <span className="text-muted-foreground">—</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="pr-4">
                    <div className="text-foreground">{receipt.summary}</div>
                    {receipt.errorMessage ? (
                      <div className="mt-0.5 text-label text-destructive">
                        {receipt.errorMessage}
                      </div>
                    ) : null}
                    {receipt.externalMessageId || receipt.ticketId ? (
                      <div className="mt-0.5 font-mono text-label text-muted-foreground">
                        {[
                          receipt.ticketId ? `ticket:${receipt.ticketId}` : null,
                          receipt.externalId ? `ext:${receipt.externalId}` : null,
                          receipt.externalMessageId ? `msg:${receipt.externalMessageId}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SettingsGroup>
    </div>
  );
}
