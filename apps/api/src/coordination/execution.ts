import type { Actor, ControlCoordination, StartCoordination } from "@rakazo/contracts";
import { RunStatus, ticketRef } from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationState } from "@rakazo/core";
import { ClientError, evaluateCoordinationPlan } from "@rakazo/core";
import type { Prisma, CoordinationDraft as Row } from "@rakazo/db";
import { resolveTicketWorkflow } from "@rakazo/db";
import { z } from "zod";

export type Command = ControlCoordination | StartCoordination;
export type Scope = Pick<Actor, "spaceId" | "userId">;

const phase = z.enum(["active", "paused", "canceled"]);
const historyItem = z.object({
  requestId: z.string(),
  action: z.enum(["start", "pause", "resume", "cancel", "dispatch"]),
  revision: z.number(),
  reason: z.string(),
  at: z.string(),
});
const progress = z.object({
  history: z.array(historyItem),
  waiting: z.array(
    z.object({ nodeKey: z.string(), reason: z.string(), missing: z.array(z.string()) }),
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
    }),
  ),
});
export type Progress = z.infer<typeof progress>;

export function readProgress(row: Row): Progress {
  if (!row.phase) return { history: [], waiting: [], assignments: [] };
  return progress.parse(JSON.parse(row.content).progress);
}

export function transition(row: Row, log: Progress, input: Command) {
  const action = "action" in input ? input.action : "start";
  const reason = "reason" in input ? input.reason : "";
  const prior = log.history.find((entry) => entry.requestId === input.requestId);
  if (
    prior &&
    prior.action === action &&
    prior.reason === reason &&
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
  log.history.push({
    action,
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
) {
  const { spaceId, userId, rootTicketId } = row;
  const log = readProgress(row);
  const root = await rootStatus(tx, { spaceId, userId }, rootTicketId);
  const runs = await tx.run.findMany({
    where: {
      spaceId,
      userId,
      id: { in: log.assignments.map((item) => item.runId) },
      trigger: "tickets",
    },
    select: {
      id: true,
      status: true,
      taskId: true,
      threadId: true,
      botId: true,
      bot: { select: { name: true } },
      thread: { select: { ticketId: true } },
    },
  });
  const nodes: NonNullable<CoordinationState["nodes"]> = {};
  const assignments = log.assignments.map((item) => {
    const run = runs.find(
      (r) =>
        r.id === item.runId &&
        r.threadId === item.threadId &&
        r.taskId === item.taskId &&
        r.botId === item.botId &&
        r.thread.ticketId === item.ticketId,
    );
    const status = run ? RunStatus.parse(run.status) : null;
    nodes[item.nodeKey] = {
      status: !status
        ? "blocked"
        : status === "completed"
          ? "review"
          : status === "cancelled"
            ? "canceled"
            : status === "failed"
              ? "failed"
              : "running",
    };
    return {
      nodeKey: item.nodeKey,
      round: item.round,
      ticketId: item.ticketId,
      ref: item.ref,
      botName: run?.bot.name ?? null,
      status,
    };
  });
  return {
    decisions: evaluateCoordinationPlan(plan, { nodes }).decisions,
    execution: {
      ...root,
      rootTicketId,
      phase: phase.parse(row.phase),
      revision: row.controlRevision,
      assignments,
      waiting: log.waiting,
      history: log.history.map(({ action, reason, at }) => ({ action, reason, at })),
    },
  };
}
