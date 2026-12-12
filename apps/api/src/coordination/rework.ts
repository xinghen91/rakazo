import { createHash } from "node:crypto";
import { ReworkCoordination as ReworkRequest } from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationState } from "@rakazo/core";
import { ClientError, coordinationDueBlock, evaluateCoordinationPlan } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockSpaceForContentCreation,
  RUN_TURN_CHECKPOINT_KIND,
} from "@rakazo/db";
import { matchCoordinationCapabilities } from "./capabilities.js";
import { coordinationDiscovery } from "./discovery.js";
import type { CoordinationDispatch, dispatchInTransaction } from "./dispatch.js";
import { unpack } from "./drafts.js";
import type { Progress, Scope } from "./execution.js";
import { readProgress, rootStatus } from "./execution.js";
import { inspectAssignments } from "./review.js";

type Assignment = Progress["assignments"][number];
type Inspection = Awaited<ReturnType<typeof inspectAssignments>>;
type Observed = Inspection["assignments"][number];

/** A view for inspection only. Persist the complete log, never this projection. */
export function currentAssignments(log: Progress): Assignment[] {
  const latest = new Map<string, Assignment>();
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
  callback: Pick<Assignment, "nodeKey" | "round" | "runId">,
) {
  return currentAssignments(log).some(
    (item) =>
      item.nodeKey === callback.nodeKey &&
      item.round === callback.round &&
      item.runId === callback.runId,
  );
}

/** Resolved by the server for this node. The deadline is absolute across all rounds. */
interface ReworkPolicy {
  maxRetries: number;
  deadline: Date;
  allowReassignment: boolean;
  allowedCauses: readonly ReworkRequest["cause"][];
}

export function assessRework(item: Pick<Observed, "status" | "review" | "evidence">) {
  if (!item.status) return "missing";
  if (item.status === "cancelled") return "canceled";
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
  current: Assignment[],
  inspection: Pick<Inspection, "assignments" | "nodes" | "facts">,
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
  const actual = assessRework(observed);
  if (actual !== "failed" && actual !== "rejected" && actual !== "stale") return blocked(actual);
  if (cause !== actual || request.version !== (observed.evidence?.version ?? null))
    return blocked("evidence_changed");
  if ((action === "reassign") !== (previous.botId !== botId)) return blocked("human_decision");
  if (
    !policy ||
    !Number.isSafeInteger(policy.maxRetries) ||
    policy.maxRetries < 0 ||
    !Array.isArray(policy.allowedCauses) ||
    !(policy.deadline instanceof Date) ||
    !Number.isFinite(policy.deadline.getTime())
  )
    return { status: "manual", reason: "policy_missing" } as const;
  if (!policy.allowedCauses.includes(actual))
    return { status: "manual", reason: "policy_denied" } as const;
  if (round > policy.maxRetries) return { status: "manual", reason: "retry_limit" } as const;
  if (Date.now() >= policy.deadline.getTime())
    return { status: "manual", reason: "time_budget" } as const;
  if (action === "reassign" && policy.allowReassignment !== true)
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
    deadline: policy.deadline,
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
    { ...log, assignments: current },
    rootTicketId,
    deps.artifacts,
    true,
  );
  const prepared = prepareRework(plan, current, inspection, request, policy);
  if (prepared.status !== "prepared") return prepared;
  const { previous, node, nodes, predecessorRunIds, inputVersions, deadline } = prepared;
  const refusal = await checkPrevious(tx, scope, rootTicketId, previous);
  if (refusal) return refusal;
  const [match] = await matchCoordinationCapabilities(
    {
      ...deps,
      prisma: tx as PrismaClient,
      organizationModelPrisma: deps.prisma,
      discoveries: coordinationDiscovery(deps.prisma).read(scope),
    },
    scope,
    { nodes: [node] },
  );
  if (!match?.candidates.some((candidate) => candidate.botId === botId)) {
    const excluded = match?.excluded.find((candidate) => candidate.botId === botId);
    return blocked(excluded?.reason ?? "agent", excluded?.missingCapabilities);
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
