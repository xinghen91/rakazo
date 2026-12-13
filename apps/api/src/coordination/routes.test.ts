import { randomUUID } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { runJobKey } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import type { Prisma, PrismaClient, CoordinationDraft as Row } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { handleRpcError } from "../rpc-errors.js";
import type { Progress } from "./execution.js";
import { executionView, transition, waitingDetailsFor } from "./execution.js";

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "operator@rakazo.test",
  isDeploymentOwner: false,
};

const otherSpaceActor: Actor = {
  ...actor,
  spaceId: "space-2",
};

const plan: CoordinationPlan = {
  title: "库存与排产协同",
  summary: "并发核对库存与排产",
  facts: [],
  rules: [],
  nodes: [
    {
      key: "stock",
      title: "核对库存",
      role: "采购",
      output: "库存单",
      needs: [],
      capabilities: ["mcp:erp:stock_query"],
    },
    {
      key: "schedule",
      title: "排产计划",
      role: "生产",
      output: "排产表",
      needs: [],
      capabilities: ["tool:browser_navigate"],
    },
  ],
  deliverables: ["库存单", "排产表"],
};

function makeDraftRow(progress: Progress, patch: Partial<Row> = {}): Row {
  return {
    id: "draft-1",
    spaceId: actor.spaceId,
    userId: actor.userId,
    requestId: randomUUID(),
    inputHash: "a".repeat(64),
    state: "draft",
    revision: 1,
    phase: "active",
    controlRevision: 2,
    rootTicketId: "root-ticket-1",
    startRequestId: randomUUID(),
    content: JSON.stringify({
      business: "核对库存并排产",
      plan,
      progress,
    }),
    createdAt: new Date("2026-12-13T00:00:00.000Z"),
    updatedAt: new Date("2026-12-13T00:00:00.000Z"),
    ...patch,
  };
}

