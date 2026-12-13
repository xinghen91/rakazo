import { inboundDeliveryClientNonce, storedRoutinesStartedBy } from "@rakazo/adapters";
import type { RoutineEventTrigger } from "@rakazo/contracts";
import type { RoutineEvent } from "@rakazo/core";
import { INBOUND_ROUTINE_MAX } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";

export type TaskAutomationEventKind =
  | "created"
  | "status_changed"
  | "commented"
  | "assignee_changed";

export type TaskAutomationEvent = {
  spaceId: string;
  ticketId: string;
  eventId: string;
  /**
   * Optional logical action identifier shared across multiple sub-events produced by a single
   * user action (for example changing status and assignee together) or fanned out across triggers.
   */
  operationId?: string;
  ref: string;
  title: string;
  kind: TaskAutomationEventKind;
  status: string;
  priority: string;
  assignee: string | null;
  detail: string;
  triggers?: readonly RoutineEventTrigger[];
};

export type TaskAutomationCandidate = {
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
  taskEvents?: boolean;
  webhookEnabled?: boolean;
  githubEnabled?: boolean;
  messageProvider?: string | null;
  emailSenders?: unknown;
  watch?: unknown;
};

export type PlannedAutomationDelivery<T extends TaskAutomationCandidate = TaskAutomationCandidate> =
  {
    spaceId: string;
    ticketId: string;
    botId: string;
    threadId: string;
    userId: string;
    canonicalEventKey: string;
    idempotencyKey: string;
    deliveryKey: string;
    clientNonce: string;
    routines: T[];
    matchedRoutineIds: string[];
    matchedTriggers: RoutineEventTrigger[];
    matchedEventKinds: TaskAutomationEventKind[];
    prompt: string;
  };

export function canonicalTaskEventKey(
  event: Pick<TaskAutomationEvent, "spaceId" | "ticketId" | "eventId" | "operationId">,
): string {
  const operationId = event.operationId?.trim();
  if (operationId) {
    return `ticket-op:${event.spaceId}:${event.ticketId}:${operationId}`;
  }
  return `ticket-event:${event.spaceId}:${event.ticketId}:${event.eventId}`;
}

