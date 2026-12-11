import type { ChangeTicketLink } from "@rakazo/contracts";
import { TicketLinkKind, ticketRef } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { ensureBoard } from "@rakazo/db";

export async function listTicketLinks(prisma: PrismaClient, spaceId: string, ticketId: string) {
  const board = await ensureBoard(prisma, spaceId);
  const select = { id: true, title: true, number: true, archivedAt: true } as const;
  const rows = await prisma.ticketLink.findMany({
    where: { boardId: board.id, OR: [{ fromTicketId: ticketId }, { toTicketId: ticketId }] },
    include: { fromTicket: { select }, toTicket: { select } },
    orderBy: [{ kind: "asc" }, { fromTicketId: "asc" }, { toTicketId: "asc" }],
  });
  return rows.map((row) => {
    const kind = TicketLinkKind.parse(row.kind);
    const outgoing = row.fromTicketId === ticketId;
    const target = outgoing ? row.toTicket : row.fromTicket;
    const direction =
      kind === "related" || outgoing ? kind : kind === "parent" ? "child" : "blockedBy";
    return {
      direction,
      target: {
        id: target.id,
        title: target.title,
        ref: ticketRef(board.ticketPrefix, target.number),
        archived: Boolean(target.archivedAt),
      },
    } as const;
  });
}

/** Caller holds the board lock, so concurrent edits cannot pass separate cycle checks. */
export async function changeTicketLink(
  tx: Prisma.TransactionClient,
  boardId: string,
  spaceId: string,
  input: ChangeTicketLink,
  replaceParent = true,
): Promise<boolean> {
  const { ticketId, targetId, direction, remove } = input;
  if (ticketId === targetId)
    throw new ClientError("BAD_REQUEST", "A ticket cannot link to itself.");
  const reversed =
    direction === "child" ||
    direction === "blockedBy" ||
    (direction === "related" && ticketId > targetId);
  const kind = direction === "child" ? "parent" : direction === "blockedBy" ? "blocks" : direction;
  const fromTicketId = reversed ? targetId : ticketId;
  const toTicketId = reversed ? ticketId : targetId;
  const edge = { boardId, kind, fromTicketId, toTicketId };
  if (remove) return Boolean((await tx.ticketLink.deleteMany({ where: edge })).count);

  const key = { boardId_kind_fromTicketId_toTicketId: edge };
  if (await tx.ticketLink.findUnique({ where: key, select: { kind: true } })) return false;
  const tickets = await tx.ticket.count({
    where: { boardId, spaceId, id: { in: [fromTicketId, toTicketId] }, archivedAt: null },
  });
  if (tickets !== 2)
    throw new ClientError("NOT_FOUND", "Choose two active tickets from this space.");
  if (kind !== "related") {
    const [result] = await tx.$queryRaw<{ cyclic: boolean }[]>`
      WITH RECURSIVE reachable(id) AS (
        SELECT ${toTicketId}::text
        UNION
        SELECT links."toTicketId" FROM ticket_links AS links JOIN reachable
          ON links."fromTicketId" = reachable.id
        WHERE links."boardId" = ${boardId} AND links.kind = ${kind}
      )
      SELECT EXISTS (SELECT FROM reachable WHERE id = ${fromTicketId}) AS cyclic
    `;
    if (result?.cyclic) throw new ClientError("BAD_REQUEST", "This link would create a cycle.");
  }
  if (kind === "parent") {
    const previous = { boardId, kind, fromTicketId };
    if (replaceParent) await tx.ticketLink.deleteMany({ where: previous });
    else if (await tx.ticketLink.count({ where: previous })) return false;
  }
  await tx.ticketLink.create({ data: edge });
  return true;
}

export async function updateTicketLink(
  prisma: PrismaClient,
  spaceId: string,
  input: ChangeTicketLink,
) {
  const board = await ensureBoard(prisma, spaceId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM boards WHERE id = ${board.id} FOR UPDATE`;
    return changeTicketLink(tx, board.id, spaceId, input);
  });
}
