import { ClientError } from "../primitives/client-error.js";

type MaybePromise<T> = T | Promise<T>;

export type ExternalChannelProvider = "gitlab_issues" | "wecom";

export type ExternalSyncDirection = "outbound" | "inbound";

export type ExternalSyncReceiptStatus =
  | "succeeded"
  | "deduplicated"
  | "conflict"
  | "failed_retryable"
  | "failed_permanent"
  | "channel_disabled";

export type GitLabIssueState = "opened" | "closed";

export type GitLabStatusMapping = {
  toExternal: Record<string, GitLabIssueState>;
  toInternal: Record<GitLabIssueState, string>;
};

export type GitLabCredentials = {
  accessToken?: string;
  webhookSecret?: string;
};

export type GitLabChannelConfig = {
  baseUrl: string;
  projectId: string;
  statusMapping: GitLabStatusMapping;
  labelMapping: Record<string, string>;
};

export type WeComMode = "webhook" | "app";

export type WeComCredentials = {
  corpSecret?: string;
  webhookKey?: string;
  callbackToken?: string;
};

export type WeComInboundRouting = {
  ticketRefPattern?: string;
  defaultTriageQueue?: string;
  autoCreateTriageOnUnmatched: boolean;
};

export type WeComChannelConfig = {
  mode: WeComMode;
  corpId?: string;
  agentId?: string;
  webhookUrl?: string;
  authorizedNoticesEnabled: boolean;
  inboundRouting: WeComInboundRouting;
};

export type StoredExternalChannel =
  | {
      channelId: string;
      spaceId: string;
      provider: "gitlab_issues";
      name: string;
      enabled: boolean;
      disabledAt: string | null;
      config: GitLabChannelConfig;
      credentials: GitLabCredentials;
      createdAt: string;
      updatedAt: string;
    }
  | {
      channelId: string;
      spaceId: string;
      provider: "wecom";
      name: string;
      enabled: boolean;
      disabledAt: string | null;
      config: WeComChannelConfig;
      credentials: WeComCredentials;
      createdAt: string;
      updatedAt: string;
    };

export type PublicExternalChannel =
  | {
      channelId: string;
      spaceId: string;
      provider: "gitlab_issues";
      name: string;
      enabled: boolean;
      disabledAt: string | null;
      config: GitLabChannelConfig;
      hasAccessToken: boolean;
      hasWebhookSecret: boolean;
      createdAt: string;
      updatedAt: string;
    }
  | {
      channelId: string;
      spaceId: string;
      provider: "wecom";
      name: string;
      enabled: boolean;
      disabledAt: string | null;
      config: Omit<WeComChannelConfig, "webhookUrl"> & { webhookUrl?: string };
      hasCorpSecret: boolean;
      hasWebhookKey: boolean;
      hasCallbackToken: boolean;
      createdAt: string;
      updatedAt: string;
    };

export type GitLabIssueLink = {
  channelId: string;
  spaceId: string;
  ticketId: string;
  externalId: string;
  externalIid: number;
  externalUrl: string;
  localVersion: number;
  remoteVersion: number;
  lastLocalUpdatedAt: string;
  lastRemoteUpdatedAt: string;
  lastSyncedAt: string;
};

export type ExternalSyncConflictDetail = {
  reason: "remote_modified" | "concurrent_modification";
  ticketId: string;
  externalId: string;
  localVersion: number;
  localUpdatedAt: string;
  remoteVersion: number;
  remoteUpdatedAt: string;
  lastSyncedAt: string;
};

export type ExternalSyncReceipt = {
  receiptId: string;
  spaceId: string;
  channelId: string;
  provider: ExternalChannelProvider;
  direction: ExternalSyncDirection;
  operation:
    | "gitlab_outbound_sync"
    | "gitlab_inbound_sync"
    | "wecom_notice"
    | "wecom_inbound_ingest";
  status: ExternalSyncReceiptStatus;
  deliveryId: string;
  dedupeKey: string;
  ticketId: string | null;
  externalId: string | null;
  externalUrl: string | null;
  externalMessageId: string | null;
  retryable: boolean;
  conflict: ExternalSyncConflictDetail | null;
  errorCode: string | null;
  errorMessage: string | null;
  summary: string;
  createdAt: string;
};

