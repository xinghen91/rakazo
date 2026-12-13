import type { RpcClient } from "../../../../lib/query/rpc";
import { errorCode } from "../../../../lib/query/user-error";

type ExternalSyncRpc = RpcClient["externalSync"];
export type PublicChannel = Awaited<ReturnType<ExternalSyncRpc["listChannels"]>>[number];
export type GitLabChannel = Extract<PublicChannel, { provider: "gitlab_issues" }>;
export type WeComChannel = Extract<PublicChannel, { provider: "wecom" }>;
export type SyncReceipt = Awaited<ReturnType<ExternalSyncRpc["listReceipts"]>>[number];
export type ReceiptStatus = SyncReceipt["status"];
export type GitLabIssueState = "opened" | "closed";
export type WeComMode = "webhook" | "app";
export type ProviderFilter = "all" | "gitlab_issues" | "wecom";
export type StatusFilter = "all" | ReceiptStatus;
export type UpsertChannelInput = Parameters<ExternalSyncRpc["upsertChannel"]>[0];

const DEFAULT_GITLAB_CHANNEL_ID = "gitlab-issues-primary";
const DEFAULT_WECOM_CHANNEL_ID = "wecom-primary";

export type GitLabFormState = {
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

export type WeComFormState = {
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

export type FeedbackBanner = {
  tone: "success" | "warning" | "error";
  message: string;
};

export function isAccessDeniedError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return [
    "UNAUTHORIZED",
    "FORBIDDEN",
    "SPACE_MEMBERSHIP_REQUIRED",
    "EXTERNAL_SYNC_FORBIDDEN",
  ].includes(code);
}

export function isManagerRequiredError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return ["EXTERNAL_SYNC_MANAGER_REQUIRED", "FORBIDDEN", "UNAUTHORIZED"].includes(code);
}

function formatLabelMapping(mapping: Record<string, string>): string {
  return Object.entries(mapping)
    .map(([internal, external]) => `${internal}=${external}`)
    .join(", ");
}

export function parseLabelMapping(raw: string): Record<string, string> {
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

export function gitlabFormFromChannel(channel?: GitLabChannel): GitLabFormState {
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

export function wecomFormFromChannel(channel?: WeComChannel): WeComFormState {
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

export function receiptBadgeVariant(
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
