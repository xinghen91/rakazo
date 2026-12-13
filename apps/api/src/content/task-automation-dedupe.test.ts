import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { TaskAutomationCandidate, TaskAutomationEvent } from "./task-automation-dedupe.js";
import {
  canonicalTaskEventKey,
  createMemoryAutomationIdempotencyStore,
  createPrismaAutomationIdempotencyStore,
  planTaskAutomationDeliveries,
  TaskAutomationIdempotencyGuard,
} from "./task-automation-dedupe.js";

function makeCandidate(overrides: Partial<TaskAutomationCandidate> = {}): TaskAutomationCandidate {
  return {
    id: "routine-1",
    name: "On task update",
    prompt: "Check ticket progress",
    botId: "bot-1",
    userId: "user-1",
    threadId: "thread-1",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    eventFilters: {},
    memberUserId: null,
    taskEvents: true,
    webhookEnabled: false,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<TaskAutomationEvent> = {}): TaskAutomationEvent {
  return {
    spaceId: "space-1",
    ticketId: "ticket-1",
    eventId: "event-1",
    ref: "OPS-1",
    title: "Inspect inventory",
    kind: "status_changed",
    status: "doing",
    priority: "high",
    assignee: "bot-1",
    detail: "moved to doing",
    ...overrides,
  };
}

describe("multi-trigger task automation deduplication", () => {
  it("deduplicates a routine matched by multiple triggers and sub-events of one logical action", () => {
    const multiTriggerRoutine = makeCandidate({
      id: "routine-multi",
      taskEvents: true,
      webhookEnabled: true,
      eventFilters: {
        task: { where: { kind: ["status_changed", "assignee_changed"] } },
        webhook: { contains: ["OPS-1"] },
      },
    });
    const statusEvent = makeEvent({
      eventId: "evt-status",
      operationId: "op-42",
      kind: "status_changed",
      detail: "moved to doing",
      triggers: ["task", "webhook"],
    });
    const assigneeEvent = makeEvent({
      eventId: "evt-assignee",
      operationId: "op-42",
      kind: "assignee_changed",
      detail: "changed assignee",
      triggers: ["task", "webhook"],
    });

    expect(canonicalTaskEventKey(statusEvent)).toBe(canonicalTaskEventKey(assigneeEvent));

    const plan = planTaskAutomationDeliveries({
      events: [statusEvent, assigneeEvent],
      candidates: [multiTriggerRoutine],
    });

    expect(plan.deliveries).toHaveLength(1);
    expect(plan.deduplicatedMatches).toBe(3);
    expect(plan.deliveries[0]).toMatchObject({
      botId: "bot-1",
      threadId: "thread-1",
      matchedRoutineIds: ["routine-multi"],
      matchedTriggers: ["task", "webhook"],
      matchedEventKinds: ["status_changed", "assignee_changed"],
      idempotencyKey: "ticket-op:space-1:ticket-1:op-42",
    });
    expect(plan.deliveries[0]?.prompt).toContain("moved to doing; changed assignee");
  });

  it("keeps runnable routines on a bot even when another routine on the same bot has no threadId", () => {
    const unroutable = makeCandidate({ id: "routine-private", threadId: null });
    const runnable = makeCandidate({ id: "routine-shared", threadId: "thread-shared" });
    const plan = planTaskAutomationDeliveries({
      events: [makeEvent()],
      candidates: [unroutable, runnable],
    });

    expect(plan.skippedNoThreadRoutineIds).toEqual(["routine-private"]);
    expect(plan.deliveries).toHaveLength(1);
    expect(plan.deliveries[0]?.matchedRoutineIds).toEqual(["routine-shared"]);
  });

  it("guarantees once-only delivery across replays and concurrent duplicate triggers", async () => {
    const guard = new TaskAutomationIdempotencyGuard();
    const store = createMemoryAutomationIdempotencyStore();
    const candidate = makeCandidate({
      id: "routine-once",
      taskEvents: true,
      webhookEnabled: true,
    });
    const event = makeEvent({ eventId: "evt-100", triggers: ["task", "webhook"] });

    let releaseDelivery!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const deliver = vi.fn(async () => {
      await gate;
      return { ignored: false };
    });

    const concurrent = [
      guard.dispatch({ events: [event], candidates: [candidate], store, deliver }),
      guard.dispatch({ events: [event], candidates: [candidate], store, deliver }),
      guard.dispatch({ events: [event], candidates: [candidate], store, deliver }),
    ];
    releaseDelivery();
    const results = await Promise.all(concurrent);

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(results.reduce((sum, item) => sum + item.delivered, 0)).toBe(1);
    expect(results.reduce((sum, item) => sum + item.deduplicated, 0)).toBe(2);

    // A subsequent replay after completion is still deduplicated.
    const replay = await guard.dispatch({
      events: [event],
      candidates: [candidate],
      store,
      deliver,
    });
    expect(replay).toMatchObject({ planned: 1, delivered: 0, deduplicated: 1 });
    expect(deliver).toHaveBeenCalledTimes(1);

    // A distinct event on the same ticket triggers independently.
    const secondEvent = makeEvent({ eventId: "evt-101", detail: "moved to review" });
    const nextResult = await guard.dispatch({
      events: [secondEvent],
      candidates: [candidate],
      store,
      deliver,
    });
    expect(nextResult).toMatchObject({ planned: 1, delivered: 1, deduplicated: 0 });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("releases the single-flight guard on transient failure so a retry can succeed once", async () => {
    const guard = new TaskAutomationIdempotencyGuard();
    const store = createMemoryAutomationIdempotencyStore();
    const candidate = makeCandidate();
    const event = makeEvent({ eventId: "evt-retry" });
    const deliver = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary outage"))
      .mockResolvedValueOnce({ ignored: false });

    await expect(
      guard.dispatch({ events: [event], candidates: [candidate], store, deliver }),
    ).rejects.toThrow("temporary outage");

    const retried = await guard.dispatch({
      events: [event],
      candidates: [candidate],
      store,
      deliver,
    });
    expect(retried).toMatchObject({ planned: 1, delivered: 1, deduplicated: 0 });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("checks persistent Prisma message clientNonce to prevent duplicate delivery across restarts", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "msg-1" });
    const prisma = { message: { findFirst } } as unknown as PrismaClient;
    const store = createPrismaAutomationIdempotencyStore(prisma);
    const guard = new TaskAutomationIdempotencyGuard();
    const deliver = vi.fn(async () => ({ ignored: false }));
    const event = makeEvent({ eventId: "evt-persist" });
    const candidate = makeCandidate();

    const first = await guard.dispatch({
      events: [event],
      candidates: [candidate],
      store,
      deliver,
    });
    const second = await guard.dispatch({
      events: [event],
      candidates: [candidate],
      store,
      deliver,
    });

    expect(first).toMatchObject({ delivered: 1, deduplicated: 0 });
    expect(second).toMatchObject({ delivered: 0, deduplicated: 1 });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