function createRouteHarness({
  row,
  runStatus = "running",
  startedAt = new Date(Date.now() - 20 * 60_000),
  maxRunMinutes = 5,
}: {
  row: Row;
  runStatus?: string;
  startedAt?: Date;
  maxRunMinutes?: number;
}) {
  let stored = row;
  const runState = {
    id: "run-1",
    taskId: "task-1",
    threadId: "thread-1",
    botId: "bot-a",
    userId: actor.userId,
    spaceId: actor.spaceId,
    status: runStatus,
    startedAt,
    createdAt: startedAt,
    leaseFence: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000),
    bot: { name: "采购助手", maxRunMinutes, queueTimeoutHours: 2 },
    thread: {
      ticketId: "ticket-1",
      ticket: {
        spaceId: actor.spaceId,
        assigneeBotId: "bot-a",
        archivedAt: null,
        triagePending: false,
        status: "doing",
        statusRow: null,
        triageSnoozedUntil: null,
        outgoingLinks: [{ toTicketId: "root-ticket-1" }],
      },
    },
  };
  const cancelledJobs: string[] = [];
  const notifiedSpaces: string[] = [];

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: stored.id }]),
    user: { findUnique: vi.fn(async () => ({ labs: ["board"] })) },
    space: { findUnique: vi.fn(async () => ({ id: actor.spaceId })) },
    spaceMember: {
      findUnique: vi.fn(
        async ({ where }: { where: { spaceId_userId: { spaceId: string; userId: string } } }) =>
          where.spaceId_userId.userId === actor.userId
            ? {
                organizationId: "org-1",
                space: { deletingAt: null, pausedAt: null },
              }
            : null,
      ),
    },
    coordinationDraft: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.id === stored.id &&
        where.spaceId === stored.spaceId &&
        where.userId === stored.userId &&
        where.state === stored.state
          ? stored
          : null,
      ),
      update: vi.fn(
        async ({
          data,
        }: {
          data: { content: string; controlRevision?: { increment: number } };
        }) => {
          stored = {
            ...stored,
            content: data.content,
            controlRevision: stored.controlRevision + (data.controlRevision?.increment ?? 0),
          };
          return { id: stored.id };
        },
      ),
    },
    ticket: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.id === stored.rootTicketId && where.spaceId === stored.spaceId
          ? {
              id: stored.rootTicketId,
              spaceId: stored.spaceId,
              status: "todo",
              archivedAt: null,
              completedAt: null,
              triagePending: false,
              triageSnoozedUntil: null,
              board: { ticketPrefix: "FO" },
              statusRow: null,
              taskTypeId: null,
            }
          : null,
      ),
    },
    board: { findFirst: vi.fn(async () => null) },
    taskType: { findFirst: vi.fn(async () => null) },
    taskStatus: { findMany: vi.fn(async () => []) },
    run: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.id === runState.id && where.spaceId === runState.spaceId ? runState : null,
      ),
      findMany: vi.fn(async ({ where }: { where: { id?: { in?: string[] } } }) =>
        where.id?.in?.includes(runState.id) ? [runState] : [],
      ),
      updateMany: vi.fn(async () => ({ count: 1 })),
      updateManyAndReturn: vi.fn(async ({ data }: { data: { status?: string } }) => {
        if (data.status) runState.status = data.status;
        return [{ id: runState.id }];
      }),
    },
    attempt: {
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    task: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    externalEffect: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    secret: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    message: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    ticketComment: {
      findMany: vi.fn(async () => []),
    },
    artifact: {
      findMany: vi.fn(async () => []),
    },
    runEvent: {
      create: vi.fn(async () => ({ id: "ev-1" })),
    },
  };

  const prisma = {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };

  const deps = {
    prisma: prisma as unknown as PrismaClient,
    artifacts: {} as RouterDeps["artifacts"],
    jobs: {
      cancel: vi.fn(async (key: string) => {
        cancelledJobs.push(key);
      }),
    } as unknown as RouterDeps["jobs"],
    boardEvents: {
      notify: vi.fn(async (spaceId: string) => {
        notifiedSpaces.push(spaceId);
      }),
    } as unknown as RouterDeps["boardEvents"],
    env: { deploymentLabs: ["board"] },
  } as unknown as RouterDeps;

  const handler = new RPCHandler(createRouter(deps), {
    clientInterceptors: [onError((error, { path }) => handleRpcError(error, path))],
  });

  async function invoke(path: string, input: unknown, caller: Actor = actor) {
    const request = new Request(`http://localhost/rpc/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: input }),
    });
    const matched = await handler.handle(request, {
      prefix: "/rpc",
      context: { actor: caller },
    });
    if (!matched.matched) throw new Error(`Unmatched path: ${path}`);
    return {
      status: matched.response.status,
      body: await matched.response.json(),
    };
  }

  return { invoke, cancelledJobs, notifiedSpaces, getStored: () => stored };
}

describe("coordination C4 routes and execution wiring", () => {
  it("persists resourceLimits on start transition and enforces idempotent replay equality", () => {
    const requestId = randomUUID();
    const draftRow = makeDraftRow(
      { history: [], waiting: [], assignments: [] },
      { phase: null, controlRevision: 0, rootTicketId: null, startRequestId: null },
    );
    const limits = {
      maxToolConcurrency: 1,
      maxComputerConcurrency: 2,
      toolConcurrency: { "mcp:erp:stock_query": 1 },
      maxTotalRetries: 3,
    };
    const log: Progress = { history: [], waiting: [], assignments: [] };
    expect(
      transition(draftRow, log, {
        id: draftRow.id,
        requestId,
        revision: 1,
        confirmed: true,
        resourceLimits: limits,
      }),
    ).toBe("active");
    expect(log.resourceLimits).toEqual(limits);

    const startedRow = { ...draftRow, phase: "active", controlRevision: 1 };
    // Replaying with the exact same limits (even different key order) is idempotent.
    expect(
      transition(startedRow, log, {
        id: draftRow.id,
        requestId,
        revision: 1,
        confirmed: true,
        resourceLimits: {
          maxTotalRetries: 3,
          toolConcurrency: { "mcp:erp:stock_query": 1 },
          maxComputerConcurrency: 2,
          maxToolConcurrency: 1,
        },
      }),
    ).toBeNull();

    // Reusing the same requestId with different resourceLimits is rejected.
    expect(() =>
      transition(startedRow, log, {
        id: draftRow.id,
        requestId,
        revision: 1,
        confirmed: true,
        resourceLimits: { maxToolConcurrency: 2 },
      }),
    ).toThrow(/changed/i);
  });

  it("classifies capacity waits and revocation blocks in waitingDetailsFor", () => {
    expect(waitingDetailsFor("tool_capacity", ["mcp:erp:stock_query"], ["tool_capacity"])).toEqual({
      category: "capacity",
      congested: ["mcp:erp:stock_query"],
      excludedReasons: ["tool_capacity"],
    });
    expect(waitingDetailsFor("computer_capacity", [], ["computer_capacity"])).toEqual({
      category: "capacity",
      excludedReasons: ["computer_capacity"],
    });
    expect(
      waitingDetailsFor(
        "capabilities",
        ["mcp:erp:stock_query", "tool:browser_navigate", "skill:Inventory", "agent:bot-a"],
        ["capabilities"],
      ),
    ).toEqual({
      category: "revocation",
      revoked: [
        { kind: "mcp_tool", key: "mcp:erp:stock_query" },
        { kind: "builtin_tool", key: "tool:browser_navigate" },
        { kind: "skill", key: "skill:Inventory" },
        { kind: "agent", key: "agent:bot-a" },
      ],
      excludedReasons: ["capabilities"],
    });
    expect(waitingDetailsFor("ticket_comment", [], ["ticket_comment"])).toEqual({
      category: "revocation",
      revoked: [{ kind: "ticket_tool", key: "ticket_comment" }],
      excludedReasons: ["ticket_comment"],
    });
  });

  it("exposes resourceLimits, timedOut, and waiting details via coordination.get and stops timed-out tasks via coordination.stopTimedOut", async () => {
    const progress: Progress = {
      resourceLimits: { maxToolConcurrency: 1, maxComputerConcurrency: 1, maxTotalRetries: 2 },
      retryPolicy: {
        maxRetries: 2,
        allowReassignment: true,
        minutes: 60,
        deadline: "2099-01-01T00:00:00.000Z",
      },
      assignments: [
        {
          nodeKey: "stock",
          round: 1,
          ticketId: "ticket-1",
          ref: "FO-2",
          botId: "bot-a",
          runId: "run-1",
          taskId: "task-1",
          threadId: "thread-1",
        },
      ],
      waiting: [
        // Legacy waiting item without persisted details should still get enriched on read.
        { nodeKey: "schedule", reason: "capabilities", missing: ["tool:browser_navigate"] },
      ],
      history: [],
    };
    const harness = createRouteHarness({ row: makeDraftRow(progress) });

    const read = await harness.invoke("coordination/get", { id: "draft-1" });
    expect(read.status).toBe(200);
    expect(read.body.json.execution).toMatchObject({
      resourceLimits: { maxToolConcurrency: 1, maxComputerConcurrency: 1, maxTotalRetries: 2 },
      assignments: [
        expect.objectContaining({
          nodeKey: "stock",
          runId: "run-1",
          status: "running",
          timedOut: "run_timeout",
        }),
      ],
      waiting: [
        {
          nodeKey: "schedule",
          reason: "capabilities",
          missing: ["tool:browser_navigate"],
          details: {
            category: "revocation",
            revoked: [{ kind: "builtin_tool", key: "tool:browser_navigate" }],
          },
        },
      ],
    });

    // Cross-space caller is isolated and cannot stop another space's timed-out task.
    const foreign = await harness.invoke(
      "coordination/stopTimedOut",
      {
        id: "draft-1",
        requestId: randomUUID(),
        revision: 2,
        planVersion: 1,
        nodeKey: "stock",
        round: 1,
        runId: "run-1",
        reason: "跨空间尝试",
        confirmed: true,
      },
      otherSpaceActor,
    );
    expect(foreign.status).toBe(404);

    // Authorized caller stops the timed-out task and receives updated draft state.
    const stopped = await harness.invoke("coordination/stopTimedOut", {
      id: "draft-1",
      requestId: randomUUID(),
      revision: 2,
      planVersion: 1,
      nodeKey: "stock",
      round: 1,
      runId: "run-1",
      reason: "运行超时，停止后准备改派",
      confirmed: true,
    });
    expect(stopped.status).toBe(200);
    expect(harness.cancelledJobs).toEqual([runJobKey("run-1")]);
    expect(harness.notifiedSpaces).toEqual([actor.spaceId]);
    expect(stopped.body.json.execution).toMatchObject({
      revision: 3,
      assignments: [
        expect.objectContaining({
          nodeKey: "stock",
          status: "cancelled",
          stopped: expect.objectContaining({ reason: "run_timeout" }),
        }),
      ],
      waiting: expect.arrayContaining([
        expect.objectContaining({
          nodeKey: "stock",
          reason: "run_timeout",
          details: { category: "timeout" },
        }),
      ]),
    });
  });

  it("rejects coordination.stopTimedOut with COORDINATION_TIMEOUT_STOP_BLOCKED when run is not timed out", async () => {
    const progress: Progress = {
      assignments: [
        {
          nodeKey: "stock",
          round: 1,
          ticketId: "ticket-1",
          ref: "FO-2",
          botId: "bot-a",
          runId: "run-1",
          taskId: "task-1",
          threadId: "thread-1",
        },
      ],
      waiting: [],
      history: [],
    };
    const harness = createRouteHarness({
      row: makeDraftRow(progress),
      startedAt: new Date(Date.now() - 30_000),
      maxRunMinutes: 15,
    });
    const refused = await harness.invoke("coordination/stopTimedOut", {
      id: "draft-1",
      requestId: randomUUID(),
      revision: 2,
      planVersion: 1,
      nodeKey: "stock",
      round: 1,
      runId: "run-1",
      reason: "尝试提前停止",
      confirmed: true,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.json.code).toBe("COORDINATION_TIMEOUT_STOP_BLOCKED");
  });

  it("preserves explicit waiting details in executionView without overwriting them", async () => {
    const row = makeDraftRow({
      assignments: [],
      waiting: [
        {
          nodeKey: "stock",
          reason: "tool_capacity",
          missing: ["mcp:erp:stock_query"],
          details: {
            category: "capacity",
            congested: ["mcp:erp:stock_query"],
            excludedReasons: ["tool_capacity"],
          },
        },
      ],
      history: [],
    });
    const tx = {
      ticket: {
        findFirst: vi.fn(async () => ({
          id: "root-ticket-1",
          spaceId: actor.spaceId,
          status: "todo",
          archivedAt: null,
          completedAt: null,
          triagePending: false,
          triageSnoozedUntil: null,
          board: { ticketPrefix: "FO" },
          statusRow: null,
          taskTypeId: null,
        })),
      },
      board: { findFirst: vi.fn(async () => null) },
      taskType: { findFirst: vi.fn(async () => null) },
      taskStatus: { findMany: vi.fn(async () => []) },
      run: { findMany: vi.fn(async () => []) },
      message: { findMany: vi.fn(async () => []) },
      ticketComment: { findMany: vi.fn(async () => []) },
    };
    const view = await executionView(
      tx as unknown as Prisma.TransactionClient,
      row,
      plan,
      {} as RouterDeps["artifacts"],
    );
    expect(view.execution.waiting).toEqual([
      {
        nodeKey: "stock",
        reason: "tool_capacity",
        missing: ["mcp:erp:stock_query"],
        details: {
          category: "capacity",
          congested: ["mcp:erp:stock_query"],
          excludedReasons: ["tool_capacity"],
        },
      },
    ]);
  });
});
