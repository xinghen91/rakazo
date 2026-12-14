import type { TransactionalEmailProvider } from "@rakazo/adapter-kit";
import type { InboxItem } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { claimBotEmailName, isUniqueViolation, runAsSystem } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { ticketCrewLeader } from "./ticket-dispatch.js";

export type TicketLifecycleEmailKind = "assigned" | "started" | "review" | "completed" | "issue";

export interface TicketEmailNotificationDeps {
  prisma: PrismaClient;
  email?: TransactionalEmailProvider;
  notificationEmail?: TransactionalEmailProvider;
  inboundEmailDomain?: string;
  events?: Partial<Pick<ThreadEvents, "publishSpaceChange">>;
  publicUrl?: string;
}

export interface NotifyTicketLifecycleEmailInput {
  spaceId: string;
  ticketId: string;
  kind: TicketLifecycleEmailKind;
  eventId: string;
  actorBotId?: string | null;
  summary?: string;
  detail?: string;
  fromStatus?: string | null;
  toStatus?: string | null;
}

const KIND_META: Record<
  TicketLifecycleEmailKind,
  {
    tag: string;
    summary: string;
    inboxType: InboxItem["type"];
    importance: InboxItem["importance"];
  }
> = {
  assigned: {
    tag: "任务指派",
    summary: "任务已指派给智能体或小队",
    inboxType: "status_changed",
    importance: "info",
  },
  started: {
    tag: "任务开工",
    summary: "智能体已开始执行任务",
    inboxType: "status_changed",
    importance: "info",
  },
  review: {
    tag: "待验收评审",
    summary: "任务已进入待验收/评审阶段，请及时复核",
    inboxType: "status_changed",
    importance: "warning",
  },
  completed: {
    tag: "任务完成",
    summary: "任务执行已完成，请查阅交付结果",
    inboxType: "status_changed",
    importance: "info",
  },
  issue: {
    tag: "异常告警",
    summary: "任务执行出现异常或阻塞，需要关注处理",
    inboxType: "agent_blocked",
    importance: "error",
  },
};

export function classifyTicketStatusEmailKind(input: {
  status?: string | null;
  category?: string | null;
  stageKey?: string | null;
  statusName?: string | null;
}): TicketLifecycleEmailKind | null {
  const tokens = [input.category, input.status, input.stageKey, input.statusName]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map((value) => value.trim().toLowerCase());

  if (
    tokens.some(
      (token) =>
        token === "canceled" ||
        token === "cancelled" ||
        token === "blocked" ||
        token === "failed" ||
        token === "error" ||
        token.includes("block") ||
        token.includes("fail") ||
        token.includes("error") ||
        token.includes("阻塞") ||
        token.includes("异常") ||
        token.includes("失败"),
    )
  ) {
    return "issue";
  }

  if (
    tokens.some(
      (token) =>
        token === "completed" ||
        token === "done" ||
        token === "closed" ||
        token.includes("已完成") ||
        token.includes("已结项") ||
        token.includes("完成"),
    )
  ) {
    return "completed";
  }

  if (
    tokens.some(
      (token) =>
        token.includes("review") ||
        token.includes("verify") ||
        token.includes("qa") ||
        token.includes("验收") ||
        token.includes("评审") ||
        token.includes("复核"),
    )
  ) {
    return "review";
  }

  if (
    tokens.some(
      (token) =>
        token === "started" ||
        token === "doing" ||
        token === "in_progress" ||
        token === "in-progress" ||
        token.includes("进行中") ||
        token.includes("开工"),
    )
  ) {
    return "started";
  }

  return null;
}

function hasRole(role: string | null | undefined, target: string): boolean {
  if (!role) return false;
  return role
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .includes(target.toLowerCase());
}

function sanitizeMailboxLocalPart(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(-10);
  return `agent-${cleaned || "notify"}`;
}