export class ExternalSyncTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly statusCode?: number;

  constructor(
    message: string,
    options: { code?: string; retryable: boolean; statusCode?: number },
  ) {
    super(message);
    this.name = "ExternalSyncTransportError";
    this.code = options.code ?? (options.retryable ? "CONNECTION_INTERRUPTED" : "REMOTE_REJECTED");
    this.retryable = options.retryable;
    this.statusCode = options.statusCode;
  }
}

export type GitLabIssuePayload = {
  title: string;
  description: string;
  state: GitLabIssueState;
  labels: string[];
};

export type GitLabRemoteIssue = GitLabIssuePayload & {
  externalId: string;
  iid: number;
  webUrl: string;
  updatedAt: string;
  version: number;
};

export type GitLabSyncTransport = {
  createIssue(request: {
    baseUrl: string;
    projectId: string;
    accessToken?: string;
    payload: GitLabIssuePayload;
  }): Promise<GitLabRemoteIssue>;
  updateIssue(request: {
    baseUrl: string;
    projectId: string;
    externalId: string;
    iid?: number;
    accessToken?: string;
    payload: GitLabIssuePayload;
  }): Promise<GitLabRemoteIssue>;
  fetchIssue?(request: {
    baseUrl: string;
    projectId: string;
    externalId: string;
    iid?: number;
    accessToken?: string;
  }): Promise<GitLabRemoteIssue | null>;
};

export type WeComSendResult = {
  messageId: string;
  deliveredAt: string;
};

export type WeComTransport = {
  sendNotice(request: {
    mode: WeComMode;
    corpId?: string;
    agentId?: string;
    webhookUrl?: string;
    corpSecret?: string;
    webhookKey?: string;
    title: string;
    markdown: string;
    linkUrl?: string;
    recipientUserIds?: string[];
  }): Promise<WeComSendResult>;
};

export type ExternalChannelSyncRepository = {
  listChannels(spaceId: string): MaybePromise<StoredExternalChannel[]>;
  getChannel(spaceId: string, channelId: string): MaybePromise<StoredExternalChannel | null>;
  saveChannel(channel: StoredExternalChannel): MaybePromise<StoredExternalChannel>;
  getGitLabLinkByTicket(
    spaceId: string,
    channelId: string,
    ticketId: string,
  ): MaybePromise<GitLabIssueLink | null>;
  getGitLabLinkByExternalId(
    spaceId: string,
    channelId: string,
    externalId: string,
  ): MaybePromise<GitLabIssueLink | null>;
  saveGitLabLink(link: GitLabIssueLink): MaybePromise<GitLabIssueLink>;
  findReceiptByDedupeKey(
    spaceId: string,
    dedupeKey: string,
  ): MaybePromise<ExternalSyncReceipt | null>;
  saveReceipt(receipt: ExternalSyncReceipt): MaybePromise<ExternalSyncReceipt>;
  listReceipts(
    spaceId: string,
    filter?: {
      channelId?: string;
      provider?: ExternalChannelProvider;
      status?: ExternalSyncReceiptStatus;
      limit?: number;
    },
  ): MaybePromise<ExternalSyncReceipt[]>;
};

export const DEFAULT_GITLAB_STATUS_MAPPING: GitLabStatusMapping = {
  toExternal: {
    backlog: "opened",
    todo: "opened",
    doing: "opened",
    in_progress: "opened",
    done: "closed",
    completed: "closed",
    cancelled: "closed",
  },
  toInternal: {
    opened: "todo",
    closed: "done",
  },
};

const SENSITIVE_QUERY_KEYS = new Set(["key", "token", "access_token", "secret", "private_token"]);
const SECRET_PATTERN =
  /(?:\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]+|(?:key|token|secret|access_token|private_token|corpsecret|password)\s*[:=]\s*[^\s&;,]+)/giu;

export function redactCredentialText(
  text: string,
  knownSecrets: readonly (string | undefined)[] = [],
): string {
  let result = text;
  for (const secret of knownSecrets) {
    if (secret && secret.trim().length > 0) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result.replace(SECRET_PATTERN, "[REDACTED]");
}

export function redactWebhookUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "REDACTED");
      }
    }
    return parsed.toString();
  } catch {
    return "[REDACTED_URL]";
  }
}

