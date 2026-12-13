import { Trans, useLingui } from "@lingui/react/macro";
import type {
  NotificationChannel,
  NotificationEventKey,
  NotificationMatrix,
  UserWorkspaceSettings,
} from "@rakazo/contracts";
import { defaultNotificationMatrix, NOTIFICATION_CHANNELS } from "@rakazo/contracts";
import { Badge, Button, buttonVariants } from "@rakazo/ui-web";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Mail,
  Settings2,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";

/**
 * Structural mirror of `packages/core/src/notifications/channel-diagnostics.ts`.
 * Once `@rakazo/core` re-exports `channel-diagnostics`, callers may pass `evaluateNotificationRouting(...)`
 * directly to `plan` or swap this local fallback to `@rakazo/core`.
 */
export type DiagnosticNotificationEvent =
  | NotificationEventKey
  | "inspection_alert"
  | "mail_approval"
  | "collaboration_blocked";

export type NotificationSubjectType =
  | "ticket"
  | "mail_thread"
  | "inspection"
  | "automation"
  | "session"
  | "approval";

export interface NotificationSubjectRef {
  readonly type: NotificationSubjectType;
  readonly id: string;
  readonly mailboxId?: string;
  readonly threadId?: string;
}

export type ChannelDiagnosticReasonCode =
  | "OK"
  | "USER_SWITCH_OFF"
  | "ORG_CHANNEL_DISABLED"
  | "ORG_EVENT_BLOCKED"
  | "EMAIL_SERVICE_DISABLED"
  | "EMAIL_CREDENTIALS_MISSING"
  | "EMAIL_RECIPIENT_MISSING"
  | "EMAIL_RECIPIENT_UNVERIFIED"
  | "WEB_PUSH_UNSUPPORTED"
  | "WEB_PUSH_PERMISSION_DENIED"
  | "WEB_PUSH_SUBSCRIPTION_MISSING"
  | "DESKTOP_OFFLINE"
  | "DESKTOP_PERMISSION_DENIED"
  | "MOBILE_DEVICE_UNPAIRED"
  | "THIRD_PARTY_CREDENTIALS_MISSING"
  | "THIRD_PARTY_DISABLED"
  | "INBOX_UNAVAILABLE"
  | "PROVIDER_ERROR";

export interface NotificationChannelReadiness {
  readonly desktop?: {
    readonly desktopAppConnected?: boolean;
    readonly osPermissionGranted?: boolean;
    readonly lastError?: string | null;
  };
  readonly mobile?: {
    readonly pairedDevices?: number;
    readonly pushTokenActive?: boolean;
    readonly lastError?: string | null;
  };
  readonly browser?: {
    readonly webPushConfigured?: boolean;
    readonly permission?: "granted" | "denied" | "default" | "unsupported";
    readonly subscriptionActive?: boolean;
    readonly lastError?: string | null;
  };
  readonly feishu?: {
    readonly credentialsConfigured?: boolean;
    readonly enabled?: boolean;
    readonly bindingVerified?: boolean;
    readonly lastError?: string | null;
  };
  readonly dingtalk?: {
    readonly credentialsConfigured?: boolean;
    readonly enabled?: boolean;
    readonly bindingVerified?: boolean;
    readonly lastError?: string | null;
  };
  readonly slack?: {
    readonly credentialsConfigured?: boolean;
    readonly enabled?: boolean;
    readonly bindingVerified?: boolean;
    readonly lastError?: string | null;
  };
  readonly inbox?: {
    readonly enabled?: boolean;
    readonly lastError?: string | null;
  };
  readonly email?: {
    readonly smtpEnabled?: boolean;
    readonly inboundEnabled?: boolean;
    readonly outboundServiceEnabled?: boolean;
    readonly credentialsConfigured?: boolean;
    readonly recipientEmail?: string | null;
    readonly recipientVerified?: boolean;
    readonly lastError?: string | null;
  };
}

export interface OrgNotificationPolicy {
  readonly enabledChannels?: Partial<Record<NotificationChannel, boolean>>;
  readonly blockedEvents?: readonly DiagnosticNotificationEvent[];
  readonly allowExternalChannels?: boolean;
}

export interface ChannelDiagnosticEntry {
  readonly channel: NotificationChannel;
  readonly channelLabel: string;
  readonly enabledByUser: boolean;
  readonly enabledByOrg: boolean;
  readonly ready: boolean;
  readonly deliverable: boolean;
  readonly reasonCode: ChannelDiagnosticReasonCode;
  readonly reasonText: string;
  readonly retryable: boolean;
  readonly settingsPath: string;
}