async function ensureBotMailboxName(prisma: PrismaClient, botId: string): Promise<string | null> {
  const existing = await prisma.botEmailAddress.findUnique({
    where: { botId },
    select: { name: true },
  });
  if (existing) return existing.name;

  const base = sanitizeMailboxLocalPart(botId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;
    const claimed = await claimBotEmailName(prisma, botId, candidate);
    if (claimed === "claimed") return candidate;
    if (claimed === "has-another") {
      const current = await prisma.botEmailAddress.findUnique({
        where: { botId },
        select: { name: true },
      });
      return current?.name ?? null;
    }
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildTicketUrl(publicUrl: string | undefined, ticketId: string): string | null {
  const trimmed = publicUrl?.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  return `${trimmed}/app/board?ticket=${encodeURIComponent(ticketId)}`;
}

function formatEmailBody(params: {
  spaceName: string;
  ref: string;
  title: string;
  statusLabel: string;
  executorLabel: string;
  recipientsLabel: string;
  summary: string;
  detail?: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  ticketUrl: string | null;
}) {
  const lines = [
    `所属空间：${params.spaceName}`,
    `任务编号：${params.ref}`,
    `任务标题：${params.title}`,
    `当前状态：${params.statusLabel}`,
    `执行对象：${params.executorLabel}`,
    `通知对象：${params.recipientsLabel}`,
  ];
  if (params.fromStatus && params.toStatus && params.fromStatus !== params.toStatus) {
    lines.push(`状态流转：${params.fromStatus} -> ${params.toStatus}`);
  }
  lines.push("", `事件摘要：${params.summary}`);
  if (params.detail?.trim()) {
    lines.push("", "详细说明：", params.detail.trim());
  }
  if (params.ticketUrl) {
    lines.push("", `任务链接：${params.ticketUrl}`);
  }
  const text = lines.join("\n");

  const rows: Array<[string, string]> = [
    ["所属空间", params.spaceName],
    ["任务编号", params.ref],
    ["任务标题", params.title],
    ["当前状态", params.statusLabel],
    ["执行对象", params.executorLabel],
    ["通知对象", params.recipientsLabel],
  ];
  if (params.fromStatus && params.toStatus && params.fromStatus !== params.toStatus) {
    rows.push(["状态流转", `${params.fromStatus} -> ${params.toStatus}`]);
  }
  const htmlRows = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 12px 6px 0;color:#64748b;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#0f172a;font-weight:500;">${escapeHtml(value)}</td></tr>`,
    )
    .join("");

  const detailHtml = params.detail?.trim()
    ? `<div style="margin-top:14px;padding:12px 14px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;white-space:pre-wrap;color:#1e293b;font-size:13px;line-height:1.6;">${escapeHtml(params.detail.trim())}</div>`
    : "";
  const linkHtml = params.ticketUrl
    ? `<p style="margin-top:16px;"><a href="${escapeHtml(params.ticketUrl)}" style="display:inline-block;padding:8px 14px;border-radius:6px;background:#2563eb;color:#ffffff;text-decoration:none;font-size:13px;">前往看板查看任务</a></p>`
    : "";

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;max-width:640px;color:#0f172a;font-size:14px;line-height:1.6;"><p style="margin:0 0 12px;font-size:15px;font-weight:600;">${escapeHtml(params.summary)}</p><table style="border-collapse:collapse;width:100%;font-size:13px;">${htmlRows}</table>${detailHtml}${linkHtml}</div>`;

  return { text, html };
}

function supportsMailTables(prisma: PrismaClient): boolean {
  const client = prisma as unknown as Record<string, Record<string, unknown> | undefined>;
  return (
    typeof (prisma as Partial<PrismaClient>).$transaction === "function" &&
    typeof client.ticket?.findFirst === "function" &&
    typeof client.spaceMember?.findMany === "function" &&
    typeof client.botEmailAddress?.findUnique === "function" &&
    typeof client.botEmailMessage?.create === "function"
  );
}

export async function notifyTicketLifecycleEmail(
  deps: TicketEmailNotificationDeps,
  input: NotifyTicketLifecycleEmailInput,
): Promise<void> {
  if (!supportsMailTables(deps.prisma)) return;

  try {
    const delivered = await runAsSystem("deliver ticket lifecycle email notifications", async () => {
      const ticket = await deps.prisma.ticket.findFirst({
        where: { id: input.ticketId, spaceId: input.spaceId },
        select: {
          id: true,
          number: true,
          title: true,
          status: true,
          stageKey: true,
          assigneeBotId: true,
          assigneeGroupId: true,
          assigneeUserId: true,
          createdByUserId: true,
          board: { select: { ticketPrefix: true } },
          space: { select: { name: true, organizationId: true } },
          statusRow: { select: { name: true, category: true } },
          assigneeBot: { select: { id: true, name: true, userId: true } },
          assigneeGroup: { select: { id: true, name: true } },
        },
      });
      if (!ticket) return null;

      const { organizationId } = ticket.space;
      const members = await deps.prisma.spaceMember.findMany({
        where: { spaceId: input.spaceId, organizationId },
        select: {
          userId: true,
          role: true,
          member: {
            select: {
              role: true,
              user: { select: { name: true, email: true } },
            },
          },
        },
        orderBy: { userId: "asc" },
      });
      if (members.length === 0) return null;

      const directUserIds = new Set(
        [ticket.assigneeUserId, ticket.createdByUserId].filter(
          (id): id is string => Boolean(id),
        ),
      );
      let candidates = members.filter(
        (item) =>
          hasRole(item.role, "owner") ||
          hasRole(item.member.role, "owner") ||
          directUserIds.has(item.userId),
      );
      if (candidates.length === 0) {
        candidates = members;
      }

      const prefs =
        typeof deps.prisma.notificationPreference?.findMany === "function"
          ? await deps.prisma.notificationPreference.findMany({
              where: {
                spaceId: input.spaceId,
                userId: { in: candidates.map((c) => c.userId) },
              },
              select: { userId: true, finish: true, help: true },
            })
          : [];
      const prefByUser = new Map(prefs.map((pref) => [pref.userId, pref]));

      const recipients = candidates.filter((item) => {
        const pref = prefByUser.get(item.userId);
        if (!pref) return true;
        return input.kind === "issue" ? pref.help : pref.finish;
      });
      if (recipients.length === 0) return null;

      const crewLeaderBotId =
        !input.actorBotId && !ticket.assigneeBotId && ticket.assigneeGroupId
          ? await ticketCrewLeader(deps.prisma, input.spaceId, ticket.assigneeGroupId)
          : null;
      const preferredBotId = input.actorBotId ?? ticket.assigneeBotId ?? crewLeaderBotId;

      const mailboxBot = preferredBotId
        ? await deps.prisma.bot.findFirst({
            where: { id: preferredBotId, spaceId: input.spaceId, archivedAt: null },
            select: { id: true, name: true },
          })
        : await deps.prisma.bot.findFirst({
            where: { spaceId: input.spaceId, archivedAt: null },
            select: { id: true, name: true },
            orderBy: { createdAt: "asc" },
          });

      const meta = KIND_META[input.kind];
      const ref = `${ticket.board.ticketPrefix}-${ticket.number}`;
      const summary = input.summary?.trim() || meta.summary;
      const subject = `[${meta.tag}] ${ref} ${ticket.title}`;
      const statusLabel = ticket.statusRow?.name || ticket.status;
      const executorParts: string[] = [];
      if (ticket.assigneeGroup?.name) executorParts.push(`小队：${ticket.assigneeGroup.name}`);
      if (ticket.assigneeBot?.name) executorParts.push(`智能体：${ticket.assigneeBot.name}`);
      else if (mailboxBot?.name && input.actorBotId) executorParts.push(`执行智能体：${mailboxBot.name}`);
      const executorLabel = executorParts.length > 0 ? executorParts.join(" / ") : "未指定执行智能体";
      const recipientEmails = [...new Set(recipients.map((r) => r.member.user.email).filter(Boolean))];
      const recipientsLabel = recipients
        .map((r) => {
          const displayName = r.member.user.name?.trim();
          return displayName ? `${displayName} <${r.member.user.email}>` : r.member.user.email;
        })
        .join("、");

      const { text, html } = formatEmailBody({
        spaceName: ticket.space.name,
        ref,
        title: ticket.title,
        statusLabel,
        executorLabel,
        recipientsLabel,
        summary,
        detail: input.detail,
        fromStatus: input.fromStatus,
        toStatus: input.toStatus,
        ticketUrl: buildTicketUrl(deps.publicUrl, ticket.id),
      });

      let mailWritten = false;
      if (mailboxBot) {
        const mailboxName = await ensureBotMailboxName(deps.prisma, mailboxBot.id);
        if (mailboxName) {
          const domain = deps.inboundEmailDomain?.trim().toLowerCase() || "rakazo.local";
          const key = `ticket-notify:${ticket.id}:${input.kind}:${input.eventId}`;
          try {
            await deps.prisma.botEmailMessage.create({
              data: {
                spaceId: input.spaceId,
                botId: mailboxBot.id,
                key,
                threadId: `ticket-notify:${ticket.id}`,
                messageId: `<ticket-${ticket.id}-${input.kind}-${input.eventId}@${domain}>`,
                references: [],
                fromAddress: `${mailboxName}@${domain}`,
                fromName: `${mailboxBot.name} · 任务通知`,
                verified: true,
                sent: false,
                to: recipientEmails,
                cc: [],
                subject,
                text,
                attachments: [],
              },
            });
            mailWritten = true;
          } catch (error) {
            if (!isUniqueViolation(error)) throw error;
          }
        }
      }

      if (typeof deps.prisma.inboxItem?.createMany === "function") {
        const inboxBody = input.detail?.trim()
          ? `${summary}\n${input.detail.trim().slice(0, 300)}`
          : summary;
        await deps.prisma.inboxItem.createMany({
          data: recipients.map((recipient) => ({
            organizationId,
            spaceId: input.spaceId,
            recipientUserId: recipient.userId,
            type: meta.inboxType,
            importance: meta.importance,
            subjectType: "ticket",
            subjectId: ticket.id,
            title: subject,
            body: inboxBody,
            dedupeKey: `ticket-mail:${ticket.id}:${input.kind}:${input.eventId}:${recipient.userId}`,
          })),
          skipDuplicates: true,
        });
      }

      return { mailWritten, recipientEmails, subject, text, html };
    });

    if (!delivered) return;

    if (delivered.mailWritten && deps.events?.publishSpaceChange) {
      await deps.events.publishSpaceChange(input.spaceId, "mail").catch((error) => {
        getLogger().warn("ticket email mail-change publish failed", {
          "error.message": error instanceof Error ? error.message : String(error),
        });
      });
    }

    const provider = deps.notificationEmail ?? deps.email;
    if (provider && delivered.recipientEmails.length > 0) {
      const results = await Promise.allSettled(
        delivered.recipientEmails.map((to) =>
          provider.send({
            to,
            subject: delivered.subject,
            text: delivered.text,
            html: delivered.html,
          }),
        ),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          getLogger().warn("ticket lifecycle outbound email failed", {
            "error.message":
              result.reason instanceof Error ? result.reason.message : String(result.reason),
          });
        }
      }
    }
  } catch (error) {
    getLogger().error("ticket lifecycle email notification failed", error);
  }
}