export function validateHttpUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ClientError("BAD_REQUEST", `Invalid ${label} URL.`, "INVALID_CHANNEL_URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ClientError("BAD_REQUEST", `${label} must use http or https.`, "INVALID_CHANNEL_URL");
  }
  if (parsed.username || parsed.password) {
    throw new ClientError(
      "BAD_REQUEST",
      `${label} must not embed credentials in the URL authority.`,
      "INVALID_CHANNEL_URL",
    );
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function parseTimestampMs(iso: string, label: string): number {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    throw new ClientError(
      "BAD_REQUEST",
      `Invalid ISO timestamp for ${label}.`,
      "INVALID_TIMESTAMP",
    );
  }
  return parsed;
}

export function collectChannelSecrets(channel: StoredExternalChannel): string[] {
  if (channel.provider === "gitlab_issues") {
    return [channel.credentials.accessToken, channel.credentials.webhookSecret].filter(
      (value): value is string => Boolean(value),
    );
  }
  const secrets: (string | undefined)[] = [
    channel.credentials.corpSecret,
    channel.credentials.webhookKey,
    channel.credentials.callbackToken,
  ];
  if (channel.config.webhookUrl) {
    try {
      const parsed = new URL(channel.config.webhookUrl);
      for (const [key, value] of parsed.searchParams.entries()) {
        if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase()) && value) {
          secrets.push(value);
        }
      }
    } catch {
      // Ignore malformed URLs; upsertChannel already validates URLs.
    }
  }
  return secrets.filter((value): value is string => Boolean(value));
}

export function toPublicExternalChannel(channel: StoredExternalChannel): PublicExternalChannel {
  if (channel.provider === "gitlab_issues") {
    return {
      channelId: channel.channelId,
      spaceId: channel.spaceId,
      provider: "gitlab_issues",
      name: channel.name,
      enabled: channel.enabled,
      disabledAt: channel.disabledAt,
      config: {
        baseUrl: channel.config.baseUrl,
        projectId: channel.config.projectId,
        statusMapping: {
          toExternal: { ...channel.config.statusMapping.toExternal },
          toInternal: { ...channel.config.statusMapping.toInternal },
        },
        labelMapping: { ...channel.config.labelMapping },
      },
      hasAccessToken: Boolean(channel.credentials.accessToken),
      hasWebhookSecret: Boolean(channel.credentials.webhookSecret),
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
    };
  }

  return {
    channelId: channel.channelId,
    spaceId: channel.spaceId,
    provider: "wecom",
    name: channel.name,
    enabled: channel.enabled,
    disabledAt: channel.disabledAt,
    config: {
      mode: channel.config.mode,
      ...(channel.config.corpId ? { corpId: channel.config.corpId } : {}),
      ...(channel.config.agentId ? { agentId: channel.config.agentId } : {}),
      ...(channel.config.webhookUrl
        ? { webhookUrl: redactWebhookUrl(channel.config.webhookUrl) }
        : {}),
      authorizedNoticesEnabled: channel.config.authorizedNoticesEnabled,
      inboundRouting: { ...channel.config.inboundRouting },
    },
    hasCorpSecret: Boolean(channel.credentials.corpSecret),
    hasWebhookKey: Boolean(channel.credentials.webhookKey),
    hasCallbackToken: Boolean(channel.credentials.callbackToken),
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
  };
}

