import { createHash } from "node:crypto";
import { runJobKey } from "@rakazo/adapter-kit";
import { createTicket, wakeRun } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  coordinationDueBlock,
  evaluateCoordinationPlan,
  runStatusSources,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  cancelRunsInTransaction,
  IsolationError,
  lockSpaceForContentCreation,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { mcpStdioPolicy } from "../integrations/mcp-servers.js";
import type { RouterDeps } from "../router.js";
import { deploymentModelAccess } from "../routes/shared.js";
import {
  activePlanToolUsage,
  matchCoordinationCapabilities,
  waitingReasonForMatch,
} from "./capabilities.js";
import { assertNotDeliveryRequest } from "./delivery-requests.js";
import { coordinationDiscovery } from "./discovery.js";
import { assertDispatchStillTimely, dispatchInTransaction } from "./dispatch.js";
import { unpack } from "./drafts.js";
import type { Command, Progress, Scope } from "./execution.js";
import {
  currentAssignments,
  readProgress,
  rootStatus,
  transition,
  waitingDetailsFor,
} from "./execution.js";
import { inspectAssignments, recordReview } from "./review.js";
import { verifyPlanningTicket } from "./ticket-source.js";

async function cancelActiveRuns(
  tx: Prisma.TransactionClient,
  scope: Scope,
  log: Progress,
  requestId: string,
) {
  if (!log.assignments.length) return [];
  const activeRuns = await tx.run.findMany({
    where: {
      ...scope,
      trigger: "tickets",
      status: runStatusSources("cancelled"),
      id: { in: log.assignments.map((a) => a.runId) },
    },
    select: { id: true, taskId: true, userId: true, spaceId: true },
  });
  if (!activeRuns.length) return [];
  const now = new Date();
  const cancelled = await cancelRunsInTransaction(tx, activeRuns, now);
  if (!cancelled.length) return [];
  const cancelledIds = new Set(cancelled.map((row) => row.id));
  const stoppedAt = now.toISOString();
  for (const item of log.assignments) {
    if (cancelledIds.has(item.runId) && !item.stopped) {
      item.stopped = { reason: "canceled", at: stoppedAt, requestId };
    }
  }
  return [...cancelledIds];
}

export async function releaseReady(
  tx: Prisma.TransactionClient,
  deps: RouterDeps,
  scope: Scope,
  plan: CoordinationPlan,
  planVersion: number,
  rootTicketId: string,
  log: Progress,
  hasDeployment: boolean,
  amendment?: Pick<
    Awaited<ReturnType<typeof inspectAssignments>>,
    "nodes" | "facts" | "factVersion"
  > & {
    only: readonly string[];
  },
) {
  const wake: { runId: string; due?: string }[] = [];
  const prisma = tx as PrismaClient;
  const deploymentLabs = deps.env.deploymentLabs;
  const billingEnabled = deps.billing?.modelCreditsEnabled === true;
  const settings = hasDeployment
    ? await tx.deploymentSettings.findUnique({ where: { id: "default" } })
    : null;
  const deployment =
    hasDeployment && deps.env.deploymentModelConfigured
      ? { provider: deps.env.defaultProvider, model: deps.env.defaultModel }
      : null;
  // An amendment already locked and inspected this snapshot in the same transaction.
  const inspected = amendment
    ? null
    : await inspectAssignments(tx, scope, plan, log, rootTicketId, deps.artifacts, true);
  const { nodes, facts, factVersion } = amendment ?? inspected!;
  const activeStatusByNode = new Map<string, boolean>(
    inspected
      ? inspected.assignments.map((item) => [
          item.nodeKey,
          Boolean(item.status && (ACTIVE_RUN_STATUSES as readonly string[]).includes(item.status)),
        ])
      : Object.entries(nodes).map(([nodeKey, state]) => [nodeKey, state.status === "running"]),
  );
  const evaluation = evaluateCoordinationPlan(plan, { nodes, facts });
  for (const node of plan.nodes) {
    if (amendment && !amendment.only.includes(node.key)) continue;
    if (log.assignments.some((a) => a.nodeKey === node.key)) continue;
    const decision = evaluation.decisions[node.key]!;
    if (decision.status !== "ready") {
      if (decision.reason === "due_elapsed" || decision.reason === "due_unresolved")
        log.waiting.push({ nodeKey: node.key, reason: decision.reason, missing: [] });
      continue;
    }
    const activeToolUsage = activePlanToolUsage(plan, currentAssignments(log), activeStatusByNode);
    // A previous branch may have occupied the last slot on an agent in this transaction.
    const [match] = await matchCoordinationCapabilities(
      {
        prisma,
        organizationModelPrisma: deps.prisma,
        discoveries: coordinationDiscovery(deps.prisma).read(scope),
        stdio: mcpStdioPolicy(deps),
        deploymentLabs,
        billingEnabled,
        defaults: { settings, deployment },
        hostedProvider: billingEnabled ? deps.env.defaultProvider : undefined,
        resourceLimits: log.resourceLimits,
        activeToolUsage,
      },
      scope,
      { nodes: [node] },
    );
    const reason = coordinationDueBlock(node.due);
    if (reason) {
      log.waiting.push({ nodeKey: node.key, reason, missing: [] });
      continue;
    }
    const candidate = match?.candidates[0];
    if (!candidate) {
      const waiting = waitingReasonForMatch(match);
      const excludedReasons = match ? match.excluded.map((entry) => entry.reason) : [];
      log.waiting.push({
        nodeKey: node.key,
        ...waiting,
        details: waitingDetailsFor(waiting.reason, waiting.missing, excludedReasons),
      });
      continue;
    }
    const round = 1;
    const needs = new Set(node.needs);
    if (node.joinChildren)
      for (const child of plan.nodes)
        if (child.parent === node.key && child.required !== false) needs.add(child.key);
    const accepted = currentAssignments(log).filter(
      (a) => needs.has(a.nodeKey) && evaluation.accepted.includes(a.nodeKey),
    );
    const inputVersions = Object.fromEntries(accepted.map((a) => [a.nodeKey, a.review!.version]));
    const predecessorRunIds = Object.fromEntries(accepted.map((a) => [a.nodeKey, a.runId]));
    const key = [scope.spaceId, rootTicketId, planVersion, node.key, round];
    const idempotencyKey = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    const result = await dispatchInTransaction(
      tx,
      { prisma, jobs: deps.jobs, boardEvents: deps.boardEvents, deploymentLabs },
      scope,
      {
        plan,
        planVersion,
        rootTicketId,
        confirmed: true,
        state: { nodes, facts },
        predecessorRunIds,
        nodeKey: node.key,
        round,
        botId: candidate.botId,
        idempotencyKey,
      },
    );
    log.assignments.push({ nodeKey: node.key, round, inputVersions, factVersion, ...result });
    activeStatusByNode.set(node.key, true);
    if (result.created) wake.push({ runId: result.runId, due: node.due });
  }
  return wake;
}

