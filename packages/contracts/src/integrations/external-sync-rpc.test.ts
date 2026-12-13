import { describe, expect, it } from "vitest";
import {
  DisableExternalChannelInput,
  ExternalSyncReceiptSchema,
  externalSyncRpc,
  IngestInboundEventInput,
  IngestInboundEventOutputSchema,
  ListExternalChannelsInput,
  ListExternalSyncReceiptsInput,
  PublicExternalChannelSchema,
  SendWeComNoticeInput,
  SyncGitLabIssueInput,
  UpsertExternalChannelInput,
} from "./external-sync-rpc.js";

describe("externalSyncRpc contracts", () => {
  it("exposes the seven required procedures under externalSync", () => {
    expect(Object.keys(externalSyncRpc.externalSync).sort()).toEqual([
      "disableChannel",
      "ingestInboundEvent",
      "listChannels",
      "listReceipts",
      "sendWeComNotice",
      "syncGitLabIssue",
      "upsertChannel",
    ]);
  });

  it("validates GitLab and WeCom channel upserts and rejects unsafe URLs or extra fields", () => {
    const validGitLab = UpsertExternalChannelInput.parse({
      channelId: "ch-gitlab",
      provider: "gitlab_issues",
      name: "GitLab Primary",
      config: {
        baseUrl: "https://gitlab.example.com",
        projectId: "group/project",
        statusMapping: {
          toExternal: { doing: "opened", done: "closed" },
          toInternal: { opened: "todo", closed: "done" },
        },
        labelMapping: { urgent: "priority::high" },
      },
      credentials: {
        accessToken: "glpat-token",
        webhookSecret: "whsec-token",
      },
    });
    expect(validGitLab.provider).toBe("gitlab_issues");

    const validWeCom = UpsertExternalChannelInput.parse({
      channelId: "ch-wecom",
      provider: "wecom",
      name: "WeCom Alerts",
      config: {
        mode: "webhook",
        webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc",
        authorizedNoticesEnabled: true,
        inboundRouting: {
          defaultTriageQueue: "ops",
          autoCreateTriageOnUnmatched: true,
        },
      },
      credentials: {
        webhookKey: "abc",
        callbackToken: "cb-secret",
      },
    });
    expect(validWeCom.provider).toBe("wecom");

    // Reject embedded credentials in URL.
    expect(() =>
      UpsertExternalChannelInput.parse({
        channelId: "ch-gitlab",
        provider: "gitlab_issues",
        name: "Bad URL",
        config: {
          baseUrl: "https://user:pass@gitlab.example.com",
          projectId: "group/project",
        },
      }),
    ).toThrow();

    // Reject non-http(s) protocol.
    expect(() =>
      UpsertExternalChannelInput.parse({
        channelId: "ch-gitlab",
        provider: "gitlab_issues",
        name: "Bad Protocol",
        config: {
          baseUrl: "javascript:alert(1)",
          projectId: "group/project",
        },
      }),
    ).toThrow();

    // Reject unknown fields on strict object.
    expect(() =>
      UpsertExternalChannelInput.parse({
        channelId: "ch-gitlab",
        provider: "gitlab_issues",
        name: "Extra Field",
        config: {
          baseUrl: "https://gitlab.example.com",
          projectId: "group/project",
        },
        extraFlag: true,
      }),
    ).toThrow();
  });

  it("prevents plaintext secrets from passing PublicExternalChannelSchema", () => {
    const validPublicGitLab = PublicExternalChannelSchema.parse({
      channelId: "ch-gitlab",
      spaceId: "space-1",
      provider: "gitlab_issues",
      name: "GitLab Primary",
      enabled: true,
      disabledAt: null,
      config: {
        baseUrl: "https://gitlab.example.com",
        projectId: "group/project",
        statusMapping: {
          toExternal: { todo: "opened" },
          toInternal: { opened: "todo", closed: "done" },
        },
        labelMapping: {},
      },
      hasAccessToken: true,
      hasWebhookSecret: true,
      createdAt: "2026-12-13T08:00:00.000Z",
      updatedAt: "2026-12-13T08:00:00.000Z",
    });
    expect(validPublicGitLab.provider).toBe("gitlab_issues");

    // Strict output schema must reject plaintext credential fields.
    expect(() =>
      PublicExternalChannelSchema.parse({
        ...validPublicGitLab,
        accessToken: "glpat-leaked",
      }),
    ).toThrow();

    expect(() =>
      PublicExternalChannelSchema.parse({
        channelId: "ch-wecom",
        spaceId: "space-1",
        provider: "wecom",
        name: "WeCom",
        enabled: true,
        disabledAt: null,
        config: {
          mode: "app",
          corpId: "ww123",
          agentId: "100001",
          authorizedNoticesEnabled: true,
          inboundRouting: { autoCreateTriageOnUnmatched: true },
        },
        hasCorpSecret: true,
        hasWebhookKey: false,
        hasCallbackToken: true,
        corpSecret: "plaintext-secret",
        createdAt: "2026-12-13T08:00:00.000Z",
        updatedAt: "2026-12-13T08:00:00.000Z",
      }),
    ).toThrow();
  });

  it("validates sync, notice, inbound ingestion, disable, and receipt filter schemas", () => {
    expect(ListExternalChannelsInput.parse({ provider: "wecom" })).toEqual({ provider: "wecom" });
    expect(DisableExternalChannelInput.parse({ channelId: "ch-1" })).toEqual({ channelId: "ch-1" });
    expect(
      ListExternalSyncReceiptsInput.parse({
        channelId: "ch-1",
        provider: "gitlab_issues",
        status: "failed_retryable",
        limit: 20,
      }),
    ).toMatchObject({ status: "failed_retryable", limit: 20 });

    expect(() =>
      ListExternalSyncReceiptsInput.parse({
        status: "unknown_status",
      }),
    ).toThrow();

    const syncInput = SyncGitLabIssueInput.parse({
      channelId: "ch-gitlab",
      deliveryId: "deliv-1",
      ticket: {
        ticketId: "ticket-1",
        title: "Fix queue",
        description: "Details",
        status: "todo",
        labels: ["ops"],
        version: 1,
        updatedAt: "2026-12-13T08:00:00.000Z",
      },
    });
    expect(syncInput.ticket.ticketId).toBe("ticket-1");

    const noticeInput = SendWeComNoticeInput.parse({
      channelId: "ch-wecom",
      deliveryId: "notice-1",
      title: "Inspection ready",
      body: "Review findings",
      linkUrl: "https://app.rakazo.local/tickets/ticket-1",
      relatedTicketId: "ticket-1",
    });
    expect(noticeInput.relatedTicketId).toBe("ticket-1");

    const inboundGitLab = IngestInboundEventInput.parse({
      provider: "gitlab_issues",
      channelId: "ch-gitlab",
      deliveryId: "in-1",
      issue: {
        externalId: "gl-1",
        iid: 1,
        webUrl: "https://gitlab.example.com/ops/app/-/issues/1",
        title: "Remote issue",
        description: "",
        state: "opened",
        labels: ["bug"],
        version: 1,
        updatedAt: "2026-12-13T08:00:00.000Z",
      },
    });
    expect(inboundGitLab.provider).toBe("gitlab_issues");

    const inboundWeCom = IngestInboundEventInput.parse({
      provider: "wecom",
      channelId: "ch-wecom",
      deliveryId: "in-2",
      externalMessageId: "msg-1",
      senderExternalId: "user-1",
      text: "Check OPS-10",
      knownTickets: [{ ticketId: "ticket-10", ticketRef: "OPS-10" }],
    });
    expect(inboundWeCom.provider).toBe("wecom");

    const receipt = ExternalSyncReceiptSchema.parse({
      receiptId: "rcpt-1",
      spaceId: "space-1",
      channelId: "ch-wecom",
      provider: "wecom",
      direction: "inbound",
      operation: "wecom_inbound_ingest",
      status: "succeeded",
      deliveryId: "in-2",
      dedupeKey: "wecom:inbound:ch-wecom:msg-1:in-2",
      ticketId: "ticket-10",
      externalId: "OPS-10",
      externalUrl: null,
      externalMessageId: "msg-1",
      retryable: false,
      conflict: null,
      errorCode: null,
      errorMessage: null,
      summary: "Linked WeCom message msg-1 to ticket OPS-10.",
      createdAt: "2026-12-13T08:00:00.000Z",
    });

    const output = IngestInboundEventOutputSchema.parse({
      provider: "wecom",
      status: "succeeded",
      deduplicated: false,
      receipt,
      resolution: {
        kind: "linked_ticket",
        ticketId: "ticket-10",
        ticketRef: "OPS-10",
      },
    });
    expect(output.provider).toBe("wecom");
  });
});
