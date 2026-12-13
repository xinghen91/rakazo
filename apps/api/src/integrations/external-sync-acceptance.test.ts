import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

const spaceOwnerActor: Actor = {
  spaceId: "space-i1-accept",
  userId: "owner-i1",
  email: "owner@rakazo.test",
  isDeploymentOwner: false,
};

const orgAdminActor: Actor = {
  spaceId: "space-i1-accept",
  userId: "admin-i1",
  email: "admin@rakazo.test",
  isDeploymentOwner: false,
};

const regularMemberActor: Actor = {
  spaceId: "space-i1-accept",
  userId: "member-i1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

interface MockGitLabStoredIssue {
  id: number;
  iid: number;
  projectId: string;
  web_url: string;
  title: string;
  description: string;
  state: "opened" | "closed";
  labels: string[];
  updated_at: string;
  version: number;
}

interface RecordedWeComRequest {
  key: string | null;
  body: {
    msgtype: string;
    markdown?: { content: string };
  };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): Promise<{ server: Server; baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    void handler(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    server,
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/** Local HTTP double for GitLab Issues REST API v4. */
async function createLocalGitLabServer(expectedToken: string) {
  let nextIid = 100;
  let createCount = 0;
  let updateCount = 0;
  let fetchCount = 0;
  let faultMode: "none" | "drop_connection" | "http_503" = "none";
  const issues = new Map<number, MockGitLabStoredIssue>();
  let baseUrl = "";

  const started = await startServer(async (req, res) => {
    if (faultMode === "drop_connection") {
      req.socket.destroy();
      return;
    }
    if (faultMode === "http_503") {
      sendJson(res, 503, { message: "GitLab temporary outage" });
      return;
    }

    const token = req.headers["private-token"];
    if (token !== expectedToken) {
      sendJson(res, 401, { message: "401 Unauthorized" });
      return;
    }

    const url = new URL(req.url ?? "/", baseUrl);
    const createMatch = /^\/api\/v4\/projects\/([^/]+)\/issues$/.exec(url.pathname);
    if (req.method === "POST" && createMatch) {
      createCount += 1;
      const projectId = decodeURIComponent(createMatch[1]!);
      const body = await readJsonBody(req);
      nextIid += 1;
      const iid = nextIid;
      const labels =
        typeof body.labels === "string"
          ? body.labels
              .split(",")
              .map((l) => l.trim())
              .filter(Boolean)
          : [];
      const stored: MockGitLabStoredIssue = {
        id: 10_000 + iid,
        iid,
        projectId,
        web_url: `${baseUrl}/${projectId}/-/issues/${iid}`,
        title: String(body.title ?? ""),
        description: String(body.description ?? ""),
        state: body.state_event === "close" ? "closed" : "opened",
        labels,
        updated_at: "2026-12-13T10:01:00.000Z",
        version: 1,
      };
      issues.set(iid, stored);
      sendJson(res, 201, stored);
      return;
    }

    const issueMatch = /^\/api\/v4\/projects\/([^/]+)\/issues\/(\d+)$/.exec(url.pathname);
    if (issueMatch) {
      const iid = Number(issueMatch[2]);
      const existing = issues.get(iid);
      if (!existing) {
        sendJson(res, 404, { message: "404 Issue Not Found" });
        return;
      }
      if (req.method === "GET") {
        fetchCount += 1;
        sendJson(res, 200, existing);
        return;
      }
      if (req.method === "PUT") {
        updateCount += 1;
        const body = await readJsonBody(req);
        const labels =
          typeof body.labels === "string"
            ? body.labels
                .split(",")
                .map((l) => l.trim())
                .filter(Boolean)
            : existing.labels;
        const nextVersion = existing.version + 1;
        const updated: MockGitLabStoredIssue = {
          ...existing,
          title: typeof body.title === "string" ? body.title : existing.title,
          description:
            typeof body.description === "string" ? body.description : existing.description,
          state:
            body.state_event === "close"
              ? "closed"
              : body.state_event === "reopen"
                ? "opened"
                : existing.state,
          labels,
          version: nextVersion,
          updated_at: `2026-12-13T10:0${nextVersion}:00.000Z`,
        };
        issues.set(iid, updated);
        sendJson(res, 200, updated);
        return;
      }
    }

    sendJson(res, 404, { message: "Not Found" });
  });

  baseUrl = started.baseUrl;

  return {
    baseUrl,
    close: started.close,
    setFaultMode(mode: "none" | "drop_connection" | "http_503") {
      faultMode = mode;
    },
    getCounts: () => ({ createCount, updateCount, fetchCount }),
    getIssue: (iid: number) => issues.get(iid) ?? null,
    mutateRemoteIssue(iid: number, patch: Partial<MockGitLabStoredIssue>) {
      const existing = issues.get(iid);
      if (!existing) throw new Error(`Missing remote issue ${iid}`);
      const updated: MockGitLabStoredIssue = {
        ...existing,
        ...patch,
        version: patch.version ?? existing.version + 1,
      };
      issues.set(iid, updated);
      return updated;
    },
  };
}

/** Local HTTP double for WeCom Group Robot Webhook API. */
async function createLocalWeComServer(expectedKey: string) {
  let msgSeq = 0;
  let faultMode: "none" | "drop_connection" | "http_502" = "none";
  const received: RecordedWeComRequest[] = [];
  let baseUrl = "";

  const started = await startServer(async (req, res) => {
    if (faultMode === "drop_connection") {
      req.socket.destroy();
      return;
    }
    if (faultMode === "http_502") {
      sendJson(res, 502, { errcode: 502, errmsg: "Bad gateway upstream" });
      return;
    }

    const url = new URL(req.url ?? "/", baseUrl);
    if (req.method === "POST" && url.pathname === "/cgi-bin/webhook/send") {
      const key = url.searchParams.get("key");
      if (key !== expectedKey) {
        sendJson(res, 403, { errcode: 93000, errmsg: "invalid webhook key" });
        return;
      }
      const body = await readJsonBody(req);
      msgSeq += 1;
      received.push({
        key,
        body: body as RecordedWeComRequest["body"],
      });
      sendJson(res, 200, {
        errcode: 0,
        errmsg: "ok",
        msgid: `wc-http-msg-${msgSeq}`,
        delivered_at: `2026-12-13T10:1${msgSeq}:00.000Z`,
      });
      return;
    }

    sendJson(res, 404, { errcode: 404, errmsg: "not found" });
  });

  baseUrl = started.baseUrl;

  return {
    baseUrl,
    webhookUrl: `${baseUrl}/cgi-bin/webhook/send?key=${expectedKey}`,
    close: started.close,
    setFaultMode(mode: "none" | "drop_connection" | "http_502") {
      faultMode = mode;
    },
    getReceived: () => [...received],
  };
}

function toRemoteIssue(raw: MockGitLabStoredIssue): GitLabRemoteIssue {
  return {
    externalId: `gl-issue-${raw.iid}`,
    iid: raw.iid,
    webUrl: raw.web_url,
    title: raw.title,
    description: raw.description,
    state: raw.state,
    labels: [...raw.labels],
    updatedAt: raw.updated_at,
    version: raw.version,
  };
}

/** Real HTTP GitLabSyncTransport backed by native fetch against the local GitLab HTTP server. */
function createHttpGitLabTransport(): GitLabSyncTransport {
  async function request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init);
    } catch (err) {
      throw new ExternalSyncTransportError(
        err instanceof Error ? err.message : "GitLab connection failed",
        { code: "ECONNRESET", retryable: true },
      );
    }
  }

  return {
    async createIssue({ baseUrl, projectId, accessToken, payload }) {
      const url = `${baseUrl}/api/v4/projects/${encodeURIComponent(projectId)}/issues`;
      const res = await request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(accessToken ? { "PRIVATE-TOKEN": accessToken } : {}),
        },
        body: JSON.stringify({
          title: payload.title,
          description: payload.description,
          labels: payload.labels.join(","),
          state_event: payload.state === "closed" ? "close" : "reopen",
        }),
      });
      if (!res.ok) {
        throw new ExternalSyncTransportError(`GitLab HTTP ${res.status}`, {
          code: res.status >= 500 ? "GITLAB_5XX" : "GITLAB_4XX",
          retryable: res.status >= 500,
          statusCode: res.status,
        });
      }
      return toRemoteIssue((await res.json()) as MockGitLabStoredIssue);
    },

    async updateIssue({ baseUrl, projectId, iid, accessToken, payload }) {
      const url = `${baseUrl}/api/v4/projects/${encodeURIComponent(projectId)}/issues/${iid}`;
      const res = await request(url, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...(accessToken ? { "PRIVATE-TOKEN": accessToken } : {}),
        },
        body: JSON.stringify({
          title: payload.title,
          description: payload.description,
          labels: payload.labels.join(","),
          state_event: payload.state === "closed" ? "close" : "reopen",
        }),
      });
      if (!res.ok) {
        throw new ExternalSyncTransportError(`GitLab HTTP ${res.status}`, {
          code: res.status >= 500 ? "GITLAB_5XX" : "GITLAB_4XX",
          retryable: res.status >= 500,
          statusCode: res.status,
        });
      }
      return toRemoteIssue((await res.json()) as MockGitLabStoredIssue);
    },

    async fetchIssue({ baseUrl, projectId, iid, accessToken }) {
      if (!iid) return null;
      const url = `${baseUrl}/api/v4/projects/${encodeURIComponent(projectId)}/issues/${iid}`;
      const res = await request(url, {
        method: "GET",
        headers: accessToken ? { "PRIVATE-TOKEN": accessToken } : {},
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new ExternalSyncTransportError(`GitLab HTTP ${res.status}`, {
          code: res.status >= 500 ? "GITLAB_5XX" : "GITLAB_4XX",
          retryable: res.status >= 500,
          statusCode: res.status,
        });
      }
      return toRemoteIssue((await res.json()) as MockGitLabStoredIssue);
    },
  };
}

