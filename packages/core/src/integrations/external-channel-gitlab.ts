import { ClientError } from "../primitives/client-error.js";
import type {
  ExternalSyncConflictDetail,
  ExternalSyncEngineContext,
  ExternalSyncReceiptStatus,
  GitLabInboundTicketPatch,
  GitLabIssuePayload,
  SyncGitLabInboundCommand,
  SyncGitLabInboundResult,
  SyncGitLabOutboundCommand,
  SyncGitLabOutboundResult,
} from "./external-channel-types.js";
import {
  collectChannelSecrets,
  ExternalSyncTransportError,
  mapLabelsToExternal,
  mapLabelsToInternal,
  parseTimestampMs,
  redactCredentialText,
} from "./external-channel-types.js";

export function createGitLabSyncHandlers(ctx: ExternalSyncEngineContext) {
  const { repository, options, now, nextReceiptId, requireChannel } = ctx;
  return {
    async syncGitLabOutbound(input: SyncGitLabOutboundCommand): Promise<SyncGitLabOutboundResult> {
      const channel = await requireChannel(input.spaceId, input.channelId, "gitlab_issues");
      const timestamp = now();
      parseTimestampMs(input.ticket.updatedAt, "ticket.updatedAt");
      const existingLink =
        (await repository.getGitLabLinkByTicket(
          input.spaceId,
          input.channelId,
          input.ticket.ticketId,
        )) ??
        (input.externalId
          ? await repository.getGitLabLinkByExternalId(
              input.spaceId,
              input.channelId,
              input.externalId,
            )
          : null);
      const externalKey = existingLink?.externalId ?? input.externalId ?? input.ticket.ticketId;
      const dedupeKey = `gitlab:outbound:${channel.channelId}:${externalKey}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = await repository.saveReceipt({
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

      const previousReceipt = await repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = await repository.saveReceipt({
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
            const receipt = await repository.saveReceipt({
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
              const receipt = await repository.saveReceipt({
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

        const savedLink = await repository.saveGitLabLink({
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
        const receipt = await repository.saveReceipt({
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
        const receipt = await repository.saveReceipt({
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

    async syncGitLabInbound(input: SyncGitLabInboundCommand): Promise<SyncGitLabInboundResult> {
      const channel = await requireChannel(input.spaceId, input.channelId, "gitlab_issues");
      const timestamp = now();
      parseTimestampMs(input.issue.updatedAt, "issue.updatedAt");
      const existingLink = await repository.getGitLabLinkByExternalId(
        input.spaceId,
        input.channelId,
        input.issue.externalId,
      );
      const dedupeKey = `gitlab:inbound:${channel.channelId}:${input.issue.externalId}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = await repository.saveReceipt({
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

      const previousReceipt = await repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = await repository.saveReceipt({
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
          const receipt = await repository.saveReceipt({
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
        ? await repository.saveGitLabLink({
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

      const receipt = await repository.saveReceipt({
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
  };
}
