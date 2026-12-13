import type {
  NotificationChannel,
  NotificationEventKey,
  NotificationMatrix,
  UserWorkspaceSettings,
} from "@rakazo/contracts";
import { defaultNotificationMatrix, NOTIFICATION_CHANNELS } from "@rakazo/contracts";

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

export interface EmailChannelReadiness {
  readonly smtpEnabled?: boolean;
  readonly inboundEnabled?: boolean;
  readonly outboundServiceEnabled?: boolean;
  readonly credentialsConfigured?: boolean;
  readonly recipientEmail?: string | null;
  readonly recipientVerified?: boolean;
  readonly lastError?: string | null;
}

export interface BrowserChannelReadiness {
  readonly webPushConfigured?: boolean;
  readonly permission?: "granted" | "denied" | "default" | "unsupported";
  readonly subscriptionActive?: boolean;
  readonly lastError?: string | null;
}

export interface DesktopChannelReadiness {
  readonly desktopAppConnected?: boolean;
  readonly osPermissionGranted?: boolean;
  readonly lastError?: string | null;
}

export interface MobileChannelReadiness {
  readonly pairedDevices?: number;
  readonly pushTokenActive?: boolean;
  readonly lastError?: string | null;
}

export interface ThirdPartyChannelReadiness {
  readonly credentialsConfigured?: boolean;
  readonly enabled?: boolean;
  readonly bindingVerified?: boolean;
  readonly lastError?: string | null;
}

export interface InboxChannelReadiness {
  readonly enabled?: boolean;
  readonly lastError?: string | null;
}

export interface NotificationChannelReadiness {
  readonly desktop?: DesktopChannelReadiness;
  readonly mobile?: MobileChannelReadiness;
  readonly browser?: BrowserChannelReadiness;
  readonly feishu?: ThirdPartyChannelReadiness;
  readonly dingtalk?: ThirdPartyChannelReadiness;
  readonly slack?: ThirdPartyChannelReadiness;
  readonly inbox?: InboxChannelReadiness;
  readonly email?: EmailChannelReadiness;
}

export interface OrgNotificationPolicy {
  readonly enabledChannels?: Partial<Record<NotificationChannel, boolean>>;
  readonly blockedEvents?: readonly DiagnosticNotificationEvent[];
  readonly allowExternalChannels?: boolean;
}