/** Real HTTP WeComTransport backed by native fetch against the local WeCom Webhook HTTP server. */
function createHttpWeComTransport(): WeComTransport {
  return {
    async sendNotice({ webhookUrl, markdown }) {
      if (!webhookUrl) {
        throw new ExternalSyncTransportError("Missing WeCom webhookUrl", {
          code: "INVALID_CONFIG",
          retryable: false,
        });
      }
      let res: Response;
      try {
        res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            msgtype: "markdown",
            markdown: { content: markdown },
          }),
        });
      } catch (err) {
        throw new ExternalSyncTransportError(
          `WeCom connection error on ${webhookUrl}: ${err instanceof Error ? err.message : String(err)}`,
          { code: "ECONNRESET", retryable: true },
        );
      }
      if (!res.ok) {
        throw new ExternalSyncTransportError(`WeCom HTTP ${res.status} on ${webhookUrl}`, {
          code: res.status >= 500 ? "WECOM_5XX" : "WECOM_4XX",
          retryable: res.status >= 500,
          statusCode: res.status,
        });
      }
      const data = (await res.json()) as {
        errcode?: number;
        errmsg?: string;
        msgid?: string;
        delivered_at?: string;
      };
      if (data.errcode !== 0) {
        throw new ExternalSyncTransportError(`WeCom API error ${data.errcode}: ${data.errmsg}`, {
          code: "WECOM_REJECTED",
          retryable: false,
        });
      }
      return {
        messageId: data.msgid ?? "wc-msg-unknown",
        deliveredAt: data.delivered_at ?? new Date().toISOString(),
      };
    },
  };
}

