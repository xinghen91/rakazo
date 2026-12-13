import type { ArtifactStore } from "@rakazo/adapter-kit";
import type {
  Actor,
  ControlCoordination,
  ReviewCoordination,
  StartCoordination,
} from "@rakazo/contracts";
import { ticketRef } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  evaluateCoordinationPlan,
  WORKING_RUN_STATUSES,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma, CoordinationDraft as Row } from "@rakazo/db";
import { resolveTicketWorkflow } from "@rakazo/db";
import { z } from "zod";
import { factReceipt } from "./facts.js";
import { inspectAssignments } from "./review.js";

export type Command = ControlCoordination | StartCoordination | ReviewCoordination;
export type Scope = Pick<Actor, "spaceId" | "userId">;

const phase = z.enum(["active", "paused", "canceled"]);
const historyItem = z.object({
  requestId: z.string(),
  action: z.enum(["start", "pause", "resume", "cancel", "dispatch", "review"]),
  nodeKey: z.string().optional(),
  round: z.number().optional(),
  version: z.string().optional(),
  reworkDigest: z.string().optional(),
  stopDigest: z.string().optional(),
  decision: z.enum(["accepted", "rejected"]).optional(),
  revision: z.number(),
  reason: z.string(),
  at: z.string(),
});
export const coordinationResourceLimits = z.object({
  maxAgentConcurrency: z.number().int().positive().optional(),
  agentConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxComputerConcurrency: z.number().int().positive().optional(),
  computerConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxToolConcurrency: z.number().int().positive().optional(),
  toolConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxTotalRetries: z.number().int().nonnegative().optional(),
});
export type CoordinationResourceLimits = z.infer<typeof coordinationResourceLimits>;

const waitingDetails = z.object({
  category: z.enum(["capacity", "revocation", "timeout", "schedule", "availability"]).optional(),
  revoked: z
    .array(
      z.object({
        kind: z.enum(["mcp_tool", "builtin_tool", "skill", "agent", "ticket_tool"]),
        key: z.string(),
      }),
    )
    .optional(),
  congested: z.array(z.string()).optional(),
  excludedReasons: z.array(z.string()).optional(),
});
type CoordinationWaitingDetails = z.infer<typeof waitingDetails>;

const progress = z.object({
  factAmendments: z.array(factReceipt).optional(),
  resourceLimits: coordinationResourceLimits.optional(),
  retryPolicy: z
    .object({
      maxRetries: z.number().int().nonnegative(),
      allowReassignment: z.boolean(),
      minutes: z.number().int().positive(),
      deadline: z.string().datetime(),
    })
    .optional(),
  history: z.array(historyItem),
  waiting: z.array(
    z.object({
      nodeKey: z.string(),
      reason: z.string(),
      missing: z.array(z.string()),
      details: waitingDetails.optional(),
    }),
  ),
  assignments: z.array(
    z.object({
      nodeKey: z.string(),
      round: z.number(),
      ticketId: z.string(),
      ref: z.string(),
      botId: z.string(),
      runId: z.string(),
      taskId: z.string(),
      threadId: z.string(),
      inputVersions: z.record(z.string(), z.string()).optional(),
      factVersion: z.number().int().nonnegative().optional(),
      stopped: z
        .object({
          reason: z.enum(["run_timeout", "queue_timeout", "canceled"]),
          at: z.string(),
          requestId: z.string(),
        })
        .optional(),
      review: z
        .object({ version: z.string(), decision: z.enum(["accepted", "rejected"]) })
        .optional(),
    }),
  ),
});
export type Progress = z.infer<typeof progress>;
export type ProgressAssignment = Progress["assignments"][number];

