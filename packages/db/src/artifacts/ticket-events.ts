import type { InboxItem, TicketEvent } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";

type EventActor = { type: "user" | "bot"; id: string } | { type: "system"; id: null };

/** Append history in the transaction that changed the ticket. */
export async function recordTicketEvent(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    ticketId: string;
    kind: TicketEvent["kind"];
    actor: EventActor;
    metadata?: Prisma.InputJsonObject;
  },
) {
  const { spaceId, ticketId, kind, actor, metadata } = input;
  const ticket = await tx.ticket.findFirst({
    where: { id: ticketId, spaceId },
    select: { id: true },
  });
  if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found in this space.");
  return tx.ticketEvent.create({
    data: {
      spaceId,
      ticketId,
      kind,
      actorType: actor.type,
      actorId: actor.id,
      metadata: metadata ?? {},
    },
    select: { id: true },
  });
}

/** Only an explicit @ followed by a full address in a comment names a member. */
function mentionedEmails(body: string) {
  const addresses = new Set<string>();
  for (const match of body.matchAll(
    /(?:^|[\s(（，,。])@([\w.+-]+@[\w-]+(?:\.[\w-]+)+)(?![\w@+-])/gu,
  )) {
    addresses.add(match[1]!.toLowerCase());
  }
  return addresses;
}

export async function notifyTicketInbox(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    ticketId: string;
    title: string;
    body: string;
    authorUserId: string | null;
    commentId?: string;
    eventId?: string;
    type?: InboxItem["type"];
  },
) {
  const { spaceId, ticketId, authorUserId, commentId, eventId } = input;
  const ticket = await tx.ticket.findFirst({
    where: { id: ticketId, spaceId },
    select: {
      number: true,
      assigneeUserId: true,
      createdByUserId: true,
      board: { select: { ticketPrefix: true } },
      space: { select: { organizationId: true } },
    },
  });
  if (!ticket) return;
  const { organizationId } = ticket.space;
  const emails = mentionedEmails(commentId ? input.body : "");
  const users = [ticket.assigneeUserId, ticket.createdByUserId].filter(
    (id): id is string => id !== null,
  );
  const recipients = await tx.spaceMember.findMany({
    where: {
      spaceId,
      organizationId,
      ...(authorUserId ? { NOT: { userId: authorUserId } } : {}),
      OR: [
        { userId: { in: users } },
        ...(emails.size
          ? [{ member: { user: { email: { in: [...emails], mode: "insensitive" as const } } } }]
          : []),
      ],
    },
    select: { userId: true, member: { select: { user: { select: { email: true } } } } },
    orderBy: { userId: "asc" },
  });
  if (!recipients.length) return;
  const data = recipients.map(({ userId, member }) => {
    const mentioned = emails.has(member.user.email.toLowerCase());
    const type = input.type ?? (mentioned ? "comment_mentioned" : "comment_created");
    return {
      organizationId,
      spaceId,
      recipientUserId: userId,
      type,
      importance: type === "automation_failed" || type === "agent_blocked" ? "warning" : "info",
      subjectType: "ticket",
      subjectId: ticketId,
      title: `${ticket.board.ticketPrefix}-${ticket.number} ${input.title}`,
      body: input.body,
      dedupeKey: commentId
        ? `comment:${commentId}:${userId}`
        : eventId
          ? `ticket:${ticketId}:${type}:${eventId}`
          : null,
    };
  });
  // A sender cannot read someone else's inbox. Only the already scoped inserts need the system context.
  await runAsSystemInTransaction(
    tx,
    "deliver ticket updates to current members of the same space",
    async () => {
      await tx.inboxItem.createMany({ data, skipDuplicates: true });
    },
  );
}

/** Older conversations have just a link. A ticket thread can also carry the id directly. */
export async function ticketForRunThread(
  prisma: Pick<Prisma.TransactionClient, "thread">,
  threadId: string,
  spaceId: string,
): Promise<{ spaceId: string; ticketId: string } | null> {
  const thread = await prisma.thread.findFirst({
    where: { id: threadId, spaceId },
    select: {
      ticketId: true,
      ticket: { select: { spaceId: true } },
      ticketConversations: {
        where: { spaceId, ticket: { spaceId } },
        select: { ticketId: true },
        take: 1,
      },
    },
  });
  if (!thread) return null;
  const linked = thread.ticketConversations[0]?.ticketId;
  if (
    thread.ticketId &&
    (thread.ticket?.spaceId !== spaceId || (linked && linked !== thread.ticketId))
  )
    return null;
  const ticketId = thread.ticketId ?? linked;
  return ticketId ? { spaceId, ticketId } : null;
}