export async function applyCoordinationCommand(deps: RouterDeps, actor: Actor, input: Command) {
  const { userId, spaceId } = actor;
  const scope = { userId, spaceId };
  const start = "confirmed" in input;
  const needsDispatch =
    start || "decision" in input || input.action === "resume" || input.action === "dispatch";
  const access = needsDispatch
    ? await deploymentModelAccess(
        deps,
        actor,
        await deps.prisma.deploymentSettings.findUnique({ where: { id: "default" } }),
      )
    : null;
  const result = await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        await lockSpaceForContentCreation(tx, scope);
        await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id = ${input.id}
      AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
        const row = await tx.coordinationDraft.findFirst({
          where: { ...scope, id: input.id, state: "draft" },
        });
        if (!row) throw new IsolationError();
        const draft = unpack(row);
        assertNotDeliveryRequest(row.content, input.requestId);
        const log = readProgress(row);
        const phase = transition(row, log, input);
        if (!phase) return null;
        let rootTicketId = row.rootTicketId;
        if (start) {
          const prior = await tx.coordinationDraft.findFirst({
            where: { ...scope, startRequestId: input.requestId },
            select: { id: true },
          });
          if (prior)
            throw new ClientError("CONFLICT", "This request already belongs to another plan.");
          if (draft.ticket) {
            rootTicketId = (await verifyPlanningTicket(tx, scope, draft.ticket)).id;
          } else {
            const created = await createTicket(
              { prisma: tx as PrismaClient },
              { ...scope, title: draft.title },
            );
            if (!created.ticket) throw new ClientError("BAD_REQUEST", created.error);
            rootTicketId = created.ticket.id;
          }
        }
        const cancelledRunIds =
          phase === "canceled" ? await cancelActiveRuns(tx, scope, log, input.requestId) : [];
        let wake: Awaited<ReturnType<typeof releaseReady>> = [];
        if (phase === "active") {
          if (!rootTicketId) throw new ClientError("CONFLICT", "The root ticket is unavailable.");
          await tx.$queryRaw`SELECT id FROM tickets WHERE id=${rootTicketId} AND "spaceId"=${spaceId} FOR UPDATE`;
          const { blocked } = await rootStatus(tx, scope, rootTicketId);
          if (blocked && blocked !== "triage")
            throw new ClientError("CONFLICT", "Check the status and workflow of the root ticket.");
          if ("decision" in input) {
            if (blocked) throw new ClientError("CONFLICT", "The root ticket is awaiting triage.");
            await recordReview(tx, scope, draft.plan, log, rootTicketId, input, deps.artifacts);
          }
          log.waiting = [];
          if (!blocked)
            wake = await releaseReady(
              tx,
              deps,
              scope,
              draft.plan,
              draft.revision,
              rootTicketId,
              log,
              access?.hasDeployment === true,
            );
        }
        await tx.coordinationDraft.update({
          where: {
            ...scope,
            id: row.id,
            controlRevision: row.controlRevision,
            revision: row.revision,
          },
          data: {
            phase,
            rootTicketId,
            controlRevision: { increment: 1 },
            ...(start ? { startRequestId: input.requestId } : {}),
            content: JSON.stringify({ ...JSON.parse(row.content), progress: log }),
          },
          select: { id: true },
        });
        for (const item of wake) assertDispatchStillTimely(item.due);
        return { wakeRunIds: wake.map((item) => item.runId), cancelledRunIds };
      },
      { timeout: 20000 },
    ),
  );
  if (result) {
    await Promise.all([
      ...result.wakeRunIds.map((id) => wakeRun(deps.jobs, id)),
      ...(typeof deps.jobs.cancel === "function"
        ? result.cancelledRunIds.map((id) =>
            bestEffort("cancel coordination run job", deps.jobs.cancel!(runJobKey(id))),
          )
        : []),
    ]);
    await bestEffort("notify coordination board", deps.boardEvents.notify(spaceId));
  }
}
