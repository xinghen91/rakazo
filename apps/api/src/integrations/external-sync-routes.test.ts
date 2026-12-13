import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { externalSyncRpc } from "../../../../packages/contracts/src/integrations/external-sync-rpc.js";
import type {
  GitLabRemoteIssue,
  GitLabSyncTransport,
  WeComTransport,
} from "../../../../packages/core/src/integrations/external-channel-sync.js";
import {
  createInMemoryExternalSyncRepository,
  ExternalSyncTransportError,
} from "../../../../packages/core/src/integrations/external-channel-sync.js";
import type { RouterDeps } from "../router.js";
import type { RouterContext } from "../routes/context.js";
import { asTenant } from "../routes/context.js";
import { externalSyncRoutes } from "./external-sync-routes.js";

type MembershipRecord = {
  organizationId: string;
  role: string;
  member: { role: string };
} | null;

const spaceOwnerActor: Actor = {
  spaceId: "space-alpha",
  userId: "owner-1",
  email: "owner@rakazo.test",
  isDeploymentOwner: false,
};

const orgAdminActor: Actor = {
  spaceId: "space-alpha",
  userId: "org-admin-1",
  email: "admin@rakazo.test",
  isDeploymentOwner: false,
};

const regularMemberActor: Actor = {
  spaceId: "space-alpha",
  userId: "member-1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

const guestActor: Actor = {
  spaceId: "space-alpha",
  userId: "guest-1",
  email: "guest@rakazo.test",
  isDeploymentOwner: false,
};

const outsiderActor: Actor = {
  spaceId: "space-beta",
  userId: "member-1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

function createHarness(options?: {
  memberships?: Record<string, MembershipRecord>;
  tenantActorOverride?: Actor | null;
  skipTenantScope?: boolean;
}) {
  const memberships: Record<string, MembershipRecord> = options?.memberships ?? {
    [`${spaceOwnerActor.spaceId}:${spaceOwnerActor.userId}`]: {
      organizationId: "org-1",
      role: "owner",
      member: { role: "member" },
    },
    [`${orgAdminActor.spaceId}:${orgAdminActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "admin" },
    },
    [`${regularMemberActor.spaceId}:${regularMemberActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "member" },
    },
    [`${guestActor.spaceId}:${guestActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "guest" },
    },
  };

  const findFirst = vi.fn(
    async ({
      where,
    }: {
      where: {
        spaceId: string;
        userId: string;
      };
    }) => memberships[`${where.spaceId}:${where.userId}`] ?? null,
  );

  const deps = {
    prisma: {
      spaceMember: { findFirst },
    } as unknown as PrismaClient,
  } as unknown as RouterDeps;

  let remoteIssue: GitLabRemoteIssue | null = null;
  const gitlabTransport: GitLabSyncTransport = {
    createIssue: vi.fn(async ({ baseUrl, projectId, payload }) => {
      remoteIssue = {
        externalId: "gl-issue-88",
        iid: 88,
        webUrl: `${baseUrl}/${projectId}/-/issues/88`,
        title: payload.title,
        description: payload.description,
        state: payload.state,
        labels: [...payload.labels],
        updatedAt: "2026-12-13T10:01:00.000Z",
        version: 1,
      };
      return structuredClone(remoteIssue);
    }),
    updateIssue: vi.fn(async ({ baseUrl, projectId, externalId, iid, payload }) => {
      const version = (remoteIssue?.version ?? 1) + 1;
      remoteIssue = {
        externalId,
        iid: iid ?? 88,
        webUrl: `${baseUrl}/${projectId}/-/issues/${iid ?? 88}`,
        title: payload.title,
        description: payload.description,
        state: payload.state,
        labels: [...payload.labels],
        updatedAt: `2026-12-13T10:0${version}:00.000Z`,
        version,
      };
      return structuredClone(remoteIssue);
    }),
    fetchIssue: vi.fn(async () => (remoteIssue ? structuredClone(remoteIssue) : null)),
  };

  let wcSeq = 0;
  const wecomTransport: WeComTransport = {
    sendNotice: vi.fn(async () => {
      wcSeq += 1;
      return {
        messageId: `wc-route-msg-${wcSeq}`,
        deliveredAt: "2026-12-13T10:05:00.000Z",
      };
    }),
  };

  let clockMs = Date.parse("2026-12-13T10:00:00.000Z");
  const now = () => {
    const iso = new Date(clockMs).toISOString();
    clockMs += 1000;
    return iso;
  };

  const os = implement(externalSyncRpc).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    const actor = context.actor;
    if (!actor) throw new ORPCError("UNAUTHORIZED");
    if (options?.skipTenantScope) {
      return next({ context: { ...context, actor } });
    }
    const tenantActor = options?.tenantActorOverride ?? actor;
    return asTenant(tenantActor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...externalSyncRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      {
        repository: createInMemoryExternalSyncRepository(),
        gitlabTransport,
        wecomTransport,
        now,
      },
    ),
  });

  const clientFor = (actor: Actor | null) =>
    createRouterClient(router, {
      context: { actor },
    });

  return {
    clientFor,
    gitlabTransport,
    wecomTransport,
    setRemoteIssue(next: GitLabRemoteIssue | null) {
      remoteIssue = next ? structuredClone(next) : null;
    },
  };
}

describe("externalSyncRoutes", () => {
  it("executes end-to-end GitLab bidirectional sync, WeCom notice/inbound, conflict, outage, and disable flows", async () => {
    const harness = createHarness();
    const owner = harness.clientFor(spaceOwnerActor);
    const admin = harness.clientFor(orgAdminActor);
    const member = harness.clientFor(regularMemberActor);

    // Configure GitLab Issues and WeCom channels as space owner / org admin.
    const gitlabChannel = await owner.externalSync.upsertChannel({
      channelId: "ch-gitlab-main",
      provider: "gitlab_issues",
      name: "GitLab Issues Sync",
      config: {
        baseUrl: "https://gitlab.example.com",
        projectId: "ops/tickets",
        labelMapping: { p0: "severity::p0" },
      },
      credentials: {
        accessToken: "glpat-route-secret-1",
        webhookSecret: "whsec-route-1",
      },
    });
    expect(JSON.stringify(gitlabChannel)).not.toContain("glpat-route-secret-1");
    expect(JSON.stringify(gitlabChannel)).not.toContain("whsec-route-1");

    const wecomChannel = await admin.externalSync.upsertChannel({
      channelId: "ch-wecom-main",
      provider: "wecom",
      name: "WeCom Ops Channel",
      config: {
        mode: "webhook",
        webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=route-wecom-secret",
        authorizedNoticesEnabled: true,
        inboundRouting: {
          defaultTriageQueue: "ops-inbox",
          autoCreateTriageOnUnmatched: true,
        },
      },
      credentials: {
        webhookKey: "route-wecom-secret",
        callbackToken: "cb-route-secret",
      },
    });
    expect(JSON.stringify(wecomChannel)).not.toContain("route-wecom-secret");
    expect(JSON.stringify(wecomChannel)).not.toContain("cb-route-secret");

    // Regular member can read channels without seeing secrets.
    const listed = await member.externalSync.listChannels();
    expect(listed).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain("glpat-route-secret-1");
    expect(JSON.stringify(listed)).not.toContain("route-wecom-secret");

    // 1. Outbound GitLab ticket creation + duplicate deduplication.
    const out1 = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-main",
      deliveryId: "route-gl-out-1",
      ticket: {
        ticketId: "ticket-alpha-1",
        title: "Database failover drill",
        description: "Verify automated replica promotion",
        status: "in_progress",
        labels: ["p0"],
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(out1.status).toBe("succeeded");
    expect(out1.link?.externalId).toBe("gl-issue-88");

    const out1Dup = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-main",
      deliveryId: "route-gl-out-1",
      ticket: {
        ticketId: "ticket-alpha-1",
        title: "Database failover drill",
        description: "Verify automated replica promotion",
        status: "in_progress",
        labels: ["p0"],
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(out1Dup.status).toBe("deduplicated");
    expect(out1Dup.deduplicated).toBe(true);

    // 2. Inbound GitLab webhook updates the linked ticket.
    const glInbound = await admin.externalSync.ingestInboundEvent({
      provider: "gitlab_issues",
      channelId: "ch-gitlab-main",
      deliveryId: "route-gl-in-1",
      webhookToken: "whsec-route-1",
      issue: {
        externalId: "gl-issue-88",
        iid: 88,
        webUrl: "https://gitlab.example.com/ops/tickets/-/issues/88",
        title: "Database failover drill - verified",
        description: "Replica promotion passed.",
        state: "closed",
        labels: ["severity::p0"],
        version: 2,
        updatedAt: "2026-12-13T10:02:00.000Z",
      },
      localTicket: {
        ticketId: "ticket-alpha-1",
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(glInbound.provider).toBe("gitlab_issues");
    if (glInbound.provider === "gitlab_issues") {
      expect(glInbound.status).toBe("succeeded");
      expect(glInbound.patch?.status).toBe("done");
      expect(glInbound.patch?.labels).toEqual(["p0"]);
    }

    // 3. Concurrent modification conflict check on outbound sync.
    harness.setRemoteIssue({
      externalId: "gl-issue-88",
      iid: 88,
      webUrl: "https://gitlab.example.com/ops/tickets/-/issues/88",
      title: "Remote concurrent edit",
      description: "Edited on GitLab",
      state: "opened",
      labels: [],
      updatedAt: "2026-12-13T10:04:00.000Z",
      version: 3,
    });
    const conflictOut = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-main",
      deliveryId: "route-gl-out-conflict",
      ticket: {
        ticketId: "ticket-alpha-1",
        title: "Local stale update",
        description: "Must not clobber remote",
        status: "doing",
        labels: [],
        version: 2,
        updatedAt: "2026-12-13T10:03:00.000Z",
      },
    });
    expect(conflictOut.status).toBe("conflict");
    expect(conflictOut.conflict?.reason).toBe("remote_modified");

    // 4. WeCom authorized notice + connection interruption receipt.
    const notice = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-main",
      deliveryId: "route-wc-notice-1",
      title: "Failover drill complete",
      body: "Inspect report and close follow-ups.",
      linkUrl: "https://app.rakazo.local/tickets/ticket-alpha-1",
      relatedTicketId: "ticket-alpha-1",
    });
    expect(notice.status).toBe("succeeded");
    expect(notice.externalMessageId).toBe("wc-route-msg-1");

    vi.mocked(harness.wecomTransport.sendNotice).mockRejectedValueOnce(
      new ExternalSyncTransportError("Network timeout key=route-wecom-secret", {
        code: "ETIMEDOUT",
        retryable: true,
      }),
    );
    const outage = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-main",
      deliveryId: "route-wc-notice-err",
      title: "Outage check",
      body: "Simulating disconnect",
    });
    expect(outage.status).toBe("failed_retryable");
    expect(outage.receipt.errorMessage).not.toContain("route-wecom-secret");

    // 5. WeCom inbound association to known ticket.
    const wcInbound = await admin.externalSync.ingestInboundEvent({
      provider: "wecom",
      channelId: "ch-wecom-main",
      deliveryId: "route-wc-in-1",
      callbackToken: "cb-route-secret",
      externalMessageId: "wx-msg-900",
      senderExternalId: "wx-ops-lead",
      text: "Acknowledged OPS-88, proceeding with sign-off.",
      knownTickets: [{ ticketId: "ticket-alpha-1", ticketRef: "OPS-88" }],
    });
    expect(wcInbound.provider).toBe("wecom");
    if (wcInbound.provider === "wecom") {
      expect(wcInbound.status).toBe("succeeded");
      expect(wcInbound.resolution).toEqual({
        kind: "linked_ticket",
        ticketId: "ticket-alpha-1",
        ticketRef: "OPS-88",
      });
    }

    // 6. Disabling channel blocks subsequent syncs with inspectable receipts.
    const disabled = await owner.externalSync.disableChannel({ channelId: "ch-gitlab-main" });
    expect(disabled.enabled).toBe(false);

    const blockedAfterDisable = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-main",
      deliveryId: "route-gl-disabled",
      ticket: {
        ticketId: "ticket-alpha-1",
        title: "Blocked",
        description: "",
        status: "todo",
        labels: [],
        version: 3,
        updatedAt: "2026-12-13T10:10:00.000Z",
      },
    });
    expect(blockedAfterDisable.status).toBe("channel_disabled");

    // Regular member can inspect receipts; no plaintext secrets appear.
    const receipts = await member.externalSync.listReceipts({ limit: 50 });
    expect(receipts.some((r) => r.status === "succeeded")).toBe(true);
    expect(receipts.some((r) => r.status === "deduplicated")).toBe(true);
    expect(receipts.some((r) => r.status === "conflict")).toBe(true);
    expect(receipts.some((r) => r.status === "failed_retryable")).toBe(true);
    expect(receipts.some((r) => r.status === "channel_disabled")).toBe(true);
    expect(JSON.stringify(receipts)).not.toContain("glpat-route-secret-1");
    expect(JSON.stringify(receipts)).not.toContain("route-wecom-secret");
  });

  it("enforces manager RBAC, blocks guests and non-members, and enforces tenant isolation", async () => {
    const { clientFor } = createHarness();

    await expect(clientFor(null).externalSync.listChannels()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    // Outsider / non-member blocked on reads and writes.
    const outsider = clientFor(outsiderActor);
    await expect(outsider.externalSync.listChannels()).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "SPACE_MEMBERSHIP_REQUIRED",
    });
    await expect(outsider.externalSync.disableChannel({ channelId: "ch-1" })).rejects.toMatchObject(
      {
        kind: "FORBIDDEN",
        code: "SPACE_MEMBERSHIP_REQUIRED",
      },
    );

    // Guest blocked on reads and writes.
    const guest = clientFor(guestActor);
    await expect(guest.externalSync.listChannels()).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_FORBIDDEN",
    });
    await expect(guest.externalSync.listReceipts()).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_FORBIDDEN",
    });

    // Regular member allowed on reads, blocked on config, disable, sync, notice, and ingest.
    const member = clientFor(regularMemberActor);
    await expect(member.externalSync.listChannels()).resolves.toEqual([]);
    await expect(member.externalSync.listReceipts()).resolves.toEqual([]);

    await expect(
      member.externalSync.upsertChannel({
        channelId: "ch-denied",
        provider: "gitlab_issues",
        name: "Unauthorized",
        config: { baseUrl: "https://gitlab.example.com", projectId: "ops/app" },
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_MANAGER_REQUIRED",
    });

    await expect(
      member.externalSync.disableChannel({ channelId: "ch-denied" }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_MANAGER_REQUIRED",
    });

    await expect(
      member.externalSync.syncGitLabIssue({
        channelId: "ch-denied",
        deliveryId: "d-1",
        ticket: {
          ticketId: "t-1",
          title: "Blocked",
          description: "",
          status: "todo",
          labels: [],
          version: 1,
          updatedAt: "2026-12-13T10:00:00.000Z",
        },
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_MANAGER_REQUIRED",
    });

    await expect(
      member.externalSync.sendWeComNotice({
        channelId: "ch-denied",
        deliveryId: "d-2",
        title: "Blocked",
        body: "No permission",
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_MANAGER_REQUIRED",
    });

    await expect(
      member.externalSync.ingestInboundEvent({
        provider: "wecom",
        channelId: "ch-denied",
        deliveryId: "d-3",
        externalMessageId: "m-1",
        senderExternalId: "u-1",
        text: "Blocked",
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "EXTERNAL_SYNC_MANAGER_REQUIRED",
    });

    // Tenant isolation checks.
    const mismatchedTenant = createHarness({
      tenantActorOverride: { ...spaceOwnerActor, spaceId: "space-other" },
    });
    await expect(
      mismatchedTenant.clientFor(spaceOwnerActor).externalSync.listChannels(),
    ).rejects.toBeInstanceOf(IsolationError);

    const missingTenant = createHarness({ skipTenantScope: true });
    await expect(
      missingTenant.clientFor(spaceOwnerActor).externalSync.listReceipts(),
    ).rejects.toBeInstanceOf(IsolationError);
  });
});
