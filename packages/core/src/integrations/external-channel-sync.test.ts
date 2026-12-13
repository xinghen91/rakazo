import { describe, expect, it, vi } from "vitest";
import type {
  GitLabRemoteIssue,
  GitLabSyncTransport,
  WeComTransport,
} from "./external-channel-sync.js";
import {
  createExternalChannelSyncEngine,
  createInMemoryExternalSyncRepository,
  ExternalSyncTransportError,
} from "./external-channel-sync.js";

function createClock(startIso = "2026-12-13T08:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const iso = new Date(ms).toISOString();
    ms += 1000;
    return iso;
  };
}

function createMockGitLabTransport(initialRemote?: GitLabRemoteIssue) {
  let currentRemote: GitLabRemoteIssue | null = initialRemote
    ? structuredClone(initialRemote)
    : null;

  const createIssue = vi.fn<GitLabSyncTransport["createIssue"]>(
    async ({ baseUrl, projectId, payload }) => {
      const created: GitLabRemoteIssue = {
        externalId: "gl-issue-501",
        iid: 501,
        webUrl: `${baseUrl}/${projectId}/-/issues/501`,
        title: payload.title,
        description: payload.description,
        state: payload.state,
        labels: [...payload.labels],
        updatedAt: "2026-12-13T08:01:00.000Z",
        version: 1,
      };
      currentRemote = structuredClone(created);
      return created;
    },
  );

  const updateIssue = vi.fn<GitLabSyncTransport["updateIssue"]>(
    async ({ baseUrl, projectId, externalId, iid, payload }) => {
      const nextVersion = (currentRemote?.version ?? 1) + 1;
      const updated: GitLabRemoteIssue = {
        externalId,
        iid: iid ?? currentRemote?.iid ?? 501,
        webUrl: currentRemote?.webUrl ?? `${baseUrl}/${projectId}/-/issues/${iid ?? 501}`,
        title: payload.title,
        description: payload.description,
        state: payload.state,
        labels: [...payload.labels],
        updatedAt: `2026-12-13T08:0${nextVersion}:00.000Z`,
        version: nextVersion,
      };
      currentRemote = structuredClone(updated);
      return updated;
    },
  );

  const fetchIssue = vi.fn<NonNullable<GitLabSyncTransport["fetchIssue"]>>(async () => {
    return currentRemote ? structuredClone(currentRemote) : null;
  });

  return {
    transport: { createIssue, updateIssue, fetchIssue } satisfies GitLabSyncTransport,
    setRemote(remote: GitLabRemoteIssue | null) {
      currentRemote = remote ? structuredClone(remote) : null;
    },
    createIssue,
    updateIssue,
    fetchIssue,
  };
}

function createMockWeComTransport() {
  let seq = 0;
  const sendNotice = vi.fn<WeComTransport["sendNotice"]>(async () => {
    seq += 1;
    return {
      messageId: `wc-msg-${seq}`,
      deliveredAt: "2026-12-13T09:00:00.000Z",
    };
  });
  return {
    transport: { sendNotice } satisfies WeComTransport,
    sendNotice,
  };
}