export function createInMemoryExternalSyncRepository(): ExternalChannelSyncRepository {
  const channels = new Map<string, StoredExternalChannel>();
  const linksByTicket = new Map<string, GitLabIssueLink>();
  const linksByExternal = new Map<string, GitLabIssueLink>();
  const receipts: ExternalSyncReceipt[] = [];
  const receiptsByDedupe = new Map<string, ExternalSyncReceipt>();

  const channelKey = (spaceId: string, channelId: string) => `${spaceId}\0${channelId}`;
  const ticketLinkKey = (spaceId: string, channelId: string, ticketId: string) =>
    `${spaceId}\0${channelId}\0${ticketId}`;
  const externalLinkKey = (spaceId: string, channelId: string, externalId: string) =>
    `${spaceId}\0${channelId}\0${externalId}`;
  const dedupeMapKey = (spaceId: string, dedupeKey: string) => `${spaceId}\0${dedupeKey}`;

  return {
    listChannels(spaceId) {
      return [...channels.values()]
        .filter((channel) => channel.spaceId === spaceId)
        .sort((left, right) => left.channelId.localeCompare(right.channelId))
        .map((channel) => structuredClone(channel));
    },
    getChannel(spaceId, channelId) {
      const found = channels.get(channelKey(spaceId, channelId));
      return found ? structuredClone(found) : null;
    },
    saveChannel(channel) {
      const copy = structuredClone(channel);
      channels.set(channelKey(channel.spaceId, channel.channelId), copy);
      return structuredClone(copy);
    },
    getGitLabLinkByTicket(spaceId, channelId, ticketId) {
      const found = linksByTicket.get(ticketLinkKey(spaceId, channelId, ticketId));
      return found ? structuredClone(found) : null;
    },
    getGitLabLinkByExternalId(spaceId, channelId, externalId) {
      const found = linksByExternal.get(externalLinkKey(spaceId, channelId, externalId));
      return found ? structuredClone(found) : null;
    },
    saveGitLabLink(link) {
      const copy = structuredClone(link);
      linksByTicket.set(ticketLinkKey(link.spaceId, link.channelId, link.ticketId), copy);
      linksByExternal.set(externalLinkKey(link.spaceId, link.channelId, link.externalId), copy);
      return structuredClone(copy);
    },
    findReceiptByDedupeKey(spaceId, dedupeKey) {
      const found = receiptsByDedupe.get(dedupeMapKey(spaceId, dedupeKey));
      return found ? structuredClone(found) : null;
    },
    saveReceipt(receipt) {
      const copy = structuredClone(receipt);
      receipts.push(copy);
      if (copy.status === "succeeded" || copy.status === "conflict") {
        receiptsByDedupe.set(dedupeMapKey(copy.spaceId, copy.dedupeKey), copy);
      }
      return structuredClone(copy);
    },
    listReceipts(spaceId, filter) {
      const filtered = receipts
        .filter((receipt) => receipt.spaceId === spaceId)
        .filter((receipt) => !filter?.channelId || receipt.channelId === filter.channelId)
        .filter((receipt) => !filter?.provider || receipt.provider === filter.provider)
        .filter((receipt) => !filter?.status || receipt.status === filter.status)
        .reverse();
      const limit = filter?.limit ?? 50;
      return filtered.slice(0, limit).map((receipt) => structuredClone(receipt));
    },
  };
}

export type UpsertExternalChannelCommand =
  | {
      spaceId: string;
      channelId: string;
      provider: "gitlab_issues";
      name: string;
      enabled?: boolean;
      config: {
        baseUrl: string;
        projectId: string;
        statusMapping?: Partial<GitLabStatusMapping>;
        labelMapping?: Record<string, string>;
      };
      credentials?: GitLabCredentials;
    }
  | {
      spaceId: string;
      channelId: string;
      provider: "wecom";
      name: string;
      enabled?: boolean;
      config: {
        mode: WeComMode;
        corpId?: string;
        agentId?: string;
        webhookUrl?: string;
        authorizedNoticesEnabled?: boolean;
        inboundRouting?: Partial<WeComInboundRouting>;
      };
      credentials?: WeComCredentials;
    };

export type SyncGitLabOutboundCommand = {
  spaceId: string;
  channelId: string;
  deliveryId: string;
  ticket: {
    ticketId: string;
    title: string;
    description: string;
    status: string;
    labels: string[];
    version: number;
    updatedAt: string;
  };
  externalId?: string;
  expectedRemoteVersion?: number;
  expectedRemoteUpdatedAt?: string;
};

export type SyncGitLabOutboundResult = {
  status: ExternalSyncReceiptStatus;
  deduplicated: boolean;
  receipt: ExternalSyncReceipt;
  link: GitLabIssueLink | null;
  conflict: ExternalSyncConflictDetail | null;
};

