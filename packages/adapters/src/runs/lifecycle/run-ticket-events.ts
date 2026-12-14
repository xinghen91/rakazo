import type { PrismaClient } from "@rakazo/db";
import { notifyTicketInbox, recordTicketEvent, ticketForRunThread } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import {
  notifyTicketLifecycleEmail,
  type TicketEmailNotificationDeps,
} from "../../tasks/ticket-email-notifications.js";

function resolveEmailDeps(
  depsOrPrisma: PrismaClient | TicketEmailNotificationDeps,
): TicketEmailNotificationDeps {
  if ("prisma" in depsOrPrisma && depsOrPrisma.prisma) {
    return depsOrPrisma;
  }
  return { prisma: depsOrPrisma as PrismaClient };
}

/**
 * Runs whose thread is a ticket's conversation leave a line in that ticket's timeline,
 * so the ticket shows when its executor started and how the attempt ended.
 */
export async function recordRunTicketEvent(
  depsOrPrisma: PrismaClient | TicketEmailNotificationDeps,
  run: { id: string; spaceId: string; threadId: string; botId: string },
  outcome: {
    kind: "run_started" | "run_failed" | "run_completed";
    error?: string;
    summary?: string;
  },
) {
  const emailDeps = resolveEmailDeps(depsOrPrisma);
  const { prisma } = emailDeps;
  try {
    const ticket = await ticketForRunThread(prisma, run.threadId, run.spaceId);
    if (!ticket) return;
    const failed = outcome.kind === "run_failed";
    await prisma.$transaction(async (tx) => {
      await recordTicketEvent(tx, {
        spaceId: ticket.spaceId,
        ticketId: ticket.ticketId,
        kind: outcome.kind,
        actor: { type: "bot", id: run.botId },
        metadata: { runId: run.id, ...(outcome.error ? { error: outcome.error } : {}) },
      });
      if (failed) {
        await notifyTicketInbox(tx, {
          spaceId: ticket.spaceId,
          ticketId: ticket.ticketId,
          title: "Executor failed",
          body: outcome.error ?? "The run failed.",
          authorUserId: null,
          type: "agent_blocked",
          eventId: run.id,
        });
      }
    });
    if (outcome.kind === "run_started") {
      await notifyTicketLifecycleEmail(emailDeps, {
        spaceId: ticket.spaceId,
        ticketId: ticket.ticketId,
        kind: "started",
        eventId: `run:${run.id}`,
        actorBotId: run.botId,
        summary: "执行智能体已正式开工运行该任务",
      });
    } else if (outcome.kind === "run_completed") {
      await notifyTicketLifecycleEmail(emailDeps, {
        spaceId: ticket.spaceId,
        ticketId: ticket.ticketId,
        kind: "completed",
        eventId: `run-completed:${run.id}`,
        actorBotId: run.botId,
        summary: "执行智能体已完成该任务运行",
        detail: outcome.summary?.trim() || undefined,
      });
    } else if (outcome.kind === "run_failed") {
      await notifyTicketLifecycleEmail(emailDeps, {
        spaceId: ticket.spaceId,
        ticketId: ticket.ticketId,
        kind: "issue",
        eventId: `run-failed:${run.id}`,
        actorBotId: run.botId,
        summary: "执行智能体在任务运行中出现异常",
        detail: outcome.error?.trim() || "运行失败，请查看运行日志排查原因。",
      });
    }
  } catch (error) {
    // Timeline history is a record of the run, never a reason to fail or retry the run itself.
    getLogger().error("ticket run event", error);
  }
}