function createAcceptanceRouter() {
  const memberships: Record<
    string,
    { organizationId: string; role: string; member: { role: string } }
  > = {
    [`${spaceOwnerActor.spaceId}:${spaceOwnerActor.userId}`]: {
      organizationId: "org-i1",
      role: "owner",
      member: { role: "member" },
    },
    [`${orgAdminActor.spaceId}:${orgAdminActor.userId}`]: {
      organizationId: "org-i1",
      role: "member",
      member: { role: "admin" },
    },
    [`${regularMemberActor.spaceId}:${regularMemberActor.userId}`]: {
      organizationId: "org-i1",
      role: "member",
      member: { role: "member" },
    },
  };

  const deps = {
    prisma: {
      spaceMember: {
        findFirst: vi.fn(
          async ({ where }: { where: { spaceId: string; userId: string } }) =>
            memberships[`${where.spaceId}:${where.userId}`] ?? null,
        ),
      },
    } as unknown as PrismaClient,
  } as unknown as RouterDeps;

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
    return asTenant(actor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...externalSyncRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      {
        repository: createInMemoryExternalSyncRepository(),
        gitlabTransport: createHttpGitLabTransport(),
        wecomTransport: createHttpWeComTransport(),
        now,
      },
    ),
  });

  return {
    clientFor: (actor: Actor | null) => createRouterClient(router, { context: { actor } }),
  };
}

