import type { PrismaClient } from "@rakazo/db";
import { notifyTicketInbox, recordTicketEvent, ticketForRunThread } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

/**
 * Runs whose thread is a ticket's conversation leave a line in that ticket's timeline,
 * so the ticket shows when its executor started and how the attempt ended.
 */
export async function recordRunTicketEvent(
  prisma: PrismaClient,
  run: { id: string; spaceId: string; threadId: string; botId: string },
  outcome: { kind: "run_started" | "run_failed" | "run_completed"; error?: string },
) {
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
  } catch (error) {
    // Timeline history is a record of the run, never a reason to fail or retry the run itself.
    getLogger().error("ticket run event", error);
  }
}
