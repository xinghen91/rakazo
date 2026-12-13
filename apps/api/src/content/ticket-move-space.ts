import type { Ticket } from "@rakazo/contracts";
import { TicketSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  allocateTicketNumber,
  managedOrganizationId,
  recordTicketEvent,
  toTicketDto,
} from "@rakazo/db";

/**
 * Move a ticket to another space in the same organization. The ticket keeps what it says
 * and where it stands, and takes a new number in the destination board. References that
 * only make sense in the old space are cleared: its type and stage, its sprint, and any
 * executor or assignee who is not a member of the new space. Its project stays, because a
 * project is what gathers tickets from several spaces in the first place. The move is
 * written to the ticket's timeline, and its old reference is kept so the trail can be followed.
 */
export async function moveTicketSpace(
  prisma: PrismaClient,
  actor: { spaceId: string; userId: string },
  input: { ticketId: string; targetSpaceId: string },
): Promise<Ticket> {
  if (input.targetSpaceId === actor.spaceId) {
    throw new ClientError("BAD_REQUEST", "Choose a different space.");
  }
  const organizationId = await managedOrganizationId(prisma, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  const destination = await prisma.space.findFirst({
    where: { id: input.targetSpaceId, organizationId, deletingAt: null },
    select: { id: true },
  });
  if (!destination) throw new ClientError("NOT_FOUND", "Space not found in this organization.");
  const destinationSpaceId = destination.id;

  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: input.ticketId, spaceId: actor.spaceId },
      include: { board: { select: { ticketPrefix: true } } },
    });
    if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found in this space.");
    const board =
      (await tx.board.findUnique({ where: { spaceId: destinationSpaceId } })) ??
      (await tx.board.create({ data: { spaceId: destinationSpaceId, name: "Board" } }));
    const number = await allocateTicketNumber(tx, board.id);
    const oldRef = `${ticket.board.ticketPrefix}-${ticket.number}`;

    const [member, crew] = await Promise.all([
      ticket.assigneeUserId
        ? tx.spaceMember.findFirst({
            where: { spaceId: destinationSpaceId, userId: ticket.assigneeUserId },
            select: { userId: true },
          })
        : Promise.resolve<{ userId: string } | null>(null),
      ticket.assigneeGroupId
        ? tx.chatGroup.findFirst({
            where: { id: ticket.assigneeGroupId, spaceId: destinationSpaceId, archivedAt: null },
            select: { id: true },
          })
        : Promise.resolve<{ id: string } | null>(null),
    ]);
    const executorBot = ticket.assigneeBotId
      ? await tx.bot.findFirst({
          where: { id: ticket.assigneeBotId, spaceId: destinationSpaceId, archivedAt: null },
          select: { id: true },
        })
      : null;

    const moved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        boardId: board.id,
        spaceId: destinationSpaceId,
        number,
        sourceRef: ticket.sourceRef ?? oldRef,
        sourceKey: null,
        workflowId: null,
        stageKey: null,
        statusId: null,
        sprintId: null,
        assigneeUserId: member?.userId ?? null,
        assigneeGroupId: crew?.id ?? null,
        assigneeBotId: executorBot?.id ?? null,
      },
      select: { id: true },
    });
    const movedTicketId: string = moved.id;
    await recordTicketEvent(tx, {
      spaceId: destinationSpaceId,
      ticketId: movedTicketId,
      kind: "moved",
      actor: { type: "user", id: actor.userId },
      metadata: {
        fromSpaceId: actor.spaceId,
        toSpaceId: destinationSpaceId,
        fromRef: oldRef,
        toRef: `${board.ticketPrefix}-${number}`,
      },
    });
    const row = await tx.ticket.findUniqueOrThrow({ where: { id: movedTicketId } });
    return TicketSchema.parse(toTicketDto(row, board.ticketPrefix));
  });
}