describe("I1 local isolated HTTP acceptance suite (GitLab Issues + WeCom)", () => {
  const gitlabToken = "glpat-local-i1-accept-token";
  const gitlabWebhookSecret = "whsec-local-i1-secret";
  const wecomKey = "wecom-local-i1-webhook-key";
  const wecomCallbackToken = "wecom-local-i1-cb-token";

  let gitlabServer: Awaited<ReturnType<typeof createLocalGitLabServer>>;
  let wecomServer: Awaited<ReturnType<typeof createLocalWeComServer>>;

  beforeAll(async () => {
    gitlabServer = await createLocalGitLabServer(gitlabToken);
    wecomServer = await createLocalWeComServer(wecomKey);
  });

  afterAll(async () => {
    await Promise.all([gitlabServer?.close(), wecomServer?.close()]);
  });

  it("verifies full GitLab bidirectional sync, idempotency, conflict detection, WeCom notice/inbound, connection outage, and channel disable over real local HTTP", async () => {
    const { clientFor } = createAcceptanceRouter();
    const owner = clientFor(spaceOwnerActor);
    const admin = clientFor(orgAdminActor);
    const member = clientFor(regularMemberActor);

    // 1. Configure GitLab Issues & WeCom channels with field mappings and redacted secrets.
    const gitlabChannel = await owner.externalSync.upsertChannel({
      channelId: "ch-gitlab-i1",
      provider: "gitlab_issues",
      name: "Local GitLab Issues",
      config: {
        baseUrl: gitlabServer.baseUrl,
        projectId: "mfg/delivery-ops",
        statusMapping: {
          toExternal: { doing: "opened", review: "opened", done: "closed" },
          toInternal: { opened: "doing", closed: "done" },
        },
        labelMapping: { p0: "priority::p0", supply: "domain::supply" },
      },
      credentials: {
        accessToken: gitlabToken,
        webhookSecret: gitlabWebhookSecret,
      },
    });
    expect(gitlabChannel.enabled).toBe(true);
    expect(JSON.stringify(gitlabChannel)).not.toContain(gitlabToken);
    expect(JSON.stringify(gitlabChannel)).not.toContain(gitlabWebhookSecret);

    const wecomChannel = await admin.externalSync.upsertChannel({
      channelId: "ch-wecom-i1",
      provider: "wecom",
      name: "Local WeCom Ops",
      config: {
        mode: "webhook",
        webhookUrl: wecomServer.webhookUrl,
        authorizedNoticesEnabled: true,
        inboundRouting: {
          defaultTriageQueue: "ops-triage",
          autoCreateTriageOnUnmatched: true,
        },
      },
      credentials: {
        webhookKey: wecomKey,
        callbackToken: wecomCallbackToken,
      },
    });
    expect(wecomChannel.enabled).toBe(true);
    expect(JSON.stringify(wecomChannel)).not.toContain(wecomKey);
    expect(JSON.stringify(wecomChannel)).not.toContain(wecomCallbackToken);

    // 2. Outbound GitLab ticket creation over real HTTP + duplicate delivery deduplication.
    const outboundCreate = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-out-create-1",
      ticket: {
        ticketId: "ticket-alp-101",
        title: "Verify footpad availability before commitment",
        description: "Confirm 420 available units after subtracting 60 frozen.",
        status: "doing",
        labels: ["p0", "supply"],
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(outboundCreate.status).toBe("succeeded");
    expect(outboundCreate.link?.externalId).toBe("gl-issue-101");
    expect(outboundCreate.link?.externalIid).toBe(101);
    expect(gitlabServer.getCounts().createCount).toBe(1);
    expect(gitlabServer.getIssue(101)).toMatchObject({
      title: "Verify footpad availability before commitment",
      state: "opened",
      labels: ["priority::p0", "domain::supply"],
    });

    // Replaying the exact same outbound deliveryId must deduplicate without a second HTTP POST.
    const outboundDuplicate = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-out-create-1",
      ticket: {
        ticketId: "ticket-alp-101",
        title: "Verify footpad availability before commitment",
        description: "Confirm 420 available units after subtracting 60 frozen.",
        status: "doing",
        labels: ["p0", "supply"],
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(outboundDuplicate.status).toBe("deduplicated");
    expect(outboundDuplicate.deduplicated).toBe(true);
    expect(gitlabServer.getCounts().createCount).toBe(1);

    // 3. Inbound GitLab webhook writeback (simulating remote update & close on GitLab).
    const remoteClosed = gitlabServer.mutateRemoteIssue(101, {
      title: "Verify footpad availability - approved",
      description: "Manager approved 105-unit batch delivery.",
      state: "closed",
      labels: ["priority::p0", "domain::supply"],
      updated_at: "2026-12-13T10:02:00.000Z",
      version: 2,
    });

    // Wrong webhook token is rejected.
    await expect(
      admin.externalSync.ingestInboundEvent({
        provider: "gitlab_issues",
        channelId: "ch-gitlab-i1",
        deliveryId: "i1-gl-in-bad-token",
        webhookToken: "wrong-secret",
        issue: toRemoteIssue(remoteClosed),
        localTicket: {
          ticketId: "ticket-alp-101",
          version: 1,
          updatedAt: "2026-12-13T10:00:30.000Z",
        },
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "INVALID_WEBHOOK_TOKEN" });

    const inboundUpdate = await admin.externalSync.ingestInboundEvent({
      provider: "gitlab_issues",
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-in-update-1",
      webhookToken: gitlabWebhookSecret,
      issue: toRemoteIssue(remoteClosed),
      localTicket: {
        ticketId: "ticket-alp-101",
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(inboundUpdate.provider).toBe("gitlab_issues");
    if (inboundUpdate.provider === "gitlab_issues") {
      expect(inboundUpdate.status).toBe("succeeded");
      expect(inboundUpdate.patch).toEqual({
        action: "update_ticket",
        ticketId: "ticket-alp-101",
        title: "Verify footpad availability - approved",
        description: "Manager approved 105-unit batch delivery.",
        status: "done",
        labels: ["p0", "supply"],
      });
    }

    // Duplicate inbound delivery is idempotently deduplicated.
    const inboundDuplicate = await admin.externalSync.ingestInboundEvent({
      provider: "gitlab_issues",
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-in-update-1",
      webhookToken: gitlabWebhookSecret,
      issue: toRemoteIssue(remoteClosed),
      localTicket: {
        ticketId: "ticket-alp-101",
        version: 1,
        updatedAt: "2026-12-13T10:00:30.000Z",
      },
    });
    expect(inboundDuplicate.status).toBe("deduplicated");
    expect(inboundDuplicate.deduplicated).toBe(true);

    // 4. Concurrent modification conflict detection (both outbound via HTTP fetch and inbound).
    const remoteConcurrent = gitlabServer.mutateRemoteIssue(101, {
      title: "Remote concurrent revision v3",
      state: "opened",
      updated_at: "2026-12-13T10:04:00.000Z",
      version: 3,
    });
    const updateCountBeforeConflict = gitlabServer.getCounts().updateCount;
    const outboundConflict = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-out-conflict-1",
      ticket: {
        ticketId: "ticket-alp-101",
        title: "Local stale edit v2",
        description: "Should detect remote_modified conflict via live GET",
        status: "doing",
        labels: ["p0"],
        version: 2,
        updatedAt: "2026-12-13T10:03:00.000Z",
      },
    });
    expect(outboundConflict.status).toBe("conflict");
    expect(outboundConflict.conflict).toMatchObject({
      reason: "remote_modified",
      ticketId: "ticket-alp-101",
      externalId: "gl-issue-101",
      remoteVersion: 3,
    });
    expect(gitlabServer.getCounts().updateCount).toBe(updateCountBeforeConflict);
    expect(gitlabServer.getIssue(101)?.title).toBe("Remote concurrent revision v3");

    const inboundConflict = await admin.externalSync.ingestInboundEvent({
      provider: "gitlab_issues",
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-in-conflict-1",
      webhookToken: gitlabWebhookSecret,
      issue: toRemoteIssue(remoteConcurrent),
      localTicket: {
        ticketId: "ticket-alp-101",
        version: 2,
        updatedAt: "2026-12-13T10:03:30.000Z",
      },
    });
    expect(inboundConflict.status).toBe("conflict");
    if (inboundConflict.provider === "gitlab_issues") {
      expect(inboundConflict.conflict?.reason).toBe("concurrent_modification");
      expect(inboundConflict.patch).toBeNull();
    }

    // 5. Authorized WeCom notification over real HTTP + deduplication + inbound association.
    const wecomNotice = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-notice-1",
      title: "Delivery commitment review required",
      body: "Ticket ALP-101 requires manager approval for 105-unit batch.",
      linkUrl: "https://app.rakazo.local/tickets/ALP-101",
      relatedTicketId: "ticket-alp-101",
    });
    expect(wecomNotice.status).toBe("succeeded");
    expect(wecomNotice.externalMessageId).toBe("wc-http-msg-1");
    expect(wecomServer.getReceived()).toHaveLength(1);
    expect(wecomServer.getReceived()[0]?.body.msgtype).toBe("markdown");
    expect(wecomServer.getReceived()[0]?.body.markdown?.content).toContain("ALP-101");

    const wecomNoticeDup = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-notice-1",
      title: "Delivery commitment review required",
      body: "Ticket ALP-101 requires manager approval for 105-unit batch.",
      linkUrl: "https://app.rakazo.local/tickets/ALP-101",
      relatedTicketId: "ticket-alp-101",
    });
    expect(wecomNoticeDup.status).toBe("deduplicated");
    expect(wecomServer.getReceived()).toHaveLength(1);

    // Inbound WeCom message associates to known ticket by ref; unmatched falls back to triage.
    const wecomLinked = await admin.externalSync.ingestInboundEvent({
      provider: "wecom",
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-in-1",
      callbackToken: wecomCallbackToken,
      externalMessageId: "wx-msg-101",
      senderExternalId: "wx-manager-1",
      text: "Confirmed ALP-101, proceed with batch shipment.",
      knownTickets: [{ ticketId: "ticket-alp-101", ticketRef: "ALP-101" }],
    });
    expect(wecomLinked.provider).toBe("wecom");
    if (wecomLinked.provider === "wecom") {
      expect(wecomLinked.status).toBe("succeeded");
      expect(wecomLinked.resolution).toEqual({
        kind: "linked_ticket",
        ticketId: "ticket-alp-101",
        ticketRef: "ALP-101",
      });
    }

    const wecomTriage = await admin.externalSync.ingestInboundEvent({
      provider: "wecom",
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-in-2",
      callbackToken: wecomCallbackToken,
      externalMessageId: "wx-msg-102",
      senderExternalId: "wx-ops-2",
      text: "Unexpected line stoppage at warehouse C, needs follow-up.",
      knownTickets: [{ ticketId: "ticket-alp-101", ticketRef: "ALP-101" }],
    });
    if (wecomTriage.provider === "wecom") {
      expect(wecomTriage.status).toBe("succeeded");
      expect(wecomTriage.resolution).toMatchObject({
        kind: "created_triage_item",
        queue: "ops-triage",
      });
    }

    // 6. Connection interruption returns retryable, secret-redacted errors without crashing.
    gitlabServer.setFaultMode("drop_connection");
    const glOutage = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-outage-1",
      ticket: {
        ticketId: "ticket-alp-102",
        title: "New ticket during GitLab outage",
        description: "Verify graceful retryable receipt",
        status: "doing",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T10:06:00.000Z",
      },
    });
    expect(glOutage.status).toBe("failed_retryable");
    expect(glOutage.receipt.retryable).toBe(true);
    expect(glOutage.receipt.errorMessage).not.toContain(gitlabToken);
    gitlabServer.setFaultMode("none");

    wecomServer.setFaultMode("drop_connection");
    const wcOutage = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-outage-1",
      title: "Outage probe",
      body: "Verify redacted retryable error on disconnect",
    });
    expect(wcOutage.status).toBe("failed_retryable");
    expect(wcOutage.receipt.retryable).toBe(true);
    expect(wcOutage.receipt.errorMessage).not.toContain(wecomKey);
    wecomServer.setFaultMode("none");

    // 7. Disabling channels refuses further syncs with zero HTTP traffic.
    const glCountsBeforeDisable = gitlabServer.getCounts();
    const wcCountBeforeDisable = wecomServer.getReceived().length;

    expect((await owner.externalSync.disableChannel({ channelId: "ch-gitlab-i1" })).enabled).toBe(
      false,
    );
    expect((await admin.externalSync.disableChannel({ channelId: "ch-wecom-i1" })).enabled).toBe(
      false,
    );

    const glBlockedOut = await owner.externalSync.syncGitLabIssue({
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-after-disable",
      ticket: {
        ticketId: "ticket-alp-103",
        title: "Must be blocked",
        description: "",
        status: "doing",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T10:08:00.000Z",
      },
    });
    expect(glBlockedOut.status).toBe("channel_disabled");

    const glBlockedIn = await admin.externalSync.ingestInboundEvent({
      provider: "gitlab_issues",
      channelId: "ch-gitlab-i1",
      deliveryId: "i1-gl-in-after-disable",
      webhookToken: gitlabWebhookSecret,
      issue: toRemoteIssue(remoteConcurrent),
    });
    expect(glBlockedIn.status).toBe("channel_disabled");

    const wcBlockedOut = await owner.externalSync.sendWeComNotice({
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-after-disable",
      title: "Blocked notice",
      body: "Must not send after disable",
    });
    expect(wcBlockedOut.status).toBe("channel_disabled");

    const wcBlockedIn = await admin.externalSync.ingestInboundEvent({
      provider: "wecom",
      channelId: "ch-wecom-i1",
      deliveryId: "i1-wc-in-after-disable",
      callbackToken: wecomCallbackToken,
      externalMessageId: "wx-msg-disabled",
      senderExternalId: "wx-ops-2",
      text: "ALP-101 ignored",
    });
    expect(wcBlockedIn.status).toBe("channel_disabled");

    // Verify zero HTTP requests hit either server after disable.
    expect(gitlabServer.getCounts()).toEqual(glCountsBeforeDisable);
    expect(wecomServer.getReceived()).toHaveLength(wcCountBeforeDisable);

    // Member can audit complete receipt log without any credential leakage.
    const allReceipts = await member.externalSync.listReceipts({ limit: 50 });
    const statuses = new Set(allReceipts.map((r) => r.status));
    expect(statuses.has("succeeded")).toBe(true);
    expect(statuses.has("deduplicated")).toBe(true);
    expect(statuses.has("conflict")).toBe(true);
    expect(statuses.has("failed_retryable")).toBe(true);
    expect(statuses.has("channel_disabled")).toBe(true);
    const serializedReceipts = JSON.stringify(allReceipts);
    expect(serializedReceipts).not.toContain(gitlabToken);
    expect(serializedReceipts).not.toContain(gitlabWebhookSecret);
    expect(serializedReceipts).not.toContain(wecomKey);
    expect(serializedReceipts).not.toContain(wecomCallbackToken);
  });
});
