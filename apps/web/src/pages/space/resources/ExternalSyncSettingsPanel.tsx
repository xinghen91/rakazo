import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Spinner } from "@rakazo/ui-web";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import { SETTINGS_CONTENT_WIDTH } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import {
  ChannelOverviewCards,
  GitLabConfigForm,
  WeComConfigForm,
} from "./external-sync/ChannelConfigForms";
import { DrillTestingGroup, SyncReceiptsTable } from "./external-sync/DrillAndReceiptsSection";
import type {
  FeedbackBanner,
  GitLabChannel,
  GitLabFormState,
  ProviderFilter,
  PublicChannel,
  ReceiptStatus,
  StatusFilter,
  SyncReceipt,
  UpsertChannelInput,
  WeComChannel,
  WeComFormState,
} from "./external-sync/types";
import {
  gitlabFormFromChannel,
  isAccessDeniedError,
  isManagerRequiredError,
  parseLabelMapping,
  wecomFormFromChannel,
} from "./external-sync/types";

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
  const { t } = useLingui();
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

  const saveGitLabMutation = useSave({
    save: (input: UpsertChannelInput, client) => client.externalSync.upsertChannel(input),
    onSaved: async (saved) => {
      if (saved.provider === "gitlab_issues") {
        setGitlabForm(gitlabFormFromChannel(saved));
      }
      await loadAll({ silent: true });
      setBanner({
        tone: "success",
        message: t`已保存 GitLab Issues 通道配置，凭据已安全托管且不会回显明文。`,
      });
    },
    onFailed: (error) => handleMutationError(error, t`保存 GitLab Issues 配置失败。`),
  });

  const saveWeComMutation = useSave({
    save: (input: UpsertChannelInput, client) => client.externalSync.upsertChannel(input),
    onSaved: async (saved) => {
      if (saved.provider === "wecom") {
        setWecomForm(wecomFormFromChannel(saved));
      }
      await loadAll({ silent: true });
      setBanner({
        tone: "success",
        message: t`已保存企业微信通道配置，密钥仅用于服务端校验且不回显明文。`,
      });
    },
    onFailed: (error) => handleMutationError(error, t`保存企业微信通道配置失败。`),
  });

  const disableChannelMutation = useSave({
    save: (channelId: string, client) => client.externalSync.disableChannel({ channelId }),
    onSaved: async (disabled) => {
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
    },
    onFailed: (error) => handleMutationError(error, t`停用通道失败。`),
  });

  const drillGitLabMutation = useSave({
    save: async (channel: GitLabChannel, client) => {
      const nowIso = new Date().toISOString();
      const outbound = await client.externalSync.syncGitLabIssue({
        channelId: channel.channelId,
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
      if (outbound.status !== "succeeded" && outbound.status !== "deduplicated") {
        return { outbound, inbound: null };
      }
      const externalId = outbound.link?.externalId ?? "gl-drill-100";
      const externalIid = outbound.link?.externalIid ?? 100;
      const externalUrl =
        outbound.link?.externalUrl ??
        `${channel.config.baseUrl}/${channel.config.projectId}/-/issues/${externalIid}`;
      const inbound = await client.externalSync.ingestInboundEvent({
        provider: "gitlab_issues",
        channelId: channel.channelId,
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
      return { outbound, inbound };
    },
    onSaved: async ({ outbound, inbound }) => {
      await loadAll({ silent: true });
      if (outbound.status === "channel_disabled") {
        setBanner({
          tone: "warning",
          message: t`GitLab 通道已停用，同步已被阻断（回执状态：channel_disabled）。`,
        });
        return;
      }
      if (outbound.status === "conflict") {
        setBanner({
          tone: "warning",
          message: t`检测到 GitLab 并发修改冲突，已保留远端内容并写入冲突回执。`,
        });
        return;
      }
      if (!inbound) {
        setBanner({
          tone: "error",
          message: t`GitLab 出站同步未成功（${statusLabels[outbound.status]}）：${outbound.receipt.errorMessage ?? outbound.receipt.summary}`,
        });
        return;
      }
      setBanner({
        tone: inbound.status === "succeeded" ? "success" : "warning",
        message:
          inbound.status === "succeeded"
            ? t`GitLab 双向同步演练完成：出站与入站回执均已记录。`
            : t`GitLab 演练已记录回执（入站状态：${statusLabels[inbound.status]}）。`,
      });
    },
    onFailed: (error) => handleMutationError(error, t`执行 GitLab 双向同步演练失败。`),
  });

  const drillWeComNoticeMutation = useSave({
    save: (channel: WeComChannel, client) =>
      client.externalSync.sendWeComNotice({
        channelId: channel.channelId,
        deliveryId: nextDeliveryId("drill-wc-notice"),
        title: drillNoticeTitle.trim() || "企业微信授权通知",
        body: drillNoticeBody.trim() || "请查收最新工单与巡检状态。",
        ...(drillNoticeLink.trim() ? { linkUrl: drillNoticeLink.trim() } : {}),
        relatedTicketId: "ticket-ops-100",
        relatedInspectionId: "insp-demo-1",
      }),
    onSaved: async (result) => {
      await loadAll({ silent: true });
      if (result.status === "channel_disabled") {
        setBanner({
          tone: "warning",
          message: t`企业微信通道已停用，授权通知已被阻断（channel_disabled）。`,
        });
      } else if (result.status === "succeeded" || result.status === "deduplicated") {
        setBanner({
          tone: "success",
          message: t`企业微信授权通知已发送（消息 ID：${result.externalMessageId ?? "暂无"}），回执已刷新。`,
        });
      } else {
        setBanner({
          tone: "error",
          message: t`企业微信通知发送未成功（${statusLabels[result.status]}）：${result.receipt.errorMessage ?? result.receipt.summary}`,
        });
      }
    },
    onFailed: (error) => handleMutationError(error, t`发送企业微信授权通知失败。`),
  });

  const drillWeComInboundMutation = useSave({
    save: (channel: WeComChannel, client) =>
      client.externalSync.ingestInboundEvent({
        provider: "wecom",
        channelId: channel.channelId,
        deliveryId: nextDeliveryId("drill-wc-in"),
        externalMessageId: nextDeliveryId("wx-msg"),
        senderExternalId: "wecom-ops-lead",
        text: drillInboundText.trim() || "已核实 OPS-100 现场状态。",
        knownTickets: [{ ticketId: "ticket-ops-100", ticketRef: "OPS-100" }],
      }),
    onSaved: async (result) => {
      await loadAll({ silent: true });
      if (result.provider !== "wecom") return;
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
    },
    onFailed: (error) => handleMutationError(error, t`模拟企业微信入站回调失败。`),
  });

  const isWorking =
    saveGitLabMutation.pending ||
    saveWeComMutation.pending ||
    disableChannelMutation.pending ||
    drillGitLabMutation.pending ||
    drillWeComNoticeMutation.pending ||
    drillWeComInboundMutation.pending;

  function handleSaveGitLab() {
    if (isReadOnly || isWorking) return;
    if (!gitlabForm.baseUrl.trim() || !gitlabForm.projectId.trim()) {
      setBanner({
        tone: "warning",
        message: t`请填写 GitLab 实例地址和项目标识。`,
      });
      return;
    }
    setBanner(null);
    const credentials: { accessToken?: string; webhookSecret?: string } = {};
    if (gitlabForm.accessToken.trim()) credentials.accessToken = gitlabForm.accessToken.trim();
    if (gitlabForm.webhookSecret.trim())
      credentials.webhookSecret = gitlabForm.webhookSecret.trim();

    saveGitLabMutation.run({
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
  }

  function handleSaveWeCom() {
    if (isReadOnly || isWorking) return;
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
    setBanner(null);
    const credentials: { corpSecret?: string; webhookKey?: string; callbackToken?: string } = {};
    if (wecomForm.corpSecret.trim()) credentials.corpSecret = wecomForm.corpSecret.trim();
    if (wecomForm.webhookKey.trim()) credentials.webhookKey = wecomForm.webhookKey.trim();
    if (wecomForm.callbackToken.trim()) credentials.callbackToken = wecomForm.callbackToken.trim();

    saveWeComMutation.run({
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

      <ChannelOverviewCards
        gitlabChannel={gitlabChannel}
        wecomChannel={wecomChannel}
        isReadOnly={isReadOnly}
        isWorking={isWorking}
        refreshing={refreshing}
        onRefresh={() => void loadAll({ syncForms: true })}
        onDisable={(channel) => {
          if (isReadOnly || isWorking) return;
          setBanner(null);
          disableChannelMutation.run(channel.channelId);
        }}
      />

      <GitLabConfigForm
        id={id}
        form={gitlabForm}
        channel={gitlabChannel}
        isReadOnly={isReadOnly}
        isWorking={isWorking}
        saving={saveGitLabMutation.pending}
        onChange={setGitlabForm}
        onSave={handleSaveGitLab}
      />

      <WeComConfigForm
        id={id}
        form={wecomForm}
        channel={wecomChannel}
        isReadOnly={isReadOnly}
        isWorking={isWorking}
        saving={saveWeComMutation.pending}
        onChange={setWecomForm}
        onSave={handleSaveWeCom}
      />

      <DrillTestingGroup
        id={id}
        isReadOnly={isReadOnly}
        isWorking={isWorking}
        hasGitLab={Boolean(gitlabChannel)}
        hasWeCom={Boolean(wecomChannel)}
        drillingGitLab={drillGitLabMutation.pending}
        drillingWeComNotice={drillWeComNoticeMutation.pending}
        drillingWeComInbound={drillWeComInboundMutation.pending}
        drillTicketTitle={drillTicketTitle}
        drillNoticeTitle={drillNoticeTitle}
        drillNoticeBody={drillNoticeBody}
        drillNoticeLink={drillNoticeLink}
        drillInboundText={drillInboundText}
        onChangeTicketTitle={setDrillTicketTitle}
        onChangeNoticeTitle={setDrillNoticeTitle}
        onChangeNoticeBody={setDrillNoticeBody}
        onChangeNoticeLink={setDrillNoticeLink}
        onChangeInboundText={setDrillInboundText}
        onDrillGitLab={() => {
          if (isReadOnly || isWorking || !gitlabChannel) return;
          setBanner(null);
          drillGitLabMutation.run(gitlabChannel);
        }}
        onDrillWeComNotice={() => {
          if (isReadOnly || isWorking || !wecomChannel) return;
          setBanner(null);
          drillWeComNoticeMutation.run(wecomChannel);
        }}
        onDrillWeComInbound={() => {
          if (isReadOnly || isWorking || !wecomChannel) return;
          setBanner(null);
          drillWeComInboundMutation.run(wecomChannel);
        }}
      />

      <SyncReceiptsTable
        receipts={visibleReceipts}
        providerFilter={providerFilter}
        statusFilter={statusFilter}
        statusLabels={statusLabels}
        refreshing={refreshing}
        onChangeProviderFilter={setProviderFilter}
        onChangeStatusFilter={setStatusFilter}
        onRefresh={() => void loadAll()}
      />
    </div>
  );
}
