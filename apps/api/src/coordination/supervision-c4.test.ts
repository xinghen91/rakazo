import { createHash, randomUUID } from "node:crypto";
import { runJobKey } from "@rakazo/adapter-kit";
import { mcpToolName } from "@rakazo/adapters";
import type { ActionApprovalRule, CoordinationPlan } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { RUN_TURN_CHECKPOINT_KIND, runAsTenant } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import {
  activePlanToolUsage,
  matchCoordinationCapabilities,
  toolConcurrencyBlock,
  waitingReasonForMatch,
} from "./capabilities.js";
import { dispatchInTransaction } from "./dispatch.js";
import type { CoordinationResourceLimits, Progress } from "./execution.js";
import { applyCoordinationCommand } from "./launch.js";
import { inspectAssignments, recordReview } from "./review.js";
import {
  assessRetryBudget,
  assessRework,
  assessRunTimeout,
  guardAssignmentCallback,
  planReworkInTransaction,
  stopTimedOutNodeInTransaction,
} from "./rework.js";
import { applyRework, stopTimedOutNode } from "./rework-command.js";

const scope = { spaceId: "space-c4", userId: "owner-c4" };
const actor = {
  ...scope,
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const stockTool = "mcp:stock:get_items";
const stockRuntimeTool = mcpToolName("stock", "get_items");
type Discovery = NonNullable<
  Parameters<typeof matchCoordinationCapabilities>[0]["discoveries"]
>[number];

function makePlan(nodes: CoordinationPlan["nodes"]): CoordinationPlan {
  return {
    title: "Furniture delivery",
    summary: "Check stock and capacity in parallel",
    facts: [],
    rules: [],
    nodes,
    deliverables: nodes.map((node) => node.output),
  };
}

function capabilityFixture(options?: {
  resourceLimits?: CoordinationResourceLimits;
  activeToolUsage?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  leases?: Array<{ computerId: string; botId: string; runId: string; expiresAt?: Date }>;
}) {
  const checkedAt = new Date(Date.now() - 1000);
  const validUntil = new Date(Date.now() + 60_000);
  const discovery: Discovery = {
    ...scope,
    serverId: "inventory",
    revision: 2,
    checkedAt,
    validUntil,
    auth: { status: "connected" as const, secretId: "secret-1", expiresAt: validUntil },
    tools: [
      {
        name: "get_items",
        approvalKey: stockRuntimeTool,
        readOnly: true,
      },
    ],
  };
  const server = {
    id: "inventory",
    slug: "stock",
    enabled: true,
    revision: 2,
    healthCheckedAt: checkedAt,
    healthStatus: "ok",
    healthToolCount: 1,
    secretId: "secret-1",
    transport: "streamable_http",
    organizationId: null as string | null,
    allBots: false,
    assignments: [
      { botId: "bot-a", allowAllTools: false, allowedTools: ["get_items"] },
      { botId: "bot-b", allowAllTools: false, allowedTools: ["get_items"] },
    ],
  };
  const bots = [
    {
      id: "bot-a",
      name: "Analyst A",
      maxTaskConcurrency: 5,
      disabledBuiltinTools: [] as string[],
      computerId: null as string | null,
      computerSwitching: false,
      computer: null as null | {
        spaceId: string;
        state: string;
        restorePending: boolean;
        controlHolder?: string;
        controlLeaseExpiresAt?: Date | null;
        controlBotId?: string | null;
      },
      _count: { runs: 0 },
    },
    {
      id: "bot-b",
      name: "Analyst B",
      maxTaskConcurrency: 5,
      disabledBuiltinTools: [] as string[],
      computerId: null as string | null,
      computerSwitching: false,
      computer: null as null | {
        spaceId: string;
        state: string;
        restorePending: boolean;
        controlHolder?: string;
        controlLeaseExpiresAt?: Date | null;
        controlBotId?: string | null;
      },
      _count: { runs: 0 },
    },
  ];
  const skills = [
    {
      id: "skill-inv",
      name: "Inventory",
      description: "Check inventory",
      content: "body",
      source: "user",
    },
  ];
  const secrets = [{ id: "secret-1" }];
  const rules: ActionApprovalRule[] = [];
  const leases = options?.leases ?? [];
  const prisma = {
    spaceMember: {
      findFirst: async () => ({ member: { user: { labs: ["board"] } } }),
      findUnique: async () => ({ space: {} }),
    },
    bot: { findMany: async () => [...bots] },
    computerExecutionLease: { findMany: async () => [...leases] },
    user: { findUnique: async () => ({ hiddenBuiltinSkills: [] }) },
    space: { findFirst: async () => null },
    agentSkill: { findMany: async () => [...skills] },
    spacePolicy: { findUnique: async () => null },
    spaceSettingOverride: { findUnique: async () => null },
    userModelRoleChoice: { findMany: async () => [] },
    mcpServer: { findMany: async () => [server] },
    secret: { findMany: async () => [...secrets] },
    userActionApprovalRule: { findMany: async () => [...rules] },
  } as unknown as PrismaClient;
  const deps = {
    prisma,
    billingEnabled: false,
    discoveries: [discovery],
    defaults: { deployment: { provider: "openai", model: "test" }, env: {} },
    resourceLimits: options?.resourceLimits,
    activeToolUsage: options?.activeToolUsage,
  };
  return { deps, bots, server, discovery, skills, secrets, rules, leases };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("C4 running timeout stop, reassignment, and stale callback protection", () => {
  it("classifies execution, queue, and deadline timeouts while ignoring terminal and non-expired runs", () => {
    const t0 = Date.parse("2026-12-13T09:00:00.000Z");
    expect(
      assessRunTimeout(
        { status: "running", startedAt: new Date(t0), maxRunMinutes: 10 },
        t0 + 9 * 60_000,
      ),
    ).toEqual({ timedOut: false });
    expect(
      assessRunTimeout(
        { status: "running", startedAt: new Date(t0), maxRunMinutes: 10 },
        t0 + 10 * 60_000,
      ),
    ).toEqual({ timedOut: true, reason: "run_timeout" });
    expect(
      assessRunTimeout(
        { status: "queued", createdAt: new Date(t0), queueTimeoutHours: 2 },
        t0 + 2 * 3_600_000,
      ),
    ).toEqual({ timedOut: true, reason: "queue_timeout" });
    expect(
      assessRunTimeout(
        { status: "waiting_input", startedAt: new Date(t0), maxRunMinutes: 10 },
        t0 + 20 * 60_000,
      ),
    ).toEqual({ timedOut: false });
    expect(
      assessRunTimeout(
        { status: "waiting_input", startedAt: new Date(t0), maxRunMinutes: 10 },
        t0 + 20 * 60_000,
        { deadline: new Date(t0 + 15 * 60_000) },
      ),
    ).toEqual({ timedOut: true, reason: "run_timeout" });
    for (const status of ["completed", "failed", "cancelled"]) {
      expect(
        assessRunTimeout({ status, startedAt: new Date(t0), maxRunMinutes: 1 }, t0 + 60 * 60_000),
      ).toEqual({ timedOut: false });
    }
  });

  it("stops a timed-out running task atomically, allows safe reassignment, and blocks stale round callbacks", async () => {
    const startedAt = new Date("2026-12-13T09:00:00.000Z");
    vi.useFakeTimers({ now: new Date("2026-12-13T09:05:00.000Z") });
    const plan = makePlan([
      { key: "stock", title: "Check stock", role: "Analyst", output: "Stock report", needs: [] },
    ]);
    const round1 = {
      nodeKey: "stock",
      round: 1,
      runId: "run-1",
      ticketId: "ticket-1",
      ref: "T-2",
      taskId: "task-1",
      threadId: "thread-1",
      botId: "bot-a",
    };
    const progress: Progress = {
      assignments: [round1],
      waiting: [],
      history: [],
      retryPolicy: {
        maxRetries: 2,
        allowReassignment: true,
        minutes: 60,
        deadline: "2026-12-13T10:00:00.000Z",
      },
    };
    const row = {
      ...scope,
      id: "draft-1",
      state: "draft",
      phase: "active",
      revision: 1,
      controlRevision: 2,
      rootTicketId: "root-1",
      startRequestId: randomUUID(),
      updatedAt: new Date(),
      content: JSON.stringify({ business: "Furniture", plan, progress }),
    };
    const runRecord = {
      id: round1.runId,
      taskId: round1.taskId,
      threadId: round1.threadId,
      botId: round1.botId,
      userId: scope.userId,
      spaceId: scope.spaceId,
      status: "running",
      startedAt,
      createdAt: startedAt,
      leaseFence: 1,
      leaseOwner: "worker-1" as string | null,
      leaseExpiresAt: new Date("2026-12-13T09:15:00.000Z") as Date | null,
      bot: { name: "Analyst A", maxRunMinutes: 10, queueTimeoutHours: 24 },
      effects: [{ kind: RUN_TURN_CHECKPOINT_KIND, status: RUN_TURN_CHECKPOINT_KIND }],
      attempts: [{ id: "att-1", status: "running" }],
      thread: {
        ticketId: round1.ticketId,
        ticket: {
          spaceId: scope.spaceId,
          assigneeBotId: round1.botId,
          archivedAt: null,
          triagePending: false,
          status: "doing",
          statusRow: null,
          triageSnoozedUntil: null,
          outgoingLinks: [{ toTicketId: row.rootTicketId }],
        },
      },
    };
    const caps = capabilityFixture();
    const cancelledJobs: string[] = [];
    const tx = {
      ...caps.deps.prisma,
      $queryRaw: async () => [],
      coordinationDraft: {
        findFirst: async () => row,
        update: async ({ data }: { data: { content: string } }) => {
          row.content = data.content;
          row.controlRevision++;
          return { id: row.id };
        },
      },
      ticket: {
        findFirst: async () => ({
          number: 1,
          status: "todo",
          board: { ticketPrefix: "T" },
          triageSnoozedUntil: null,
        }),
      },
      run: {
        findFirst: async ({ where }: { where: { leaseOwner?: null } }) => {
          if (where.leaseOwner === null && runRecord.leaseOwner !== null) return null;
          return {
            ...runRecord,
            attempts: runRecord.attempts.filter((a) => a.status === "running"),
          };
        },
        findMany: async () => [runRecord],
        updateManyAndReturn: async ({
          where,
          data,
        }: {
          where: { status: { in: string[] } };
          data: { status: string; leaseOwner: null; leaseExpiresAt: null };
        }) => {
          if (!where.status.in.includes(runRecord.status)) return [];
          runRecord.status = data.status;
          runRecord.leaseOwner = data.leaseOwner;
          runRecord.leaseExpiresAt = data.leaseExpiresAt;
          return [{ id: runRecord.id }];
        },
      },
      attempt: {
        updateMany: async () => {
          for (const attempt of runRecord.attempts) attempt.status = "cancelled";
          return { count: 1 };
        },
      },
      task: { updateMany: async () => ({ count: 1 }) },
      externalEffect: {
        deleteMany: async () => ({ count: 0 }),
        updateMany: async () => ({ count: 0 }),
      },
      secret: { deleteMany: async () => ({ count: 0 }) },
      message: { findMany: async () => [] },
      ticketEvent: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    const stopRequestId = randomUUID();
    const stopInput = {
      id: row.id,
      requestId: stopRequestId,
      revision: row.controlRevision,
      planVersion: row.revision,
      nodeKey: "stock",
      round: 1,
      runId: round1.runId,
      reason: "Execution exceeded maxRunMinutes",
      confirmed: true as const,
    };

    // Before 10 minutes elapse, stopping as timed out is refused.
    const tooEarly = await runAsTenant(scope, () =>
      stopTimedOutNodeInTransaction(tx, scope, stopInput),
    );
    expect(tooEarly).toMatchObject({ status: "blocked", reason: "not_timed_out" });
    expect(runRecord.status).toBe("running");

    // Advance clock to exact timeout threshold (10 minutes) and stop via outer command.
    vi.setSystemTime(new Date("2026-12-13T09:10:00.000Z"));
    const deps = {
      prisma: {
        ...caps.deps.prisma,
        $transaction: async (work: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          work(tx),
      },
      jobs: {
        enqueue: vi.fn(),
        cancel: vi.fn(async (key: string) => {
          cancelledJobs.push(key);
        }),
      },
      boardEvents: { notify: vi.fn(async () => {}) },
      env: {},
    } as unknown as RouterDeps;
    const stopped = await runAsTenant(scope, () => stopTimedOutNode(deps, actor, stopInput));
    expect(stopped).toEqual({
      status: "stopped",
      runId: round1.runId,
      reason: "run_timeout",
      nextRevision: 3,
    });
    expect(runRecord.status).toBe("cancelled");
    expect(runRecord.leaseOwner).toBeNull();
    expect(cancelledJobs).toEqual([runJobKey(round1.runId)]);

    // Exact replay is idempotent; reusing requestId with different reason is rejected.
    const replay = await runAsTenant(scope, () =>
      stopTimedOutNodeInTransaction(tx, scope, stopInput),
    );
    expect(replay).toEqual({ status: "replayed", runId: round1.runId });
    const reused = await runAsTenant(scope, () =>
      stopTimedOutNodeInTransaction(tx, scope, { ...stopInput, reason: "Different" }),
    );
    expect(reused).toMatchObject({ status: "blocked", reason: "request_used" });

    // If the timed-out run had an uncertain external side effect, reassignment still stops for manual verification.
    runRecord.effects.push({ kind: "send_email", status: "uncertain" });
    const verifyEffects = await runAsTenant(scope, () =>
      planReworkInTransaction(
        tx,
        { ...caps.deps, artifacts: {} as never },
        scope,
        {
          id: row.id,
          requestId: randomUUID(),
          revision: row.controlRevision,
          planVersion: row.revision,
          nodeKey: "stock",
          round: 1,
          runId: round1.runId,
          cause: "failed",
          version: null,
          action: "reassign",
          botId: "bot-b",
          reason: "Reassign after timeout",
          confirmed: true,
        },
        {
          maxRetries: 2,
          deadline: new Date("2026-12-13T10:00:00.000Z"),
          allowReassignment: true,
          allowedCauses: ["failed", "rejected", "stale"],
        },
      ),
    );
    expect(verifyEffects).toEqual({ status: "manual", reason: "verify_effects" });

    // Remove uncertain effect -> reassignment to bot-b succeeds and creates round 2.
    runRecord.effects.pop();
    const planned = await runAsTenant(scope, () =>
      planReworkInTransaction(
        tx,
        { ...caps.deps, artifacts: {} as never },
        scope,
        {
          id: row.id,
          requestId: randomUUID(),
          revision: row.controlRevision,
          planVersion: row.revision,
          nodeKey: "stock",
          round: 1,
          runId: round1.runId,
          cause: "failed",
          version: null,
          action: "reassign",
          botId: "bot-b",
          reason: "Reassign after timeout",
          confirmed: true,
        },
        {
          maxRetries: 2,
          deadline: new Date("2026-12-13T10:00:00.000Z"),
          allowReassignment: true,
          allowedCauses: ["failed", "rejected", "stale"],
        },
      ),
    );
    expect(planned.status).toBe("ready");
    if (planned.status !== "ready") throw new Error("expected ready");
    const nextProgress = planned.append({
      created: true,
      ticketId: "ticket-2",
      ref: "T-3",
      botId: "bot-b",
      runId: "run-2",
      taskId: "task-2",
      threadId: "thread-2",
    });
    row.content = JSON.stringify({ business: "Furniture", plan, progress: nextProgress });
    row.controlRevision++;

    // Stale callback / late completion from round 1 cannot overwrite round 2!
    expect(
      guardAssignmentCallback(row, nextProgress, {
        nodeKey: "stock",
        round: 1,
        runId: round1.runId,
        planVersion: 1,
      }),
    ).toEqual({ allowed: false, reason: "stale_round" });
    expect(
      guardAssignmentCallback(row, nextProgress, {
        nodeKey: "stock",
        round: 2,
        runId: "run-2",
        planVersion: 99,
      }),
    ).toEqual({ allowed: false, reason: "plan_version_changed" });
    expect(
      guardAssignmentCallback(row, nextProgress, {
        nodeKey: "stock",
        round: 2,
        runId: "run-2",
        planVersion: 1,
      }),
    ).toMatchObject({ allowed: true, assignment: { round: 2, runId: "run-2", botId: "bot-b" } });

    // Even if a late worker writes round-1 completion and message to DB, inspectAssignments & recordReview keep round 2 intact.
    const lateBlocks = [{ kind: "text", text: "Late stale round-1 result" }];
    const round2Blocks = [{ kind: "text", text: "Fresh round-2 result" }];
    const round2Run = {
      ...runRecord,
      id: "run-2",
      taskId: "task-2",
      threadId: "thread-2",
      botId: "bot-b",
      status: "completed",
      bot: { name: "Analyst B", maxRunMinutes: 10, queueTimeoutHours: 24 },
      thread: {
        ticketId: "ticket-2",
        ticket: { ...runRecord.thread.ticket, assigneeBotId: "bot-b", status: "done" },
      },
    };
    runRecord.status = "completed"; // simulated late completion on round 1!
    const lateTx = {
      ...tx,
      run: {
        findFirst: async () => round2Run,
        findMany: async () => [runRecord, round2Run],
      },
      message: {
        findMany: async () => [
          {
            id: "msg-1",
            runId: "run-1",
            threadId: "thread-1",
            botId: "bot-a",
            blocks: lateBlocks,
          },
          {
            id: "msg-2",
            runId: "run-2",
            threadId: "thread-2",
            botId: "bot-b",
            blocks: round2Blocks,
          },
        ],
      },
      artifact: { findMany: async () => [] },
      ticketEvent: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    const inspected = await runAsTenant(scope, () =>
      inspectAssignments(lateTx, scope, plan, nextProgress, row.rootTicketId, {} as never),
    );
    expect(inspected.assignments).toHaveLength(1);
    expect(inspected.assignments[0]).toMatchObject({
      nodeKey: "stock",
      round: 2,
      runId: "run-2",
      botId: "bot-b",
      status: "completed",
      evidence: { text: "Fresh round-2 result" },
    });

    // Completed ticket transitioned to "review" remains eligible for evidence inspection.
    const reviewRun = {
      ...round2Run,
      thread: {
        ...round2Run.thread,
        ticket: { ...round2Run.thread.ticket, status: "review" },
      },
    };
    const reviewTx = {
      ...lateTx,
      run: { findFirst: async () => reviewRun, findMany: async () => [reviewRun] },
    } as unknown as Prisma.TransactionClient;
    const inspectedReview = await runAsTenant(scope, () =>
      inspectAssignments(reviewTx, scope, plan, nextProgress, row.rootTicketId, {} as never),
    );
    expect(inspectedReview.assignments[0]).toMatchObject({
      nodeKey: "stock",
      round: 2,
      status: "completed",
      evidence: { text: "Fresh round-2 result" },
    });

    // Stale review for round 1 is rejected; stale stop for round 1 is rejected.
    const staleVersion = createHash("sha256")
      .update(stableJsonValue(["run-1", "msg-1", lateBlocks]))
      .digest("hex");
    await expect(
      runAsTenant(scope, () =>
        recordReview(
          lateTx,
          scope,
          plan,
          nextProgress,
          row.rootTicketId,
          {
            id: row.id,
            requestId: randomUUID(),
            revision: row.controlRevision,
            nodeKey: "stock",
            round: 1,
            version: staleVersion,
            decision: "accepted",
            reason: "Stale review",
          },
          {} as never,
        ),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    const staleStop = await runAsTenant(scope, () =>
      stopTimedOutNodeInTransaction(tx, scope, {
        ...stopInput,
        requestId: randomUUID(),
        revision: row.controlRevision,
      }),
    );
    expect(staleStop).toMatchObject({ status: "blocked", reason: "round_changed" });
  });

  it("preserves a concurrent completion during timeout stop and blocks late completions after plan cancel", async () => {
    const startedAt = new Date("2026-12-13T09:00:00.000Z");
    vi.useFakeTimers({ now: new Date("2026-12-13T09:20:00.000Z") });
    const plan = makePlan([
      { key: "stock", title: "Stock", role: "Analyst", output: "Stock", needs: [] },
      { key: "capacity", title: "Capacity", role: "Analyst", output: "Capacity", needs: [] },
    ]);
    const stockAssign = {
      nodeKey: "stock",
      round: 1,
      runId: "run-stock",
      ticketId: "t-stock",
      ref: "T-2",
      taskId: "task-stock",
      threadId: "th-stock",
      botId: "bot-a",
    };
    const capAssign = {
      nodeKey: "capacity",
      round: 1,
      runId: "run-cap",
      ticketId: "t-cap",
      ref: "T-3",
      taskId: "task-cap",
      threadId: "th-cap",
      botId: "bot-b",
    };
    const progress: Progress = { assignments: [stockAssign, capAssign], waiting: [], history: [] };
    const row = {
      ...scope,
      id: "draft-cancel",
      state: "draft",
      phase: "active",
      revision: 1,
      controlRevision: 1,
      rootTicketId: "root-1",
      startRequestId: randomUUID(),
      updatedAt: new Date(),
      content: JSON.stringify({ business: "Furniture", plan, progress }),
    };

    // Concurrent completion race: updateManyAndReturn returns [] -> stop refuses without overwriting.
    const raceTx = {
      $queryRaw: async () => [],
      spaceMember: { findUnique: async () => ({ space: {} }) },
      coordinationDraft: { findFirst: async () => row, update: vi.fn() },
      ticket: {
        findFirst: async () => ({ number: 1, status: "todo", board: { ticketPrefix: "T" } }),
      },
      run: {
        findFirst: async () => ({
          id: stockAssign.runId,
          taskId: stockAssign.taskId,
          userId: scope.userId,
          spaceId: scope.spaceId,
          status: "running",
          startedAt,
          createdAt: startedAt,
          bot: { maxRunMinutes: 10, queueTimeoutHours: 24 },
        }),
        updateManyAndReturn: async () => [],
      },
    } as unknown as Prisma.TransactionClient;
    const raceResult = await runAsTenant(scope, () =>
      stopTimedOutNodeInTransaction(raceTx, scope, {
        id: row.id,
        requestId: randomUUID(),
        revision: 1,
        planVersion: 1,
        nodeKey: "stock",
        round: 1,
        runId: stockAssign.runId,
        reason: "Timed out",
        confirmed: true,
      }),
    );
    expect(raceResult).toMatchObject({ status: "blocked", reason: "round_changed" });
    expect(raceTx.coordinationDraft.update).not.toHaveBeenCalled();

    // Plan cancel cancels running stock run, leaves completed capacity run alone, and cancels job key.
    const runsState = [
      {
        id: stockAssign.runId,
        taskId: stockAssign.taskId,
        userId: scope.userId,
        spaceId: scope.spaceId,
        status: "running",
      },
      {
        id: capAssign.runId,
        taskId: capAssign.taskId,
        userId: scope.userId,
        spaceId: scope.spaceId,
        status: "completed",
      },
    ];
    const cancelledJobs: string[] = [];
    const cancelTx = {
      $queryRaw: async () => [],
      spaceMember: { findUnique: async () => ({ space: {} }) },
      coordinationDraft: {
        findFirst: async () => row,
        update: async ({ data }: { data: { content: string; phase: string } }) => {
          row.content = data.content;
          row.phase = data.phase;
          row.controlRevision++;
          return { id: row.id };
        },
      },
      run: {
        findMany: async ({ where }: { where: { status?: { in: string[] } } }) =>
          runsState.filter((r) => !where.status || where.status.in.includes(r.status)),
        updateManyAndReturn: async ({
          where,
          data,
        }: {
          where: { id: { in: string[] }; status: { in: string[] } };
          data: { status: string };
        }) => {
          const matched = runsState.filter(
            (r) => where.id.in.includes(r.id) && where.status.in.includes(r.status),
          );
          for (const r of matched) r.status = data.status;
          return matched.map((r) => ({ id: r.id }));
        },
      },
      attempt: { updateMany: async () => ({ count: 1 }) },
      task: { updateMany: async () => ({ count: 1 }) },
      externalEffect: {
        deleteMany: async () => ({ count: 0 }),
        updateMany: async () => ({ count: 0 }),
      },
      secret: { deleteMany: async () => ({ count: 0 }) },
      message: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    const deps = {
      prisma: {
        deploymentSettings: { findUnique: async () => null },
        $transaction: async (work: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          work(cancelTx),
      },
      jobs: {
        enqueue: vi.fn(),
        cancel: vi.fn(async (key: string) => {
          cancelledJobs.push(key);
        }),
      },
      boardEvents: { notify: vi.fn(async () => {}) },
      env: {},
    } as unknown as RouterDeps;
    await runAsTenant(scope, () =>
      applyCoordinationCommand(deps, actor, {
        id: row.id,
        action: "cancel",
        revision: 1,
        requestId: randomUUID(),
        reason: "Order withdrawn",
      }),
    );
    expect(row.phase).toBe("canceled");
    expect(runsState.map((r) => r.status)).toEqual(["cancelled", "completed"]);
    expect(cancelledJobs).toEqual([runJobKey(stockAssign.runId)]);

    // Even if a late worker writes completed status + message for the stopped stock run, inspectAssignments keeps it cancelled with no evidence.
    const savedProgress: Progress = JSON.parse(row.content).progress;
    expect(
      guardAssignmentCallback(row, savedProgress, {
        nodeKey: "stock",
        round: 1,
        runId: stockAssign.runId,
      }),
    ).toEqual({ allowed: false, reason: "plan_canceled" });
    expect(
      assessRework({
        status: "cancelled",
        evidence: undefined,
        review: undefined,
        stopped: savedProgress.assignments[0]?.stopped,
      }),
    ).toBe("canceled");
    const inspectTx = {
      $queryRaw: async () => [],
      run: {
        findMany: async () => [
          {
            id: stockAssign.runId,
            status: "completed",
            leaseFence: 1,
            taskId: stockAssign.taskId,
            threadId: stockAssign.threadId,
            botId: stockAssign.botId,
            bot: { name: "Analyst A" },
            thread: {
              ticketId: stockAssign.ticketId,
              ticket: {
                spaceId: scope.spaceId,
                assigneeBotId: stockAssign.botId,
                archivedAt: null,
                triagePending: false,
                status: "done",
                statusRow: null,
                triageSnoozedUntil: null,
                outgoingLinks: [{ toTicketId: row.rootTicketId }],
              },
            },
          },
        ],
      },
      message: {
        findMany: async () => [
          {
            id: "late-msg",
            runId: stockAssign.runId,
            threadId: stockAssign.threadId,
            botId: stockAssign.botId,
            blocks: [{ kind: "text", text: "Late canceled output" }],
          },
        ],
      },
      ticketEvent: { findMany: async () => [] },
      artifact: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    const inspected = await inspectAssignments(
      inspectTx,
      scope,
      plan,
      savedProgress,
      row.rootTicketId,
      {} as never,
    );
    const stockView = inspected.assignments.find((item) => item.nodeKey === "stock");
    expect(stockView?.status).toBe("cancelled");
    expect(stockView?.evidence).toBeUndefined();
    expect(inspected.nodes.stock?.status).toBe("canceled");
  });
});

describe("C4 tool, skill, and agent revocation blocking", () => {
  it("blocks nodes whose MCP tool, skill, builtin tool, or agent is revoked while independent nodes stay ready", async () => {
    const { deps, bots, server, discovery, skills, rules } = capabilityFixture();
    const nodes = [
      { key: "mcp_node", capabilities: [stockTool] },
      { key: "skill_node", capabilities: ["skill:Inventory"] },
      { key: "builtin_node", capabilities: ["tool:browser_navigate"] },
      { key: "unknown_tool_node", capabilities: ["tool:nonexistent_tool"] },
      { key: "agent_node", capabilities: ["agent:bot-a"] },
      { key: "independent", capabilities: [] as string[] },
    ];

    // Revoke MCP server (disabled), revoke skill (removed), revoke builtin tool (disabled), and archive bot-a.
    server.enabled = false;
    skills.length = 0;
    bots[1]!.disabledBuiltinTools.push("browser_navigate");
    bots.splice(0, 1); // bot-a archived / removed

    const results = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes }),
    );
    const byKey = new Map(results.map((r) => [r.nodeKey, r]));
    expect(byKey.get("mcp_node")?.candidates).toEqual([]);
    expect(waitingReasonForMatch(byKey.get("mcp_node"))).toEqual({
      reason: "capabilities",
      missing: [stockTool],
    });
    expect(waitingReasonForMatch(byKey.get("skill_node"))).toEqual({
      reason: "capabilities",
      missing: ["skill:Inventory"],
    });
    expect(waitingReasonForMatch(byKey.get("builtin_node"))).toEqual({
      reason: "capabilities",
      missing: ["tool:browser_navigate"],
    });
    expect(waitingReasonForMatch(byKey.get("unknown_tool_node"))).toEqual({
      reason: "capabilities",
      missing: ["tool:nonexistent_tool"],
    });
    expect(waitingReasonForMatch(byKey.get("agent_node"))).toEqual({
      reason: "capabilities",
      missing: ["agent:bot-a"],
    });
    // Independent node is unaffected and still matches bot-b.
    expect(byKey.get("independent")?.candidates.map((c) => c.botId)).toEqual(["bot-b"]);

    // Also verify OAuth revocation and explicit deny approval rule block MCP tool cleanly.
    server.enabled = true;
    discovery.auth = { status: "revoked" };
    const [oauthRevoked] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [nodes[0]!] }),
    );
    expect(waitingReasonForMatch(oauthRevoked)).toEqual({
      reason: "capabilities",
      missing: [stockTool],
    });
    discovery.auth = {
      status: "connected",
      secretId: "secret-1",
      expiresAt: new Date(Date.now() + 60_000),
    };
    rules.push({ matchKind: "tool", matchValue: stockRuntimeTool, effect: "deny" });
    const [policyDenied] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [nodes[0]!] }),
    );
    expect(waitingReasonForMatch(policyDenied)).toEqual({
      reason: "capabilities",
      missing: [stockTool],
    });
  });

  it("surfaces missing capabilities and revoked agent details on rework and blocks direct dispatch bypasses", async () => {
    const plan = makePlan([
      {
        key: "stock",
        title: "Stock",
        role: "Analyst",
        output: "Stock",
        needs: [],
        capabilities: [stockTool],
      },
    ]);
    const round1 = {
      nodeKey: "stock",
      round: 1,
      runId: "run-1",
      ticketId: "t-1",
      ref: "T-2",
      taskId: "task-1",
      threadId: "th-1",
      botId: "bot-a",
    };
    const progress: Progress = {
      assignments: [round1],
      waiting: [],
      history: [],
      retryPolicy: {
        maxRetries: 2,
        allowReassignment: true,
        minutes: 60,
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
      },
    };
    const row = {
      ...scope,
      id: "draft-revoke",
      state: "draft",
      phase: "active",
      revision: 1,
      controlRevision: 2,
      rootTicketId: "root-1",
      startRequestId: randomUUID(),
      updatedAt: new Date(),
      content: JSON.stringify({ business: "Furniture", plan, progress }),
    };
    const caps = capabilityFixture();
    // Revoke MCP server (no discovery / disabled)
    caps.server.enabled = false;
    const tx = {
      ...caps.deps.prisma,
      $queryRaw: async () => [],
      deploymentSettings: { findUnique: async () => null },
      coordinationDraft: { findFirst: async () => row },
      ticket: {
        findFirst: async () => ({
          number: 1,
          status: "todo",
          board: { ticketPrefix: "T" },
          triageSnoozedUntil: null,
        }),
      },
      run: {
        findFirst: async () => ({ effects: [], attempts: [] }),
        findMany: async () => [
          {
            id: round1.runId,
            status: "failed",
            leaseFence: 1,
            taskId: round1.taskId,
            threadId: round1.threadId,
            botId: round1.botId,
            bot: { name: "Analyst A" },
            thread: { ticketId: round1.ticketId },
          },
        ],
      },
      message: { findMany: async () => [] },
      ticketEvent: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;
    const deps = {
      prisma: {
        ...caps.deps.prisma,
        deploymentSettings: { findUnique: async () => null },
        $transaction: async (work: (client: Prisma.TransactionClient) => Promise<unknown>) =>
          work(tx),
      },
      artifacts: {} as never,
      env: {
        deploymentModelConfigured: true,
        defaultProvider: "openai",
        defaultModel: "test",
      },
      jobs: { enqueue: vi.fn() },
      boardEvents: { notify: vi.fn(async () => {}) },
    } as unknown as RouterDeps;

    // Rework blocked due to revoked MCP tool -> ClientError details include status, reason, AND missing tool.
    await expect(
      runAsTenant(scope, () =>
        applyRework(
          deps,
          { ...actor, isDeploymentOwner: true },
          {
            id: row.id,
            requestId: randomUUID(),
            revision: 2,
            planVersion: 1,
            nodeKey: "stock",
            round: 1,
            runId: round1.runId,
            cause: "failed",
            version: null,
            action: "rework",
            botId: "bot-a",
            reason: "Retry stock",
            confirmed: true,
          },
        ),
      ),
    ).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "COORDINATION_REWORK_BLOCKED",
      details: { status: "blocked", reason: "capabilities", missing: [stockTool] },
    });

    // Reassignment to an archived (revoked) agent explicitly surfaces agent:<botId>.
    const archivedAgent = await runAsTenant(scope, () =>
      planReworkInTransaction(
        tx,
        { ...caps.deps, artifacts: {} as never },
        scope,
        {
          id: row.id,
          requestId: randomUUID(),
          revision: 2,
          planVersion: 1,
          nodeKey: "stock",
          round: 1,
          runId: round1.runId,
          cause: "failed",
          version: null,
          action: "reassign",
          botId: "bot-archived",
          reason: "Try archived bot",
          confirmed: true,
        },
        {
          maxRetries: 2,
          deadline: new Date(Date.now() + 3_600_000),
          allowReassignment: true,
          allowedCauses: ["failed"],
        },
      ),
    );
    expect(archivedAgent).toEqual({
      status: "blocked",
      reason: "agent",
      missing: ["agent:bot-archived"],
    });

    // Direct dispatchInTransaction refuses revoked builtin tool, skill_read, mismatched agent:<id>, and over-capacity bot.
    const makeDirectTx = (disabledBuiltinTools: string[], maxTaskConcurrency = 5, activeRuns = 0) =>
      ({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([]) // lockSpaceForContentCreation
          .mockResolvedValueOnce([{ disabledBuiltinTools, maxTaskConcurrency }]) // bot row
          .mockResolvedValueOnce([]), // root ticket FOR UPDATE
        spaceMember: { findUnique: async () => ({ space: {} }) },
        user: { findUnique: async () => ({ labs: ["board"] }) },
        ticket: {
          findFirst: async () => ({
            id: "root-1",
            boardId: "board-1",
            status: "todo",
            board: { ticketPrefix: "T" },
            statusRow: null,
          }),
          findUnique: async () => null,
        },
        ticketEvent: { findMany: async () => [] },
        run: { count: async () => activeRuns },
      }) as unknown as Prisma.TransactionClient;

    const directPlan = makePlan([
      {
        key: "step",
        title: "Step",
        role: "Analyst",
        output: "Out",
        needs: [],
        capabilities: ["tool:browser_navigate"],
      },
    ]);
    await expect(
      runAsTenant(scope, () =>
        dispatchInTransaction(
          makeDirectTx(["browser_navigate"]),
          {
            prisma: {} as never,
            jobs: { enqueue: vi.fn() } as never,
            boardEvents: { notify: vi.fn() },
          },
          scope,
          {
            confirmed: true,
            rootTicketId: "root-1",
            plan: directPlan,
            planVersion: 1,
            nodeKey: "step",
            round: 1,
            botId: "bot-a",
            idempotencyKey: "k1",
          },
        ),
      ),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "COORDINATION_CAPABILITY_BLOCKED",
      details: { reason: "capabilities", missing: ["tool:browser_navigate"] },
    });

    await expect(
      runAsTenant(scope, () =>
        dispatchInTransaction(
          makeDirectTx([], 1, 1),
          {
            prisma: {} as never,
            jobs: { enqueue: vi.fn() } as never,
            boardEvents: { notify: vi.fn() },
          },
          scope,
          {
            confirmed: true,
            rootTicketId: "root-1",
            plan: makePlan([
              { key: "step", title: "Step", role: "Analyst", output: "Out", needs: [] },
            ]),
            planVersion: 1,
            nodeKey: "step",
            round: 1,
            botId: "bot-a",
            idempotencyKey: "k2",
          },
        ),
      ),
    ).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "COORDINATION_CAPACITY_EXCEEDED",
      details: { reason: "capacity", botId: "bot-a" },
    });
  });
});