export interface EvaluateNotificationRoutingInput {
  readonly event: DiagnosticNotificationEvent;
  readonly spaceId: string;
  readonly subject: NotificationSubjectRef;
  readonly userSettings?: Partial<
    Pick<
      UserWorkspaceSettings,
      "notificationChannels" | "autoOpenSessionOnAssign" | "autoOpenSessionOnCommand"
    >
  >;
  readonly orgPolicy?: OrgNotificationPolicy;
  readonly readiness?: NotificationChannelReadiness;
  readonly commandTriggered?: boolean;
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

export const NOTIFICATION_CHANNEL_LABELS: Record<NotificationChannel, string> = {
  desktop: "桌面端",
  mobile: "移动端",
  browser: "浏览器推送",
  feishu: "飞书",
  dingtalk: "钉钉",
  slack: "Slack",
  inbox: "站内收件箱",
  email: "邮件",
};

export const DIAGNOSTIC_EVENT_LABELS: Record<DiagnosticNotificationEvent, string> = {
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

function channelSettingsPath(channel: NotificationChannel): string {
  switch (channel) {
    case "email":
      return "/app/mail";
    case "desktop":
    case "mobile":
    case "browser":
    case "inbox":
      return "/app/board/settings/notifications";
    case "feishu":
    case "dingtalk":
    case "slack":
      return "/app/board/settings/general";
  }
}

function resolveMatrixToggle(
  matrix: NotificationMatrix,
  channel: NotificationChannel,
  event: DiagnosticNotificationEvent,
): boolean {
  const row = matrix[channel];
  if (!row) return false;
  if (typeof row[event] === "boolean") return row[event];
  const fallback = FALLBACK_MATRIX_EVENT[event];
  return row[fallback] ?? false;
}

function sanitizeTracePart(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function buildNotificationTargetPath(subject: NotificationSubjectRef): string {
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

export function shouldAutoOpenThread(
  event: DiagnosticNotificationEvent,
  userSettings?: Pick<
    Partial<UserWorkspaceSettings>,
    "autoOpenSessionOnAssign" | "autoOpenSessionOnCommand"
  >,
  commandTriggered = false,
): boolean {
  if (commandTriggered) {
    return userSettings?.autoOpenSessionOnCommand ?? true;
  }
  if (event === "assigned" || event === "mail_approval") {
    return userSettings?.autoOpenSessionOnAssign ?? true;
  }
  return false;
}

function evaluateChannelReadiness(
  channel: NotificationChannel,
  readiness: NotificationChannelReadiness | undefined,
): {
  ready: boolean;
  reasonCode: ChannelDiagnosticReasonCode;
  reasonText: string;
  retryable: boolean;
  settingsPath: string;
} {
  const defaultPath = channelSettingsPath(channel);

  switch (channel) {
    case "inbox": {
      const state = readiness?.inbox;
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `站内收件箱写入异常：${state.lastError}`,
          retryable: true,
          settingsPath: defaultPath,
        };
      }
      if (state?.enabled === false) {
        return {
          ready: false,
          reasonCode: "INBOX_UNAVAILABLE",
          reasonText: "站内收件箱服务当前未启用，无法写入通知记录。",
          retryable: true,
          settingsPath: defaultPath,
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "站内收件箱就绪，通知将保留并支持一键定位。",
        retryable: false,
        settingsPath: defaultPath,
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
          settingsPath: defaultPath,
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
          settingsPath: defaultPath,
        };
      }
      if (!outboundEnabled) {
        return {
          ready: false,
          reasonCode: "EMAIL_SERVICE_DISABLED",
          reasonText: "邮件外发服务（SMTP）未启用，无法对外发送邮件通知。",
          retryable: false,
          settingsPath: defaultPath,
        };
      }
      if (state?.credentialsConfigured === false) {
        return {
          ready: false,
          reasonCode: "EMAIL_CREDENTIALS_MISSING",
          reasonText: "邮件通道缺少有效的 SMTP 或发信凭据配置。",
          retryable: false,
          settingsPath: defaultPath,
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
        settingsPath: defaultPath,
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
          settingsPath: defaultPath,
        };
      }
      if (state?.permission === "unsupported" || state?.webPushConfigured === false) {
        return {
          ready: false,
          reasonCode: "WEB_PUSH_UNSUPPORTED",
          reasonText: "当前浏览器或服务端未启用 Web Push 推送能力。",
          retryable: false,
          settingsPath: defaultPath,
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
          settingsPath: defaultPath,
        };
      }
      if (state?.subscriptionActive === false) {
        return {
          ready: false,
          reasonCode: "WEB_PUSH_SUBSCRIPTION_MISSING",
          reasonText: "浏览器 Web Push 订阅尚未建立或已失效，请重新订阅。",
          retryable: true,
          settingsPath: defaultPath,
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "浏览器 Web Push 通道就绪。",
        retryable: false,
        settingsPath: defaultPath,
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
          settingsPath: defaultPath,
        };
      }
      if (state?.osPermissionGranted === false) {
        return {
          ready: false,
          reasonCode: "DESKTOP_PERMISSION_DENIED",
          reasonText: "操作系统未授予 Rakazo 桌面端通知权限。",
          retryable: false,
          settingsPath: defaultPath,
        };
      }
      if (state?.desktopAppConnected === false) {
        return {
          ready: false,
          reasonCode: "DESKTOP_OFFLINE",
          reasonText: "未检测到在线的 Rakazo 桌面端实例，通知暂无法推送至桌面。",
          retryable: true,
          settingsPath: defaultPath,
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: "桌面端系统通知通道就绪。",
        retryable: false,
        settingsPath: defaultPath,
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
          settingsPath: defaultPath,
        };
      }
      if ((state?.pairedDevices ?? 0) <= 0 || state?.pushTokenActive === false) {
        return {
          ready: false,
          reasonCode: "MOBILE_DEVICE_UNPAIRED",
          reasonText: "账号未配对可用移动设备或推送令牌已过期。",
          retryable: false,
          settingsPath: defaultPath,
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: `移动端推送就绪（已配对 ${state?.pairedDevices ?? 1} 台设备）。`,
        retryable: false,
        settingsPath: defaultPath,
      };
    }

    case "feishu":
    case "dingtalk":
    case "slack": {
      const label = NOTIFICATION_CHANNEL_LABELS[channel];
      const state = readiness?.[channel];
      if (state?.lastError) {
        return {
          ready: false,
          reasonCode: "PROVIDER_ERROR",
          reasonText: `${label}通道推送异常：${state.lastError}`,
          retryable: true,
          settingsPath: defaultPath,
        };
      }
      if (!state?.credentialsConfigured) {
        return {
          ready: false,
          reasonCode: "THIRD_PARTY_CREDENTIALS_MISSING",
          reasonText: `${label}通道未配置机器人或应用凭据，无法投递外部消息。`,
          retryable: false,
          settingsPath: defaultPath,
        };
      }
      if (state.enabled === false || state.bindingVerified === false) {
        return {
          ready: false,
          reasonCode: "THIRD_PARTY_DISABLED",
          reasonText: `${label}通道未启用或账号绑定尚未通过校验。`,
          retryable: false,
          settingsPath: defaultPath,
        };
      }
      return {
        ready: true,
        reasonCode: "OK",
        reasonText: `${label}消息通道已绑定并就绪。`,
        retryable: false,
        settingsPath: defaultPath,
      };
    }
  }
}

export function evaluateNotificationRouting(
  input: EvaluateNotificationRoutingInput,
): NotificationRoutingPlan {
  const matrix = input.userSettings?.notificationChannels ?? defaultNotificationMatrix();
  const eventLabel = DIAGNOSTIC_EVENT_LABELS[input.event];
  const targetPath = buildNotificationTargetPath(input.subject);
  const autoOpenThread = shouldAutoOpenThread(
    input.event,
    input.userSettings,
    input.commandTriggered ?? false,
  );
  const orgBlockedEvent = input.orgPolicy?.blockedEvents?.includes(input.event) ?? false;

  const channels: ChannelDiagnosticEntry[] = NOTIFICATION_CHANNELS.map((channel) => {
    const channelLabel = NOTIFICATION_CHANNEL_LABELS[channel];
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

    const probe = evaluateChannelReadiness(channel, input.readiness);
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

  const tracePrefix = `ntf-${sanitizeTracePart(input.spaceId) || "space"}-${sanitizeTracePart(input.event)}-${sanitizeTracePart(input.subject.id) || "item"}`;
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

export interface MailLabelNormalizationResult {
  readonly labels: readonly string[];
  readonly removedDuplicates: readonly string[];
  readonly rejected: readonly { readonly raw: string; readonly reason: string }[];
}

const MAIL_LABEL_MAX_LENGTH = 60;

export function normalizeMailLabels(rawLabels: readonly string[]): MailLabelNormalizationResult {
  const seen = new Set<string>();
  const labels: string[] = [];
  const removedDuplicates: string[] = [];
  const rejected: { raw: string; reason: string }[] = [];

  for (const raw of rawLabels) {
    const normalized = raw.trim().replace(/\s+/g, " ");
    if (!normalized) {
      rejected.push({ raw, reason: "标签不能为空白字符" });
      continue;
    }
    if (normalized.length > MAIL_LABEL_MAX_LENGTH) {
      rejected.push({
        raw,
        reason: `标签长度不能超过 ${MAIL_LABEL_MAX_LENGTH} 个字符`,
      });
      continue;
    }
    const canonical = normalized.toLowerCase();
    if (seen.has(canonical)) {
      removedDuplicates.push(normalized);
      continue;
    }
    seen.add(canonical);
    labels.push(normalized);
  }

  return { labels, removedDuplicates, rejected };
}

export interface MailTaskLinkInput {
  readonly threadId: string;
  readonly existingTicketIds: readonly string[];
  readonly addTicketIds: readonly string[];
}

export interface MailTaskLinkResult {
  readonly threadId: string;
  readonly linkedTicketIds: readonly string[];
  readonly addedTicketIds: readonly string[];
  readonly skippedDuplicateIds: readonly string[];
  readonly changed: boolean;
}

export function linkMailThreadToTasks(input: MailTaskLinkInput): MailTaskLinkResult {
  const seen = new Set<string>();
  const linkedTicketIds: string[] = [];
  const addedTicketIds: string[] = [];
  const skippedDuplicateIds: string[] = [];

  for (const id of input.existingTicketIds) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    linkedTicketIds.push(trimmed);
  }

  for (const id of input.addTicketIds) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) {
      skippedDuplicateIds.push(trimmed);
      continue;
    }
    seen.add(trimmed);
    linkedTicketIds.push(trimmed);
    addedTicketIds.push(trimmed);
  }

  return {
    threadId: input.threadId,
    linkedTicketIds,
    addedTicketIds,
    skippedDuplicateIds,
    changed: addedTicketIds.length > 0,
  };
}

export type MailDraftApprovalStatus = "draft" | "pending_approval" | "approved" | "rejected";

export type MailDraftValidationCode =
  | "RECIPIENTS_EMPTY"
  | "RECIPIENT_INVALID"
  | "BODY_EMPTY"
  | "DRAFT_APPROVAL_REQUIRED"
  | "DRAFT_APPROVAL_REJECTED"
  | "EMAIL_CHANNEL_UNAVAILABLE"
  | "LABEL_INVALID";

export interface MailDraftValidationIssue {
  readonly code: MailDraftValidationCode;
  readonly message: string;
}

export interface ValidateMailDraftInput {
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly subject?: string;
  readonly text: string;
  readonly requiresApproval: boolean;
  readonly approvalStatus: MailDraftApprovalStatus;
  readonly labels?: readonly string[];
  readonly emailReadiness?: EmailChannelReadiness;
}

export interface ValidateMailDraftResult {
  readonly allowed: boolean;
  readonly issues: readonly MailDraftValidationIssue[];
  readonly normalizedLabels: readonly string[];
}

const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateMailDraftBeforeSend(
  input: ValidateMailDraftInput,
): ValidateMailDraftResult {
  const issues: MailDraftValidationIssue[] = [];
  const recipients = input.to.map((item) => item.trim()).filter(Boolean);

  if (recipients.length === 0) {
    issues.push({
      code: "RECIPIENTS_EMPTY",
      message: "请至少填写一个有效收件人邮箱后再发送。",
    });
  } else {
    const invalid = [
      ...recipients,
      ...(input.cc ?? []).map((item) => item.trim()).filter(Boolean),
    ].filter((address) => !BASIC_EMAIL_PATTERN.test(address));
    if (invalid.length > 0) {
      issues.push({
        code: "RECIPIENT_INVALID",
        message: `收件人邮箱格式无效：${invalid.join(", ")}。`,
      });
    }
  }

  if (!input.text.trim()) {
    issues.push({
      code: "BODY_EMPTY",
      message: "邮件正文不能为空。",
    });
  }

  if (input.requiresApproval) {
    if (input.approvalStatus === "rejected") {
      issues.push({
        code: "DRAFT_APPROVAL_REJECTED",
        message: "该外发邮件草稿审批已驳回，已拦截发送，请修改后重新发起审批。",
      });
    } else if (input.approvalStatus !== "approved") {
      issues.push({
        code: "DRAFT_APPROVAL_REQUIRED",
        message: "该外发邮件草稿尚未通过审批，已拦截发送，请先完成审批流程。",
      });
    }
  }

  if (input.emailReadiness) {
    const outboundEnabled =
      input.emailReadiness.outboundServiceEnabled ?? input.emailReadiness.smtpEnabled ?? false;
    if (input.emailReadiness.lastError) {
      issues.push({
        code: "EMAIL_CHANNEL_UNAVAILABLE",
        message: `邮件发送服务异常：${input.emailReadiness.lastError}`,
      });
    } else if (!outboundEnabled) {
      issues.push({
        code: "EMAIL_CHANNEL_UNAVAILABLE",
        message: "邮件外发服务（SMTP）未启用，当前无法发送邮件草稿。",
      });
    } else if (input.emailReadiness.credentialsConfigured === false) {
      issues.push({
        code: "EMAIL_CHANNEL_UNAVAILABLE",
        message: "邮件外发通道缺少有效凭据配置，请先在设置中补全发信凭据。",
      });
    }
  }

  const normalized = normalizeMailLabels(input.labels ?? []);
  if (normalized.rejected.length > 0) {
    issues.push({
      code: "LABEL_INVALID",
      message: `存在无效邮件标签：${normalized.rejected.map((item) => item.reason).join("；")}。`,
    });
  }

  return {
    allowed: issues.length === 0,
    issues,
    normalizedLabels: normalized.labels,
  };
}
