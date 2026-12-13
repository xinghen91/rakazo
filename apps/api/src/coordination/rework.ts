import { createHash } from "node:crypto";
import { ReworkCoordination as ReworkRequest } from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationState } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  coordinationDueBlock,
  evaluateCoordinationPlan,
  WORKING_RUN_STATUSES,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  cancelRunsInTransaction,
  currentDbContext,
  IsolationError,
  lockSpaceForContentCreation,
  RUN_TURN_CHECKPOINT_KIND,
} from "@rakazo/db";
import { z } from "zod";
import { activePlanToolUsage, matchCoordinationCapabilities } from "./capabilities.js";
import { assertNotDeliveryRequest } from "./delivery-requests.js";
import { coordinationDiscovery } from "./discovery.js";
import type { CoordinationDispatch, dispatchInTransaction } from "./dispatch.js";
import { unpack } from "./drafts.js";
import type { CoordinationResourceLimits, Progress, Scope } from "./execution.js";
import { currentAssignments, isCurrentAssignment, readProgress, rootStatus } from "./execution.js";
import { inspectAssignments } from "./review.js";

export { currentAssignments, isCurrentAssignment };

type Assignment = Progress["assignments"][number];
type Inspection = Awaited<ReturnType<typeof inspectAssignments>>;
type Observed = Inspection["assignments"][number];

/** Resolved by the server for this node. The deadline is absolute across all rounds. */
export interface ReworkPolicy {
  maxRetries: number;
  deadline: Date;
  allowReassignment: boolean;
  allowedCauses: readonly ReworkRequest["cause"][];
  maxTotalRetries?: number;
  resourceLimits?: CoordinationResourceLimits;
}

export const StopTimedOutNodeRequest = z.strictObject({
  id: z.string().min(1),
  requestId: z.string().uuid(),
  revision: z.number().int().positive(),
  planVersion: z.number().int().positive(),
  nodeKey: z.string().min(1),
  round: z.number().int().positive(),
  runId: z.string().min(1),
  reason: z.string().trim().min(1).max(1000),
  confirmed: z.literal(true),
});
export type StopTimedOutNodeRequest = z.infer<typeof StopTimedOutNodeRequest>;

