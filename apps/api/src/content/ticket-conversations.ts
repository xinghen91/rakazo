import type { Actor, LinkTicketConversation, TicketConversationSummary } from "@rakazo/contracts";
import { ConversationTranscript } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, isPrivateBot } from "@rakazo/db";
import { resolveThreadTarget } from "../threads/thread-target.js";

async function requireTicket(prisma: PrismaClient, spaceId: string, id: string) {
  const ticket = await prisma.ticket.findFirst({ where: { id, spaceId }, select: { id: true } });
  if (!ticket) throw new IsolationError();
}

const linkThread = {
  id: true,
  botId: true,
  bot: { select: { conversationMode: true } },
  groupId: true,
  memberBotId: true,
} as const;

async function visibleConversation(
  prisma: PrismaClient,
  actor: Actor,
  row: {
    id: string;
    thread: {
      id: string;
      botId: string | null;
      bot: { conversationMode: string | null } | null;
      groupId: string | null;
      memberBotId: string | null;
    } | null;
  },
) {
  if (!row.thread) return null;
  // A switch to private chats must not resolve the former shared thread as a new member thread.
  if (row.thread.bot && isPrivateBot(row.thread.bot)) return null;
  try {
    const thread = await resolveThreadTarget(prisma, actor, {
      botId: row.thread.botId ?? row.thread.memberBotId ?? undefined,
      groupId: row.thread.groupId ?? undefined,
    });
    if (thread.threadId !== row.thread.id) return null;
    return thread.kind === "bot"
      ? { kind: "bot" as const, id: row.id, botId: thread.botId, title: thread.bot.name }
      : { kind: "group" as const, id: row.id, groupId: thread.groupId, title: thread.groupName };
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}

export async function listTicketConversations(
  prisma: PrismaClient,
  actor: Actor,
  ticketId: string,
) {
  await requireTicket(prisma, actor.spaceId, ticketId);
  const rows = await prisma.ticketConversation.findMany({
    where: { spaceId: actor.spaceId, ticketId },
    select: { id: true, title: true, thread: { select: linkThread } },
    orderBy: [{ title: "asc" }, { id: "asc" }],
  });
  const listed: Array<TicketConversationSummary | null> = await Promise.all(
    rows.map((row) =>
      row.title
        ? { kind: "imported" as const, id: row.id, title: row.title }
        : visibleConversation(prisma, actor, row),
    ),
  );
  return listed.filter((item) => item !== null);
}

export async function getTicketConversationArchive(
  prisma: PrismaClient,
  actor: Actor,
  input: { ticketId: string; id: string },
) {
  const item = await prisma.ticketConversation.findFirst({
    where: { ...input, spaceId: actor.spaceId, threadId: null },
    select: { id: true, title: true, body: true },
  });
  if (!item?.title || !item.body) throw new IsolationError();
  return {
    id: item.id,
    title: item.title,
    messages: ConversationTranscript.parse(JSON.parse(item.body)),
  };
}

export async function linkTicketConversation(
  prisma: PrismaClient,
  actor: Actor,
  { ticketId, ...input }: LinkTicketConversation,
) {
  await requireTicket(prisma, actor.spaceId, ticketId);
  const { threadId } = await resolveThreadTarget(prisma, actor, input);
  const where = { threadId, spaceId: actor.spaceId };
  const insert = await prisma.ticketConversation.createMany({
    data: [{ ...where, ticketId }],
    skipDuplicates: true,
  });
  if (insert.count) return true;
  const existing = await prisma.ticketConversation.findFirst({ where, select: { ticketId: true } });
  if (existing && existing.ticketId !== ticketId) {
    throw new ClientError("BAD_REQUEST", "This conversation is already linked to another ticket.");
  }
  return false;
}

export async function unlinkTicketConversation(
  prisma: PrismaClient,
  actor: Actor,
  input: { ticketId: string; id: string },
) {
  const where = { ...input, spaceId: actor.spaceId, threadId: { not: null } };
  const row = await prisma.ticketConversation.findFirst({
    where,
    select: { id: true, thread: { select: linkThread } },
  });
  if (!row || !(await visibleConversation(prisma, actor, row))) return false;
  const removed = await prisma.ticketConversation.deleteMany({ where });
  return removed.count > 0;
}
