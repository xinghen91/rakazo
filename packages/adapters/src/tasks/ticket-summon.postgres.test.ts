import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { asSystem, createDb, runAsTenant, ticketForRunThread } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTicketChangeNotifier } from "./ticket-changes.js";
import { ticketRunStillAuthorized } from "./ticket-dispatch.js";
import { summonTicket } from "./ticket-summon.js";
import { createTicket, updateTicket } from "./ticket-tools.js";
import { wakeTicketCrewLeader } from "./ticket-wake.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("ticket dispatch (PostgreSQL)", () => {
  const { prisma, pool } = createDb(databaseUrl!);
  const fixtures = asSystem(prisma);
  const spaceId = randomUUID();
  const organizationId = randomUUID();
  const userId = randomUUID();
  const reader = randomUUID();
  const actor = { spaceId, userId };
  const botId = `a-${spaceId}`;
  const secondBot = `b-${spaceId}`;
  const groupId = randomUUID();
  const enqueue = vi.fn();
  const jobs = { enqueue } as unknown as JobPublisher;
  const deps = { prisma, jobs };
  const onTicketChange = createTicketChangeNotifier({
    ...deps,
    boardEvents: { notify: vi.fn() } as never,
  });
  const tools = { prisma, onTicketChange };
  const ticket = async () => {
    const result = await createTicket(tools, { ...actor, title: "Prepare review" });
    if ("error" in result) throw new Error(result.error);
    return result.ticket.id;
  };
  beforeAll(async () => {
    const createdAt = new Date();
    await fixtures.organization.create({
      data: { id: organizationId, name: "Dispatch", slug: organizationId, createdAt },
    });
    await fixtures.space.create({ data: { id: spaceId, organizationId, name: "Review" } });
    for (const memberId of [userId, reader]) {
      await fixtures.user.create({
        data: { id: memberId, email: `${memberId}@example.test`, name: "Tester", labs: ["board"] },
      });
      await fixtures.member.create({
        data: { id: randomUUID(), organizationId, userId: memberId, role: "member", createdAt },
      });
      await fixtures.spaceMember.create({
        data: { id: randomUUID(), organizationId, userId: memberId, spaceId, createdAt },
      });
    }
    for (const id of [secondBot, botId]) {
      await fixtures.bot.create({ data: { ...actor, id, name: id, color: "blue" } });
      await fixtures.thread.create({ data: { ...actor, botId: id } });
    }
    await fixtures.chatGroup.create({ data: { ...actor, id: groupId, name: "Reviewers" } });
    await fixtures.thread.create({ data: { ...actor, groupId } });
    await fixtures.chatGroupMember.createMany({
      data: [secondBot, botId].map((id) => ({ groupId, botId: id, createdAt })),
    });
  });
  afterAll(async () => {
    await fixtures.organization.deleteMany({ where: { id: organizationId } });
    await fixtures.user.deleteMany({ where: { id: { in: [userId, reader] } } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("keeps one main chat, links sequential and concurrent summons, and replays an active request", () =>
    runAsTenant(actor, async () => {
      const first = await ticket();
      const second = await ticket();
      const summon = (ticketId: string, message?: string) =>
        summonTicket(deps, { ...actor, ticketId, botId, message });
      const one = await summon(first);
      const two = await summon(second);
      const [three, four, replay] = await Promise.all([
        summon(first, "Review"),
        summon(second, "Review"),
        summon(first, " Review "),
      ]);
      expect(replay).toEqual(three);
      expect(enqueue).toHaveBeenCalledTimes(4);
      expect(await ticketForRunThread(fixtures, one.threadId, randomUUID())).toBeNull();
      expect(await prisma.thread.count({ where: { spaceId, botId, ticketId: null } })).toBe(1);
      for (const [result, ticketId] of [
        [one, first],
        [two, second],
        [three, first],
        [four, second],
      ] as const) {
        const run = await prisma.run.findUniqueOrThrow({
          where: { id: result.runId },
          include: { task: true, thread: { include: { ticketConversations: true } } },
        });
        expect(run).toMatchObject({
          botId,
          trigger: "tickets",
          task: { botId, threadId: result.threadId },
          thread: {
            id: result.threadId,
            botId: null,
            helperBotId: botId,
            ticketId,
            ticketConversations: [{ spaceId, ticketId }],
          },
        });
        expect(await ticketForRunThread(prisma, result.threadId, spaceId)).toEqual({
          spaceId,
          ticketId,
        });
        expect(await prisma.ticketEvent.count({ where: { ticketId, kind: "summoned" } })).toBe(2);
      }
    }));

  it.each(["canceled", "duplicate", "triage"])(
    "blocks %s even when legacy status is todo",
    (category) =>
      runAsTenant(actor, async () => {
        const id = await ticket();
        const status = await fixtures.taskStatus.create({
          data: { organizationId, name: category, category },
        });
        await fixtures.ticket.update({ where: { id }, data: { statusId: status.id } });
        await updateTicket(tools, { ...actor, id, assigneeGroupId: groupId });
        await wakeTicketCrewLeader(deps, { spaceId, ticketId: id, groupId });
        await expect(summonTicket(deps, { ...actor, ticketId: id, botId })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        expect(await prisma.thread.count({ where: { spaceId, ticketId: id } })).toBe(0);
      }),
  );

  it("uses a confirmed non-first leader, blocks stale runs and requires replacement on exit", () =>
    runAsTenant(actor, async () => {
      const crew = randomUUID();
      await fixtures.chatGroup.create({
        data: {
          ...actor,
          id: crew,
          name: "Pinned lead",
          leaderBotId: secondBot,
          leaderConfirmed: true,
          members: { create: [botId, secondBot].map((id) => ({ botId: id })) },
        },
      });
      const id = await ticket();
      const request = { ...actor, ticketId: id, groupId: crew };
      await updateTicket(tools, { ...actor, id, assigneeGroupId: crew });
      await expect(
        summonTicket(deps, { ...request, expectedLeaderBotId: botId }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const called = await summonTicket(deps, { ...request, expectedLeaderBotId: secondBot });
      expect(called.botId).toBe(secondBot);
      const direct = await summonTicket(deps, { ...actor, ticketId: id, botId });
      const run = (runId: string) => prisma.run.findUniqueOrThrow({ where: { id: runId } });
      const assigned = await prisma.run.findFirstOrThrow({
        where: {
          spaceId,
          thread: { ticketId: id },
          clientNonce: { startsWith: "ticket-assignment:" },
        },
      });
      expect(assigned.botId).toBe(secondBot);
      const summoned = await run(called.runId);
      const current = () =>
        Promise.all([assigned, summoned].map((row) => ticketRunStillAuthorized(prisma, row)));
      expect(await current()).toEqual([true, true]);
      await fixtures.chatGroup.update({ where: { id: crew }, data: { leaderBotId: botId } });
      expect(await current()).toEqual([false, false]);
      expect(await ticketRunStillAuthorized(prisma, await run(direct.runId))).toBe(true);
      await fixtures.chatGroupMember.delete({ where: { groupId_botId: { groupId: crew, botId } } });
      await expect(summonTicket(deps, request)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await wakeTicketCrewLeader(deps, request);
      expect(await prisma.run.count({ where: { spaceId, thread: { ticketId: id } } })).toBe(3);
      expect(await current()).toEqual([false, false]);
    }));

  it("chooses one leader, replaces a removed member, cancels queued work and guards closed tickets", () =>
    runAsTenant(actor, async () => {
      const id = await ticket();
      const assignment = { ...actor, id, assigneeGroupId: groupId };
      await Promise.all([updateTicket(tools, assignment), updateTicket(tools, assignment)]);
      await updateTicket(tools, { ...actor, id, title: "Renamed" });
      const wake = () => wakeTicketCrewLeader(deps, { spaceId, ticketId: id, groupId });
      await Promise.all([wake(), wake()]);
      const runs = () =>
        prisma.run.findMany({
          where: { spaceId, thread: { ticketId: id } },
          include: { task: true, thread: { include: { ticketConversations: true } } },
        });
      expect(await runs()).toMatchObject([
        { botId, thread: { ticketConversations: [{ ticketId: id }] } },
      ]);
      await fixtures.chatGroupMember.delete({ where: { groupId_botId: { groupId, botId } } });
      await updateTicket(tools, { ...actor, id, archived: true });
      await updateTicket(tools, { ...actor, id, archived: false });
      expect(await runs()).toContainEqual(
        expect.objectContaining({ botId: secondBot, status: "queued" }),
      );
      const request = { ...actor, ticketId: id, groupId };
      expect((await summonTicket(deps, request)).botId).toBe(secondBot);
      await updateTicket(tools, { ...actor, id, status: "closed" });
      await wake();
      await expect(summonTicket(deps, request)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const cancelled = await runs();
      expect(cancelled).toHaveLength(3);
      for (const run of cancelled)
        expect(run).toMatchObject({ status: "cancelled", task: { status: "cancelled" } });
      expect(
        await prisma.ticketEvent.count({ where: { ticketId: id, kind: "assignee_changed" } }),
      ).toBe(1);
    }));

  it("delivers each real status event to the inbox once, including a return to a previous status", () =>
    runAsTenant(actor, async () => {
      const id = await ticket();
      await fixtures.ticket.update({ where: { id }, data: { assigneeUserId: reader } });
      for (const status of ["doing", "doing", "todo", "doing"]) {
        await updateTicket(tools, { ...actor, id, status });
      }
      const workflow = await fixtures.ticketWorkflow.create({
        data: {
          spaceId,
          name: "Inspection",
          fields: [],
          defaultStage: "first",
          stages: [
            { key: "first", name: "初检", category: "doing" },
            { key: "second", name: "复检", category: "doing" },
          ],
        },
      });
      await updateTicket(tools, { ...actor, id, workflowId: workflow.id });
      await updateTicket(tools, { ...actor, id, stageKey: "second" });
      const events = await prisma.ticketEvent.findMany({
        where: { ticketId: id, kind: "status_changed" },
      });
      const inbox = await fixtures.inboxItem.findMany({
        where: { recipientUserId: reader, subjectId: id },
      });
      expect(events).toHaveLength(5);
      expect(inbox).toHaveLength(5);
      for (const event of events) {
        expect(inbox).toContainEqual(
          expect.objectContaining({
            type: "status_changed",
            dedupeKey: expect.stringContaining(event.id),
          }),
        );
      }
    }));
});