/** Evaluate whether an in-flight run has exceeded its execution or queue timeout threshold. */
export function assessRunTimeout(
  run: {
    status: string | null | undefined;
    startedAt?: Date | null;
    createdAt?: Date | null;
    maxRunMinutes?: number | null;
    queueTimeoutHours?: number | null;
  },
  now = Date.now(),
  options?: { runTimeoutMs?: number; deadline?: Date },
) {
  if (!run.status || !(ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
    return { timedOut: false as const };
  }
  const working = (WORKING_RUN_STATUSES as readonly string[]).includes(run.status);
  if (
    (run.status === "queued" || (run.status === "leased" && !run.startedAt)) &&
    run.createdAt instanceof Date &&
    Number.isFinite(run.createdAt.getTime()) &&
    typeof run.queueTimeoutHours === "number" &&
    run.queueTimeoutHours > 0 &&
    now >= run.createdAt.getTime() + run.queueTimeoutHours * 3_600_000
  ) {
    return { timedOut: true as const, reason: "queue_timeout" as const };
  }
  if (working && run.startedAt instanceof Date && Number.isFinite(run.startedAt.getTime())) {
    const botLimitMs =
      typeof run.maxRunMinutes === "number" && run.maxRunMinutes > 0
        ? run.maxRunMinutes * 60_000
        : undefined;
    const explicitLimitMs =
      typeof options?.runTimeoutMs === "number" && options.runTimeoutMs > 0
        ? options.runTimeoutMs
        : undefined;
    const limitMs =
      botLimitMs !== undefined && explicitLimitMs !== undefined
        ? Math.min(botLimitMs, explicitLimitMs)
        : (botLimitMs ?? explicitLimitMs);
    if (limitMs !== undefined && now >= run.startedAt.getTime() + limitMs) {
      return { timedOut: true as const, reason: "run_timeout" as const };
    }
  }
  if (
    options?.deadline instanceof Date &&
    Number.isFinite(options.deadline.getTime()) &&
    now >= options.deadline.getTime()
  ) {
    return { timedOut: true as const, reason: "run_timeout" as const };
  }
  return { timedOut: false as const };
}

/** Verify whether a callback belongs to the live, active, unstopped assignment for a node. */
export function guardAssignmentCallback(
  row: { phase: string | null; revision: number },
  log: Progress,
  callback: Pick<Assignment, "nodeKey" | "round" | "runId"> & { planVersion?: number },
) {
  if (row.phase === "canceled")
    return { allowed: false as const, reason: "plan_canceled" as const };
  if (callback.planVersion !== undefined && callback.planVersion !== row.revision)
    return { allowed: false as const, reason: "plan_version_changed" as const };
  const current = currentAssignments(log).find((item) => item.nodeKey === callback.nodeKey);
  if (!current || current.round !== callback.round || current.runId !== callback.runId)
    return { allowed: false as const, reason: "stale_round" as const };
  if (current.stopped) return { allowed: false as const, reason: "assignment_stopped" as const };
  return { allowed: true as const, assignment: current };
}

/** Explicitly classify a node's retry and time budget as unconfigured, exhausted, or available. */
export function assessRetryBudget(
  log: Progress,
  nodeKey: string,
  policy: ReworkPolicy | null,
  now = Date.now(),
) {
  if (
    !policy ||
    !Number.isSafeInteger(policy.maxRetries) ||
    policy.maxRetries < 0 ||
    !Array.isArray(policy.allowedCauses) ||
    !(policy.deadline instanceof Date) ||
    !Number.isFinite(policy.deadline.getTime()) ||
    (policy.maxTotalRetries !== undefined &&
      (!Number.isSafeInteger(policy.maxTotalRetries) || policy.maxTotalRetries < 0))
  ) {
    return { status: "unconfigured" as const, reason: "policy_missing" as const };
  }
  const current = currentAssignments(log);
  const node = current.find((item) => item.nodeKey === nodeKey);
  const round = node?.round ?? 0;
  const used = Math.max(0, round - 1);
  const totalUsed = current.reduce((sum, item) => sum + Math.max(0, item.round - 1), 0);
  const totalLimit = policy.maxTotalRetries ?? null;
  const deadline = policy.deadline.toISOString();
  if (round > policy.maxRetries) {
    return {
      status: "exhausted" as const,
      reason: "retry_limit" as const,
      used,
      limit: policy.maxRetries,
      remaining: 0,
      totalUsed,
      totalLimit,
      deadline,
    };
  }
  if (policy.maxTotalRetries !== undefined && totalUsed >= policy.maxTotalRetries) {
    return {
      status: "exhausted" as const,
      reason: "total_retry_limit" as const,
      used,
      limit: policy.maxRetries,
      remaining: 0,
      totalUsed,
      totalLimit,
      deadline,
    };
  }
  if (now >= policy.deadline.getTime()) {
    return {
      status: "exhausted" as const,
      reason: "time_budget" as const,
      used,
      limit: policy.maxRetries,
      remaining: Math.max(0, policy.maxRetries - used),
      totalUsed,
      totalLimit,
      deadline,
    };
  }
  return {
    status: "available" as const,
    used,
    limit: policy.maxRetries,
    remaining: Math.max(0, policy.maxRetries - used),
    totalUsed,
    totalLimit,
    deadline,
    allowReassignment: policy.allowReassignment,
  };
}

export function assessRework(
  item: Pick<Observed, "status" | "review" | "evidence"> & { stopped?: Assignment["stopped"] },
) {
  if (!item.status) return "missing";
  if (item.status === "cancelled") {
    if (
      (item.stopped?.reason === "run_timeout" || item.stopped?.reason === "queue_timeout") &&
      !item.review
    )
      return "failed";
    return "canceled";
  }
  if (item.status === "waiting_input" || item.status === "waiting_takeover") return item.status;
  if (item.status === "failed") return item.review ? "conflict" : "failed";
  if (item.status !== "completed") return "running";
  if (!item.evidence) return "missing_evidence";
  return item.review ?? "review";
}

function dependencies(plan: CoordinationPlan, node: CoordinationPlan["nodes"][number]) {
  const keys = new Set(node.needs);
  if (node.joinChildren) {
    for (const child of plan.nodes)
      if (child.parent === node.key && child.required !== false) keys.add(child.key);
  }
  return keys;
}

/** Only consumers of the superseded output need another review, including indirect joins. */
function affectedNodes(current: Assignment[], key: string) {
  const affected = new Set([key]);
  const consumers = new Map<string, string[]>();
  for (const item of current) {
    for (const source of Object.keys(item.inputVersions ?? {})) {
      const list = consumers.get(source) ?? [];
      list.push(item.nodeKey);
      consumers.set(source, list);
    }
  }
  for (const source of affected) for (const next of consumers.get(source) ?? []) affected.add(next);
  affected.delete(key);
  return [...affected];
}

function blocked(reason: string, missing: string[] = []) {
  return { status: "blocked" as const, reason, missing };
}

function prepareRework(
  plan: CoordinationPlan,
  log: Progress,
  current: Assignment[],
  inspection: Pick<Inspection, "assignments" | "nodes" | "facts" | "stoppedByNode">,
  request: ReworkRequest,
  policy: ReworkPolicy | null,
) {
  const { nodeKey, round, runId, cause, botId, action } = request;
  const previous = current.find((item) => item.nodeKey === nodeKey);
  const observed = inspection.assignments.find((item) => item.nodeKey === nodeKey);
  const node = plan.nodes.find((item) => item.key === nodeKey);
  if (
    !node ||
    !previous ||
    !observed ||
    previous.round !== round ||
    previous.runId !== runId ||
    observed.round !== round ||
    observed.ticketId !== previous.ticketId
  )
    return blocked("round_changed");
  const actual = assessRework({ ...observed, stopped: inspection.stoppedByNode?.get(nodeKey) });
  if (actual !== "failed" && actual !== "rejected" && actual !== "stale") return blocked(actual);
  if (cause !== actual || request.version !== (observed.evidence?.version ?? null))
    return blocked("evidence_changed");
  if ((action === "reassign") !== (previous.botId !== botId)) return blocked("human_decision");
  const budget = assessRetryBudget(log, nodeKey, policy);
  if (budget.status === "unconfigured") return { status: "manual", reason: budget.reason } as const;
  if (!policy!.allowedCauses.includes(actual))
    return { status: "manual", reason: "policy_denied" } as const;
  if (budget.status === "exhausted") return { status: "manual", reason: budget.reason } as const;
  if (action === "reassign" && policy!.allowReassignment !== true)
    return blocked("reassignment_denied");

  // A new business round inherits neither acceptance nor approval. Keep the old
  // input pins so a failed/rejected node cannot bypass the core stale-input check.
  const nodes: NonNullable<CoordinationState["nodes"]> = {
    ...inspection.nodes,
    [nodeKey]: {
      status: "pending" as const,
      inputVersions: previous.inputVersions ?? {},
    },
  };
  const evaluation = evaluateCoordinationPlan(plan, { nodes, facts: inspection.facts });
  const decision = evaluation.decisions[nodeKey]!;
  if (decision.status !== "ready") return blocked(decision.reason, decision.missing);
  const inputVersions: Record<string, string> = {};
  const predecessorRunIds: Record<string, string> = {};
  for (const key of dependencies(plan, node)) {
    if (evaluation.decisions[key]?.status === "skipped") continue;
    const source = current.find((item) => item.nodeKey === key);
    const version = nodes[key]?.evidence?.version;
    if (
      !source ||
      !version ||
      source.review?.decision !== "accepted" ||
      source.review.version !== version ||
      previous.inputVersions?.[key] !== version
    )
      return blocked("stale_inputs");
    inputVersions[key] = version;
    predecessorRunIds[key] = source.runId;
  }
  return {
    status: "prepared" as const,
    node,
    previous,
    nodes,
    predecessorRunIds,
    inputVersions,
    deadline: policy!.deadline,
  };
}

type Receipt = Awaited<ReturnType<typeof dispatchInTransaction>>;
type Matcher = Parameters<typeof matchCoordinationCapabilities>[0];
type ReworkDeps = Omit<Matcher, "organizationModelPrisma" | "discoveries"> & {
  artifacts: Parameters<typeof inspectAssignments>[5];
};

/** Confirming a correction never authorizes replaying an external action. Only the
 * internal checkpoint and completed ticket reads/reports are local to the old round. */
export function assessReworkEffects(effects: readonly { kind: string; status: string }[]) {
  if (effects.some(({ status }) => status === "intended" || status === "approved"))
    return blocked("approval");
  if (effects.some(({ status }) => status === "denied")) return blocked("approval_rejected");
  for (const { kind, status } of effects) {
    if (kind === RUN_TURN_CHECKPOINT_KIND && status === RUN_TURN_CHECKPOINT_KIND) continue;
    if (status === "completed" && (kind === "ticket_get" || kind === "ticket_comment")) continue;
    return { status: "manual", reason: "verify_effects" } as const;
  }
  return null;
}

async function checkPrevious(
  tx: Prisma.TransactionClient,
  scope: Scope,
  rootTicketId: string,
  item: Assignment,
) {
  const ticket = await tx.ticket.findFirst({
    where: {
      id: item.ticketId,
      spaceId: scope.spaceId,
      createdByUserId: scope.userId,
      assigneeBotId: item.botId,
      archivedAt: null,
      triagePending: false,
      status: { in: ["todo", "doing", "done"] },
      outgoingLinks: { some: { kind: "parent", toTicketId: rootTicketId } },
      OR: [
        { statusRow: null },
        {
          statusRow: {
            archivedAt: null,
            category: { in: ["backlog", "unstarted", "started", "completed"] },
          },
        },
      ],
    },
    select: { triageSnoozedUntil: true },
  });
  if (!ticket || (ticket.triageSnoozedUntil && ticket.triageSnoozedUntil > new Date()))
    return blocked("ticket_changed");
  const run = await tx.run.findFirst({
    where: { ...scope, id: item.runId, botId: item.botId, leaseOwner: null, leaseExpiresAt: null },
    select: {
      effects: { select: { kind: true, status: true } },
      attempts: { where: { status: "running" }, select: { id: true }, take: 1 },
    },
  });
  if (!run || run.attempts.length) return blocked("running");
  return assessReworkEffects(run.effects);
}

/**
 * Read-only except for transaction locks. Supply the same server model defaults, billing
 * and tool policy as launch. Resolve retry policy server-side, never from request data.
 * On ready, use dispatchInTransaction(tx, deps, scope, result.dispatch), save
 * result.append(receipt) with a controlRevision increment in this transaction and
 * wake the new run only after commit. Never persist the inspection or dispatch object.
 */
export async function planReworkInTransaction(
  tx: Prisma.TransactionClient,
  deps: ReworkDeps,
  { userId, spaceId }: Scope,
  input: ReworkRequest,
  policy: ReworkPolicy | null,
) {
  const scope = { userId, spaceId };
  const context = currentDbContext();
  if (context?.kind !== "tenant" || context.userId !== userId || context.spaceId !== spaceId)
    throw new IsolationError();
  const parsed = ReworkRequest.safeParse(input);
  if (!parsed.success) return blocked("human_decision");
  const request = parsed.data;
  const { id, requestId, revision, planVersion, nodeKey, botId } = request;
  await lockSpaceForContentCreation(tx, scope);
  await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id=${id}
    AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
  const row = await tx.coordinationDraft.findFirst({ where: { ...scope, id, state: "draft" } });
  if (!row) throw new IsolationError();
  if (row.revision !== planVersion || row.controlRevision !== revision)
    return blocked("revision_changed");
  const { rootTicketId } = row;
  if (row.phase !== "active" || !rootTicketId || !row.startRequestId)
    return blocked(row.phase ?? "unconfirmed");
  const log = readProgress(row);
  if (
    log.history.some((item) => item.requestId === requestId) ||
    log.factAmendments?.some((item) => item.requestId === requestId)
  )
    return blocked("request_used");
  const current = currentAssignments(log);
  await tx.$queryRaw`SELECT id FROM tickets WHERE id=${rootTicketId} AND "spaceId"=${spaceId} FOR UPDATE`;
  const root = await rootStatus(tx, scope, rootTicketId);
  if (root.blocked) return blocked(root.blocked);
  const { plan } = unpack(row);
  const inspection = await inspectAssignments(
    tx,
    scope,
    plan,
    log,
    rootTicketId,
    deps.artifacts,
    true,
  );
  const prepared = prepareRework(plan, log, current, inspection, request, policy);
  if (prepared.status !== "prepared") return prepared;
  const { previous, node, nodes, predecessorRunIds, inputVersions, deadline } = prepared;
  const refusal = await checkPrevious(tx, scope, rootTicketId, previous);
  if (refusal) return refusal;
  const activeStatusByNode = new Map(
    inspection.assignments.map((item) => [
      item.nodeKey,
      Boolean(item.status && (ACTIVE_RUN_STATUSES as readonly string[]).includes(item.status)),
    ]),
  );
  const resourceLimits = policy?.resourceLimits ?? log.resourceLimits;
  const activeToolUsage = activePlanToolUsage(plan, current, activeStatusByNode);
  const [match] = await matchCoordinationCapabilities(
    {
      ...deps,
      prisma: tx as PrismaClient,
      organizationModelPrisma: deps.prisma,
      discoveries: coordinationDiscovery(deps.prisma).read(scope),
      resourceLimits,
      activeToolUsage,
    },
    scope,
    { nodes: [node] },
  );
  if (match?.blockReason === "tool_capacity") {
    return blocked("tool_capacity", match.missingCapabilities);
  }
  if (!match?.candidates.some((candidate) => candidate.botId === botId)) {
    const excluded = match?.excluded.find((candidate) => candidate.botId === botId);
    if (!excluded) return blocked("agent", [`agent:${botId}`]);
    return blocked(excluded.reason, excluded.missingCapabilities);
  }
  const dueBlock = coordinationDueBlock(node.due);
  if (dueBlock) return blocked(dueBlock);
  if (Date.now() >= deadline.getTime()) return { status: "manual", reason: "time_budget" } as const;
  const round = previous.round + 1;
  const key = [spaceId, rootTicketId, planVersion, nodeKey, round];
  const dispatch: CoordinationDispatch = {
    confirmed: true,
    rootTicketId,
    plan,
    planVersion,
    nodeKey,
    round,
    botId,
    state: { nodes, facts: inspection.facts },
    predecessorRunIds,
    idempotencyKey: createHash("sha256").update(JSON.stringify(key)).digest("hex"),
  };
  const affected = affectedNodes(current, nodeKey);
  return {
    status: "ready" as const,
    dispatch,
    inputVersions,
    affected,
    append({ created, ...receipt }: Receipt): Progress {
      if (
        !created ||
        receipt.botId !== botId ||
        log.assignments.some(
          (item) =>
            item.runId === receipt.runId ||
            item.ticketId === receipt.ticketId ||
            item.taskId === receipt.taskId ||
            item.threadId === receipt.threadId,
        )
      )
        throw new ClientError("CONFLICT", "Expected a new assignment for this round.");
      return {
        ...log,
        assignments: [
          ...log.assignments,
          { nodeKey, round, inputVersions, factVersion: inspection.factVersion, ...receipt },
        ],
        history: [
          ...log.history,
          {
            action: "dispatch",
            nodeKey,
            round,
            requestId,
            revision,
            reason: request.reason,
            at: new Date().toISOString(),
            ...(request.version && { version: request.version }),
          },
        ],
        waiting: [
          ...log.waiting.filter(
            (item) => item.nodeKey !== nodeKey && !affected.includes(item.nodeKey),
          ),
          ...affected.map((key) => ({ nodeKey: key, reason: "stale_inputs", missing: [] })),
        ],
      };
    },
  };
}

/**
 * Atomically stop a confirmed timed-out in-flight assignment so a later rework or
 * reassignment can proceed cleanly without letting the old run overwrite the next round.
 */
export async function stopTimedOutNodeInTransaction(
  tx: Prisma.TransactionClient,
  { userId, spaceId }: Scope,
  input: StopTimedOutNodeRequest,
  options?: { runTimeoutMs?: number },
) {
  const scope = { userId, spaceId };
  const context = currentDbContext();
  if (context?.kind !== "tenant" || context.userId !== userId || context.spaceId !== spaceId)
    throw new IsolationError();
  const parsed = StopTimedOutNodeRequest.safeParse(input);
  if (!parsed.success) return blocked("human_decision");
  const request = parsed.data;
  const { id, requestId, revision, planVersion, nodeKey, round, runId, reason } = request;
  const digest = createHash("sha256").update(stableJsonValue(request)).digest("hex");
  await lockSpaceForContentCreation(tx, scope);
  await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id=${id}
    AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
  const row = await tx.coordinationDraft.findFirst({ where: { ...scope, id, state: "draft" } });
  if (!row) throw new IsolationError();
  assertNotDeliveryRequest(row.content, requestId);
  const log = readProgress(row);
  const prior = log.history.find((entry) => entry.requestId === requestId);
  if (prior) {
    if (prior.stopDigest === digest) return { status: "replayed" as const, runId };
    return blocked("request_used");
  }
  if (log.factAmendments?.some((item) => item.requestId === requestId))
    return blocked("request_used");
  if (row.revision !== planVersion || row.controlRevision !== revision)
    return blocked("revision_changed");
  const { rootTicketId } = row;
  if (row.phase !== "active" || !rootTicketId || !row.startRequestId)
    return blocked(row.phase ?? "unconfirmed");
  const current = currentAssignments(log);
  const target = current.find(
    (item) => item.nodeKey === nodeKey && item.round === round && item.runId === runId,
  );
  if (!target) return blocked("round_changed");
  if (target.stopped) return blocked("canceled");
  await tx.$queryRaw`SELECT id FROM tickets WHERE id=${rootTicketId} AND "spaceId"=${spaceId} FOR UPDATE`;
  const root = await rootStatus(tx, scope, rootTicketId);
  if (root.blocked) return blocked(root.blocked);
  const run = await tx.run.findFirst({
    where: {
      ...scope,
      id: runId,
      botId: target.botId,
      taskId: target.taskId,
      threadId: target.threadId,
      trigger: "tickets",
    },
    select: {
      id: true,
      taskId: true,
      userId: true,
      spaceId: true,
      status: true,
      startedAt: true,
      createdAt: true,
      bot: { select: { maxRunMinutes: true, queueTimeoutHours: true } },
    },
  });
  if (!run) return blocked("missing");
  if (run.status === "completed") return blocked("completed");
  if (run.status === "failed") return blocked("failed");
  if (run.status === "cancelled") return blocked("canceled");
  const now = new Date();
  const deadline = log.retryPolicy?.deadline ? new Date(log.retryPolicy.deadline) : undefined;
  const timeout = assessRunTimeout(
    {
      status: run.status,
      startedAt: run.startedAt,
      createdAt: run.createdAt,
      maxRunMinutes: run.bot?.maxRunMinutes,
      queueTimeoutHours: run.bot?.queueTimeoutHours,
    },
    now.getTime(),
    { runTimeoutMs: options?.runTimeoutMs, deadline },
  );
  if (!timeout.timedOut) return blocked("not_timed_out");
  const cancelled = await cancelRunsInTransaction(tx, [run], now);
  if (cancelled.length === 0) return blocked("round_changed");
  const stoppedAt = now.toISOString();
  const next: Progress = {
    ...log,
    assignments: log.assignments.map((item) =>
      item.nodeKey === nodeKey && item.round === round && item.runId === runId
        ? { ...item, stopped: { reason: timeout.reason, at: stoppedAt, requestId } }
        : item,
    ),
    history: [
      ...log.history,
      {
        action: "cancel",
        nodeKey,
        round,
        requestId,
        revision,
        reason,
        stopDigest: digest,
        at: stoppedAt,
      },
    ],
    waiting: [
      ...log.waiting.filter((item) => item.nodeKey !== nodeKey),
      { nodeKey, reason: timeout.reason, missing: [] },
    ],
  };
  const content = JSON.parse(row.content);
  await tx.coordinationDraft.update({
    where: {
      ...scope,
      id,
      state: "draft",
      phase: "active",
      revision: row.revision,
      controlRevision: row.controlRevision,
    },
    data: {
      controlRevision: { increment: 1 },
      content: JSON.stringify({ ...content, progress: next }),
    },
    select: { id: true },
  });
  return {
    status: "stopped" as const,
    runId,
    reason: timeout.reason,
    nextRevision: revision + 1,
  };
}