export interface NotificationDeliveryTrace {
  readonly traceId: string;
  readonly channel: NotificationChannel;
  readonly event: DiagnosticNotificationEvent;
  readonly reasonCode: ChannelDiagnosticReasonCode;
  readonly reasonText: string;
  readonly retryable: boolean;
  readonly targetPath: string;
  readonly autoOpenThread: boolean;
}

export interface NotificationRoutingPlan {
  readonly event: DiagnosticNotificationEvent;
  readonly eventLabel: string;
  readonly spaceId: string;
  readonly targetPath: string;
  readonly autoOpenThread: boolean;
  readonly channels: readonly ChannelDiagnosticEntry[];
  readonly deliverableChannels: readonly NotificationChannel[];
  readonly blockedChannels: readonly ChannelDiagnosticEntry[];
  readonly hasDeliverableChannel: boolean;
  readonly hasUserEnabledChannel: boolean;
  readonly headline: string;
  readonly traces: readonly NotificationDeliveryTrace[];
}

type BannerUserSettings = Partial<
  Pick<
    UserWorkspaceSettings,
    "notificationChannels" | "autoOpenSessionOnAssign" | "autoOpenSessionOnCommand"
  >
>;

const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  desktop: "桌面端",
  mobile: "移动端",
  browser: "浏览器推送",
  feishu: "飞书",
  dingtalk: "钉钉",
  slack: "Slack",
  inbox: "站内收件箱",
  email: "邮件",
};

const EVENT_LABELS: Record<DiagnosticNotificationEvent, string> = {
  assigned: "任务指派",
  mentioned: "评论提及",
  commented: "新评论",
  status_changed: "状态变更",
  agent_blocked: "Agent 执行受阻",
  automation_failed: "自动化失败",
  inspection_alert: "巡检告警",
  mail_approval: "邮件审批",
  collaboration_blocked: "协同阻塞",
};

const EXTERNAL_CHANNELS = new Set<NotificationChannel>(["feishu", "dingtalk", "slack", "email"]);

const FALLBACK_MATRIX_EVENT: Record<DiagnosticNotificationEvent, NotificationEventKey> = {
  assigned: "assigned",
  mentioned: "mentioned",
  commented: "commented",
  status_changed: "status_changed",
  agent_blocked: "agent_blocked",
  automation_failed: "automation_failed",
  inspection_alert: "agent_blocked",
  mail_approval: "assigned",
  collaboration_blocked: "agent_blocked",
};

function resolveMatrixToggle(
  matrix: NotificationMatrix,
  channel: NotificationChannel,
  event: DiagnosticNotificationEvent,
): boolean {
  const row = matrix[channel];
  if (!row) return false;
  if (typeof row[event] === "boolean") return row[event];
  return row[FALLBACK_MATRIX_EVENT[event]] ?? false;
}

function buildTargetPath(subject: NotificationSubjectRef): string {
  const encodedId = encodeURIComponent(subject.id);
  switch (subject.type) {
    case "ticket":
      return `/app/board?detail=${encodedId}`;
    case "mail_thread": {
      const params = new URLSearchParams();
      if (subject.mailboxId) params.set("mailboxId", subject.mailboxId);
      params.set("threadId", subject.threadId ?? subject.id);
      return `/app/mail?${params.toString()}`;
    }
    case "inspection":
      return `/app/inspections?finding=${encodedId}`;
    case "automation":
      return `/app/board/settings/coordination?run=${encodedId}`;
    case "approval": {
      const params = new URLSearchParams();
      if (subject.mailboxId) params.set("mailboxId", subject.mailboxId);
      if (subject.threadId) params.set("threadId", subject.threadId);
      params.set("approval", subject.id);
      return `/app/mail?${params.toString()}`;
    }
    case "session":
      return `/app/inbox?session=${encodedId}`;
  }
}

