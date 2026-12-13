import { createHash } from "node:crypto";
import { runJobKey } from "@rakazo/adapter-kit";
import { wakeRun } from "@rakazo/adapters";
import type { Actor, ReworkCoordination } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, lockSpaceForContentCreation, withTransactionRetry } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { mcpStdioPolicy } from "../integrations/mcp-servers.js";
import type { RouterDeps } from "../router.js";
import { deploymentModelAccess } from "../routes/shared.js";
import { assertNotDeliveryRequest } from "./delivery-requests.js";
import { assertDispatchStillTimely, dispatchInTransaction } from "./dispatch.js";
import { readProgress } from "./execution.js";
import type { StopTimedOutNodeRequest } from "./rework.js";
import { planReworkInTransaction, stopTimedOutNodeInTransaction } from "./rework.js";

export async function applyRework(deps: RouterDeps, actor: Actor, request: ReworkCoordination) {
  const { spaceId, userId } = actor;
  const scope = { spaceId, userId };
  const { id, requestId } = request;
  const digest = createHash("sha256").update(stableJsonValue(request)).digest("hex");
  const access = await deploymentModelAccess(
    deps,
    actor,
    await deps.prisma.deploymentSettings.findUnique({ where: { id: "default" } }),
  );
  const runId = await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        await lockSpaceForContentCreation(tx, scope);
        await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id=${id}
      AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
        const row = await tx.coordinationDraft.findFirst({
          where: { ...scope, id, state: "draft" },
        });
        if (!row) throw new IsolationError();
        assertNotDeliveryRequest(row.content, requestId);
        const log = readProgress(row);
        const prior = log.history.find((entry) => entry.requestId === requestId);
        if (prior?.reworkDigest === digest) return null;
        const content = JSON.parse(row.content);
        if (prior) throw new ClientError("CONFLICT", "The request belongs to another decision.");
        const billingEnabled = deps.billing?.modelCreditsEnabled === true;
        const deploymentLabs = deps.env.deploymentLabs;
        const defaults = {
          settings: access.hasDeployment
            ? await tx.deploymentSettings.findUnique({ where: { id: "default" } })
            : null,
          deployment:
            access.hasDeployment && deps.env.deploymentModelConfigured
              ? { provider: deps.env.defaultProvider, model: deps.env.defaultModel }
              : null,
        };
        const policy = log.retryPolicy;
        const planned = await planReworkInTransaction(
          tx,
          {
            prisma: deps.prisma,
            artifacts: deps.artifacts,
            defaults,
            deploymentLabs,
            billingEnabled,
            hostedProvider: billingEnabled ? deps.env.defaultProvider : undefined,
            stdio: mcpStdioPolicy(deps),
          },
          scope,
          request,
          policy
            ? {
                maxRetries: policy.maxRetries,
                deadline: new Date(policy.deadline),
                allowReassignment: policy.allowReassignment,
                allowedCauses: ["failed", "rejected", "stale"],
                maxTotalRetries: log.resourceLimits?.maxTotalRetries,
                resourceLimits: log.resourceLimits,
              }
            : null,
        );
        if (planned.status !== "ready") {
          throw new ClientError(
            "CONFLICT",
            "Cannot start another round. Review the task and its limits.",
            "COORDINATION_REWORK_BLOCKED",
            {
              details: {
                status: planned.status,
                reason: planned.reason,
                ...(planned.status === "blocked" && planned.missing.length
                  ? { missing: planned.missing }
                  : {}),
              },
            },
          );
        }
        const receipt = await dispatchInTransaction(
          tx,
          {
            prisma: tx as PrismaClient,
            jobs: deps.jobs,
            boardEvents: deps.boardEvents,
            deploymentLabs,
          },
          scope,
          { ...planned.dispatch, correction: request.reason },
        );
        const next = planned.append(receipt);
        next.retryPolicy = policy;
        next.history.at(-1)!.reworkDigest = digest;
        await tx.coordinationDraft.update({
          where: { ...scope, id, controlRevision: row.controlRevision, revision: row.revision },
          data: {
            controlRevision: { increment: 1 },
            content: JSON.stringify({ ...content, progress: next }),
          },
          select: { id: true },
        });
        const { plan, nodeKey } = planned.dispatch;
        assertDispatchStillTimely(plan.nodes.find((node) => node.key === nodeKey)!.due);
        if (policy && Date.now() >= Date.parse(policy.deadline))
          throw new ClientError(
            "CONFLICT",
            "The time allowed for another round has elapsed.",
            "COORDINATION_REWORK_BLOCKED",
            { details: { reason: "time_budget" } },
          );
        return receipt.runId;
      },
      { timeout: 20000 },
    ),
  );
  if (runId) {
    await wakeRun(deps.jobs, runId);
    await bestEffort("notify revised dispatch", deps.boardEvents.notify(spaceId));
  }
}

export async function stopTimedOutNode(
  deps: RouterDeps,
  actor: Actor,
  request: StopTimedOutNodeRequest,
  options?: { runTimeoutMs?: number },
) {
  const scope = { spaceId: actor.spaceId, userId: actor.userId };
  const outcome = await withTransactionRetry(() =>
    deps.prisma.$transaction((tx) => stopTimedOutNodeInTransaction(tx, scope, request, options), {
      timeout: 20000,
    }),
  );
  if (outcome.status === "blocked") {
    throw new ClientError(
      "CONFLICT",
      "Cannot stop this task as timed out. Reload and verify its live status.",
      "COORDINATION_TIMEOUT_STOP_BLOCKED",
      {
        details: {
          reason: outcome.reason,
          ...(outcome.missing.length ? { missing: outcome.missing } : {}),
        },
      },
    );
  }
  if (outcome.status === "stopped") {
    if (typeof deps.jobs.cancel === "function") {
      await bestEffort(
        "cancel timed-out coordination job",
        deps.jobs.cancel(runJobKey(outcome.runId)),
      );
    }
    await bestEffort("notify timed-out stop", deps.boardEvents.notify(actor.spaceId));
  }
  return outcome;
}
