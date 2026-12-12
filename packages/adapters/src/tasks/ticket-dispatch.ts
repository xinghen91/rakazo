import { isTicketCompletedStatus, TicketStatusSchema } from "@rakazo/contracts";
import type { Prisma, PrismaClient, Ticket } from "@rakazo/db";
import { ticketForRunThread } from "@rakazo/db";

type DispatchTicket = Pick<
  Ticket,
  "status" | "archivedAt" | "triagePending" | "triageSnoozedUntil"
> & {
  statusRow: { category: string } | null;
};

export const ticketStatusInclude = { statusRow: { select: { category: true } } } as const;

export function canDispatchTicket(ticket: DispatchTicket) {
  const status = TicketStatusSchema.safeParse(ticket.status);
  if (ticket.archivedAt || !status.success || isTicketCompletedStatus(status.data)) return false;
  const category = ticket.statusRow?.category;
  if (category === "completed" || category === "canceled" || category === "duplicate") return false;
  return (
    !ticket.triagePending &&
    category !== "triage" &&
    (!ticket.triageSnoozedUntil || ticket.triageSnoozedUntil <= new Date())
  );
}

export async function lockTicket(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  spaceId: string,
  ticketId: string,
) {
  await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${ticketId} AND "spaceId" = ${spaceId} FOR UPDATE`;
}

export async function ticketCrewLeader(
  tx: Pick<Prisma.TransactionClient, "chatGroup">,
  spaceId: string,
  groupId: string,
) {
  const crew = await tx.chatGroup.findFirst({
    where: { id: groupId, spaceId, archivedAt: null },
    select: {
      leaderBotId: true,
      leaderConfirmed: true,
      members: {
        where: { bot: { spaceId, archivedAt: null } },
        orderBy: [{ createdAt: "asc" }, { botId: "asc" }],
        select: { botId: true },
      },
    },
  });
  if (!crew) return null;
  // Only groups without any saved choice can use the legacy joining order.
  if (crew.leaderBotId === null && !crew.leaderConfirmed) return crew.members[0]?.botId ?? null;
  return crew.members.find((member) => member.botId === crew.leaderBotId)?.botId ?? null;
}

export const ASSIGNMENT_PREFIX = "ticket-assignment:";

/** A delayed run may outlive the assignment or a crew leader change. */
export async function ticketRunStillAuthorized(
  prisma: PrismaClient,
  run: { id: string; spaceId: string; botId: string; threadId: string; clientNonce: string | null },
) {
  const { spaceId, botId, clientNonce } = run;
  const assignment = clientNonce?.startsWith(ASSIGNMENT_PREFIX);
  if (!assignment && !clientNonce?.startsWith("ticket-summon:")) return true;
  const link = await ticketForRunThread(prisma, run.threadId, spaceId);
  if (!link) return false;
  const ticket = await prisma.ticket.findFirst({
    where: { id: link.ticketId, spaceId },
    include: ticketStatusInclude,
  });
  if (!ticket || !canDispatchTicket(ticket)) return false;
  if (assignment) {
    if (!ticket.assigneeGroupId) return ticket.assigneeBotId === botId;
    return (
      !ticket.assigneeBotId &&
      (await ticketCrewLeader(prisma, spaceId, ticket.assigneeGroupId)) === botId
    );
  }
  // Summons are independent of the assignee. Use the original scoped event, never the title.
  const event = await prisma.ticketEvent.findFirst({
    where: {
      spaceId,
      ticketId: ticket.id,
      kind: "summoned",
      metadata: { path: ["runId"], equals: run.id },
    },
    select: { metadata: true },
  });
  const meta = event?.metadata;
  if (
    !meta ||
    typeof meta !== "object" ||
    Array.isArray(meta) ||
    meta.botId !== botId ||
    meta.threadId !== run.threadId
  )
    return false;
  return (
    meta.crewId === undefined ||
    (typeof meta.crewId === "string" &&
      (await ticketCrewLeader(prisma, spaceId, meta.crewId)) === botId)
  );
}

export async function createTicketRun(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    ticketId: string;
    threadUserId: string;
    bot: { id: string; userId: string };
    prompt: string;
    clientNonce: string;
  },
) {
  const { spaceId, ticketId, bot } = input;
  const thread = await tx.thread.create({
    data: { spaceId, ticketId, helperBotId: bot.id, userId: input.threadUserId },
    select: { id: true },
  });
  await tx.ticketConversation.create({
    data: { spaceId, ticketId, threadId: thread.id },
    select: { id: true },
  });
  const target = {
    spaceId,
    botId: bot.id,
    threadId: thread.id,
    userId: bot.userId,
    status: "queued",
  };
  const task = await tx.task.create({
    data: { ...target, prompt: input.prompt },
    select: { id: true },
  });
  const run = await tx.run.create({
    data: { ...target, taskId: task.id, trigger: "tickets", clientNonce: input.clientNonce },
    select: { id: true },
  });
  return { threadId: thread.id, taskId: task.id, runId: run.id, botId: bot.id };
}

export async function cancelPendingTicketRuns(
  tx: Prisma.TransactionClient,
  ticket: Pick<Ticket, "spaceId" | "id">,
  includeSummons: boolean,
) {
  const { spaceId, id } = ticket;
  const cancelled = await tx.run.updateManyAndReturn({
    where: {
      spaceId,
      trigger: "tickets",
      status: "queued",
      startedAt: null,
      thread: { spaceId, ticketId: id },
      ...(!includeSummons ? { clientNonce: { startsWith: ASSIGNMENT_PREFIX } } : {}),
    },
    data: { status: "cancelled", completedAt: new Date() },
    select: { taskId: true },
  });
  if (cancelled.length) {
    await tx.task.updateMany({
      where: { spaceId, id: { in: cancelled.map(({ taskId }) => taskId) }, status: "queued" },
      data: { status: "cancelled" },
    });
  }
}
