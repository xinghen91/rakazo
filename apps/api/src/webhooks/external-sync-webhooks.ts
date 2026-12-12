import { timingSafeEqual } from "node:crypto";
import { mapGitLabIssueToTicketPatch } from "@rakazo/adapters";
import { CN_IM_PROVIDERS } from "@rakazo/contracts";
import { ensureBoard, runAsSystem } from "@rakazo/db";
import type { Hono } from "hono";
import type { WebhookDeps } from "./webhook-inbound.js";

const ALLOWED_IM_PROVIDERS = new Set<string>(CN_IM_PROVIDERS);

function safeTokenEquals(expected: string, received: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Mounts inbound webhook endpoints for GitLab two-way issue sync and domestic IM channels
 * (WeCom, DingTalk, WeChat, QQ).
 */
export function mountExternalSyncWebhooks(app: Hono, deps: Pick<WebhookDeps, "prisma">) {
  app.post("/api/webhooks/gitlab/:connectionId", async (c) => {
    const connectionId = c.req.param("connectionId");
    const tokenHeader = c.req.header("x-gitlab-token")?.trim() ?? "";
    const payload = (await c.req.json().catch(() => null)) as {
      object_kind?: string;
      object_attributes?: {
        iid?: number;
        id?: number;
        title?: string;
        description?: string;
        state?: string;
        url?: string;
        updated_at?: string;
      };
      labels?: Array<{ title?: string }>;
    } | null;

    if (!payload) {
      return c.json({ ok: false, error: "Invalid JSON payload" }, 400);
    }

    return runAsSystem(deps.prisma, async (prisma) => {
      const conn = await prisma.gitLabSyncConnection.findUnique({
        where: { id: connectionId },
        include: { issueLinks: true },
      });
      if (!conn || !conn.enabled) {
        return c.json({ ok: false, error: "GitLab connection not found or disabled" }, 404);
      }
      if (conn.webhookSecret && tokenHeader && !safeTokenEquals(conn.webhookSecret, tokenHeader)) {
        return c.json({ ok: false, error: "Invalid X-Gitlab-Token" }, 401);
      }
      if (conn.webhookSecret && !tokenHeader) {
        return c.json({ ok: false, error: "Missing X-Gitlab-Token" }, 401);
      }

      if (payload.object_kind !== "issue" || !payload.object_attributes?.iid) {
        return c.json({ ok: true, ignored: true, reason: "non-issue event" });
      }

      const attrs = payload.object_attributes;
      const issueIid = Number(attrs.iid);
      const issueUrl = attrs.url || `${conn.baseUrl}/${conn.projectPath}/-/issues/${issueIid}`;
      const patch = mapGitLabIssueToTicketPatch({
        id: Number(attrs.id ?? issueIid),
        iid: issueIid,
        title: attrs.title?.trim() || `GitLab Issue #${issueIid}`,
        description: attrs.description ?? null,
        state: attrs.state === "closed" ? "closed" : "opened",
        labels: (payload.labels ?? []).map((l) => l.title ?? "").filter(Boolean),
        web_url: issueUrl,
        updated_at: attrs.updated_at || new Date().toISOString(),
      });

      const existingLink = conn.issueLinks.find((l) => l.gitlabIssueIid === issueIid);
      if (existingLink) {
        await prisma.ticket.update({
          where: { id: existingLink.ticketId },
          data: {
            title: patch.title,
            description: patch.description,
            status: patch.status,
            priority: patch.priority,
            externalIssueUrl: patch.externalIssueUrl,
          },
        });
        await prisma.gitLabIssueLink.update({
          where: { id: existingLink.id },
          data: {
            gitlabState: attrs.state === "closed" ? "closed" : "opened",
            gitlabIssueUrl: issueUrl,
            lastSyncedAt: new Date(),
          },
        });
        await prisma.gitLabSyncConnection.update({
          where: { id: conn.id },
          data: {
            lastSyncedAt: new Date(),
            lastSyncSummary: `Webhook 更新 Issue #${issueIid}`,
          },
        });
        return c.json({ ok: true, action: "updated", ticketId: existingLink.ticketId });
      }

      const board = await ensureBoard(prisma, conn.spaceId);
      const maxRow = await prisma.ticket.aggregate({
        where: { boardId: board.id },
        _max: { number: true },
      });
      const created = await prisma.ticket.create({
        data: {
          boardId: board.id,
          spaceId: conn.spaceId,
          number: (maxRow._max.number ?? 0) + 1,
          title: patch.title,
          description: patch.description,
          status: patch.status,
          priority: patch.priority,
          sourceKey: `gitlab:${conn.id}:${issueIid}`,
          sourceRef: `GitLab #${issueIid}`,
          externalIssueUrl: patch.externalIssueUrl,
          triagePending: true,
        },
      });
      await prisma.gitLabIssueLink.create({
        data: {
          connectionId: conn.id,
          ticketId: created.id,
          gitlabIssueIid: issueIid,
          gitlabIssueUrl: issueUrl,
          gitlabState: attrs.state === "closed" ? "closed" : "opened",
        },
      });
      await prisma.gitLabSyncConnection.update({
        where: { id: conn.id },
        data: {
          lastSyncedAt: new Date(),
          lastSyncSummary: `Webhook 拉取新 Issue #${issueIid}`,
        },
      });
      return c.json({ ok: true, action: "created", ticketId: created.id }, 201);
    });
  });

  app.post("/api/webhooks/cn-im/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!ALLOWED_IM_PROVIDERS.has(provider)) {
      return c.json(
        { ok: false, error: "仅支持企业微信 (wecom)、钉钉 (dingtalk)、微信 (wechat) 与 QQ (qq)" },
        400,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      challenge?: string;
      echostr?: string;
      content?: string;
      text?: { content?: string };
      senderName?: string;
      spaceId?: string;
    };

    if (body.challenge || body.echostr) {
      return c.json({ ok: true, challenge: body.challenge ?? body.echostr });
    }

    const text = (body.content ?? body.text?.content ?? "").trim();
    return runAsSystem(deps.prisma, async (prisma) => {
      const channel = await prisma.externalImChannel.findFirst({
        where: {
          provider,
          enabled: true,
          ...(body.spaceId ? { spaceId: body.spaceId } : {}),
        },
        orderBy: { updatedAt: "desc" },
      });
      if (!channel) {
        return c.json({ ok: false, error: `未找到已启用的 ${provider} 渠道配置` }, 404);
      }

      await prisma.externalImChannel.update({
        where: { id: channel.id },
        data: {
          lastTestedAt: new Date(),
          lastStatus: "connected",
          lastError: null,
        },
      });

      if (!channel.receiveInbound || !text) {
        return c.json({ ok: true, provider, channelId: channel.id, action: "acknowledged" });
      }

      const board = await ensureBoard(prisma, channel.spaceId);
      const maxRow = await prisma.ticket.aggregate({
        where: { boardId: board.id },
        _max: { number: true },
      });
      const created = await prisma.ticket.create({
        data: {
          boardId: board.id,
          spaceId: channel.spaceId,
          number: (maxRow._max.number ?? 0) + 1,
          title: text.slice(0, 120),
          description: `来自 ${channel.name}（${provider}）${body.senderName ? ` · 发送人：${body.senderName}` : ""}\n\n${text}`,
          status: "todo",
          priority: "normal",
          sourceRef: `${provider.toUpperCase()} 入站`,
          triagePending: true,
        },
      });
      return c.json({ ok: true, provider, channelId: channel.id, ticketId: created.id }, 201);
    });
  });
}