export function taskAutomationRoutineEvent(event: TaskAutomationEvent): RoutineEvent {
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

function candidateSupportsTrigger(
  candidate: TaskAutomationCandidate,
  trigger: RoutineEventTrigger,
): boolean {
  switch (trigger) {
    case "task":
      return candidate.taskEvents !== false;
    case "webhook":
      return Boolean(candidate.webhookEnabled);
    case "git":
      return Boolean(candidate.githubEnabled);
    case "chat":
      return Boolean(candidate.messageProvider);
    case "email":
      return Boolean(candidate.emailSenders);
    case "watch":
      return Boolean(candidate.watch);
  }
}

function buildMergedEventPrompt(events: readonly TaskAutomationEvent[]): string {
  const primary = events[0]!;
  const details = [...new Set(events.map((item) => item.detail.trim()).filter(Boolean))];
  const latest = events.at(-1)!;
  return [
    `Ticket ${primary.ref} (${primary.title}) ${details.join("; ")}.`,
    `Status: ${latest.status}. Priority: ${latest.priority}.`,
    latest.assignee ? `Assigned to: ${latest.assignee}.` : "Assigned to nobody.",
  ].join("\n");
}

/**
 * Evaluates all triggers and sub-events for a logical ticket change and deduplicates matched
 * routines so each routine appears at most once per logical event. Groups runnable routines by
 * `(botId, threadId)` so an unroutable private routine never drops runnable routines on the same bot.
 */
export function planTaskAutomationDeliveries<T extends TaskAutomationCandidate>(input: {
  events: readonly TaskAutomationEvent[];
  candidates: readonly T[];
  maxRoutinesPerDelivery?: number;
}): {
  deliveries: PlannedAutomationDelivery<T>[];
  skippedNoThreadRoutineIds: string[];
  deduplicatedMatches: number;
} {
  const { events, candidates, maxRoutinesPerDelivery = INBOUND_ROUTINE_MAX } = input;
  if (!events.length || !candidates.length) {
    return { deliveries: [], skippedNoThreadRoutineIds: [], deduplicatedMatches: 0 };
  }

  const byCanonicalEvent = new Map<string, TaskAutomationEvent[]>();
  for (const event of events) {
    const key = canonicalTaskEventKey(event);
    const bucket = byCanonicalEvent.get(key) ?? [];
    bucket.push(event);
    byCanonicalEvent.set(key, bucket);
  }

  const deliveries: PlannedAutomationDelivery<T>[] = [];
  const skippedNoThread = new Set<string>();
  let deduplicatedMatches = 0;

  for (const [canonicalEventKey, eventGroup] of byCanonicalEvent) {
    const matchedByRoutineId = new Map<
      string,
      {
        routine: T;
        triggers: Set<RoutineEventTrigger>;
        kinds: Set<TaskAutomationEventKind>;
      }
    >();

    for (const event of eventGroup) {
      const triggers = event.triggers?.length ? event.triggers : (["task"] as const);
      const routineEvent = taskAutomationRoutineEvent(event);
      for (const trigger of triggers) {
        const eligible = candidates.filter((candidate) =>
          candidateSupportsTrigger(candidate, trigger),
        );
        if (!eligible.length) continue;
        const started = storedRoutinesStartedBy(eligible, trigger, routineEvent);
        for (const routine of started) {
          const existing = matchedByRoutineId.get(routine.id);
          if (existing) {
            deduplicatedMatches += 1;
            existing.triggers.add(trigger);
            existing.kinds.add(event.kind);
          } else {
            matchedByRoutineId.set(routine.id, {
              routine,
              triggers: new Set([trigger]),
              kinds: new Set([event.kind]),
            });
          }
        }
      }
    }

    const grouped = new Map<
      string,
      {
        botId: string;
        threadId: string;
        userId: string;
        routines: T[];
        triggers: Set<RoutineEventTrigger>;
        kinds: Set<TaskAutomationEventKind>;
      }
    >();

    for (const entry of matchedByRoutineId.values()) {
      const { routine } = entry;
      if (!routine.threadId) {
        skippedNoThread.add(routine.id);
        continue;
      }
      const groupKey = `${routine.botId}\0${routine.threadId}`;
      const current = grouped.get(groupKey) ?? {
        botId: routine.botId,
        threadId: routine.threadId,
        userId: routine.userId,
        routines: [],
        triggers: new Set<RoutineEventTrigger>(),
        kinds: new Set<TaskAutomationEventKind>(),
      };
      if (current.routines.length < maxRoutinesPerDelivery) {
        current.routines.push(routine);
        for (const trigger of entry.triggers) current.triggers.add(trigger);
        for (const kind of entry.kinds) current.kinds.add(kind);
      }
      grouped.set(groupKey, current);
    }

    const primary = eventGroup[0]!;
    const prompt = buildMergedEventPrompt(eventGroup);
    for (const group of grouped.values()) {
      const idempotencyKey = canonicalEventKey;
      const deliveryKey = `${canonicalEventKey}:${group.botId}:${group.threadId}`;
      const clientNonce = inboundDeliveryClientNonce("tickets", group.botId, idempotencyKey);
      deliveries.push({
        spaceId: primary.spaceId,
        ticketId: primary.ticketId,
        botId: group.botId,
        threadId: group.threadId,
        userId: group.userId,
        canonicalEventKey,
        idempotencyKey,
        deliveryKey,
        clientNonce,
        routines: group.routines,
        matchedRoutineIds: group.routines.map((routine) => routine.id),
        matchedTriggers: [...group.triggers],
        matchedEventKinds: [...group.kinds],
        prompt,
      });
    }
  }

  return {
    deliveries,
    skippedNoThreadRoutineIds: [...skippedNoThread],
    deduplicatedMatches,
  };
}

export type AutomationIdempotencyStore = {
  /** Returns true when this delivery has already been persisted or claimed. */
  hasDelivered(delivery: PlannedAutomationDelivery): Promise<boolean> | boolean;
  /** Marks the delivery as completed after a successful dispatch. */
  markDelivered?(delivery: PlannedAutomationDelivery): Promise<void> | void;
};

/** In-memory idempotency store for deterministic tests and process-local deduplication. */
export function createMemoryAutomationIdempotencyStore(): AutomationIdempotencyStore & {
  keys: Set<string>;
} {
  const keys = new Set<string>();
  return {
    keys,
    hasDelivered: (delivery) => keys.has(delivery.deliveryKey),
    markDelivered: (delivery) => {
      keys.add(delivery.deliveryKey);
    },
  };
}

/** Persistent Prisma lookup matching `deliverWebhookEvent`'s `clientNonce` across bot chats. */
export function createPrismaAutomationIdempotencyStore(
  prisma: Pick<PrismaClient, "message">,
): AutomationIdempotencyStore {
  return {
    async hasDelivered(delivery) {
      const existing = await prisma.message.findFirst({
        where: {
          clientNonce: delivery.clientNonce,
          thread: {
            OR: [
              { id: delivery.threadId },
              { botId: delivery.botId },
              { memberBotId: delivery.botId, memberUserId: delivery.userId },
            ],
          },
        },
        select: { id: true },
      });
      return Boolean(existing);
    },
  };
}

/**
 * Executes planned automation deliveries with both in-flight concurrency protection and persistent
 * idempotency checks, guaranteeing at-most-once firing per `(canonicalEventKey, botId, threadId)`.
 */
export class TaskAutomationIdempotencyGuard {
  private readonly inFlight = new Map<string, Promise<void>>();

  async dispatch<T extends TaskAutomationCandidate>(input: {
    events: readonly TaskAutomationEvent[];
    candidates: readonly T[];
    store: AutomationIdempotencyStore;
    deliver: (delivery: PlannedAutomationDelivery<T>) => Promise<{ ignored?: boolean } | undefined>;
    maxRoutinesPerDelivery?: number;
  }): Promise<{
    planned: number;
    delivered: number;
    deduplicated: number;
    deduplicatedMatches: number;
    skippedNoThreadRoutineIds: string[];
  }> {
    const plan = planTaskAutomationDeliveries({
      events: input.events,
      candidates: input.candidates,
      maxRoutinesPerDelivery: input.maxRoutinesPerDelivery,
    });

    let delivered = 0;
    let deduplicated = 0;

    for (const delivery of plan.deliveries) {
      while (this.inFlight.has(delivery.deliveryKey)) {
        await this.inFlight.get(delivery.deliveryKey);
      }

      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.inFlight.set(delivery.deliveryKey, pending);

      try {
        if (await input.store.hasDelivered(delivery)) {
          deduplicated += 1;
          continue;
        }
        const outcome = await input.deliver(delivery);
        if (outcome?.ignored) {
          deduplicated += 1;
        } else {
          await input.store.markDelivered?.(delivery);
          delivered += 1;
        }
      } finally {
        this.inFlight.delete(delivery.deliveryKey);
        release();
      }
    }

    return {
      planned: plan.deliveries.length,
      delivered,
      deduplicated,
      deduplicatedMatches: plan.deduplicatedMatches,
      skippedNoThreadRoutineIds: plan.skippedNoThreadRoutineIds,
    };
  }
}
