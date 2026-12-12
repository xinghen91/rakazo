import { createHash } from "node:crypto";
import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor, ProposeCoordination } from "@rakazo/contracts";
import { ClientError, evaluateCoordinationPlan, parseCoordinationPlan } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { assertLeaseHeld, IsolationError, LeaseHeldError, withLease } from "@rakazo/db";
import { z } from "zod";
import { executionView } from "./execution.js";
import type { CoordinationPlanner } from "./planner.js";
import { verifyPlanningTicket } from "./ticket-source.js";

const saved = z.object({
  ticket: z
    .object({ id: z.string().min(1), updatedAt: z.string().datetime(), ref: z.string() })
    .optional(),
  business: z.string(),
  rules: z.string().optional(),
  plan: z.object({}).passthrough(),
});
type DraftRow = { id: string; updatedAt: Date; revision: number; content: string };

function owner({ spaceId, userId }: Actor) {
  return { spaceId, userId };
}

export function unpack(row: DraftRow) {
  const { business, rules, ticket, plan: raw } = saved.parse(JSON.parse(row.content));
  const plan = parseCoordinationPlan(raw);
  return {
    id: row.id,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    title: plan.title,
    ...(ticket ? { ticket } : {}),
    business,
    rules,
    plan,
    decisions: evaluateCoordinationPlan(plan).decisions,
  };
}

export function coordinationDrafts(
  prisma: PrismaClient,
  artifacts: ArtifactStore,
  planner?: CoordinationPlanner,
) {
  return {
    async list(actor: Actor) {
      const rows = await prisma.coordinationDraft.findMany({
        where: { ...owner(actor), state: "draft" },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 30,
      });
      return rows.map(({ id, revision, updatedAt, content }) => ({
        id,
        revision,
        updatedAt: updatedAt.toISOString(),
        title: z.object({ plan: z.object({ title: z.string() }) }).parse(JSON.parse(content)).plan
          .title,
      }));
    },
    async get(actor: Actor, id: string) {
      const row = await prisma.coordinationDraft.findFirst({
        where: { id, ...owner(actor), state: "draft" },
      });
      if (!row) throw new IsolationError();
      const draft = unpack(row);
      return {
        ...draft,
        ...(row.phase ? await executionView(prisma, row, draft.plan, artifacts) : {}),
      };
    },
    async propose(actor: Actor, input: ProposeCoordination, signal?: AbortSignal) {
      const scope = owner(actor);
      const key = { ...scope, requestId: input.requestId };
      const brief = { business: input.business, rules: input.rules || undefined };
      const inputHash = createHash("sha256")
        .update(JSON.stringify({ ...brief, ticket: input.ticket }))
        .digest("hex");
      const digest = createHash("sha256").update(JSON.stringify(key)).digest("hex");
      try {
        return await withLease(
          prisma,
          `coordination-draft:${digest}`,
          { ttlMs: 30000, signal },
          async (lease) => {
            // Only the two writes hold database transactions. The model runs outside of them.
            const claim = await prisma.$transaction(async (tx) => {
              await assertLeaseHeld(tx, lease);
              const prior = await tx.coordinationDraft.findUnique({
                where: { spaceId_userId_requestId: key },
              });
              if (prior && prior.inputHash !== inputHash)
                throw new ClientError(
                  "CONFLICT",
                  "The request already belongs to a different brief.",
                );
              if (prior?.state === "draft") return prior;
              if (input.ticket) await verifyPlanningTicket(tx, scope, input.ticket);
              if (prior)
                return tx.coordinationDraft.update({
                  where: { id: prior.id, ...scope, revision: prior.revision },
                  data: { state: "planning", revision: { increment: 1 } },
                });
              return tx.coordinationDraft.create({
                data: {
                  ...key,
                  state: "planning",
                  inputHash,
                  content: JSON.stringify({ ...brief, ticket: input.ticket }),
                },
              });
            });
            if (claim.state === "draft") {
              const draft = unpack(claim);
              return {
                ...draft,
                ...(claim.phase ? await executionView(prisma, claim, draft.plan, artifacts) : {}),
              };
            }
            const where = { id: claim.id, ...scope, revision: claim.revision, state: "planning" };
            try {
              if (!planner)
                throw new ClientError(
                  "SERVICE_UNAVAILABLE",
                  "The planning service is unavailable.",
                );
              const plan = parseCoordinationPlan(await planner(scope, brief, lease.signal));
              lease.signal.throwIfAborted();
              const row = await prisma.$transaction(async (tx) => {
                await assertLeaseHeld(tx, lease);
                const ticket = input.ticket
                  ? await verifyPlanningTicket(tx, scope, input.ticket)
                  : undefined;
                return tx.coordinationDraft.update({
                  where,
                  data: { state: "draft", content: JSON.stringify({ ...brief, ticket, plan }) },
                });
              });
              return unpack(row);
            } catch (error) {
              await prisma.coordinationDraft.updateMany({ where, data: { state: "failed" } });
              throw error;
            }
          },
        );
      } catch (error) {
        if (error instanceof LeaseHeldError)
          throw new ClientError("CONFLICT", "This plan is being prepared. Retry shortly.");
        throw error;
      }
    },
  };
}