describe("external-channel-sync core engine", () => {
  it("supports bidirectional GitLab Issues sync with status/label mapping and deduplication", async () => {
    const gitlab = createMockGitLabTransport();
    const engine = createExternalChannelSyncEngine({
      repository: createInMemoryExternalSyncRepository(),
      gitlabTransport: gitlab.transport,
      now: createClock(),
    });

    const channel = await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      provider: "gitlab_issues",
      name: "Core GitLab Issues",
      config: {
        baseUrl: "https://gitlab.example.com/",
        projectId: "ops/platform",
        statusMapping: {
          toExternal: { in_progress: "opened", resolved: "closed" },
          toInternal: { opened: "in_progress", closed: "resolved" },
        },
        labelMapping: {
          sev1: "priority::critical",
          inspection: "source::inspection",
        },
      },
      credentials: {
        accessToken: "glpat-super-secret-token-1234",
        webhookSecret: "whsec-gitlab-9999",
      },
    });

    expect(channel.provider).toBe("gitlab_issues");
    expect(channel.enabled).toBe(true);
    if (channel.provider === "gitlab_issues") {
      expect(channel.config.baseUrl).toBe("https://gitlab.example.com");
      expect(channel.hasAccessToken).toBe(true);
      expect(channel.hasWebhookSecret).toBe(true);
    }
    expect(JSON.stringify(channel)).not.toContain("glpat-super-secret-token-1234");
    expect(JSON.stringify(channel)).not.toContain("whsec-gitlab-9999");

    const outboundCreate = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-out-1",
      ticket: {
        ticketId: "ticket-100",
        title: "Investigate queue latency spike",
        description: "P99 exceeded 2s on worker pool A",
        status: "in_progress",
        labels: ["sev1", "inspection", "backend"],
        version: 1,
        updatedAt: "2026-12-13T08:00:30.000Z",
      },
    });

    expect(outboundCreate.status).toBe("succeeded");
    expect(outboundCreate.deduplicated).toBe(false);
    expect(outboundCreate.link?.externalId).toBe("gl-issue-501");
    expect(gitlab.createIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: "https://gitlab.example.com",
        projectId: "ops/platform",
        accessToken: "glpat-super-secret-token-1234",
        payload: expect.objectContaining({
          state: "opened",
          labels: ["priority::critical", "source::inspection", "backend"],
        }),
      }),
    );

    // Duplicate replay of the initial create delivery must deduplicate without calling GitLab again.
    const duplicateCreate = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-out-1",
      ticket: {
        ticketId: "ticket-100",
        title: "Investigate queue latency spike",
        description: "P99 exceeded 2s on worker pool A",
        status: "in_progress",
        labels: ["sev1", "inspection", "backend"],
        version: 1,
        updatedAt: "2026-12-13T08:00:30.000Z",
      },
    });
    expect(duplicateCreate.status).toBe("deduplicated");
    expect(duplicateCreate.deduplicated).toBe(true);
    expect(gitlab.createIssue).toHaveBeenCalledTimes(1);
    expect(gitlab.updateIssue).toHaveBeenCalledTimes(0);

    // Inbound webhook update from GitLab closes the issue and maps labels back to internal names.
    const inboundUpdate = await engine.syncGitLabInbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-in-1",
      webhookToken: "whsec-gitlab-9999",
      issue: {
        externalId: "gl-issue-501",
        iid: 501,
        webUrl: "https://gitlab.example.com/ops/platform/-/issues/501",
        title: "Investigate queue latency spike (fixed)",
        description: "Increased consumer concurrency and drained backlog.",
        state: "closed",
        labels: ["priority::critical", "verified"],
        version: 2,
        updatedAt: "2026-12-13T08:05:00.000Z",
      },
      localTicket: {
        ticketId: "ticket-100",
        version: 1,
        updatedAt: "2026-12-13T08:00:30.000Z",
      },
    });

    expect(inboundUpdate.status).toBe("succeeded");
    expect(inboundUpdate.conflict).toBeNull();
    expect(inboundUpdate.patch).toEqual({
      action: "update_ticket",
      ticketId: "ticket-100",
      title: "Investigate queue latency spike (fixed)",
      description: "Increased consumer concurrency and drained backlog.",
      status: "resolved",
      labels: ["sev1", "verified"],
    });
    expect(inboundUpdate.link?.remoteVersion).toBe(2);

    // Replaying the same inbound webhook delivery deduplicates cleanly.
    const duplicateInbound = await engine.syncGitLabInbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-in-1",
      webhookToken: "whsec-gitlab-9999",
      issue: {
        externalId: "gl-issue-501",
        iid: 501,
        webUrl: "https://gitlab.example.com/ops/platform/-/issues/501",
        title: "Investigate queue latency spike (fixed)",
        description: "Increased consumer concurrency and drained backlog.",
        state: "closed",
        labels: ["priority::critical", "verified"],
        version: 2,
        updatedAt: "2026-12-13T08:05:00.000Z",
      },
      localTicket: {
        ticketId: "ticket-100",
        version: 1,
        updatedAt: "2026-12-13T08:00:30.000Z",
      },
    });
    expect(duplicateInbound.status).toBe("deduplicated");
    expect(duplicateInbound.deduplicated).toBe(true);
    expect(duplicateInbound.patch).toBeNull();

    // Reject invalid webhook secret.
    await expect(
      engine.syncGitLabInbound({
        spaceId: "space-1",
        channelId: "ch-gitlab",
        deliveryId: "deliv-in-bad-token",
        webhookToken: "wrong-secret",
        issue: {
          externalId: "gl-issue-501",
          iid: 501,
          webUrl: "https://gitlab.example.com/ops/platform/-/issues/501",
          title: "Tampered",
          description: "",
          state: "opened",
          labels: [],
          version: 3,
          updatedAt: "2026-12-13T08:06:00.000Z",
        },
      }),
    ).rejects.toThrowError(/Invalid GitLab webhook secret token/);
  });

  it("detects remote and bidirectional concurrent modification conflicts without overwriting", async () => {
    const gitlab = createMockGitLabTransport();
    const engine = createExternalChannelSyncEngine({
      gitlabTransport: gitlab.transport,
      now: createClock(),
    });

    await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      provider: "gitlab_issues",
      name: "GitLab Conflicts",
      config: { baseUrl: "https://gitlab.example.com", projectId: "ops/app" },
    });

    await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-init",
      ticket: {
        ticketId: "ticket-200",
        title: "Initial title",
        description: "Initial body",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T08:00:00.000Z",
      },
    });

    // Remote GitLab issue advances to version 2 independently.
    gitlab.setRemote({
      externalId: "gl-issue-501",
      iid: 501,
      webUrl: "https://gitlab.example.com/ops/app/-/issues/501",
      title: "Edited directly on GitLab",
      description: "Remote team updated scope",
      state: "opened",
      labels: ["remote-edit"],
      updatedAt: "2026-12-13T08:05:00.000Z",
      version: 2,
    });

    const outboundConflict = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-out-conflict",
      ticket: {
        ticketId: "ticket-200",
        title: "Local conflicting edit",
        description: "Should not overwrite remote",
        status: "doing",
        labels: ["local-edit"],
        version: 2,
        updatedAt: "2026-12-13T08:04:00.000Z",
      },
    });

    expect(outboundConflict.status).toBe("conflict");
    expect(outboundConflict.conflict).toMatchObject({
      reason: "remote_modified",
      ticketId: "ticket-200",
      externalId: "gl-issue-501",
      localVersion: 2,
      remoteVersion: 2,
    });
    expect(gitlab.updateIssue).not.toHaveBeenCalled();

    // Bidirectional inbound conflict: both local ticket and remote issue changed since last sync.
    const inboundConflict = await engine.syncGitLabInbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-in-conflict",
      issue: {
        externalId: "gl-issue-501",
        iid: 501,
        webUrl: "https://gitlab.example.com/ops/app/-/issues/501",
        title: "Edited directly on GitLab",
        description: "Remote team updated scope",
        state: "opened",
        labels: ["remote-edit"],
        version: 2,
        updatedAt: "2026-12-13T08:05:00.000Z",
      },
      localTicket: {
        ticketId: "ticket-200",
        version: 2,
        updatedAt: "2026-12-13T08:04:00.000Z",
      },
    });

    expect(inboundConflict.status).toBe("conflict");
    expect(inboundConflict.patch).toBeNull();
    expect(inboundConflict.conflict).toMatchObject({
      reason: "concurrent_modification",
      ticketId: "ticket-200",
      externalId: "gl-issue-501",
      localVersion: 2,
      remoteVersion: 2,
    });

    const conflictReceipts = await engine.listReceipts("space-1", { status: "conflict" });
    expect(conflictReceipts).toHaveLength(2);
  });

  it("records failed_retryable receipts on connection interruption, redacts secrets, and allows safe retry", async () => {
    const gitlab = createMockGitLabTransport();
    const accessToken = "glpat-secret-token-leak-check";
    gitlab.createIssue.mockRejectedValueOnce(
      new ExternalSyncTransportError(
        `ECONNRESET while calling GitLab with Bearer ${accessToken} and private_token=${accessToken}`,
        { code: "ECONNRESET", retryable: true },
      ),
    );

    const engine = createExternalChannelSyncEngine({
      gitlabTransport: gitlab.transport,
      now: createClock(),
    });

    await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      provider: "gitlab_issues",
      name: "GitLab Flaky",
      config: { baseUrl: "https://gitlab.example.com", projectId: "ops/app" },
      credentials: { accessToken },
    });

    const failed = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-retry-1",
      ticket: {
        ticketId: "ticket-300",
        title: "Retryable network error test",
        description: "Should fail once then succeed",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T08:10:00.000Z",
      },
    });

    expect(failed.status).toBe("failed_retryable");
    expect(failed.receipt.retryable).toBe(true);
    expect(failed.receipt.errorCode).toBe("ECONNRESET");
    expect(failed.receipt.errorMessage).toContain("[REDACTED]");
    expect(failed.receipt.errorMessage).not.toContain(accessToken);

    // Retrying with the exact same deliveryId is allowed after a retryable failure.
    const retried = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "deliv-retry-1",
      ticket: {
        ticketId: "ticket-300",
        title: "Retryable network error test",
        description: "Should fail once then succeed",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T08:10:00.000Z",
      },
    });

    expect(retried.status).toBe("succeeded");
    expect(retried.deduplicated).toBe(false);
    expect(retried.link?.externalId).toBe("gl-issue-501");
  });

  it("sends WeCom authorized notices, links/triages inbound callbacks, and redacts credentials", async () => {
    const wecom = createMockWeComTransport();
    const engine = createExternalChannelSyncEngine({
      wecomTransport: wecom.transport,
      now: createClock(),
    });

    const webhookKey = "wecom-secret-key-xyz";
    const callbackToken = "wecom-cb-token-777";
    const channel = await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-wecom",
      provider: "wecom",
      name: "Ops WeCom Bot",
      config: {
        mode: "webhook",
        webhookUrl: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${webhookKey}`,
        authorizedNoticesEnabled: true,
        inboundRouting: {
          defaultTriageQueue: "ops-triage",
          autoCreateTriageOnUnmatched: true,
        },
      },
      credentials: {
        webhookKey,
        callbackToken,
      },
    });

    expect(channel.provider).toBe("wecom");
    if (channel.provider === "wecom") {
      expect(channel.config.webhookUrl).toBe(
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=REDACTED",
      );
      expect(channel.hasWebhookKey).toBe(true);
      expect(channel.hasCallbackToken).toBe(true);
    }
    expect(JSON.stringify(channel)).not.toContain(webhookKey);
    expect(JSON.stringify(channel)).not.toContain(callbackToken);

    const notice = await engine.sendWeComNotice({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-notice-1",
      title: "Nightly inspection completed",
      body: "Found 1 high-priority anomaly requiring review.",
      linkUrl: "https://app.rakazo.local/inspections/insp-42",
      relatedTicketId: "ticket-400",
      relatedInspectionId: "insp-42",
    });

    expect(notice.status).toBe("succeeded");
    expect(notice.externalMessageId).toBe("wc-msg-1");
    expect(notice.receipt.externalUrl).toBe("https://app.rakazo.local/inspections/insp-42");
    expect(wecom.sendNotice).toHaveBeenCalledTimes(1);

    const duplicateNotice = await engine.sendWeComNotice({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-notice-1",
      title: "Nightly inspection completed",
      body: "Found 1 high-priority anomaly requiring review.",
      linkUrl: "https://app.rakazo.local/inspections/insp-42",
      relatedTicketId: "ticket-400",
      relatedInspectionId: "insp-42",
    });
    expect(duplicateNotice.status).toBe("deduplicated");
    expect(duplicateNotice.externalMessageId).toBe("wc-msg-1");
    expect(wecom.sendNotice).toHaveBeenCalledTimes(1);

    // Inbound WeCom callback extracts ticket reference and links to known ticket.
    const linkedInbound = await engine.ingestWeComInbound({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-in-1",
      callbackToken,
      externalMessageId: "ext-msg-100",
      senderExternalId: "wx-user-alice",
      text: "Please check OPS-400 asap, customer confirmed the fix.",
      knownTickets: [{ ticketId: "ticket-400", ticketRef: "OPS-400" }],
    });

    expect(linkedInbound.status).toBe("succeeded");
    expect(linkedInbound.resolution).toEqual({
      kind: "linked_ticket",
      ticketId: "ticket-400",
      ticketRef: "OPS-400",
    });
    expect(linkedInbound.receipt.ticketId).toBe("ticket-400");

    // Duplicate inbound WeCom message deduplicates and retains linked ticket info.
    const duplicateInbound = await engine.ingestWeComInbound({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-in-1",
      callbackToken,
      externalMessageId: "ext-msg-100",
      senderExternalId: "wx-user-alice",
      text: "Please check OPS-400 asap, customer confirmed the fix.",
      knownTickets: [{ ticketId: "ticket-400", ticketRef: "OPS-400" }],
    });
    expect(duplicateInbound.status).toBe("deduplicated");
    expect(duplicateInbound.deduplicated).toBe(true);
    expect(duplicateInbound.resolution).toEqual({
      kind: "linked_ticket",
      ticketId: "ticket-400",
      ticketRef: "OPS-400",
    });

    // Unmatched WeCom inbound message creates a triage item.
    const triageInbound = await engine.ingestWeComInbound({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-in-2",
      callbackToken,
      externalMessageId: "ext-msg-101",
      senderExternalId: "wx-user-bob",
      text: "Warehouse scanner offline on dock 3",
      knownTickets: [{ ticketId: "ticket-400", ticketRef: "OPS-400" }],
    });
    expect(triageInbound.status).toBe("succeeded");
    expect(triageInbound.resolution).toEqual({
      kind: "created_triage_item",
      triageItemId: "triage-ch-wecom-ext-msg-101",
      queue: "ops-triage",
      title: "Warehouse scanner offline on dock 3",
    });

    // Connection interruption during WeCom notice redacts webhook key from receipt.
    wecom.sendNotice.mockRejectedValueOnce(
      new ExternalSyncTransportError(
        `Socket hang up for https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${webhookKey}`,
        { code: "SOCKET_HANGUP", retryable: true },
      ),
    );
    const failedNotice = await engine.sendWeComNotice({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "wc-notice-err-1",
      title: "Alert",
      body: "Retryable outage",
    });
    expect(failedNotice.status).toBe("failed_retryable");
    expect(failedNotice.receipt.errorMessage).not.toContain(webhookKey);
    expect(failedNotice.receipt.errorMessage).toContain("[REDACTED]");
  });

  it("blocks outbound and inbound sync with channel_disabled receipts once a channel is disabled", async () => {
    const gitlab = createMockGitLabTransport();
    const wecom = createMockWeComTransport();
    const engine = createExternalChannelSyncEngine({
      gitlabTransport: gitlab.transport,
      wecomTransport: wecom.transport,
      now: createClock(),
    });

    await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      provider: "gitlab_issues",
      name: "GitLab Disable Test",
      config: { baseUrl: "https://gitlab.example.com", projectId: "ops/app" },
    });
    await engine.upsertChannel({
      spaceId: "space-1",
      channelId: "ch-wecom",
      provider: "wecom",
      name: "WeCom Disable Test",
      config: { mode: "app", corpId: "ww12345", agentId: "1000002" },
      credentials: { corpSecret: "corp-secret-000" },
    });

    const disabledGitLab = await engine.disableChannel("space-1", "ch-gitlab");
    const disabledWeCom = await engine.disableChannel("space-1", "ch-wecom");
    expect(disabledGitLab.enabled).toBe(false);
    expect(disabledGitLab.disabledAt).not.toBeNull();
    expect(disabledWeCom.enabled).toBe(false);
    expect(JSON.stringify(disabledWeCom)).not.toContain("corp-secret-000");

    const glOut = await engine.syncGitLabOutbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "dis-gl-out",
      ticket: {
        ticketId: "ticket-9",
        title: "Blocked",
        description: "",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T08:00:00.000Z",
      },
    });
    expect(glOut.status).toBe("channel_disabled");
    expect(gitlab.createIssue).not.toHaveBeenCalled();

    const glIn = await engine.syncGitLabInbound({
      spaceId: "space-1",
      channelId: "ch-gitlab",
      deliveryId: "dis-gl-in",
      issue: {
        externalId: "gl-9",
        iid: 9,
        webUrl: "https://gitlab.example.com/ops/app/-/issues/9",
        title: "Blocked inbound",
        description: "",
        state: "opened",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T08:00:00.000Z",
      },
    });
    expect(glIn.status).toBe("channel_disabled");
    expect(glIn.patch).toBeNull();

    const wcOut = await engine.sendWeComNotice({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "dis-wc-out",
      title: "Blocked notice",
      body: "Should not send",
    });
    expect(wcOut.status).toBe("channel_disabled");
    expect(wecom.sendNotice).not.toHaveBeenCalled();

    const wcIn = await engine.ingestWeComInbound({
      spaceId: "space-1",
      channelId: "ch-wecom",
      deliveryId: "dis-wc-in",
      externalMessageId: "msg-dis-1",
      senderExternalId: "wx-user",
      text: "Blocked inbound",
    });
    expect(wcIn.status).toBe("channel_disabled");
    expect(wcIn.resolution).toBeNull();

    const disabledReceipts = await engine.listReceipts("space-1", { status: "channel_disabled" });
    expect(disabledReceipts).toHaveLength(4);
  });
});
