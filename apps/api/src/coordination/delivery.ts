import type { Actor, RpcInput, RpcOutput } from "@rakazo/contracts";
import { ClientError, mergeCoordinationDeliverable } from "@rakazo/core";
import { IsolationError, lockSpaceForContentCreation, withTransactionRetry } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import type { RouterDeps } from "../router.js";
import { reopening } from "./delivery-requests.js";
import { unpack } from "./drafts.js";
import { readProgress, rootStatus } from "./execution.js";
import { inspectAssignments } from "./review.js";

type Read = RpcInput<"coordination/delivery">;
type Confirm = RpcInput<"coordination/confirmDelivery">;
type Reopen = RpcInput<"coordination/reopenDelivery">;
type View = RpcOutput<"coordination/delivery">;
const records = z.array(
  z.object({
    reopened: reopening.optional(),
    requestId: z.string(),
    revision: z.number(),
    at: z.string(),
    reviewerId: z.string(),
    reason: z.string(),
    digest: z.string(),
    choices: z.array(z.object({ key: z.string(), nodeKey: z.string(), ref: z.string() })),
    receipt: z.object({
      rootTicketId: z.string(),
      planVersion: z.number(),
      deliveryVersion: z.number(),
      publicationKey: z.string(),
    }),
    pins: z.array(
      z.object({
        nodeKey: z.string(),
        round: z.number(),
        runId: z.string(),
        version: z.string(),
      }),
    ),
  }),
);

function conflict(): never {
  throw new ClientError("CONFLICT", "Reload the delivery and review the current sources.");
}

function reopenedBy(entry?: z.infer<typeof reopening>) {
  if (!entry) return {};
  const { at, reviewerId, reason } = entry;
  return { reopened: { at, reviewerId, reason } };
}

