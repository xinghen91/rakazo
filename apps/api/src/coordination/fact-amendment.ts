import { createHash } from "node:crypto";
import { wakeRun } from "@rakazo/adapters";
import type { Actor, RpcInput } from "@rakazo/contracts";
import { ClientError, planFactAmendment } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { IsolationError, lockSpaceForContentCreation, withTransactionRetry } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RouterDeps } from "../router.js";
import { deploymentModelAccess } from "../routes/shared.js";
import { requireCoordinationMember } from "./capabilities.js";
import { assertNotDeliveryRequest } from "./delivery-requests.js";
import { assertDispatchStillTimely, dispatchHistory } from "./dispatch.js";
import { unpack } from "./drafts.js";
import type { Progress } from "./execution.js";
import { readProgress, rootStatus } from "./execution.js";
import { factAmendmentCommand } from "./facts.js";
import { releaseReady } from "./launch.js";
import { inspectAssignments } from "./review.js";

export type FactAmendmentCommand = RpcInput<"coordination/amendFacts">;

function conflict(): never {
  throw new ClientError(
    "CONFLICT",
    "Reload the plan and check its current inputs.",
    "COORDINATION_CHANGED",
  );
}

type Receipt = NonNullable<Progress["factAmendments"]>[number];
function result(entry: Receipt) {
  const { revision, factVersion, planVersion, direct, affected, newlyReady, changes } = entry;
  return {
    revision: revision + 1,
    planVersion,
    factVersion,
    changedKeys: changes.map(({ key }) => key),
    direct,
    affected,
    newlyReady,
  };
}

/** Validate against the locked server snapshot. Never accept assignments, approvals,
 * the effective plan, or a replacement execution budget from the caller. */
export async function applyFactAmendment(
  deps: RouterDeps,
  actor: Actor,
  input: FactAmendmentCommand,
) {
  const parsed = factAmendmentCommand.safeParse(input);
  if (!parsed.success)
    throw new ClientError("BAD_REQUEST", "Check the fact amendment and its revision.");
  const { id, requestId, revision, reason, ...request } = parsed.data;
  const { userId, spaceId } = actor;
  const scope = { userId, spaceId };
  const digest = createHash("sha256")
    .update(
      stableJsonValue({
        ...parsed.data,
        changes: request.changes.map(({ key, value, unit }) => [key, value, unit ?? null]),
      }),
    )
    .digest("hex");
  const access = await deploymentModelAccess(
    deps,
    actor,
    await deps.prisma.deploymentSettings.findUnique({ where: { id: "default" } }),
  );
  const outcome = await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        await lockSpaceForContentCreation(tx, scope);
        await requireCoordinationMember(tx, scope, deps.env.deploymentLabs);
        await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id=${id}
        AND "spaceId"=${spaceId} AND "userId"=${userId} FOR UPDATE`;
        const row = await tx.coordinationDraft.findFirst({
          where: { ...scope, id, state: "draft" },
        });
        if (!row) throw new IsolationError();
        assertNotDeliveryRequest(row.content, requestId);
        const log = readProgress(row);
        const prior = log.factAmendments?.find((entry) => entry.requestId === requestId);
        if (prior) {
          if (prior.digest !== digest) conflict();
          return { receipt: prior, wake: null };
        }
        const content = JSON.parse(row.content);
        const { rootTicketId, phase } = row;
        if (
          !rootTicketId ||
          !row.startRequestId ||
          (phase !== "active" && phase !== "paused") ||
          row.controlRevision !== revision ||
          row.revision !== request.planVersion ||
          row.startRequestId === requestId ||
          log.history.some((entry) => entry.requestId === requestId)
        )
          conflict();

        await tx.$queryRaw`SELECT id FROM tickets WHERE id=${rootTicketId} AND "spaceId"=${spaceId} FOR UPDATE`;
        if ((await rootStatus(tx, scope, rootTicketId)).blocked) conflict();
        const { plan } = unpack(row);
        const planHash = createHash("sha256").update(stableJsonValue(plan)).digest("hex");
        const { history, version } = await dispatchHistory(
          tx,
          scope,
          rootTicketId,
          row.revision,
          planHash,
        );
        const byRun = new Map(version.map((item) => [item.runId, item]));
        if (
          history.some((item) => item.planVersion > row.revision) ||
          version.length !== log.assignments.length
        )
          conflict();
        for (const item of log.assignments) {
          const recorded = byRun.get(item.runId);
          if (
            !recorded ||
            recorded.nodeKey !== item.nodeKey ||
            recorded.round !== item.round ||
            recorded.ticketId !== item.ticketId ||
            recorded.taskId !== item.taskId ||
            recorded.botId !== item.botId ||
            recorded.threadId !== item.threadId
          )
            conflict();
          byRun.delete(item.runId);
        }
        const { nodes, facts, factVersion } = await inspectAssignments(
          tx,
          scope,
          plan,
          log,
          rootTicketId,
          deps.artifacts,
          true,
        );
        const amendment = planFactAmendment(
          {
            plan,
            planVersion: row.revision,
            factVersion,
            state: { nodes, facts },
            assignments: log.assignments,
          },
          request,
        );
        const { changedKeys, direct, affected, newlyReady } = amendment;
        const receipt: Receipt = {
          userId,
          requestId,
          revision,
          digest,
          reason,
          at: new Date().toISOString(),
          planVersion: row.revision,
          factVersion: amendment.factVersion,
          direct,
          affected,
          newlyReady,
          changes: changedKeys.map((key) => request.changes.find((item) => item.key === key)!),
        };
        log.factAmendments ??= [];
        log.factAmendments.push(receipt);
        log.waiting = log.waiting.filter((item) => !newlyReady.includes(item.nodeKey));
        const wake =
          phase === "active" && newlyReady.length
            ? await releaseReady(
                tx,
                deps,
                scope,
                plan,
                row.revision,
                rootTicketId,
                log,
                access.hasDeployment,
                {
                  only: newlyReady,
                  nodes,
                  facts: amendment.facts,
                  factVersion: amendment.factVersion,
                },
              )
            : [];
        await tx.coordinationDraft.update({
          where: {
            ...scope,
            id,
            state: "draft",
            phase,
            revision: row.revision,
            controlRevision: revision,
            rootTicketId,
          },
          data: {
            controlRevision: { increment: 1 },
            content: JSON.stringify({ ...content, progress: log }),
          },
          select: { id: true },
        });
        for (const item of wake) assertDispatchStillTimely(item.due);
        return { receipt, wake };
      },
      { timeout: 20000 },
    ),
  );
  if (outcome.wake) {
    await Promise.all(outcome.wake.map(({ runId }) => wakeRun(deps.jobs, runId)));
    await bestEffort("notify amended coordination plan", deps.boardEvents.notify(spaceId));
  }
  return result(outcome.receipt);
}
