import * as z from "zod";
import type { Actor, InboxItem, ListInboxInput, TicketEvent } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient, TicketEvent as EventRow } from "@rakazo/db";
import { readJsonColumn, runAsSystem } from "@rakazo/db";

const ticketEventMetadata = z.record(z.string(), z.unknown());

type TicketEventKind = TicketEvent["kind"];
type TicketEventActor = { type: "user" | "bot" | "system"; id: string | null };

/**
 * Append one timeline entry. Writing through the system role keeps history intact
 * when the actor is a bot whose membership the member cannot see.
 */
export async function recordTicketEvent(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    ticketId: string;
    kind: TicketEventKind;
    actor: TicketEventActor;
    metadata?: Prisma.InputJsonObject;
  },
) {
  return tx.ticketEvent.create({
    data: {
      spaceId: input.spaceId,
      ticketId: input.ticketId,
      kind: input.kind,
      actorType: input.actor.type,
      actorId: input.actor.id,
      metadata: input.metadata ?? {},
    },
  });
}

function toTicketEventDto(row: EventRow, actorName: string | null): TicketEvent {
  return {
    id: row.id,
    ticketId: row.ticketId,
    kind: row.kind as TicketEvent["kind"],
    actorType: row.actorType as TicketEvent["actorType"],
    actorId: row.actorId,
    actorName,
    metadata: readJsonColumn(
      ticketEventMetadata,
      row.metadata,
      { table: "ticket_events", column: "metadata", id: row.id },
      { fallback: {} },
    ),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listTicketTimeline(
  prisma: PrismaClient,
  actor: Actor,
  ticketId: string,
): Promise<TicketEvent[]> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, spaceId: actor.spaceId },
    select: { id: true },
  });
  if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found.");
  const rows = await prisma.ticketEvent.findMany({
    where: { ticketId, spaceId: actor.spaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const names = await actorNames(prisma, rows);
  return rows.map((row) => {
    const key =
      row.actorType === "bot" && row.actorId
        ? (`bot:${row.actorId}` as const)
        : row.actorType === "user" && row.actorId
          ? (`user:${row.actorId}` as const)
          : null;
    return toTicketEventDto(row, key ? (names.get(key) ?? null) : null);
  });
}

async function actorNames(prisma: PrismaClient, rows: EventRow[]) {
  const botIds = [...new Set(rows.flatMap((row) => (row.actorType === "bot" && row.actorId ? [row.actorId] : [])))];
  const userIds = [...new Set(rows.flatMap((row) => (row.actorType === "user" && row.actorId ? [row.actorId] : [])))];
  const [bots, users] = await Promise.all([
    botIds.length ? prisma.bot.findMany({ where: { id: { in: botIds } }, select: { id: true, name: true } }) : [],
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
  ]);
  return new Map([
    ...bots.map(({ id, name }) => [`bot:${id}`, name] as const),
    ...users.map(({ id, name }) => [`user:${id}`, name] as const),
  ]);
}

function toInboxDto(row: {
  id: string;
  spaceId: string;
  type: string;
  importance: string;
  subjectType: string;
  subjectId: string | null;
  title: string;
  body: string;
  readAt: Date | null;
  archivedAt: Date | null;
  snoozedUntil: Date | null;
  createdAt: Date;
}): InboxItem {
  return {
    id: row.id,
    spaceId: row.spaceId,
    type: row.type as InboxItem["type"],
    importance: row.importance as InboxItem["importance"],
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    title: row.title,
    body: row.body,
    read: Boolean(row.readAt),
    archived: Boolean(row.archivedAt),
    snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listInbox(prisma: PrismaClient, actor: Actor, input: ListInboxInput) {
  const now = new Date();
  const where: Prisma.InboxItemWhereInput = {
    recipientUserId: actor.userId,
    spaceId: actor.spaceId,
    ...(input.filter === "unread"
      ? { readAt: null, archivedAt: null }
      : input.filter === "cleared"
        ? { archivedAt: { not: null } }
        : input.filter === "snoozed"
          ? { archivedAt: null, snoozedUntil: { gt: now } }
          : {}),
    ...(input.cursor
      ? { OR: [{ createdAt: { lt: new Date(input.cursor.createdAt) } }, { createdAt: new Date(input.cursor.createdAt), id: { lt: input.cursor.id } }] }
      : {}),
  };
  const rows = await prisma.inboxItem.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    items: page.map(toInboxDto),
    nextCursor: rows.length > input.limit && last
      ? { createdAt: last.createdAt.toISOString(), id: last.id }
      : null,
  };
}

export async function inboxStats(prisma: PrismaClient, actor: Actor) {
  const now = new Date();
  const where = { recipientUserId: actor.userId, spaceId: actor.spaceId };
  const [unread, snoozed, cleared] = await Promise.all([
    prisma.inboxItem.count({ where: { ...where, readAt: null, archivedAt: null } }),
    prisma.inboxItem.count({ where: { ...where, archivedAt: null, snoozedUntil: { gt: now } } }),
    prisma.inboxItem.count({ where: { ...where, archivedAt: { not: null } } }),
  ]);
  return { unread, snoozed, cleared };
}

async function ownItem(prisma: PrismaClient, actor: Actor, id: string) {
  const row = await prisma.inboxItem.findFirst({
    where: { id, recipientUserId: actor.userId, spaceId: actor.spaceId },
    select: { id: true },
  });
  if (!row) throw new ClientError("NOT_FOUND", "Notification not found.");
  return row;
}

export async function markInboxRead(prisma: PrismaClient, actor: Actor, id: string, read: boolean) {
  await ownItem(prisma, actor, id);
  await prisma.inboxItem.update({ where: { id }, data: { readAt: read ? new Date() : null } });
  return { read: read as boolean };
}

export async function snoozeInbox(prisma: PrismaClient, actor: Actor, id: string, until: string) {
  await ownItem(prisma, actor, id);
  const date = new Date(until);
  if (!Number.isFinite(date.getTime())) throw new ClientError("BAD_REQUEST", "Choose a valid time.");
  await prisma.inboxItem.update({ where: { id }, data: { snoozedUntil: date, readAt: new Date() } });
  return { snoozed: true as const };
}

export async function clearInbox(prisma: PrismaClient, actor: Actor, id: string, cleared: boolean) {
  await ownItem(prisma, actor, id);
  await prisma.inboxItem.update({
    where: { id },
    data: { archivedAt: cleared ? new Date() : null, ...(cleared ? { readAt: new Date() } : {}) },
  });
  return { cleared: cleared as boolean };
}

export async function readAllInbox(prisma: PrismaClient, actor: Actor) {
  await prisma.inboxItem.updateMany({
    where: { recipientUserId: actor.userId, spaceId: actor.spaceId, readAt: null, archivedAt: null },
    data: { readAt: new Date() },
  });
  return { read: true as const };
}