// Receipts live beside (not inside) the mutable progress log in the encrypted draft.
// Rebuild every view under the original principal. No copied chat bodies or storage handles.
export async function coordinationDelivery(
  deps: RouterDeps,
  { spaceId, userId }: Actor,
  input: Read | Confirm | Reopen,
): Promise<View> {
  const scope = { spaceId, userId };
  const command = "digest" in input ? input : undefined;
  const reopen = "requestId" in input && "version" in input ? input : undefined;
  const write = command ?? reopen;
  let changed = false;
  const response = await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        changed = false;
        if (write) {
          await lockSpaceForContentCreation(tx, scope);
          await tx.$queryRaw`SELECT id FROM coordination_drafts WHERE id=${input.id} AND "spaceId"=${spaceId}
        AND "userId"=${userId} FOR UPDATE`;
        }
        const row = await tx.coordinationDraft.findFirst({
          where: { ...scope, id: input.id, state: "draft" },
        });
        if (!row) throw new IsolationError();
        const rootTicketId = row.rootTicketId;
        if (!rootTicketId || !row.phase) return conflict();
        const { plan } = unpack(row);
        const content = JSON.parse(row.content);
        const history = records.parse(content.deliveries ?? []);
        const log = readProgress(row);
        const prior = history.at(-1);
        const replay = command && history.find((item) => item.requestId === command.requestId);
        const retried =
          reopen && history.find((item) => item.reopened?.requestId === reopen.requestId);
        if (write) {
          if (
            log.history.some((entry) => entry.requestId === write.requestId) ||
            log.factAmendments?.some((entry) => entry.requestId === write.requestId) ||
            (command && history.some((item) => item.reopened?.requestId === command.requestId)) ||
            (reopen && history.some((item) => item.requestId === reopen.requestId))
          )
            conflict();
          if (reopen) {
            if (
              !prior ||
              prior.receipt.deliveryVersion !== reopen.version ||
              row.phase !== "active"
            )
              conflict();
            if (retried) {
              if (
                retried !== prior ||
                retried.reopened?.revision !== reopen.revision ||
                retried.reopened.reason !== reopen.reason
              )
                conflict();
            } else if (prior.reopened || row.controlRevision !== reopen.revision) conflict();
          } else if (command && replay) {
            if (
              replay.revision !== command.revision ||
              replay.reason !== command.reason ||
              replay.digest !== command.digest ||
              JSON.stringify(replay.choices) !== JSON.stringify(command.choices)
            )
              conflict();
          } else if (row.controlRevision !== write.revision || row.phase !== "active") conflict();
          await tx.$queryRaw`SELECT id FROM tickets WHERE id=${rootTicketId} AND "spaceId"=${spaceId} FOR UPDATE`;
        }
        const wanted =
          "version" in input && !reopen ? input.version : replay?.receipt.deliveryVersion;
        const record = wanted
          ? history.find((entry) => entry.receipt.deliveryVersion === wanted)
          : prior;
        if (wanted && !record) throw new IsolationError();
        const versions = history.map((entry) => entry.receipt.deliveryVersion);
        const base = {
          revision: row.controlRevision,
          versions,
          deliverables: plan.deliverables,
          version: record?.receipt.deliveryVersion ?? 1,
        };
        const unavailable = (reason: string): View => {
          if (reopen || (command && !replay)) conflict();
          return {
            ...base,
            status: record ? "stale" : "blocked",
            reason,
            sources: [],
            conflicts: [],
            merged: [],
          };
        };
        const root = await rootStatus(tx, scope, rootTicketId);
        if (root.blocked || row.phase !== "active") return unavailable(root.blocked ?? row.phase);
        const { nodes, facts, assignments, sources } = await inspectAssignments(
          tx,
          scope,
          plan,
          log,
          rootTicketId,
          deps.artifacts,
          !!write,
        );
        const snapshot = {
          rootTicketId,
          plan,
          planVersion: row.revision,
          state: { nodes, facts },
          sources,
          requireConfirmation: true,
        };
        const describe = (result: Awaited<ReturnType<typeof mergeCoordinationDeliverable>>) =>
          result.sources.map(({ nodeKey, round, output }) => ({
            nodeKey,
            round,
            output,
            text:
              assignments.find((item) => item.nodeKey === nodeKey && item.round === round)?.evidence
                ?.text ?? "",
          }));
        if (record && (wanted || !prior?.reopened)) {
          const existing = await mergeCoordinationDeliverable({
            ...snapshot,
            previous: record.receipt,
            deliveryVersion: base.version,
            confirmation: { ...record, decision: "confirmed" },
          });
          if (existing.status === "unchanged" && !reopen) {
            if (command && !replay) conflict();
            return {
              ...base,
              ...reopenedBy(
                history.find((item) => item.receipt.deliveryVersion === base.version - 1)?.reopened,
              ),
              status: "delivered",
              reason: record.reason,
              sources: describe(existing),
              decision: { at: record.at, reviewerId: record.reviewerId, choices: record.choices },
              conflicts: existing.conflicts,
              merged: existing.merged,
            } satisfies View;
          }
          if (reopen && existing.status !== "unchanged") conflict();
          if (wanted) return unavailable("source_changed");
        }
        const version = (prior?.receipt.deliveryVersion ?? 0) + 1;
        const current = await mergeCoordinationDeliverable({
          ...snapshot,
          previous: prior?.receipt,
          deliveryVersion: version,
          confirmation: command
            ? { ...command, reviewerId: userId, decision: "confirmed" }
            : undefined,
        });
        if (current.status === "blocked") return unavailable(current.reason);
        const view = { ...base, version, digest: current.digest, sources: describe(current) };
        if (current.status === "needs_confirmation") {
          if (command) conflict();
          if (reopen && !retried && prior) {
            prior.reopened = {
              requestId: reopen.requestId,
              revision: reopen.revision,
              reviewerId: userId,
              at: new Date().toISOString(),
              reason: reopen.reason,
            };
            await tx.coordinationDraft.update({
              where: {
                ...scope,
                id: row.id,
                controlRevision: row.controlRevision,
                revision: row.revision,
              },
              data: {
                controlRevision: { increment: 1 },
                content: JSON.stringify({
                  ...content,
                  deliveries: content.deliveries.map((item: { requestId: string }) =>
                    item.requestId === prior.requestId
                      ? { ...item, reopened: prior.reopened }
                      : item,
                  ),
                }),
              },
              select: { id: true },
            });
            view.revision++;
            changed = true;
          }
          return {
            ...view,
            ...reopenedBy(prior?.reopened),
            status: "needs_confirmation",
            conflicts: current.conflicts,
            merged: [],
          } satisfies View;
        }
        if (!command || replay || current.status !== "ready") return conflict();
        const delivery = {
          requestId: command.requestId,
          revision: command.revision,
          reviewerId: userId,
          digest: current.digest,
          choices: command.choices,
          reason: command.reason,
          at: new Date().toISOString(),
          receipt: current.receipt,
          pins: current.sources.map(({ nodeKey, round, runId, version }) => ({
            nodeKey,
            round,
            runId,
            version,
          })),
        };
        await tx.coordinationDraft.update({
          where: {
            ...scope,
            id: row.id,
            controlRevision: row.controlRevision,
            revision: row.revision,
          },
          data: {
            controlRevision: { increment: 1 },
            content: JSON.stringify({
              ...content,
              deliveries: [...(content.deliveries ?? []), delivery],
            }),
          },
          select: { id: true },
        });
        changed = true;
        return {
          ...view,
          ...reopenedBy(prior?.reopened),
          status: "delivered",
          revision: row.controlRevision + 1,
          versions: [...versions, version],
          reason: command.reason,
          decision: { at: delivery.at, reviewerId: userId, choices: command.choices },
          conflicts: current.conflicts,
          merged: current.merged,
        } satisfies View;
      },
      { timeout: 20000 },
    ),
  );
  if (changed) await bestEffort("notify delivery", deps.boardEvents.notify(spaceId));
  return response;
}
