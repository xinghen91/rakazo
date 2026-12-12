import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { ensureBoard } from "./board.js";
import { notifyTicketInbox, recordTicketEvent, ticketForRunThread } from "./ticket-events.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("ticket activity (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const organizationId = `events-org-${suffix}`;
  const spaceId = `events-space-${suffix}`;
  const otherSpace = `events-other-${suffix}`;
  const author = `author-${suffix}`;
  const creator = `creator-${suffix}`;
  const reader = `reader-${suffix}`;
  const outside = `outside-${suffix}`;
  const users = [author, creator, reader, outside];
  const tenant = { spaceId, userId: author };
  let prisma: PrismaClient;
  let fixtures: PrismaClient;
  let ticketId: string;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    fixtures = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
    const createdAt = new Date();
    await fixtures.organization.create({
      data: { id: organizationId, name: "Events", slug: organizationId, createdAt },
    });
    await fixtures.space.createMany({
      data: [spaceId, otherSpace].map((id) => ({ id, organizationId, name: id })),
    });
    await fixtures.user.createMany({
      data: users.map((id) => ({ id, name: id, email: `${id}@example.test` })),
    });
    await fixtures.member.createMany({
      data: users.map((userId) => ({
        id: `member-${userId}`,
        organizationId,
        userId,
        role: "member",
        createdAt,
      })),
    });
    await fixtures.spaceMember.createMany({
      data: users.map((userId) => ({
        id: `sm-${userId}`,
        organizationId,
        spaceId: userId === outside ? otherSpace : spaceId,
        userId,
        createdAt,
      })),
    });
    const board = await runAsTenant(tenant, () => ensureBoard(prisma, spaceId));
    const ticket = await fixtures.ticket.create({
      data: {
        spaceId,
        boardId: board.id,
        number: 1,
        title: "Review",
        createdByUserId: creator,
        assigneeUserId: author,
      },
    });
    ticketId = ticket.id;
  });
  afterAll(async () => {
    if (!prisma) return;
    await fixtures.organization.deleteMany({ where: { id: organizationId } });
    await fixtures.user.deleteMany({ where: { id: { in: users } } });
    await close();
  });
  it("records a crew review and refuses a ticket/space mismatch even for a background job", async () => {
    const event = {
      spaceId,
      ticketId,
      kind: "crew_evaluated",
      actor: { type: "user", id: author },
    } as const;
    const row = await runAsTenant(tenant, () =>
      prisma.$transaction((tx) => recordTicketEvent(tx, event)),
    );
    expect(
      await runAsTenant(tenant, () => prisma.ticketEvent.findUnique({ where: { id: row.id } })),
    ).toMatchObject({ spaceId, ticketId, kind: event.kind });
    await expect(
      fixtures.$transaction((tx) => recordTicketEvent(tx, { ...event, spaceId: otherSpace })),
    ).rejects.toThrow(/Ticket not found/);
  });
  it("deduplicates concurrent deliveries, separates mentions, and restores the sender's scope", async () => {
    const commentId = `comment-${suffix}`;
    const note = {
      spaceId,
      ticketId,
      title: "Comment",
      authorUserId: author,
      commentId,
      body: `@${reader}@EXAMPLE.TEST, @${outside}@example.test @${author}@example.test`,
    };
    const writes = await Promise.all(
      Array.from({ length: 3 }, () =>
        runAsTenant(tenant, () =>
          prisma.$transaction(async (tx) => {
            await notifyTicketInbox(tx, note);
            return tx.inboxItem.count({ where: { subjectId: ticketId } });
          }),
        ),
      ),
    );
    expect(writes).toEqual([0, 0, 0]);
    expect(
      await fixtures.inboxItem.findMany({
        where: { subjectId: ticketId },
        select: { recipientUserId: true, type: true },
        orderBy: { recipientUserId: "asc" },
      }),
    ).toEqual([
      { recipientUserId: creator, type: "comment_created" },
      { recipientUserId: reader, type: "comment_mentioned" },
    ]);
    expect(
      await runAsTenant({ spaceId, userId: reader }, () =>
        prisma.inboxItem.count({ where: { subjectId: ticketId } }),
      ),
    ).toBe(1);
    await fixtures.$transaction((tx) =>
      notifyTicketInbox(tx, { ...note, spaceId: otherSpace, commentId: `second-${suffix}` }),
    );
    expect(await fixtures.inboxItem.count({ where: { subjectId: ticketId } })).toBe(2);
  });
  it("associates both new and legacy ticket conversations only within the run space", async () => {
    const bot = await fixtures.bot.create({
      data: { spaceId, userId: author, name: "Worker", color: "blue" },
    });
    const thread = await fixtures.thread.create({
      data: { spaceId, userId: author, helperBotId: bot.id, ticketId },
    });
    const legacy = await fixtures.thread.create({
      data: { spaceId, userId: author, botId: bot.id },
    });
    await fixtures.ticketConversation.create({ data: { spaceId, threadId: legacy.id, ticketId } });
    for (const id of [thread.id, legacy.id]) {
      expect(await ticketForRunThread(fixtures, id, spaceId)).toEqual({ spaceId, ticketId });
      expect(await ticketForRunThread(fixtures, id, otherSpace)).toBeNull();
    }
  });
});
