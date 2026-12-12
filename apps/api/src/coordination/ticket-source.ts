import type { Actor, ProposeCoordination } from "@rakazo/contracts";
import { ticketRef } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { rootStatus } from "./execution.js";

type Owner = Pick<Actor, "spaceId" | "userId">;

export async function planningTicket(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: Owner,
  id: string,
) {
  const ticket = await tx.ticket.findFirst({
    where: { id, spaceId, createdByUserId: userId, board: { spaceId } },
    select: {
      id: true,
      number: true,
      title: true,
      description: true,
      updatedAt: true,
      sourceKey: true,
      board: { select: { ticketPrefix: true } },
    },
  });
  if (!ticket) throw new IsolationError();
  const existing = await tx.coordinationDraft.findFirst({
    where: { spaceId, userId, rootTicketId: id, state: "draft" },
    select: { id: true },
  });
  const { blocked } = await rootStatus(tx, { spaceId, userId }, id);
  if (
    !existing &&
    (ticket.sourceKey?.startsWith("coordination/") || (blocked && blocked !== "triage"))
  )
    throw new ClientError("CONFLICT", "This ticket cannot start a coordination plan.");
  return {
    id,
    ref: ticketRef(ticket.board.ticketPrefix, ticket.number),
    updatedAt: ticket.updatedAt.toISOString(),
    title: ticket.title,
    description: ticket.description,
    planId: existing?.id ?? null,
    triage: blocked === "triage",
  };
}

// The draft stores the original selection in its encrypted content. Bind the
// unique root only on explicit start, under the same lock as ticket changes.
export async function verifyPlanningTicket(
  tx: Prisma.TransactionClient,
  scope: Owner,
  source: NonNullable<ProposeCoordination["ticket"]>,
) {
  await tx.$queryRaw`SELECT id FROM tickets WHERE id=${source.id}
      AND "spaceId"=${scope.spaceId} AND "createdByUserId"=${scope.userId} FOR UPDATE`;
  const ticket = await planningTicket(tx, scope, source.id);
  if (ticket.planId)
    throw new ClientError("CONFLICT", "This ticket already has a coordination plan.");
  if (ticket.updatedAt !== source.updatedAt)
    throw new ClientError(
      "CONFLICT",
      "The ticket changed. Reopen it and review the latest details.",
    );
  return { id: ticket.id, ref: ticket.ref, updatedAt: ticket.updatedAt };
}
