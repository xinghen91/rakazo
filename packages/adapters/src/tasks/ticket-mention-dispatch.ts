import { createHash } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { mentionSpans } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { ensureBoard } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { createTicket } from "./ticket-tools.js";
import type { TicketChangeNotifier } from "./ticket-changes.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

export type MentionDispatchTarget =
  | { kind: "bot"; id: string; name: string }
  | { kind: "member"; id: string; name: string };

/**
 * Turn `@Name` in a person's message into work. A bot that is named gets a ticket it starts at
 * once; a person who is named gets a to-do waiting on their board. The message keeps the
 * mention as written, so the conversation still reads naturally.
 */
export async function dispatchMentionedWork(input: {
  prisma: PrismaClient;
  jobs: JobPublisher;
  spaceId: string;
  userId: string;
  text: string;
  targets: MentionDispatchTarget[];
  source: { threadId?: string; ticketId?: string; kind: "chat" | "ticket_comment" };
  onTicketChange?: TicketChangeNotifier;
}) {
  const { prisma, jobs, spaceId, userId, text, targets, source } = input;
  if (!text.trim() || targets.length === 0) return { created: [] as TicketSummary[] };

  // Only targets the message actually names become work. Names come from the picker, never
  // from guessing at free text, so a word that happens to match a name does not assign anything.
  const named = new Set(mentionSpans(text, targets.map((target) => target.name)).map((span) => span.name.toLowerCase()));
  const selected = targets.filter((target) => named.has(target.name.toLowerCase()));
  if (selected.length === 0) return { created: [] as TicketSummary[] };

  const assignmentBody = text.trim();
  const results: TicketSummary[] = [];
  const board = await ensureBoard(prisma, spaceId);
  for (const target of selected) {
    try {
      const sourceKey = `mention:${source.kind}:${source.threadId ?? source.ticketId}:${createHash("sha256").update(assignmentBody).digest("hex").slice(0, 16)}:${target.id}`;
      const existing = await prisma.ticket.findFirst({
        where: {
          spaceId,
          boardId: board.id,
          sourceKey,
        },
        select: { id: true, number: true, board: { select: { ticketPrefix: true } } },
      });
      if (existing) {
        results.push({
          id: existing.id,
          ref: `${existing.board.ticketPrefix}-${existing.number}`,
          kind: target.kind,
          assigneeId: target.id,
        });
        continue;
      }

      // The first sentence or line names the work; the whole message stays in the description.
      const titleSource =
        assignmentBody
          .split(/\r?\n/)
        .map((line) => line.replace(/@[^\s@]+/gu, "").trim())
        .find((line) => line.length > 0) ?? "新任务";
      const title = titleSource.length > 60 ? `${titleSource.slice(0, 60)}…` : titleSource;
      const created = await createTicket(
        {
          prisma,
          jobs,
          onTicketChange: input.onTicketChange,
        },
        {
          spaceId,
          userId,
          title,
          description: [
            "## 任务来源",
            `- 指派方式：${source.kind === "ticket_comment" ? "任务评论 @指派" : "对话 @指派"}`,
            ...(source.ticketId ? [`- 来源任务：${source.ticketId}`] : []),
            ...(source.threadId ? [`- 来源会话：${source.threadId}`] : []),
            "",
            "## 任务内容",
            assignmentBody,
            "",
            "> 本任务由 @指派自动创建，指派对象将按上述内容理解并执行。",
          ].join("\n"),
          ...(target.kind === "bot"
            ? { ownerBotId: target.id }
            : { assigneeUserId: target.id }),
          priority: "high",
          sourceKey,
        },
      );
      if ("error" in created) {
        getLogger().warn("mention ticket create failed", {
          "error.message": created.error,
          "target.kind": target.kind,
        });
        continue;
      }
      const ref = created.ticket.ref;
      if (source.ticketId) {
        await linkToSourceTicket(prisma, board.id, spaceId, source.ticketId, created.ticket.id);
      }
      results.push({
        id: created.ticket.id,
        ref,
        kind: target.kind,
        assigneeId: target.id,
      });
      if (target.kind === "bot") {
        await wakeTicketAssignee(
          { prisma, jobs },
          { spaceId, ticketId: created.ticket.id, botId: target.id },
        );
      }
    } catch (error) {
      // Assignment must never lose the message it came from.
      getLogger().error("mention dispatch failed", error);
    }
  }
  return { created: results };
}

/**
 * A ticket born from `@Name` on another ticket's comment is that ticket's child, so the board and
 * detail view show where it came from. Best effort: a link failure never loses the new ticket.
 */
async function linkToSourceTicket(
  prisma: PrismaClient,
  boardId: string,
  spaceId: string,
  parentId: string,
  childId: string,
) {
  try {
    const edge = { boardId, kind: "parent", fromTicketId: parentId, toTicketId: childId };
    const [source] = await prisma.ticket.findMany({
      where: { id: parentId, boardId, spaceId, archivedAt: null },
      select: { id: true },
    });
    if (!source) return;
    const existing = await prisma.ticketLink.findFirst({
      where: { boardId, kind: "parent", fromTicketId: parentId, toTicketId: childId },
      select: { kind: true },
    });
    if (existing) return;
    const [cycle] = await prisma.$queryRaw<{ cyclic: boolean }[]>`
      WITH RECURSIVE reachable(id) AS (
        SELECT ${childId}::text
        UNION
        SELECT links."toTicketId" FROM ticket_links AS links JOIN reachable
          ON links."fromTicketId" = reachable.id
        WHERE links."boardId" = ${boardId} AND links.kind = 'parent'
      )
      SELECT EXISTS (SELECT FROM reachable WHERE id = ${parentId}) AS cyclic
    `;
    if (cycle?.cyclic) return;
    await prisma.ticketLink.create({ data: edge });
  } catch (error) {
    getLogger().warn("mention ticket link failed", {
      "error.message": error instanceof Error ? error.message : String(error),
    });
  }
}

type TicketSummary = {
  id: string;
  ref: string;
  kind: "bot" | "member";
  assigneeId: string;
};
