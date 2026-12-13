import { ClientError } from "../primitives/client-error.js";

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
  listChannels(spaceId: string): StoredExternalChannel[];
  getChannel(spaceId: string, channelId: string): StoredExternalChannel | null;
  saveChannel(channel: StoredExternalChannel): StoredExternalChannel;
  getGitLabLinkByTicket(
    spaceId: string,
    channelId: string,
    ticketId: string,
  ): GitLabIssueLink | null;
  getGitLabLinkByExternalId(
    spaceId: string,
    channelId: string,
    externalId: string,
  ): GitLabIssueLink | null;
  saveGitLabLink(link: GitLabIssueLink): GitLabIssueLink;
  findReceiptByDedupeKey(spaceId: string, dedupeKey: string): ExternalSyncReceipt | null;
  saveReceipt(receipt: ExternalSyncReceipt): ExternalSyncReceipt;
  listReceipts(
    spaceId: string,
    filter?: {
      channelId?: string;
      provider?: ExternalChannelProvider;
      status?: ExternalSyncReceiptStatus;
      limit?: number;
    },
  ): ExternalSyncReceipt[];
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

function validateHttpUrl(rawUrl: string, label: string): string {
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

function parseTimestampMs(iso: string, label: string): number {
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

function collectChannelSecrets(channel: StoredExternalChannel): string[] {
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

function mapLabelsToExternal(labels: readonly string[], mapping: Record<string, string>): string[] {
  return [...new Set(labels.map((label) => mapping[label] ?? label))];
}

function mapLabelsToInternal(labels: readonly string[], mapping: Record<string, string>): string[] {
  const reverse = new Map<string, string>();
  for (const [internalLabel, externalLabel] of Object.entries(mapping)) {
    if (!reverse.has(externalLabel)) reverse.set(externalLabel, internalLabel);
  }
  return [...new Set(labels.map((label) => reverse.get(label) ?? label))];
}

function createReceiptId(prefix: string, deliveryId: string, seq: number): string {
  return `${prefix}-${deliveryId}-${seq}`;
}

function extractTicketRef(text: string, pattern?: string): string | null {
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

export function createExternalChannelSyncEngine(options: ExternalChannelSyncEngineOptions = {}) {
  const repository = options.repository ?? createInMemoryExternalSyncRepository();
  const now = options.now ?? (() => new Date().toISOString());
  let receiptSequence = 0;

  function nextReceiptId(prefix: string, deliveryId: string): string {
    receiptSequence += 1;
    return createReceiptId(prefix, deliveryId, receiptSequence);
  }

  function requireChannel<P extends ExternalChannelProvider>(
    spaceId: string,
    channelId: string,
    provider: P,
  ): Extract<StoredExternalChannel, { provider: P }> {
    const found = repository.getChannel(spaceId, channelId);
    if (!found) {
      throw new ClientError(
        "NOT_FOUND",
        "External integration channel not found.",
        "CHANNEL_NOT_FOUND",
      );
    }
    if (found.provider !== provider) {
      throw new ClientError(
        "BAD_REQUEST",
        `Channel ${channelId} is not configured for ${provider}.`,
        "CHANNEL_PROVIDER_MISMATCH",
      );
    }
    return found as Extract<StoredExternalChannel, { provider: P }>;
  }

  return {
    repository,

    listChannels(spaceId: string): PublicExternalChannel[] {
      return repository.listChannels(spaceId).map(toPublicExternalChannel);
    },

    listReceipts(
      spaceId: string,
      filter?: Parameters<ExternalChannelSyncRepository["listReceipts"]>[1],
    ): ExternalSyncReceipt[] {
      return repository.listReceipts(spaceId, filter);
    },

    upsertChannel(input: UpsertExternalChannelCommand): PublicExternalChannel {
      const timestamp = now();
      const existing = repository.getChannel(input.spaceId, input.channelId);
      if (existing && existing.provider !== input.provider) {
        throw new ClientError(
          "CONFLICT",
          "Cannot change provider of an existing integration channel.",
          "CHANNEL_PROVIDER_IMMUTABLE",
        );
      }
      const enabled = input.enabled ?? existing?.enabled ?? true;
      const disabledAt = enabled ? null : (existing?.disabledAt ?? timestamp);

      if (input.provider === "gitlab_issues") {
        const baseUrl = validateHttpUrl(input.config.baseUrl, "GitLab baseUrl");
        const projectId = input.config.projectId.trim();
        if (!projectId) {
          throw new ClientError(
            "BAD_REQUEST",
            "GitLab projectId is required.",
            "INVALID_CHANNEL_CONFIG",
          );
        }
        const prevCreds = existing?.provider === "gitlab_issues" ? existing.credentials : {};
        const stored: StoredExternalChannel = {
          channelId: input.channelId,
          spaceId: input.spaceId,
          provider: "gitlab_issues",
          name: input.name.trim(),
          enabled,
          disabledAt,
          config: {
            baseUrl,
            projectId,
            statusMapping: {
              toExternal: {
                ...DEFAULT_GITLAB_STATUS_MAPPING.toExternal,
                ...input.config.statusMapping?.toExternal,
              },
              toInternal: {
                ...DEFAULT_GITLAB_STATUS_MAPPING.toInternal,
                ...input.config.statusMapping?.toInternal,
              },
            },
            labelMapping: { ...(input.config.labelMapping ?? {}) },
          },
          credentials: {
            accessToken: input.credentials?.accessToken ?? prevCreds.accessToken,
            webhookSecret: input.credentials?.webhookSecret ?? prevCreds.webhookSecret,
          },
          createdAt: existing?.createdAt ?? timestamp,
          updatedAt: timestamp,
        };
        return toPublicExternalChannel(repository.saveChannel(stored));
      }

      const prevCreds = existing?.provider === "wecom" ? existing.credentials : {};
      const mode = input.config.mode;
      let webhookUrl: string | undefined;
      if (mode === "webhook") {
        if (!input.config.webhookUrl) {
          throw new ClientError(
            "BAD_REQUEST",
            "WeCom webhook mode requires webhookUrl.",
            "INVALID_CHANNEL_CONFIG",
          );
        }
        webhookUrl = validateHttpUrl(input.config.webhookUrl, "WeCom webhookUrl");
      } else {
        if (!input.config.corpId?.trim() || !input.config.agentId?.trim()) {
          throw new ClientError(
            "BAD_REQUEST",
            "WeCom app mode requires corpId and agentId.",
            "INVALID_CHANNEL_CONFIG",
          );
        }
      }
      const stored: StoredExternalChannel = {
        channelId: input.channelId,
        spaceId: input.spaceId,
        provider: "wecom",
        name: input.name.trim(),
        enabled,
        disabledAt,
        config: {
          mode,
          ...(input.config.corpId?.trim() ? { corpId: input.config.corpId.trim() } : {}),
          ...(input.config.agentId?.trim() ? { agentId: input.config.agentId.trim() } : {}),
          ...(webhookUrl ? { webhookUrl } : {}),
          authorizedNoticesEnabled: input.config.authorizedNoticesEnabled ?? true,
          inboundRouting: {
            ...(input.config.inboundRouting?.ticketRefPattern
              ? { ticketRefPattern: input.config.inboundRouting.ticketRefPattern }
              : {}),
            defaultTriageQueue: input.config.inboundRouting?.defaultTriageQueue ?? "triage",
            autoCreateTriageOnUnmatched:
              input.config.inboundRouting?.autoCreateTriageOnUnmatched ?? true,
          },
        },
        credentials: {
          corpSecret: input.credentials?.corpSecret ?? prevCreds.corpSecret,
          webhookKey: input.credentials?.webhookKey ?? prevCreds.webhookKey,
          callbackToken: input.credentials?.callbackToken ?? prevCreds.callbackToken,
        },
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      return toPublicExternalChannel(repository.saveChannel(stored));
    },

    disableChannel(spaceId: string, channelId: string): PublicExternalChannel {
      const existing = repository.getChannel(spaceId, channelId);
      if (!existing) {
        throw new ClientError(
          "NOT_FOUND",
          "External integration channel not found.",
          "CHANNEL_NOT_FOUND",
        );
      }
      const timestamp = now();
      const updated: StoredExternalChannel = {
        ...existing,
        enabled: false,
        disabledAt: existing.disabledAt ?? timestamp,
        updatedAt: timestamp,
      };
      return toPublicExternalChannel(repository.saveChannel(updated));
    },

    async syncGitLabOutbound(input: SyncGitLabOutboundCommand): Promise<SyncGitLabOutboundResult> {
      const channel = requireChannel(input.spaceId, input.channelId, "gitlab_issues");
      const timestamp = now();
      parseTimestampMs(input.ticket.updatedAt, "ticket.updatedAt");
      const existingLink =
        repository.getGitLabLinkByTicket(input.spaceId, input.channelId, input.ticket.ticketId) ??
        (input.externalId
          ? repository.getGitLabLinkByExternalId(input.spaceId, input.channelId, input.externalId)
          : null);
      const externalKey = existingLink?.externalId ?? input.externalId ?? input.ticket.ticketId;
      const dedupeKey = `gitlab:outbound:${channel.channelId}:${externalKey}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("gl-out", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "gitlab_issues",
          direction: "outbound",
          operation: "gitlab_outbound_sync",
          status: "channel_disabled",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.ticket.ticketId,
          externalId: existingLink?.externalId ?? input.externalId ?? null,
          externalUrl: existingLink?.externalUrl ?? null,
          externalMessageId: null,
          retryable: false,
          conflict: null,
          errorCode: "CHANNEL_DISABLED",
          errorMessage: "Channel is disabled; outbound sync rejected.",
          summary: `Blocked outbound GitLab sync for ticket ${input.ticket.ticketId} because channel is disabled.`,
          createdAt: timestamp,
        });
        return {
          status: "channel_disabled",
          deduplicated: false,
          receipt,
          link: existingLink,
          conflict: null,
        };
      }

      const previousReceipt = repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = repository.saveReceipt({
          ...previousReceipt,
          receiptId: nextReceiptId("gl-out-dup", input.deliveryId),
          status: "deduplicated",
          summary: `Deduplicated outbound GitLab sync delivery ${input.deliveryId}.`,
          createdAt: timestamp,
        });
        return {
          status: "deduplicated",
          deduplicated: true,
          receipt: dedupReceipt,
          link: existingLink,
          conflict: previousReceipt.conflict,
        };
      }

      if (!options.gitlabTransport) {
        throw new ClientError(
          "CONFLICT",
          "GitLab transport is not configured.",
          "GITLAB_TRANSPORT_UNAVAILABLE",
        );
      }

      const secrets = collectChannelSecrets(channel);
      try {
        if (
          existingLink &&
          (input.expectedRemoteVersion !== undefined || input.expectedRemoteUpdatedAt !== undefined)
        ) {
          const expectedVersion = input.expectedRemoteVersion ?? existingLink.remoteVersion;
          const expectedUpdatedMs = input.expectedRemoteUpdatedAt
            ? parseTimestampMs(input.expectedRemoteUpdatedAt, "expectedRemoteUpdatedAt")
            : parseTimestampMs(existingLink.lastRemoteUpdatedAt, "lastRemoteUpdatedAt");
          const knownRemoteMs = parseTimestampMs(
            existingLink.lastRemoteUpdatedAt,
            "lastRemoteUpdatedAt",
          );
          if (existingLink.remoteVersion > expectedVersion || knownRemoteMs > expectedUpdatedMs) {
            const conflict: ExternalSyncConflictDetail = {
              reason: "remote_modified",
              ticketId: input.ticket.ticketId,
              externalId: existingLink.externalId,
              localVersion: input.ticket.version,
              localUpdatedAt: input.ticket.updatedAt,
              remoteVersion: existingLink.remoteVersion,
              remoteUpdatedAt: existingLink.lastRemoteUpdatedAt,
              lastSyncedAt: existingLink.lastSyncedAt,
            };
            const receipt = repository.saveReceipt({
              receiptId: nextReceiptId("gl-out-conflict", input.deliveryId),
              spaceId: input.spaceId,
              channelId: channel.channelId,
              provider: "gitlab_issues",
              direction: "outbound",
              operation: "gitlab_outbound_sync",
              status: "conflict",
              deliveryId: input.deliveryId,
              dedupeKey,
              ticketId: input.ticket.ticketId,
              externalId: existingLink.externalId,
              externalUrl: existingLink.externalUrl,
              externalMessageId: null,
              retryable: false,
              conflict,
              errorCode: "SYNC_CONFLICT",
              errorMessage:
                "Known remote GitLab issue version is newer than expected; refusing to overwrite.",
              summary: `Detected stale outbound sync against GitLab issue ${existingLink.externalId}.`,
              createdAt: timestamp,
            });
            return {
              status: "conflict",
              deduplicated: false,
              receipt,
              link: existingLink,
              conflict,
            };
          }
        }

        if (existingLink && options.gitlabTransport.fetchIssue) {
          const remoteNow = await options.gitlabTransport.fetchIssue({
            baseUrl: channel.config.baseUrl,
            projectId: channel.config.projectId,
            externalId: existingLink.externalId,
            iid: existingLink.externalIid,
            accessToken: channel.credentials.accessToken,
          });
          if (remoteNow) {
            const baselineRemoteMs = parseTimestampMs(
              input.expectedRemoteUpdatedAt ?? existingLink.lastRemoteUpdatedAt,
              "expectedRemoteUpdatedAt",
            );
            const remoteNowMs = parseTimestampMs(remoteNow.updatedAt, "remoteNow.updatedAt");
            const baselineVersion = input.expectedRemoteVersion ?? existingLink.remoteVersion;
            if (remoteNow.version > baselineVersion || remoteNowMs > baselineRemoteMs) {
              const conflict: ExternalSyncConflictDetail = {
                reason: "remote_modified",
                ticketId: input.ticket.ticketId,
                externalId: existingLink.externalId,
                localVersion: input.ticket.version,
                localUpdatedAt: input.ticket.updatedAt,
                remoteVersion: remoteNow.version,
                remoteUpdatedAt: remoteNow.updatedAt,
                lastSyncedAt: existingLink.lastSyncedAt,
              };
              const receipt = repository.saveReceipt({
                receiptId: nextReceiptId("gl-out-conflict", input.deliveryId),
                spaceId: input.spaceId,
                channelId: channel.channelId,
                provider: "gitlab_issues",
                direction: "outbound",
                operation: "gitlab_outbound_sync",
                status: "conflict",
                deliveryId: input.deliveryId,
                dedupeKey,
                ticketId: input.ticket.ticketId,
                externalId: existingLink.externalId,
                externalUrl: existingLink.externalUrl,
                externalMessageId: null,
                retryable: false,
                conflict,
                errorCode: "SYNC_CONFLICT",
                errorMessage: "Remote GitLab issue changed since last sync; refusing to overwrite.",
                summary: `Detected concurrent modification on GitLab issue ${existingLink.externalId}.`,
                createdAt: timestamp,
              });
              return {
                status: "conflict",
                deduplicated: false,
                receipt,
                link: existingLink,
                conflict,
              };
            }
          }
        }

        const payload: GitLabIssuePayload = {
          title: input.ticket.title,
          description: input.ticket.description,
          state: channel.config.statusMapping.toExternal[input.ticket.status] ?? "opened",
          labels: mapLabelsToExternal(input.ticket.labels, channel.config.labelMapping),
        };

        const remote = existingLink
          ? await options.gitlabTransport.updateIssue({
              baseUrl: channel.config.baseUrl,
              projectId: channel.config.projectId,
              externalId: existingLink.externalId,
              iid: existingLink.externalIid,
              accessToken: channel.credentials.accessToken,
              payload,
            })
          : await options.gitlabTransport.createIssue({
              baseUrl: channel.config.baseUrl,
              projectId: channel.config.projectId,
              accessToken: channel.credentials.accessToken,
              payload,
            });

        const savedLink = repository.saveGitLabLink({
          channelId: channel.channelId,
          spaceId: input.spaceId,
          ticketId: input.ticket.ticketId,
          externalId: remote.externalId,
          externalIid: remote.iid,
          externalUrl: remote.webUrl,
          localVersion: input.ticket.version,
          remoteVersion: remote.version,
          lastLocalUpdatedAt: input.ticket.updatedAt,
          lastRemoteUpdatedAt: remote.updatedAt,
          lastSyncedAt: timestamp,
        });

        const savedDedupeKey = `gitlab:outbound:${channel.channelId}:${savedLink.externalId}:${input.deliveryId}`;
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("gl-out", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "gitlab_issues",
          direction: "outbound",
          operation: "gitlab_outbound_sync",
          status: "succeeded",
          deliveryId: input.deliveryId,
          dedupeKey: savedDedupeKey,
          ticketId: input.ticket.ticketId,
          externalId: savedLink.externalId,
          externalUrl: savedLink.externalUrl,
          externalMessageId: null,
          retryable: false,
          conflict: null,
          errorCode: null,
          errorMessage: null,
          summary: `${existingLink ? "Updated" : "Created"} GitLab issue ${savedLink.externalId} from ticket ${input.ticket.ticketId}.`,
          createdAt: timestamp,
        });
        return {
          status: "succeeded",
          deduplicated: false,
          receipt,
          link: savedLink,
          conflict: null,
        };
      } catch (error) {
        const retryable = error instanceof ExternalSyncTransportError ? error.retryable : true;
        const errorCode =
          error instanceof ExternalSyncTransportError ? error.code : "CONNECTION_INTERRUPTED";
        const safeMessage = redactCredentialText(
          error instanceof Error ? error.message : "GitLab sync failed",
          secrets,
        );
        const status: ExternalSyncReceiptStatus = retryable
          ? "failed_retryable"
          : "failed_permanent";
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("gl-out-err", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "gitlab_issues",
          direction: "outbound",
          operation: "gitlab_outbound_sync",
          status,
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.ticket.ticketId,
          externalId: existingLink?.externalId ?? input.externalId ?? null,
          externalUrl: existingLink?.externalUrl ?? null,
          externalMessageId: null,
          retryable,
          conflict: null,
          errorCode,
          errorMessage: safeMessage,
          summary: `Outbound GitLab sync failed (${status}) for ticket ${input.ticket.ticketId}.`,
          createdAt: timestamp,
        });
        return { status, deduplicated: false, receipt, link: existingLink, conflict: null };
      }
    },

    syncGitLabInbound(input: SyncGitLabInboundCommand): SyncGitLabInboundResult {
      const channel = requireChannel(input.spaceId, input.channelId, "gitlab_issues");
      const timestamp = now();
      parseTimestampMs(input.issue.updatedAt, "issue.updatedAt");
      const existingLink = repository.getGitLabLinkByExternalId(
        input.spaceId,
        input.channelId,
        input.issue.externalId,
      );
      const dedupeKey = `gitlab:inbound:${channel.channelId}:${input.issue.externalId}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("gl-in", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "gitlab_issues",
          direction: "inbound",
          operation: "gitlab_inbound_sync",
          status: "channel_disabled",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: existingLink?.ticketId ?? input.localTicket?.ticketId ?? null,
          externalId: input.issue.externalId,
          externalUrl: input.issue.webUrl,
          externalMessageId: null,
          retryable: false,
          conflict: null,
          errorCode: "CHANNEL_DISABLED",
          errorMessage: "Channel is disabled; inbound GitLab event ignored.",
          summary: `Rejected inbound GitLab issue ${input.issue.externalId} because channel is disabled.`,
          createdAt: timestamp,
        });
        return {
          status: "channel_disabled",
          deduplicated: false,
          receipt,
          link: existingLink,
          patch: null,
          conflict: null,
        };
      }

      if (
        channel.credentials.webhookSecret &&
        input.webhookToken !== channel.credentials.webhookSecret
      ) {
        throw new ClientError(
          "FORBIDDEN",
          "Invalid GitLab webhook secret token.",
          "INVALID_WEBHOOK_TOKEN",
        );
      }

      const previousReceipt = repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = repository.saveReceipt({
          ...previousReceipt,
          receiptId: nextReceiptId("gl-in-dup", input.deliveryId),
          status: "deduplicated",
          summary: `Deduplicated inbound GitLab delivery ${input.deliveryId}.`,
          createdAt: timestamp,
        });
        return {
          status: "deduplicated",
          deduplicated: true,
          receipt: dedupReceipt,
          link: existingLink,
          patch: null,
          conflict: previousReceipt.conflict,
        };
      }

      if (existingLink && input.localTicket) {
        const localNowMs = parseTimestampMs(input.localTicket.updatedAt, "localTicket.updatedAt");
        const lastLocalMs = parseTimestampMs(existingLink.lastLocalUpdatedAt, "lastLocalUpdatedAt");
        const remoteNowMs = parseTimestampMs(input.issue.updatedAt, "issue.updatedAt");
        const lastRemoteMs = parseTimestampMs(
          existingLink.lastRemoteUpdatedAt,
          "lastRemoteUpdatedAt",
        );
        const localChanged =
          input.localTicket.version > existingLink.localVersion || localNowMs > lastLocalMs;
        const remoteChanged =
          input.issue.version > existingLink.remoteVersion || remoteNowMs > lastRemoteMs;

        if (localChanged && remoteChanged) {
          const conflict: ExternalSyncConflictDetail = {
            reason: "concurrent_modification",
            ticketId: existingLink.ticketId,
            externalId: input.issue.externalId,
            localVersion: input.localTicket.version,
            localUpdatedAt: input.localTicket.updatedAt,
            remoteVersion: input.issue.version,
            remoteUpdatedAt: input.issue.updatedAt,
            lastSyncedAt: existingLink.lastSyncedAt,
          };
          const receipt = repository.saveReceipt({
            receiptId: nextReceiptId("gl-in-conflict", input.deliveryId),
            spaceId: input.spaceId,
            channelId: channel.channelId,
            provider: "gitlab_issues",
            direction: "inbound",
            operation: "gitlab_inbound_sync",
            status: "conflict",
            deliveryId: input.deliveryId,
            dedupeKey,
            ticketId: existingLink.ticketId,
            externalId: input.issue.externalId,
            externalUrl: input.issue.webUrl,
            externalMessageId: null,
            retryable: false,
            conflict,
            errorCode: "SYNC_CONFLICT",
            errorMessage: "Both local ticket and remote GitLab issue changed since last sync.",
            summary: `Detected bidirectional conflict for ticket ${existingLink.ticketId} and GitLab issue ${input.issue.externalId}.`,
            createdAt: timestamp,
          });
          return {
            status: "conflict",
            deduplicated: false,
            receipt,
            link: existingLink,
            patch: null,
            conflict,
          };
        }
      }

      const targetTicketId = existingLink?.ticketId ?? input.localTicket?.ticketId ?? null;
      const patch: GitLabInboundTicketPatch = {
        action: targetTicketId ? "update_ticket" : "create_ticket",
        ticketId: targetTicketId,
        title: input.issue.title,
        description: input.issue.description,
        status: channel.config.statusMapping.toInternal[input.issue.state] ?? "todo",
        labels: mapLabelsToInternal(input.issue.labels, channel.config.labelMapping),
      };

      const savedLink = targetTicketId
        ? repository.saveGitLabLink({
            channelId: channel.channelId,
            spaceId: input.spaceId,
            ticketId: targetTicketId,
            externalId: input.issue.externalId,
            externalIid: input.issue.iid,
            externalUrl: input.issue.webUrl,
            localVersion: input.localTicket?.version ?? existingLink?.localVersion ?? 1,
            remoteVersion: input.issue.version,
            lastLocalUpdatedAt:
              input.localTicket?.updatedAt ?? existingLink?.lastLocalUpdatedAt ?? timestamp,
            lastRemoteUpdatedAt: input.issue.updatedAt,
            lastSyncedAt: timestamp,
          })
        : null;

      const receipt = repository.saveReceipt({
        receiptId: nextReceiptId("gl-in", input.deliveryId),
        spaceId: input.spaceId,
        channelId: channel.channelId,
        provider: "gitlab_issues",
        direction: "inbound",
        operation: "gitlab_inbound_sync",
        status: "succeeded",
        deliveryId: input.deliveryId,
        dedupeKey,
        ticketId: targetTicketId,
        externalId: input.issue.externalId,
        externalUrl: input.issue.webUrl,
        externalMessageId: null,
        retryable: false,
        conflict: null,
        errorCode: null,
        errorMessage: null,
        summary: `Applied inbound GitLab issue ${input.issue.externalId} (${patch.action}).`,
        createdAt: timestamp,
      });

      return {
        status: "succeeded",
        deduplicated: false,
        receipt,
        link: savedLink,
        patch,
        conflict: null,
      };
    },

    async sendWeComNotice(input: SendWeComNoticeCommand): Promise<SendWeComNoticeResult> {
      const channel = requireChannel(input.spaceId, input.channelId, "wecom");
      const timestamp = now();
      const dedupeKey = `wecom:outbound:${channel.channelId}:${input.deliveryId}`;
      const safeLinkUrl = input.linkUrl
        ? validateHttpUrl(input.linkUrl, "notice linkUrl")
        : undefined;

      if (!channel.enabled) {
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("wc-out", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "wecom",
          direction: "outbound",
          operation: "wecom_notice",
          status: "channel_disabled",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.relatedTicketId ?? null,
          externalId: input.relatedInspectionId ?? null,
          externalUrl: safeLinkUrl ?? null,
          externalMessageId: null,
          retryable: false,
          conflict: null,
          errorCode: "CHANNEL_DISABLED",
          errorMessage: "WeCom channel is disabled; notice not sent.",
          summary: `Blocked WeCom notice ${input.deliveryId} because channel is disabled.`,
          createdAt: timestamp,
        });
        return {
          status: "channel_disabled",
          deduplicated: false,
          receipt,
          externalMessageId: null,
        };
      }

      if (!channel.config.authorizedNoticesEnabled) {
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("wc-out-blocked", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "wecom",
          direction: "outbound",
          operation: "wecom_notice",
          status: "failed_permanent",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.relatedTicketId ?? null,
          externalId: input.relatedInspectionId ?? null,
          externalUrl: safeLinkUrl ?? null,
          externalMessageId: null,
          retryable: false,
          conflict: null,
          errorCode: "NOTICES_NOT_AUTHORIZED",
          errorMessage: "Authorized notices are disabled on this WeCom channel.",
          summary: `Skipped WeCom notice ${input.deliveryId} because authorized notices are off.`,
          createdAt: timestamp,
        });
        return {
          status: "failed_permanent",
          deduplicated: false,
          receipt,
          externalMessageId: null,
        };
      }

      const previousReceipt = repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = repository.saveReceipt({
          ...previousReceipt,
          receiptId: nextReceiptId("wc-out-dup", input.deliveryId),
          status: "deduplicated",
          summary: `Deduplicated WeCom notice delivery ${input.deliveryId}.`,
          createdAt: timestamp,
        });
        return {
          status: "deduplicated",
          deduplicated: true,
          receipt: dedupReceipt,
          externalMessageId: previousReceipt.externalMessageId,
        };
      }

      if (!options.wecomTransport) {
        throw new ClientError(
          "CONFLICT",
          "WeCom transport is not configured.",
          "WECOM_TRANSPORT_UNAVAILABLE",
        );
      }

      const secrets = collectChannelSecrets(channel);
      const markdown = safeLinkUrl
        ? `**${input.title.trim()}**\n${input.body.trim()}\n[查看详情](${safeLinkUrl})`
        : `**${input.title.trim()}**\n${input.body.trim()}`;

      try {
        const sent = await options.wecomTransport.sendNotice({
          mode: channel.config.mode,
          corpId: channel.config.corpId,
          agentId: channel.config.agentId,
          webhookUrl: channel.config.webhookUrl,
          corpSecret: channel.credentials.corpSecret,
          webhookKey: channel.credentials.webhookKey,
          title: input.title.trim(),
          markdown,
          linkUrl: safeLinkUrl,
          recipientUserIds: input.recipientUserIds,
        });

        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("wc-out", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "wecom",
          direction: "outbound",
          operation: "wecom_notice",
          status: "succeeded",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.relatedTicketId ?? null,
          externalId: input.relatedInspectionId ?? null,
          externalUrl: safeLinkUrl ?? null,
          externalMessageId: sent.messageId,
          retryable: false,
          conflict: null,
          errorCode: null,
          errorMessage: null,
          summary: `Sent WeCom authorized notice (${sent.messageId}).`,
          createdAt: timestamp,
        });
        return {
          status: "succeeded",
          deduplicated: false,
          receipt,
          externalMessageId: sent.messageId,
        };
      } catch (error) {
        const retryable = error instanceof ExternalSyncTransportError ? error.retryable : true;
        const errorCode =
          error instanceof ExternalSyncTransportError ? error.code : "CONNECTION_INTERRUPTED";
        const safeMessage = redactCredentialText(
          error instanceof Error ? error.message : "WeCom notice delivery failed",
          secrets,
        );
        const status: ExternalSyncReceiptStatus = retryable
          ? "failed_retryable"
          : "failed_permanent";
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("wc-out-err", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "wecom",
          direction: "outbound",
          operation: "wecom_notice",
          status,
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: input.relatedTicketId ?? null,
          externalId: input.relatedInspectionId ?? null,
          externalUrl: safeLinkUrl ?? null,
          externalMessageId: null,
          retryable,
          conflict: null,
          errorCode,
          errorMessage: safeMessage,
          summary: `WeCom notice delivery failed (${status}).`,
          createdAt: timestamp,
        });
        return { status, deduplicated: false, receipt, externalMessageId: null };
      }
    },

    ingestWeComInbound(input: IngestWeComInboundCommand): IngestWeComInboundResult {
      const channel = requireChannel(input.spaceId, input.channelId, "wecom");
      const timestamp = now();
      const dedupeKey = `wecom:inbound:${channel.channelId}:${input.externalMessageId}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = repository.saveReceipt({
          receiptId: nextReceiptId("wc-in", input.deliveryId),
          spaceId: input.spaceId,
          channelId: channel.channelId,
          provider: "wecom",
          direction: "inbound",
          operation: "wecom_inbound_ingest",
          status: "channel_disabled",
          deliveryId: input.deliveryId,
          dedupeKey,
          ticketId: null,
          externalId: input.externalMessageId,
          externalUrl: null,
          externalMessageId: input.externalMessageId,
          retryable: false,
          conflict: null,
          errorCode: "CHANNEL_DISABLED",
          errorMessage: "WeCom channel is disabled; inbound message ignored.",
          summary: `Rejected WeCom inbound message ${input.externalMessageId} because channel is disabled.`,
          createdAt: timestamp,
        });
        return { status: "channel_disabled", deduplicated: false, receipt, resolution: null };
      }

      if (
        channel.credentials.callbackToken &&
        input.callbackToken !== channel.credentials.callbackToken
      ) {
        throw new ClientError(
          "FORBIDDEN",
          "Invalid WeCom callback token.",
          "INVALID_CALLBACK_TOKEN",
        );
      }

      const previousReceipt = repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = repository.saveReceipt({
          ...previousReceipt,
          receiptId: nextReceiptId("wc-in-dup", input.deliveryId),
          status: "deduplicated",
          summary: `Deduplicated WeCom inbound message ${input.externalMessageId}.`,
          createdAt: timestamp,
        });
        return {
          status: "deduplicated",
          deduplicated: true,
          receipt: dedupReceipt,
          resolution: previousReceipt.ticketId
            ? {
                kind: "linked_ticket",
                ticketId: previousReceipt.ticketId,
                ticketRef: previousReceipt.externalId ?? previousReceipt.ticketId,
              }
            : null,
        };
      }

      const ref =
        input.explicitTicketRef?.trim().toUpperCase() ||
        extractTicketRef(input.text, channel.config.inboundRouting.ticketRefPattern);
      const matched = ref
        ? input.knownTickets?.find((ticket) => ticket.ticketRef.toUpperCase() === ref)
        : undefined;

      let resolution: WeComInboundResolution;
      let linkedTicketId: string | null = null;
      let summary: string;
      if (matched) {
        linkedTicketId = matched.ticketId;
        resolution = {
          kind: "linked_ticket",
          ticketId: matched.ticketId,
          ticketRef: matched.ticketRef,
        };
        summary = `Linked WeCom message ${input.externalMessageId} to ticket ${matched.ticketRef}.`;
      } else if (channel.config.inboundRouting.autoCreateTriageOnUnmatched) {
        const triageItemId = `triage-${channel.channelId}-${input.externalMessageId}`;
        const queue = channel.config.inboundRouting.defaultTriageQueue ?? "triage";
        const cleanLine =
          input.text.replace(/\s+/g, " ").trim().slice(0, 120) || "WeCom inbound message";
        resolution = {
          kind: "created_triage_item",
          triageItemId,
          queue,
          title: cleanLine,
        };
        summary = `Created triage item ${triageItemId} in queue ${queue} from WeCom message ${input.externalMessageId}.`;
      } else {
        resolution = { kind: "unmatched" };
        summary = `Recorded unmatched WeCom message ${input.externalMessageId}.`;
      }

      const receipt = repository.saveReceipt({
        receiptId: nextReceiptId("wc-in", input.deliveryId),
        spaceId: input.spaceId,
        channelId: channel.channelId,
        provider: "wecom",
        direction: "inbound",
        operation: "wecom_inbound_ingest",
        status: "succeeded",
        deliveryId: input.deliveryId,
        dedupeKey,
        ticketId: linkedTicketId,
        externalId: matched?.ticketRef ?? input.externalMessageId,
        externalUrl: null,
        externalMessageId: input.externalMessageId,
        retryable: false,
        conflict: null,
        errorCode: null,
        errorMessage: null,
        summary,
        createdAt: timestamp,
      });

      return { status: "succeeded", deduplicated: false, receipt, resolution };
    },
  };
}
