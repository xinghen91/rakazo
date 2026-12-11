import type { Actor, MyTicketsInput } from "@rakazo/contracts";
import { parseTicketRef, TICKET_COMPLETED_STATUSES } from "@rakazo/contracts";
import { escapeSearchWildcards } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem, toTicketDto } from "@rakazo/db";

const PAGE_SIZE = 50;
type Member = Pick<Actor, "spaceId" | "userId">;

async function activeOrganization(prisma: PrismaClient, actor: Member) {
  const membership = await prisma.spaceMember.findFirst({
    where: { spaceId: actor.spaceId, userId: actor.userId },
    select: { organizationId: true },
  });
  if (!membership) throw new IsolationError();
  return membership.organizationId;
}

function memberSpaces(userId: string, organizationId: string) {
  return {
    organizationId,
    memberships: { some: { userId } },
    pausedAt: null,
    deletingAt: null,
  } satisfies Prisma.SpaceWhereInput;
}

export async function myTicketSpaces(prisma: PrismaClient, actor: Member) {
  const organizationId = await activeOrganization(prisma, actor);
  const spaces = await prisma.space.findMany({
    where: memberSpaces(actor.userId, organizationId),
    select: { id: true },
  });
  return spaces.map(({ id }) => id);
}

export function listMyTickets(prisma: PrismaClient, actor: Member, input: MyTicketsInput) {
  return runAsSystem(
    "read the member's assigned tickets in their active organization",
    async () => {
      const organizationId = await activeOrganization(prisma, actor);
      const q = input.q?.trim();
      const text = q ? escapeSearchWildcards(q) : undefined;
      const ref = q ? parseTicketRef(q) : null;
      const after = input.cursor ? new Date(input.cursor.updatedAt) : null;
      const rows = await prisma.ticket.findMany({
        where: {
          space: memberSpaces(actor.userId, organizationId),
          assigneeUserId: actor.userId,
          archivedAt: input.scope === "archived" ? { not: null } : null,
          ...(input.scope === "open" ? { status: { notIn: [...TICKET_COMPLETED_STATUSES] } } : {}),
          AND: [
            ...(text
              ? [
                  {
                    OR: [
                      { title: { contains: text, mode: "insensitive" as const } },
                      { description: { contains: text, mode: "insensitive" as const } },
                      { sourceRef: { contains: text, mode: "insensitive" as const } },
                      ...(ref
                        ? [
                            {
                              number: ref.number,
                              board: {
                                ticketPrefix: { equals: ref.prefix, mode: "insensitive" as const },
                              },
                            },
                          ]
                        : []),
                    ],
                  },
                ]
              : []),
            ...(input.cursor && after
              ? [
                  {
                    OR: [
                      { updatedAt: { lt: after } },
                      { updatedAt: after, id: { lt: input.cursor.id } },
                    ],
                  },
                ]
              : []),
          ],
        },
        include: { board: { select: { ticketPrefix: true } }, space: { select: { name: true } } },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE + 1,
      });
      const page = rows.slice(0, PAGE_SIZE);
      const last = page.at(-1);
      return {
        tickets: page.map((row) => ({
          ticket: toTicketDto(row, row.board.ticketPrefix),
          spaceName: row.space.name,
        })),
        nextCursor:
          rows.length > PAGE_SIZE && last
            ? { updatedAt: last.updatedAt.toISOString(), id: last.id }
            : null,
      };
    },
  );
}