export type SyncGitLabInboundCommand = {
  spaceId: string;
  channelId: string;
  deliveryId: string;
  webhookToken?: string;
  issue: {
    externalId: string;
    iid: number;
    webUrl: string;
    title: string;
    description: string;
    state: GitLabIssueState;
    labels: string[];
    version: number;
    updatedAt: string;
  };
  localTicket?: {
    ticketId: string;
    version: number;
    updatedAt: string;
  } | null;
};

export type GitLabInboundTicketPatch = {
  action: "create_ticket" | "update_ticket";
  ticketId: string | null;
  title: string;
  description: string;
  status: string;
  labels: string[];
};

export type SyncGitLabInboundResult = {
  status: ExternalSyncReceiptStatus;
  deduplicated: boolean;
  receipt: ExternalSyncReceipt;
  link: GitLabIssueLink | null;
  patch: GitLabInboundTicketPatch | null;
  conflict: ExternalSyncConflictDetail | null;
};

export type SendWeComNoticeCommand = {
  spaceId: string;
  channelId: string;
  deliveryId: string;
  title: string;
  body: string;
  linkUrl?: string;
  relatedTicketId?: string;
  relatedInspectionId?: string;
  recipientUserIds?: string[];
};

export type SendWeComNoticeResult = {
  status: ExternalSyncReceiptStatus;
  deduplicated: boolean;
  receipt: ExternalSyncReceipt;
  externalMessageId: string | null;
};

export type IngestWeComInboundCommand = {
  spaceId: string;
  channelId: string;
  deliveryId: string;
  callbackToken?: string;
  externalMessageId: string;
  senderExternalId: string;
  text: string;
  explicitTicketRef?: string;
  knownTickets?: readonly { ticketId: string; ticketRef: string }[];
};

export type WeComInboundResolution =
  | { kind: "linked_ticket"; ticketId: string; ticketRef: string }
  | { kind: "created_triage_item"; triageItemId: string; queue: string; title: string }
  | { kind: "unmatched" };

export type IngestWeComInboundResult = {
  status: ExternalSyncReceiptStatus;
  deduplicated: boolean;
  receipt: ExternalSyncReceipt;
  resolution: WeComInboundResolution | null;
};

export function mapLabelsToExternal(
  labels: readonly string[],
  mapping: Record<string, string>,
): string[] {
  return [...new Set(labels.map((label) => mapping[label] ?? label))];
}

export function mapLabelsToInternal(
  labels: readonly string[],
  mapping: Record<string, string>,
): string[] {
  const reverse = new Map<string, string>();
  for (const [internalLabel, externalLabel] of Object.entries(mapping)) {
    if (!reverse.has(externalLabel)) reverse.set(externalLabel, internalLabel);
  }
  return [...new Set(labels.map((label) => reverse.get(label) ?? label))];
}

function shortReceiptSuffix(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid.replace(/-/g, "").slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}

export function createReceiptId(prefix: string, deliveryId: string, seq: number): string {
  const suffix = shortReceiptSuffix();
  const candidate = `${prefix}-${deliveryId}-${seq}-${suffix}`;
  return candidate.length <= 200
    ? candidate
    : `${prefix}-${deliveryId.slice(0, 140)}-${seq}-${suffix}`;
}

export function extractTicketRef(text: string, pattern?: string): string | null {
  let regex: RegExp;
  if (pattern) {
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      regex = /\b([A-Z]{2,10}-\d+)\b/i;
    }
  } else {
    regex = /\b([A-Z]{2,10}-\d+)\b/i;
  }
  const match = text.match(regex);
  return match ? (match[1] ?? match[0]).toUpperCase() : null;
}

export type ExternalChannelSyncEngineOptions = {
  repository?: ExternalChannelSyncRepository;
  gitlabTransport?: GitLabSyncTransport;
  wecomTransport?: WeComTransport;
  now?: () => string;
};

export interface ExternalSyncEngineContext {
  repository: ExternalChannelSyncRepository;
  options: ExternalChannelSyncEngineOptions;
  now: () => string;
  nextReceiptId: (prefix: string, deliveryId: string) => string;
  requireChannel: <P extends ExternalChannelProvider>(
    spaceId: string,
    channelId: string,
    provider: P,
  ) => Promise<Extract<StoredExternalChannel, { provider: P }>>;
}
