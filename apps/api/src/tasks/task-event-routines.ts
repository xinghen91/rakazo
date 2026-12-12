import { storedRoutinesStartedBy } from "@rakazo/adapters";
import type { RoutineEvent } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { deliverWebhookEvent, inboundRoutineOwnerWhere } from "../webhooks/webhook-inbound.js";

type TaskRoutineDeps = {
  prisma: PrismaClient;
  events: Parameters<typeof deliverWebhookEvent>[0]["events"];
  jobs: Parameters<typeof deliverWebhookEvent>[0]["jobs"];
};

type TicketRoutineEvent = {
  spaceId: string;
  ticketId: string;
  eventId: string;
  ref: string;
  title: string;
  kind: "created" | "status_changed" | "commented" | "assignee_changed";
  status: string;
  priority: string;
  /** The agent or crew now assigned, by name, or none. */
  assignee: string | null;
  /** What changed, in a sentence, for the run to read. */
  detail: string;
};

/** A ticket event as a routine's condition reads it, with the fields `task` names. */
function ticketRoutineEvent(event: TicketRoutineEvent): RoutineEvent {
  const fields = {
    kind: event.kind,
    ref: event.ref,
    status: event.status,
    priority: event.priority,
    ...(event.assignee ? { assignee: event.assignee } : {}),
  };
  return {
    text: [event.ref, event.title, event.kind, event.status, event.priority, event.detail].join(
      "\n",
    ),
    field: (name) =>
      Object.hasOwn(fields, name) ? fields[name as keyof typeof fields] : undefined,
  };
}

/**
 * Start the Space's task-event routines for one ticket change. As with the other inbound
 * triggers, a routine's own bot runs it in the owner's chat, so only the owner's routines
 * may start from here. Nothing waits on this: a ticket change never fails because a
 * routine could not start.
 */
type CandidateRoutine = {
  id: string;
  name: string;
  prompt: string;
  botId: string;
  userId: string;
  threadId: string | null;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  eventFilters: unknown;
  memberUserId: string | null;
};

export async function wakeTaskEventRoutines(deps: TaskRoutineDeps, event: TicketRoutineEvent) {
  try {
    const candidates: CandidateRoutine[] = await deps.prisma.routine.findMany({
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
      },
      orderBy: { updatedAt: "desc" },
    });
    if (!candidates.length) return;
    const started: CandidateRoutine[] = storedRoutinesStartedBy<CandidateRoutine>(
      candidates,
      "task",
      ticketRoutineEvent(event),
    );
    if (!started.length) return;
    const byBot = new Map<string, typeof started>();
    for (const routine of started) {
      const list = byBot.get(routine.botId) ?? [];
      list.push(routine);
      byBot.set(routine.botId, list);
    }
    for (const [botId, routines] of byBot) {
      const first = routines[0];
      if (!first) continue;
      // A private routine runs in its member's own chat, which this wake does not resolve.
      if (!first.threadId) continue;
      const visible = await deps.prisma.routine.findMany({
        where: {
          id: { in: routines.map(({ id }) => id) },
          ...inboundRoutineOwnerWhere(first.userId, first.threadId),
        },
        select: { id: true },
      });
      const allowed = new Set(visible.map(({ id }) => id));
      const runnable = routines.filter((routine) => allowed.has(routine.id));
      if (!runnable.length) continue;
      await deliverWebhookEvent(
        { events: deps.events, jobs: deps.jobs, prisma: deps.prisma },
        {
          bot: { id: botId, spaceId: event.spaceId, userId: first.userId },
          threadId: first.threadId,
          memberUserId: first.userId,
        },
        {
          prompt: [
            `Ticket ${event.ref} (${event.title}) ${event.detail}.`,
            `Status: ${event.status}. Priority: ${event.priority}.`,
            event.assignee ? `Assigned to: ${event.assignee}.` : "Assigned to nobody.",
          ].join("\n"),
          routines: runnable,
          source: "tickets",
          // Each change is its own delivery, but one change delivered twice is one run.
          idempotencyKey: `ticket:${event.ticketId}:${event.kind}:${event.eventId}`,
        },
      );
    }
  } catch (error) {
    getLogger().error("ticket event routines", error);
  }
}
