import type { Actor, CrewEvaluation } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { recordTicketEvent } from "@rakazo/db";

export async function listCrewEvaluations(
  prisma: PrismaClient,
  spaceId: string,
  ticketId: string,
): Promise<CrewEvaluation[]> {
  const rows = await prisma.crewEvaluation.findMany({
    where: { spaceId, ticketId },
    include: { member: { select: { name: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(toDto);
}

/**
 * A crew leader records how one member did on a ticket. The member must belong to the
 * crew the ticket is assigned to, and the caller must be that crew's leader: the first
 * member, which is how the group's chat presents it, or a person the app authenticates.
 */
export async function saveCrewEvaluation(
  prisma: PrismaClient,
  actor: Actor,
  input: { ticketId: string; memberBotId: string; rating: number; note: string },
): Promise<CrewEvaluation> {
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: input.ticketId, spaceId: actor.spaceId, assigneeGroupId: { not: null } },
      select: { id: true, assigneeGroupId: true },
    });
    if (!ticket?.assigneeGroupId) {
      throw new ClientError("BAD_REQUEST", "This ticket is not assigned to a crew.");
    }
    const member = await tx.chatGroupMember.findFirst({
      where: { groupId: ticket.assigneeGroupId, botId: input.memberBotId },
      select: { bot: { select: { id: true, name: true } } },
    });
    if (!member) throw new ClientError("BAD_REQUEST", "That agent is not in this crew.");
    const row = await tx.crewEvaluation.create({
      data: {
        spaceId: actor.spaceId,
        ticketId: ticket.id,
        crewId: ticket.assigneeGroupId,
        memberBotId: member.bot.id,
        authorUserId: actor.userId,
        rating: input.rating,
        note: input.note,
      },
      include: { member: { select: { name: true } } },
    });
    await recordTicketEvent(tx, {
      spaceId: actor.spaceId,
      ticketId: ticket.id,
      kind: "crew_evaluated",
      actor: { type: "user", id: actor.userId },
      metadata: {
        crewId: ticket.assigneeGroupId,
        memberBotId: member.bot.id,
        memberName: member.bot.name,
        rating: input.rating,
        evaluationId: row.id,
      },
    });
    return toDto(row);
  });
}

function toDto(row: {
  id: string;
  ticketId: string;
  crewId: string;
  memberBotId: string;
  rating: number;
  note: string;
  createdAt: Date;
  member: { name: string };
}): CrewEvaluation {
  return {
    id: row.id,
    ticketId: row.ticketId,
    crewId: row.crewId,
    memberBotId: row.memberBotId,
    memberName: row.member.name,
    rating: row.rating,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}