function normalizeResourceLimits(
  limits?: CoordinationResourceLimits,
): CoordinationResourceLimits | undefined {
  if (!limits) return undefined;
  const normalized: CoordinationResourceLimits = {};
  if (limits.maxAgentConcurrency !== undefined)
    normalized.maxAgentConcurrency = limits.maxAgentConcurrency;
  if (limits.agentConcurrency && Object.keys(limits.agentConcurrency).length > 0)
    normalized.agentConcurrency = limits.agentConcurrency;
  if (limits.maxComputerConcurrency !== undefined)
    normalized.maxComputerConcurrency = limits.maxComputerConcurrency;
  if (limits.computerConcurrency && Object.keys(limits.computerConcurrency).length > 0)
    normalized.computerConcurrency = limits.computerConcurrency;
  if (limits.maxToolConcurrency !== undefined)
    normalized.maxToolConcurrency = limits.maxToolConcurrency;
  if (limits.toolConcurrency && Object.keys(limits.toolConcurrency).length > 0)
    normalized.toolConcurrency = limits.toolConcurrency;
  if (limits.maxTotalRetries !== undefined) normalized.maxTotalRetries = limits.maxTotalRetries;
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function capabilityKind(key: string): "mcp_tool" | "builtin_tool" | "skill" | "agent" {
  if (key.startsWith("mcp:") || key.startsWith("mcp__")) return "mcp_tool";
  if (key.startsWith("tool:")) return "builtin_tool";
  if (key.startsWith("agent:")) return "agent";
  return "skill";
}

/** Build structured waiting details for capacity waits, revocation blocks, and timeouts. */
export function waitingDetailsFor(
  reason: string,
  missing: readonly string[],
  excludedReasons: readonly string[] = [],
): CoordinationWaitingDetails {
  const excluded = [...new Set(excludedReasons)].filter(Boolean);
  const extra = excluded.length ? { excludedReasons: excluded } : {};
  if (reason === "tool_capacity") {
    return {
      category: "capacity",
      ...(missing.length ? { congested: [...missing] } : {}),
      ...extra,
    };
  }
  if (reason === "computer_capacity" || reason === "capacity") {
    return { category: "capacity", ...extra };
  }
  if (reason === "ticket_get" || reason === "ticket_comment") {
    return {
      category: "revocation",
      revoked: [{ kind: "ticket_tool", key: reason }],
      ...extra,
    };
  }
  if (reason === "capabilities" || (reason === "agent" && missing.length > 0)) {
    return {
      category: "revocation",
      ...(missing.length
        ? { revoked: missing.map((key) => ({ kind: capabilityKind(key), key })) }
        : {}),
      ...extra,
    };
  }
  if (reason === "run_timeout" || reason === "queue_timeout") {
    return { category: "timeout", ...extra };
  }
  if (reason === "due_elapsed" || reason === "due_unresolved") {
    return { category: "schedule" };
  }
  return { category: "availability", ...extra };
}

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

/** A view for inspection only. Persist the complete log, never this projection. */
export function currentAssignments(log: Progress): ProgressAssignment[] {
  const latest = new Map<string, ProgressAssignment>();
  const runs = new Set<string>();
  for (const item of log.assignments) {
    const previous = latest.get(item.nodeKey);
    if (item.round !== (previous?.round ?? 0) + 1 || runs.has(item.runId))
      throw new ClientError("CONFLICT", "The coordination round history is inconsistent.");
    runs.add(item.runId);
    latest.set(item.nodeKey, item);
  }
  return [...latest.values()];
}

export function isCurrentAssignment(
  log: Progress,
  callback: Pick<ProgressAssignment, "nodeKey" | "round" | "runId">,
) {
  return currentAssignments(log).some(
    (item) =>
      item.nodeKey === callback.nodeKey &&
      item.round === callback.round &&
      item.runId === callback.runId,
  );
}

export function readProgress(row: Row): Progress {
  if (!row.phase) return { history: [], waiting: [], assignments: [] };
  const log = progress.parse(JSON.parse(row.content).progress);
  if (
    log.factAmendments?.some(
      (item) => item.planVersion !== row.revision || item.userId !== row.userId,
    )
  )
    throw new ClientError("CONFLICT", "The recorded answers belong to another plan or owner.");
  return log;
}

export function transition(row: Row, log: Progress, input: Command) {
  if (log.factAmendments?.some((item) => item.requestId === input.requestId))
    throw new ClientError("CONFLICT", "The request belongs to a fact amendment.");
  const review = "decision" in input ? input : undefined;
  const action = "action" in input ? input.action : review ? "review" : "start";
  const reason = "reason" in input ? input.reason : "";
  const prior = log.history.find((entry) => entry.requestId === input.requestId);
  const incomingLimits =
    action === "start" && "confirmed" in input
      ? normalizeResourceLimits(input.resourceLimits)
      : undefined;
  if (
    prior &&
    !prior.reworkDigest &&
    !prior.stopDigest &&
    (action !== "start" ||
      ("confirmed" in input &&
        log.retryPolicy?.maxRetries === input.retryPolicy?.maxRetries &&
        log.retryPolicy?.minutes === input.retryPolicy?.minutes &&
        log.retryPolicy?.allowReassignment === input.retryPolicy?.allowReassignment &&
        stableJsonValue(normalizeResourceLimits(log.resourceLimits) ?? null) ===
          stableJsonValue(incomingLimits ?? null))) &&
    prior.action === action &&
    prior.reason === reason &&
    prior.nodeKey === review?.nodeKey &&
    prior.round === review?.round &&
    prior.version === review?.version &&
    prior.decision === review?.decision &&
    input.revision === prior.revision
  )
    return null;
  const valid =
    action === "start"
      ? !row.phase && row.revision === input.revision
      : row.controlRevision === input.revision &&
        (action === "cancel"
          ? row.phase === "active" || row.phase === "paused"
          : action === "resume"
            ? row.phase === "paused"
            : row.phase === "active");
  if (prior || !valid)
    throw new ClientError(
      "CONFLICT",
      "This plan has changed. Reload it before continuing.",
      "COORDINATION_CHANGED",
      { details: { revision: row.controlRevision || row.revision } },
    );
  if (action === "start" && "confirmed" in input && input.retryPolicy) {
    log.retryPolicy = {
      ...input.retryPolicy,
      deadline: new Date(Date.now() + input.retryPolicy.minutes * 60000).toISOString(),
    };
  }
  if (action === "start" && "confirmed" in input && incomingLimits) {
    log.resourceLimits = incomingLimits;
  }
  log.history.push({
    action,
    ...(review
      ? {
          nodeKey: review.nodeKey,
          round: review.round,
          version: review.version,
          decision: review.decision,
        }
      : {}),
    requestId: input.requestId,
    revision: input.revision,
    reason,
    at: new Date().toISOString(),
  });
  return action === "pause" ? "paused" : action === "cancel" ? "canceled" : "active";
}

export async function rootStatus(tx: Prisma.TransactionClient, scope: Scope, id: string | null) {
  const root =
    id &&
    (await tx.ticket.findFirst({
      where: {
        id,
        spaceId: scope.spaceId,
        createdByUserId: scope.userId,
        board: { spaceId: scope.spaceId },
      },
      include: {
        board: { select: { ticketPrefix: true } },
        statusRow: { select: { category: true, archivedAt: true } },
      },
    }));
  if (!root) return { ref: null, blocked: "missing" } as const;
  const ref = ticketRef(root.board.ticketPrefix, root.number);
  if (root.archivedAt || root.completedAt || !["todo", "doing"].includes(root.status))
    return { ref, blocked: "closed" } as const;
  const workflow = await resolveTicketWorkflow(tx, scope.spaceId, {}, root);
  if (workflow.error !== undefined) return { ref, blocked: "workflow" } as const;
  if (
    root.triagePending ||
    workflow.data.triagePending ||
    root.statusRow?.category === "triage" ||
    (root.triageSnoozedUntil && root.triageSnoozedUntil > new Date())
  )
    return { ref, blocked: "triage" } as const;
  if (
    root.statusRow &&
    (root.statusRow.archivedAt ||
      !["backlog", "unstarted", "started"].includes(root.statusRow.category))
  )
    return { ref, blocked: "workflow" } as const;
  return { ref, blocked: null };
}

export async function executionView(
  tx: Prisma.TransactionClient,
  row: Row,
  plan: CoordinationPlan,
  artifacts: ArtifactStore,
) {
  const { spaceId, userId, rootTicketId } = row;
  const log = readProgress(row);
  const root = await rootStatus(tx, { spaceId, userId }, rootTicketId);
  const { nodes, assignments, facts, factVersion } = await inspectAssignments(
    tx,
    { spaceId, userId },
    plan,
    log,
    rootTicketId,
    artifacts,
  );
  return {
    ...(factVersion
      ? {
          plan: {
            ...plan,
            facts: plan.facts.map((fact) =>
              Object.hasOwn(facts, fact.key) ? { ...fact, value: facts[fact.key]! } : fact,
            ),
          },
        }
      : {}),
    decisions: evaluateCoordinationPlan(plan, { nodes, facts }).decisions,
    execution: {
      ...root,
      factVersion,
      rootTicketId,
      phase: phase.parse(row.phase),
      ...(log.retryPolicy
        ? {
            retryPolicy: {
              maxRetries: log.retryPolicy.maxRetries,
              allowReassignment: log.retryPolicy.allowReassignment,
              deadline: log.retryPolicy.deadline,
            },
          }
        : {}),
      ...(log.resourceLimits ? { resourceLimits: log.resourceLimits } : {}),
      revision: row.controlRevision,
      assignments,
      waiting: log.waiting.map((item) => ({
        ...item,
        details: item.details ?? waitingDetailsFor(item.reason, item.missing),
      })),
      history: log.history.map(({ action, reason, at, nodeKey }) => ({
        action,
        reason,
        at,
        nodeKey,
      })),
    },
  };
}