describe("C4 agent, machine, and tool resource concurrency and retry budget boundaries", () => {
  it("enforces agent, shared computer, user takeover, and computer lease concurrency limits", async () => {
    const now = Date.now();
    const { deps, bots, leases } = capabilityFixture({
      resourceLimits: {
        maxAgentConcurrency: 3,
        agentConcurrency: { "bot-a": 1 },
        maxComputerConcurrency: 1,
      },
    });
    const healthyPc = {
      spaceId: scope.spaceId,
      state: "running",
      restorePending: false,
      controlHolder: "none",
      controlLeaseExpiresAt: null as Date | null,
      controlBotId: null,
    };
    bots[0]!.computerId = "pc-1";
    bots[0]!.computer = { ...healthyPc };
    bots[0]!._count.runs = 1; // hits agentConcurrency["bot-a"] = 1 AND occupies pc-1!
    bots[1]!.computerId = "pc-1";
    bots[1]!.computer = { ...healthyPc };
    bots[1]!._count.runs = 0;
    bots.push({
      id: "bot-c",
      name: "Analyst C",
      maxTaskConcurrency: 5,
      disabledBuiltinTools: [],
      computerId: "pc-2",
      computerSwitching: false,
      computer: { ...healthyPc },
      _count: { runs: 0 },
    });

    const [match] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [{ key: "n1", capabilities: [] }] }),
    );
    expect(match?.candidates.map((c) => c.botId)).toEqual(["bot-c"]);
    expect(match?.excluded).toEqual([
      { botId: "bot-b", reason: "computer_capacity", missingCapabilities: [] },
      { botId: "bot-a", reason: "capacity", missingCapabilities: [] },
    ]);
    expect(
      waitingReasonForMatch({
        excluded: [{ reason: "computer_capacity" }],
        missingCapabilities: [stockTool],
      }),
    ).toEqual({ reason: "computer_capacity", missing: [] });

    // Active execution lease by another bot on pc-1 blocks bot-b even without explicit maxComputerConcurrency.
    deps.resourceLimits = undefined;
    bots[0]!._count.runs = 0;
    leases.push({ computerId: "pc-1", botId: "bot-a", runId: "chat-run-1" });
    const [leaseMatch] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [{ key: "n1", capabilities: [] }] }),
    );
    expect(leaseMatch?.excluded.find((e) => e.botId === "bot-b")?.reason).toBe("computer_capacity");
    expect(leaseMatch?.candidates.map((c) => c.botId)).toContain("bot-c");

    // User interactive takeover on pc-2 blocks bot-c with reason "computer", until lease expires.
    leases.length = 0;
    bots[2]!.computer = {
      ...healthyPc,
      controlHolder: "user",
      controlLeaseExpiresAt: new Date(now + 60_000),
    };
    const [takeoverMatch] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [{ key: "n1", capabilities: [] }] }),
    );
    expect(takeoverMatch?.excluded.find((e) => e.botId === "bot-c")?.reason).toBe("computer");
    bots[2]!.computer.controlLeaseExpiresAt = new Date(now - 1000);
    const [expiredTakeoverMatch] = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: [{ key: "n1", capabilities: [] }] }),
    );
    expect(expiredTakeoverMatch?.candidates.map((c) => c.botId)).toContain("bot-c");
  });

  it("enforces tool and MCP server concurrency limits across aliases while leaving unrelated nodes unblocked", async () => {
    const plan = makePlan([
      {
        key: "stock-a",
        title: "Stock A",
        role: "Analyst",
        output: "Stock A",
        needs: [],
        capabilities: [stockTool],
      },
      {
        key: "stock-b",
        title: "Stock B",
        role: "Analyst",
        output: "Stock B",
        needs: [],
        capabilities: [stockRuntimeTool],
      },
      {
        key: "capacity",
        title: "Capacity",
        role: "Analyst",
        output: "Capacity",
        needs: [],
        capabilities: [],
      },
    ]);
    const activeUsage = activePlanToolUsage(
      plan,
      [{ nodeKey: "stock-a" }],
      new Map([["stock-a", true]]),
    );
    expect(
      toolConcurrencyBlock(
        [stockRuntimeTool],
        { toolConcurrency: { [stockTool]: 1 } },
        activeUsage,
      ),
    ).toEqual([stockRuntimeTool]);
    expect(
      toolConcurrencyBlock(
        [stockRuntimeTool],
        { toolConcurrency: { "mcp:stock": 1 } },
        activeUsage,
      ),
    ).toEqual([stockRuntimeTool]);
    // Once stock-a finishes, usage drops to 0.
    const finishedUsage = activePlanToolUsage(
      plan,
      [{ nodeKey: "stock-a" }],
      new Map([["stock-a", false]]),
    );
    expect(
      toolConcurrencyBlock(
        [stockRuntimeTool],
        { toolConcurrency: { [stockTool]: 1 } },
        finishedUsage,
      ),
    ).toEqual([]);

    const { deps } = capabilityFixture({
      resourceLimits: { maxToolConcurrency: 1 },
      activeToolUsage: activeUsage,
    });
    const results = await runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, { nodes: plan.nodes.slice(1) }),
    );
    expect(results[0]).toMatchObject({
      nodeKey: "stock-b",
      candidates: [],
      blockReason: "tool_capacity",
      missingCapabilities: [stockRuntimeTool],
    });
    expect(waitingReasonForMatch(results[0])).toEqual({
      reason: "tool_capacity",
      missing: [stockRuntimeTool],
    });
    // Unrelated capacity node is still dispatched normally.
    expect(results[1]?.candidates.map((c) => c.botId)).toEqual(["bot-a", "bot-b"]);
  });

  it("distinguishes unconfigured, available, per-node exhausted, plan-wide exhausted, and time-budget exhausted retries", () => {
    const now = Date.parse("2026-12-13T09:00:00.000Z");
    const deadline = new Date(now + 60_000);
    const baseAssignment = (nodeKey: string, round: number, runId: string) => ({
      nodeKey,
      round,
      runId,
      ticketId: `t-${runId}`,
      ref: `T-${runId}`,
      taskId: `task-${runId}`,
      threadId: `th-${runId}`,
      botId: "bot-a",
    });
    const round1Log: Progress = {
      history: [],
      waiting: [],
      assignments: [baseAssignment("stock", 1, "r1")],
    };

    // Unconfigured / invalid policies
    expect(assessRetryBudget(round1Log, "stock", null, now)).toEqual({
      status: "unconfigured",
      reason: "policy_missing",
    });
    expect(
      assessRetryBudget(
        round1Log,
        "stock",
        { maxRetries: -1, deadline, allowReassignment: true, allowedCauses: ["failed"] },
        now,
      ),
    ).toEqual({ status: "unconfigured", reason: "policy_missing" });

    // maxRetries = 0 blocks retry on round 1 immediately
    expect(
      assessRetryBudget(
        round1Log,
        "stock",
        { maxRetries: 0, deadline, allowReassignment: true, allowedCauses: ["failed"] },
        now,
      ),
    ).toMatchObject({
      status: "exhausted",
      reason: "retry_limit",
      used: 0,
      limit: 0,
      remaining: 0,
    });

    // maxRetries = 1 allows round 1 -> round 2, blocks round 2 -> round 3
    expect(
      assessRetryBudget(
        round1Log,
        "stock",
        { maxRetries: 1, deadline, allowReassignment: false, allowedCauses: ["failed"] },
        now,
      ),
    ).toMatchObject({
      status: "available",
      used: 0,
      limit: 1,
      remaining: 1,
      allowReassignment: false,
    });
    const round2Log: Progress = {
      history: [],
      waiting: [],
      assignments: [baseAssignment("stock", 1, "r1"), baseAssignment("stock", 2, "r2")],
    };
    expect(
      assessRetryBudget(
        round2Log,
        "stock",
        { maxRetries: 1, deadline, allowReassignment: true, allowedCauses: ["failed"] },
        now,
      ),
    ).toMatchObject({
      status: "exhausted",
      reason: "retry_limit",
      used: 1,
      limit: 1,
      remaining: 0,
    });

    // Plan-wide maxTotalRetries = 2 blocks node A's 2nd retry after A and B each used 1 retry
    const sharedBudgetLog: Progress = {
      history: [],
      waiting: [],
      assignments: [
        baseAssignment("stock", 1, "r1"),
        baseAssignment("stock", 2, "r2"),
        baseAssignment("capacity", 1, "r3"),
        baseAssignment("capacity", 2, "r4"),
      ],
    };
    expect(
      assessRetryBudget(
        sharedBudgetLog,
        "stock",
        {
          maxRetries: 2,
          maxTotalRetries: 2,
          deadline,
          allowReassignment: true,
          allowedCauses: ["failed"],
        },
        now,
      ),
    ).toMatchObject({
      status: "exhausted",
      reason: "total_retry_limit",
      totalUsed: 2,
      totalLimit: 2,
    });

    // Exact deadline boundary triggers time_budget exhaustion
    expect(
      assessRetryBudget(
        round1Log,
        "stock",
        { maxRetries: 3, deadline, allowReassignment: true, allowedCauses: ["failed"] },
        deadline.getTime(),
      ),
    ).toMatchObject({ status: "exhausted", reason: "time_budget" });
  });

  it("enforces tool_capacity and total_retry_limit inside planReworkInTransaction", async () => {
    const plan = makePlan([
      {
        key: "stock-a",
        title: "Stock A",
        role: "Analyst",
        output: "Stock A",
        needs: [],
        capabilities: [stockTool],
      },
      {
        key: "stock-b",
        title: "Stock B",
        role: "Analyst",
        output: "Stock B",
        needs: [],
        capabilities: [stockTool],
      },
    ]);
    const a1 = {
      nodeKey: "stock-a",
      round: 1,
      runId: "run-a1",
      ticketId: "t-a1",
      ref: "T-2",
      taskId: "task-a1",
      threadId: "th-a1",
      botId: "bot-a",
    };
    const b1 = {
      nodeKey: "stock-b",
      round: 1,
      runId: "run-b1",
      ticketId: "t-b1",
      ref: "T-3",
      taskId: "task-b1",
      threadId: "th-b1",
      botId: "bot-b",
    };
    const progress: Progress = {
      assignments: [a1, b1],
      waiting: [],
      history: [],
      resourceLimits: { toolConcurrency: { [stockTool]: 1 }, maxTotalRetries: 1 },
    };
    const row = {
      ...scope,
      id: "draft-tool-cap",
      state: "draft",
      phase: "active",
      revision: 1,
      controlRevision: 2,
      rootTicketId: "root-1",
      startRequestId: randomUUID(),
      updatedAt: new Date(),
      content: JSON.stringify({ business: "Furniture", plan, progress }),
    };
    const caps = capabilityFixture();
    const tx = {
      ...caps.deps.prisma,
      $queryRaw: async () => [],
      coordinationDraft: { findFirst: async () => row },
      ticket: {
        findFirst: async () => ({
          number: 1,
          status: "todo",
          board: { ticketPrefix: "T" },
          triageSnoozedUntil: null,
        }),
      },
      run: {
        findFirst: async () => ({ effects: [], attempts: [] }),
        findMany: async () => [
          {
            id: a1.runId,
            status: "failed",
            leaseFence: 1,
            taskId: a1.taskId,
            threadId: a1.threadId,
            botId: a1.botId,
            bot: { name: "Analyst A" },
            thread: { ticketId: a1.ticketId },
          },
          {
            id: b1.runId,
            status: "running", // sibling node actively occupies the single tool slot!
            leaseFence: 1,
            taskId: b1.taskId,
            threadId: b1.threadId,
            botId: b1.botId,
            bot: { name: "Analyst B" },
            thread: { ticketId: b1.ticketId },
          },
        ],
      },
      message: { findMany: async () => [] },
      ticketEvent: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    const toolBlocked = await runAsTenant(scope, () =>
      planReworkInTransaction(
        tx,
        { ...caps.deps, artifacts: {} as never },
        scope,
        {
          id: row.id,
          requestId: randomUUID(),
          revision: 2,
          planVersion: 1,
          nodeKey: "stock-a",
          round: 1,
          runId: a1.runId,
          cause: "failed",
          version: null,
          action: "rework",
          botId: "bot-a",
          reason: "Retry stock-a while stock-b holds tool slot",
          confirmed: true,
        },
        {
          maxRetries: 2,
          deadline: new Date(Date.now() + 3_600_000),
          allowReassignment: true,
          allowedCauses: ["failed"],
          maxTotalRetries: 1,
          resourceLimits: { toolConcurrency: { [stockTool]: 1 } },
        },
      ),
    );
    expect(toolBlocked).toEqual({
      status: "blocked",
      reason: "tool_capacity",
      missing: [stockTool],
    });

    // Once stock-b already consumed the single plan-wide retry (round 2), retrying stock-a hits total_retry_limit.
    const b2 = {
      ...b1,
      round: 2,
      runId: "run-b2",
      ticketId: "t-b2",
      taskId: "task-b2",
      threadId: "th-b2",
    };
    row.content = JSON.stringify({
      business: "Furniture",
      plan,
      progress: { ...progress, assignments: [a1, b1, b2] },
    });
    const totalBlocked = await runAsTenant(scope, () =>
      planReworkInTransaction(
        tx,
        { ...caps.deps, artifacts: {} as never },
        scope,
        {
          id: row.id,
          requestId: randomUUID(),
          revision: 2,
          planVersion: 1,
          nodeKey: "stock-a",
          round: 1,
          runId: a1.runId,
          cause: "failed",
          version: null,
          action: "rework",
          botId: "bot-a",
          reason: "Exceed plan-wide retry budget",
          confirmed: true,
        },
        {
          maxRetries: 2,
          deadline: new Date(Date.now() + 3_600_000),
          allowReassignment: true,
          allowedCauses: ["failed"],
          maxTotalRetries: 1,
        },
      ),
    );
    expect(totalBlocked).toEqual({ status: "manual", reason: "total_retry_limit" });
  });
});
