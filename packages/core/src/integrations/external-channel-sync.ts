import { ClientError } from "../primitives/client-error.js";
import { createGitLabSyncHandlers } from "./external-channel-gitlab.js";
import type {
  ExternalChannelProvider,
  ExternalChannelSyncEngineOptions,
  ExternalChannelSyncRepository,
  ExternalSyncConflictDetail,
  ExternalSyncDirection,
  ExternalSyncEngineContext,
  ExternalSyncReceipt,
  ExternalSyncReceiptStatus,
  GitLabChannelConfig,
  GitLabCredentials,
  GitLabInboundTicketPatch,
  GitLabIssueLink,
  GitLabIssuePayload,
  GitLabIssueState,
  GitLabRemoteIssue,
  GitLabStatusMapping,
  GitLabSyncTransport,
  IngestWeComInboundCommand,
  IngestWeComInboundResult,
  PublicExternalChannel,
  SendWeComNoticeCommand,
  SendWeComNoticeResult,
  StoredExternalChannel,
  SyncGitLabInboundCommand,
  SyncGitLabInboundResult,
  SyncGitLabOutboundCommand,
  SyncGitLabOutboundResult,
  UpsertExternalChannelCommand,
  WeComChannelConfig,
  WeComCredentials,
  WeComInboundResolution,
  WeComInboundRouting,
  WeComMode,
  WeComSendResult,
  WeComTransport,
} from "./external-channel-types.js";
import {
  createInMemoryExternalSyncRepository,
  createReceiptId,
  DEFAULT_GITLAB_STATUS_MAPPING,
  ExternalSyncTransportError,
  redactCredentialText,
  redactWebhookUrl,
  toPublicExternalChannel,
  validateHttpUrl,
} from "./external-channel-types.js";
import { createWeComSyncHandlers } from "./external-channel-wecom.js";

export type {
  ExternalChannelProvider,
  ExternalChannelSyncEngineOptions,
  ExternalChannelSyncRepository,
  ExternalSyncConflictDetail,
  ExternalSyncDirection,
  ExternalSyncReceipt,
  ExternalSyncReceiptStatus,
  GitLabChannelConfig,
  GitLabCredentials,
  GitLabInboundTicketPatch,
  GitLabIssueLink,
  GitLabIssuePayload,
  GitLabIssueState,
  GitLabRemoteIssue,
  GitLabStatusMapping,
  GitLabSyncTransport,
  IngestWeComInboundCommand,
  IngestWeComInboundResult,
  PublicExternalChannel,
  SendWeComNoticeCommand,
  SendWeComNoticeResult,
  StoredExternalChannel,
  SyncGitLabInboundCommand,
  SyncGitLabInboundResult,
  SyncGitLabOutboundCommand,
  SyncGitLabOutboundResult,
  UpsertExternalChannelCommand,
  WeComChannelConfig,
  WeComCredentials,
  WeComInboundResolution,
  WeComInboundRouting,
  WeComMode,
  WeComSendResult,
  WeComTransport,
};
export {
  createInMemoryExternalSyncRepository,
  DEFAULT_GITLAB_STATUS_MAPPING,
  ExternalSyncTransportError,
  redactCredentialText,
  redactWebhookUrl,
  toPublicExternalChannel,
};

export function createExternalChannelSyncEngine(options: ExternalChannelSyncEngineOptions = {}) {
  const repository = options.repository ?? createInMemoryExternalSyncRepository();
  const now = options.now ?? (() => new Date().toISOString());
  let receiptSequence = 0;

  function nextReceiptId(prefix: string, deliveryId: string): string {
    receiptSequence += 1;
    return createReceiptId(prefix, deliveryId, receiptSequence);
  }

  async function requireChannel<P extends ExternalChannelProvider>(
    spaceId: string,
    channelId: string,
    provider: P,
  ): Promise<Extract<StoredExternalChannel, { provider: P }>> {
    const found = await repository.getChannel(spaceId, channelId);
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

  const ctx: ExternalSyncEngineContext = {
    repository,
    options,
    now,
    nextReceiptId,
    requireChannel,
  };
  const gitlabHandlers = createGitLabSyncHandlers(ctx);
  const wecomHandlers = createWeComSyncHandlers(ctx);

  return {
    repository,

    async listChannels(spaceId: string): Promise<PublicExternalChannel[]> {
      return (await repository.listChannels(spaceId)).map(toPublicExternalChannel);
    },

    async listReceipts(
      spaceId: string,
      filter?: Parameters<ExternalChannelSyncRepository["listReceipts"]>[1],
    ): Promise<ExternalSyncReceipt[]> {
      return await repository.listReceipts(spaceId, filter);
    },

    async upsertChannel(input: UpsertExternalChannelCommand): Promise<PublicExternalChannel> {
      const timestamp = now();
      const existing = await repository.getChannel(input.spaceId, input.channelId);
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
        return toPublicExternalChannel(await repository.saveChannel(stored));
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
      return toPublicExternalChannel(await repository.saveChannel(stored));
    },

    async disableChannel(spaceId: string, channelId: string): Promise<PublicExternalChannel> {
      const existing = await repository.getChannel(spaceId, channelId);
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
      return toPublicExternalChannel(await repository.saveChannel(updated));
    },

    ...gitlabHandlers,
    ...wecomHandlers,
  };
}