function probeChannelReadiness(
  channel: NotificationChannel,
  readiness: NotificationChannelReadiness | undefined,
): {
  ready: boolean;
  reasonCode: ChannelDiagnosticReasonCode;
  reasonText: string;
  retryable: boolean;
  settingsPath: string;
} {
  switch (channel) {
    case "inbox": {
      const state = readiness?.inbox;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `站内收件箱写入异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.enabled === false) {
        return {
          ready: false,
          reasonCode: "INBOX_UNAVAILABLE",
          reasonText: "站内收件箱服务当前未启用，无法写入通知记录。",
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "站内收件箱就绪，通知将保留并支持一键定位。",
        retryable: false,
        settingsPath: "/app/board/settings/notifications",
      };
    }
    case "email": {
      const state = readiness?.email;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `邮件发送服务探测异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/mail",
        };
      }
      const outboundEnabled = state?.outboundServiceEnabled ?? state?.smtpEnabled ?? false;
      const inboundEnabled = state?.inboundEnabled ?? false;
      if (!outboundEnabled && !inboundEnabled) {
        return {
          ready: false,
          reasonCode: "EMAIL_SERVICE_DISABLED",
          reasonText: "发信服务（SMTP）与入站邮箱均未启用，当前无可用邮件发送通道。",
          retryable: false,
          settingsPath: "/app/mail",
        };
      }
      if (!outboundEnabled) {
        return {
          ready: false,
          reasonCode: "EMAIL_SERVICE_DISABLED",
          reasonText: "邮件外发服务（SMTP）未启用，无法对外发送邮件通知。",
          retryable: false,
          settingsPath: "/app/mail",
        };
      }
      if (state?.credentialsConfigured === false) {
        return {
          ready: false,
          reasonCode: "EMAIL_CREDENTIALS_MISSING",
          reasonText: "邮件通道缺少有效的 SMTP 或发信凭据配置。",
          retryable: false,
          settingsPath: "/app/mail",
        };
      }
      if (!state?.recipientEmail?.trim()) {
        return {
          ready: false,
          reasonCode: "EMAIL_RECIPIENT_MISSING",
          reasonText: "收件人尚未绑定接收邮箱，无法投递邮件通知。",
          retryable: false,
          settingsPath: "/app/board/settings/profile",
        };
      }
      if (state.recipientVerified === false) {
        return {
          ready: false,
          reasonCode: "EMAIL_RECIPIENT_UNVERIFIED",
          reasonText: `收件人邮箱 ${state.recipientEmail} 尚未完成验证，无法投递邮件通知。`,
          retryable: false,
          settingsPath: "/app/board/settings/profile",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: `邮件通道就绪，将投递至 ${state.recipientEmail}。`,
        retryable: false,
        settingsPath: "/app/mail",
      };
    }
    case "browser": {
      const state = readiness?.browser;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `浏览器推送异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.permission === "unsupported" || state?.webPushConfigured === false) {
        return {
          ready: false,
          reasonCode: "WEB_PUSH_UNSUPPORTED",
          reasonText: "当前浏览器或服务端未启用 Web Push 推送能力。",
          retryable: false,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.permission === "denied" || state?.permission === "default") {
        return {
          ready: false,
          reasonCode: "WEB_PUSH_PERMISSION_DENIED",
          reasonText:
            state.permission === "denied"
              ? "浏览器通知权限已被拒绝，请在浏览器站点设置中重新授权。"
              : "浏览器通知权限尚未授予，请授权后再启用网页通知。",
          retryable: false,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.subscriptionActive === false) {
        return {
          ready: false,
          reasonCode: "WEB_PUSH_SUBSCRIPTION_MISSING",
          reasonText: "浏览器 Web Push 订阅尚未建立或已失效，请重新订阅。",
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "浏览器 Web Push 通道就绪。",
        retryable: false,
        settingsPath: "/app/board/settings/notifications",
      };
    }
    case "desktop": {
      const state = readiness?.desktop;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `桌面通知通道异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.osPermissionGranted === false) {
        return {
          ready: false,
          reasonCode: "DESKTOP_PERMISSION_DENIED",
          reasonText: "操作系统未授予 Rakazo 桌面端通知权限。",
          retryable: false,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if (state?.desktopAppConnected === false) {
        return {
          ready: false,
          reasonCode: "DESKTOP_OFFLINE",
          reasonText: "未检测到在线的 Rakazo 桌面端实例，通知暂无法推送至桌面。",
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "桌面端系统通知通道就绪。",
        retryable: false,
        settingsPath: "/app/board/settings/notifications",
      };
    }
    case "mobile": {
      const state = readiness?.mobile;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `移动端推送异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      if ((state?.pairedDevices ?? 0) <= 0 || state?.pushTokenActive === false) {
        return {
          ready: false,
          reasonCode: "MOBILE_DEVICE_UNPAIRED",
          reasonText: "账号未配对可用移动设备或推送令牌已过期。",
          retryable: false,
          settingsPath: "/app/board/settings/notifications",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: `移动端推送就绪（已配对 ${state?.pairedDevices ?? 1} 台设备）。`,
        retryable: false,
        settingsPath: "/app/board/settings/notifications",
      };
    }
    case "feishu":
    case "dingtalk":
    case "slack": {
      const label = CHANNEL_LABELS[channel];
      const state = readiness?.[channel];
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `${label}通道推送异常：${state.lastError}`,
          retryable: true,
          settingsPath: "/app/board/settings/general",
        };
      }
      if (!state?.credentialsConfigured) {
        return {
          ready: false,
          reasonCode: "THIRD_PARTY_CREDENTIALS_MISSING",
          reasonText: `${label}通道未配置机器人或应用凭据，无法投递外部消息。`,
          retryable: false,
          settingsPath: "/app/board/settings/general",
        };
      }
      if (state.enabled === false || state.bindingVerified === false) {
        return {
          ready: false,
          reasonCode: "THIRD_PARTY_DISABLED",
          reasonText: `${label}通道未启用或账号绑定尚未通过校验。`,
          retryable: false,
          settingsPath: "/app/board/settings/general",
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: `${label}消息通道已绑定并就绪。`,
        retryable: false,
        settingsPath: "/app/board/settings/general",
      };
    }
  }
}

function buildLocalRoutingPlan(input: {
  event: DiagnosticNotificationEvent;
  spaceId: string;
  subject: NotificationSubjectRef;
  userSettings?: BannerUserSettings;
  orgPolicy?: OrgNotificationPolicy;
  readiness?: NotificationChannelReadiness;
  commandTriggered?: boolean;
}): NotificationRoutingPlan {
  const matrix = input.userSettings?.notificationChannels ?? defaultNotificationMatrix();
  const eventLabel = EVENT_LABELS[input.event];
  const targetPath = buildTargetPath(input.subject);
  const autoOpenThread = input.commandTriggered
    ? (input.userSettings?.autoOpenSessionOnCommand ?? true)
    : input.event === "assigned" || input.event === "mail_approval"
      ? (input.userSettings?.autoOpenSessionOnAssign ?? true)
      : false;
  const orgBlockedEvent = input.orgPolicy?.blockedEvents?.includes(input.event) ?? false;

  const channels: ChannelDiagnosticEntry[] = NOTIFICATION_CHANNELS.map((channel) => {
    const channelLabel = CHANNEL_LABELS[channel];
    const enabledByUser = resolveMatrixToggle(matrix, channel, input.event);
    const allowExternal = input.orgPolicy?.allowExternalChannels ?? true;
    const explicitOrgToggle = input.orgPolicy?.enabledChannels?.[channel];
    const enabledByOrg =
      explicitOrgToggle !== false &&
      (!EXTERNAL_CHANNELS.has(channel) || (allowExternal && !orgBlockedEvent));

    if (!enabledByUser) {
      return {
        channel,
        channelLabel,
        enabledByUser: false,
        enabledByOrg,
        ready: false,
        deliverable: false,
        reasonCode: "USER_SWITCH_OFF",
        reasonText: `用户在通知矩阵中关闭了「${eventLabel}」的${channelLabel}通知开关。`,
        retryable: false,
        settingsPath: "/app/board/settings/notifications",
      };
    }
    if (!enabledByOrg) {
      const reasonCode: ChannelDiagnosticReasonCode =
        orgBlockedEvent && EXTERNAL_CHANNELS.has(channel)
          ? "ORG_EVENT_BLOCKED"
          : "ORG_CHANNEL_DISABLED";
      const reasonText =
        reasonCode === "ORG_EVENT_BLOCKED"
          ? `组织策略屏蔽了「${eventLabel}」向外部通道（${channelLabel}）投递。`
          : `组织级通知开关已停用${channelLabel}通道。`;
      return {
        channel,
        channelLabel,
        enabledByUser: true,
        enabledByOrg: false,
        ready: false,
        deliverable: false,
        reasonCode,
        reasonText,
        retryable: false,
        settingsPath: "/app/board/settings/general",
      };
    }
    const probe = probeChannelReadiness(channel, input.readiness);
    return {
      channel,
      channelLabel,
      enabledByUser: true,
      enabledByOrg: true,
      ready: probe.ready,
      deliverable: probe.ready,
      reasonCode: probe.reasonCode,
      reasonText: probe.reasonText,
      retryable: probe.retryable,
      settingsPath: probe.settingsPath,
    };
  });

  const deliverableChannels = channels
    .filter((entry) => entry.deliverable)
    .map((entry) => entry.channel);
  const blockedChannels = channels.filter((entry) => !entry.deliverable);
  const userEnabledChannels = channels.filter((entry) => entry.enabledByUser);
  const hasDeliverableChannel = deliverableChannels.length > 0;
  const hasUserEnabledChannel = userEnabledChannels.length > 0;

  const clean = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
  const tracePrefix = `ntf-${clean(input.spaceId) || "space"}-${clean(input.event)}-${clean(input.subject.id) || "item"}`;
  const traceTargets = hasUserEnabledChannel
    ? channels.filter((entry) => entry.enabledByUser && !entry.deliverable)
    : blockedChannels;
  const traces: NotificationDeliveryTrace[] = traceTargets.map((entry) => ({
    traceId: `${tracePrefix}-${entry.channel}`,
    channel: entry.channel,
    event: input.event,
    reasonCode: entry.reasonCode,
    reasonText: entry.reasonText,
    retryable: entry.retryable,
    targetPath,
    autoOpenThread,
  }));

  let headline: string;
  if (hasDeliverableChannel) {
    const enabledFailedCount = userEnabledChannels.length - deliverableChannels.length;
    headline =
      enabledFailedCount > 0
        ? `「${eventLabel}」可通过 ${deliverableChannels.length} 个通道投递，另有 ${enabledFailedCount} 个已开启通道暂不可用。`
        : `「${eventLabel}」已就绪，将通过 ${deliverableChannels.length} 个通道投递。`;
  } else if (!hasUserEnabledChannel) {
    headline = `「${eventLabel}」当前无有效通知通道：所有 8 个通道开关均已关闭，请在通知设置中开启至少一个通道。`;
  } else {
    const primaryReasons = userEnabledChannels
      .map((entry) => `${entry.channelLabel}（${entry.reasonText}）`)
      .join("；");
    headline = `「${eventLabel}」当前无有效通知通道：${primaryReasons}`;
  }

  return {
    event: input.event,
    eventLabel,
    spaceId: input.spaceId,
    targetPath,
    autoOpenThread,
    channels,
    deliverableChannels,
    blockedChannels,
    hasDeliverableChannel,
    hasUserEnabledChannel,
    headline,
    traces,
  };
}

export interface InboxDiagnosticsBannerProps {
  readonly plan?: NotificationRoutingPlan;
  readonly event?: DiagnosticNotificationEvent;
  readonly spaceId?: string;
  readonly subject?: NotificationSubjectRef;
  readonly userSettings?: BannerUserSettings;
  readonly orgPolicy?: OrgNotificationPolicy;
  readonly readiness?: NotificationChannelReadiness;
  readonly commandTriggered?: boolean;
  readonly defaultExpanded?: boolean;
  readonly notificationsSettingsPath?: string;
  readonly mailSettingsPath?: string;
  readonly onNavigate?: (path: string) => void;
  readonly className?: string;
}

function statusBadgeMeta(
  entry: ChannelDiagnosticEntry,
  labels: {
    deliverable: string;
    switchOff: string;
    orgDisabled: string;
    notReady: string;
  },
): { label: string; variant: "secondary" | "outline" | "destructive" } {
  if (entry.deliverable) {
    return { label: labels.deliverable, variant: "secondary" };
  }
  if (!entry.enabledByUser) {
    return { label: labels.switchOff, variant: "outline" };
  }
  if (!entry.enabledByOrg) {
    return { label: labels.orgDisabled, variant: "outline" };
  }
  return { label: labels.notReady, variant: "destructive" };
}

export function InboxDiagnosticsBanner({
  plan,
  event = "assigned",
  spaceId = "current",
  subject,
  userSettings,
  orgPolicy,
  readiness,
  commandTriggered = false,
  defaultExpanded = false,
  notificationsSettingsPath = "/app/board/settings/notifications",
  mailSettingsPath = "/app/mail",
  onNavigate,
  className = "",
}: InboxDiagnosticsBannerProps) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const activePlan = useMemo(() => {
    if (plan) return plan;
    return buildLocalRoutingPlan({
      event,
      spaceId,
      subject: subject ?? { type: "session", id: "inbox" },
      userSettings,
      orgPolicy,
      readiness,
      commandTriggered,
    });
  }, [plan, event, spaceId, subject, userSettings, orgPolicy, readiness, commandTriggered]);

  const enabledBlockedCount = activePlan.channels.filter(
    (entry) => entry.enabledByUser && !entry.deliverable,
  ).length;

  const summaryTone: "error" | "warning" | "success" = !activePlan.hasDeliverableChannel
    ? "error"
    : enabledBlockedCount > 0
      ? "warning"
      : "success";

  const renderNavAction = (to: string, label: string, icon: "notifications" | "mail" | "fix") => {
    const IconComponent =
      icon === "notifications" ? Settings2 : icon === "mail" ? Mail : ExternalLink;
    if (onNavigate) {
      return (
        <Button type="button" size="sm" variant="outline" onClick={() => onNavigate(to)}>
          <IconComponent className="size-3.5" />
          <span>{label}</span>
        </Button>
      );
    }
    return (
      <Link to={to} className={buttonVariants({ variant: "outline", size: "sm" })}>
        <IconComponent className="size-3.5" />
        <span>{label}</span>
      </Link>
    );
  };

  const badgeLabels = {
    deliverable: t`可投递`,
    switchOff: t`开关关闭`,
    orgDisabled: t`组织停用`,
    notReady: t`未就绪`,
  };

  return (
    <section
      aria-label={t`通知通道诊断`}
      data-testid="inbox-diagnostics-banner"
      className={`flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5 text-card-foreground ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body-sm font-semibold text-foreground">
              <Trans>通知通道诊断</Trans>
            </span>
            <Badge
              variant={
                !activePlan.hasDeliverableChannel
                  ? "destructive"
                  : enabledBlockedCount > 0
                    ? "outline"
                    : "secondary"
              }
            >
              {!activePlan.hasDeliverableChannel ? (
                <Trans>无可用通道</Trans>
              ) : enabledBlockedCount > 0 ? (
                <Trans>部分通道不可用</Trans>
              ) : (
                <Trans>通道正常</Trans>
              )}
            </Badge>
            <Badge variant="outline">
              <Trans>
                可用 {activePlan.deliverableChannels.length} / {activePlan.channels.length}
              </Trans>
            </Badge>
            <span className="text-caption text-muted-foreground">
              <Trans>事件：{activePlan.eventLabel}</Trans>
            </span>
          </div>
          <Notice tone={summaryTone}>{activePlan.headline}</Notice>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {renderNavAction(notificationsSettingsPath, t`通知设置`, "notifications")}
          {renderNavAction(mailSettingsPath, t`邮件设置`, "mail")}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3.5" />
                <Trans>收起通道诊断</Trans>
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" />
                <Trans>展开逐通道诊断</Trans>
              </>
            )}
          </Button>
        </div>
      </div>

      {expanded ? (
        <div
          data-testid="inbox-diagnostics-details"
          className="flex flex-col gap-3 border-t border-border pt-3"
        >
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {activePlan.channels.map((entry) => {
              const badge = statusBadgeMeta(entry, badgeLabels);
              return (
                <div
                  key={entry.channel}
                  data-testid={`channel-diagnostic-${entry.channel}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-background/60 p-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    {entry.deliverable ? (
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
                    ) : entry.enabledByUser && entry.enabledByOrg ? (
                      <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-body-sm font-medium text-foreground">
                          {entry.channelLabel}
                        </span>
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                        {!entry.deliverable ? (
                          <span className="font-mono text-caption text-muted-foreground">
                            {entry.reasonCode}
                          </span>
                        ) : null}
                        {!entry.deliverable && entry.retryable ? (
                          <Badge variant="outline">
                            <Trans>可重试</Trans>
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-caption text-muted-foreground">{entry.reasonText}</p>
                    </div>
                  </div>
                  {!entry.deliverable
                    ? renderNavAction(entry.settingsPath, t`去处理`, "fix")
                    : null}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-caption text-muted-foreground">
            <span>
              <Trans>收件箱定位路径：{activePlan.targetPath}</Trans>
            </span>
            <span>
              {activePlan.autoOpenThread ? (
                <Trans>触发行为：自动打开会话</Trans>
              ) : (
                <Trans>触发行为：仅保留通知，不自动打开会话</Trans>
              )}
            </span>
          </div>

          {activePlan.traces.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-foreground">
                <Trans>失败与拦截追溯记录（{activePlan.traces.length}）</Trans>
              </span>
              <div className="flex flex-col gap-1">
                {activePlan.traces.map((trace) => (
                  <div
                    key={trace.traceId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-caption"
                  >
                    <span className="font-mono text-muted-foreground">{trace.traceId}</span>
                    <span className="min-w-0 flex-1 text-foreground">{trace.reasonText}</span>
                    <Badge variant="outline">{trace.reasonCode}</Badge>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
