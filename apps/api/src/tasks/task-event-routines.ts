import type { PrismaClient } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type {
  TaskAutomationCandidate,
  TaskAutomationEvent,
} from "../content/task-automation-dedupe.js";
import {
  createPrismaAutomationIdempotencyStore,
  TaskAutomationIdempotencyGuard,
} from "../content/task-automation-dedupe.js";
import { deliverWebhookEvent, inboundRoutineOwnerWhere } from "../webhooks/webhook-inbound.js";

type TaskRoutineDeps = {
  prisma: PrismaClient;
  events: Parameters<typeof deliverWebhookEvent>[0]["events"];
  jobs: Parameters<typeof deliverWebhookEvent>[0]["jobs"];
};

type TicketRoutineEvent = TaskAutomationEvent;

const taskAutomationGuard = new TaskAutomationIdempotencyGuard();

/**
 * Start the Space's task-event routines for one ticket change. As with the other inbound
 * triggers, a routine's own bot runs it in the owner's chat, so only the owner's routines
 * may start from here. Nothing waits on this: a ticket change never fails because a
 * routine could not start.
 */
export async function wakeTaskEventRoutines(deps: TaskRoutineDeps, event: TicketRoutineEvent) {
  try {
    const candidates: TaskAutomationCandidate[] = await deps.prisma.routine.findMany({
      where: { spaceId: event.spaceId, active: true, taskEvents: true },
      select: {
        id: true,
        name: true,
        prompt: true,
        botId: true,
        userId: true,
        threadId: true,
        modelProvider: true,
        modelId: true,
        thinkingLevel: true,
        eventFilters: true,
        memberUserId: true,
        taskEvents: true,
      },
      orderBy: { updatedAt: "desc" },
    });
    if (!candidates.length) return;
    const store = createPrismaAutomationIdempotencyStore(deps.prisma);
    await taskAutomationGuard.dispatch({
      events: [{ ...event, triggers: event.triggers ?? ["task"] }],
      candidates,
      store,
      deliver: async (delivery) => {
        const visible = await deps.prisma.routine.findMany({
          where: {
            id: { in: delivery.routines.map(({ id }) => id) },
            ...inboundRoutineOwnerWhere(delivery.userId, delivery.threadId),
          },
          select: { id: true },
        });
        const allowed = new Set(visible.map(({ id }) => id));
        const runnable = delivery.routines.filter((routine) => allowed.has(routine.id));
        if (!runnable.length) return { ignored: true };
        return deliverWebhookEvent(
          { events: deps.events, jobs: deps.jobs, prisma: deps.prisma },
          {
            bot: { id: delivery.botId, spaceId: event.spaceId, userId: delivery.userId },
            threadId: delivery.threadId,
            memberUserId: delivery.userId,
          },
          {
            prompt: [
              `Ticket ${event.ref} (${event.title}) ${event.detail}.`,
              `Status: ${event.status}. Priority: ${event.priority}.`,
              event.assignee ? `Assigned to: ${event.assignee}.` : "Assigned to nobody.",
            ].join("\n"),
            routines: runnable,
            source: "tickets",
            idempotencyKey: delivery.idempotencyKey,
          },
        );
      },
    });
  } catch (error) {
    getLogger().error("ticket event routines", error);
  }
}
