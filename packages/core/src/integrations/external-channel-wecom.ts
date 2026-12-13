import { ClientError } from "../primitives/client-error.js";
import type {
  ExternalSyncEngineContext,
  ExternalSyncReceiptStatus,
  IngestWeComInboundCommand,
  IngestWeComInboundResult,
  SendWeComNoticeCommand,
  SendWeComNoticeResult,
  WeComInboundResolution,
} from "./external-channel-types.js";
import {
  collectChannelSecrets,
  ExternalSyncTransportError,
  extractTicketRef,
  redactCredentialText,
  validateHttpUrl,
} from "./external-channel-types.js";

export function createWeComSyncHandlers(ctx: ExternalSyncEngineContext) {
  const { repository, options, now, nextReceiptId, requireChannel } = ctx;
  return {
    async sendWeComNotice(input: SendWeComNoticeCommand): Promise<SendWeComNoticeResult> {
      const channel = await requireChannel(input.spaceId, input.channelId, "wecom");
      const timestamp = now();
      const dedupeKey = `wecom:outbound:${channel.channelId}:${input.deliveryId}`;
      const safeLinkUrl = input.linkUrl
        ? validateHttpUrl(input.linkUrl, "notice linkUrl")
        : undefined;

      if (!channel.enabled) {
        const receipt = await repository.saveReceipt({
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
        const receipt = await repository.saveReceipt({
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

      const previousReceipt = await repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = await repository.saveReceipt({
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

        const receipt = await repository.saveReceipt({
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
        const receipt = await repository.saveReceipt({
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

    async ingestWeComInbound(input: IngestWeComInboundCommand): Promise<IngestWeComInboundResult> {
      const channel = await requireChannel(input.spaceId, input.channelId, "wecom");
      const timestamp = now();
      const dedupeKey = `wecom:inbound:${channel.channelId}:${input.externalMessageId}:${input.deliveryId}`;

      if (!channel.enabled) {
        const receipt = await repository.saveReceipt({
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

      const previousReceipt = await repository.findReceiptByDedupeKey(input.spaceId, dedupeKey);
      if (previousReceipt) {
        const dedupReceipt = await repository.saveReceipt({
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

      const receipt = await repository.saveReceipt({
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
