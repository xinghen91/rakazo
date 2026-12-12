import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { recordTicketEvent } from "@rakazo/db";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { ticketWakePrompt } from "../runs/wakeups/wakes.prompt.js";

/** A crew's leader, which is the member its owner first added. */
async function crewLeaderBotId(
  prisma: PrismaClient,
  spaceId: string,
  groupId: string,
): Promise<string | null> {
  const group = await prisma.chatGroup.findFirst({
    where: { id: groupId, spaceId, archivedAt: null },
    select: { members: { select: { botId: true } } },
  });
  return group?.members[0]?.botId ?? null;
}

/**
 * Ask an agent or a crew to look at a ticket now. As in Rakazo, this opens the ticket's
 * own conversation and starts a run in it at once, leaving the ticket's owner and
 * assignee as they were. A crew is asked through its leader, who splits the work.
 */
export async function summonTicket(
  deps: { prisma: PrismaClient; jobs: JobPublisher },
  input: {
    spaceId: string;
    userId: string;
    ticketId: string;
    botId?: string;
    groupId?: string;
    message?: string;
  },
) {
  const botId =
    input.botId ??
    (input.groupId ? await crewLeaderBotId(deps.prisma, input.spaceId, input.groupId) : null);
  if (!botId) throw new ClientError("BAD_REQUEST", "That crew has no agent to run it.");
  const run = await deps.prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: input.ticketId, spaceId: input.spaceId },
      select: { id: true, number: true, board: { select: { ticketPrefix: true } } },
    });
    if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found.");
    const bot = await tx.bot.findFirst({
      where: { id: botId, spaceId: input.spaceId, archivedAt: null },
      select: { id: true, userId: true, name: true },
    });
    if (!bot) throw new ClientError("NOT_FOUND", "Agent not found in this space.");
    if (input.groupId) {
      const member = await tx.chatGroupMember.findFirst({
        where: { groupId: input.groupId, botId: bot.id },
        select: { id: true },
      });
      if (!member) throw new ClientError("BAD_REQUEST", "That agent is not in this crew.");
    }
    const thread = await tx.thread.create({
      data: {
        spaceId: input.spaceId,
        botId: bot.id,
        ticketId: ticket.id,
        userId: input.userId,
      },
      select: { id: true },
    });
    const ref = `${ticket.board.ticketPrefix}-${ticket.number}`;
    const prompt = [
      ticketWakePrompt(ref),
      ...(input.message ? [`The requester wrote: ${input.message}`] : []),
    ].join("\n");
    const task = await tx.task.create({
      data: {
        spaceId: input.spaceId,
        botId: bot.id,
        threadId: thread.id,
        userId: bot.userId,
        prompt,
        status: "queued",
      },
      select: { id: true },
    });
    const run = await tx.run.create({
      data: {
        spaceId: input.spaceId,
        botId: bot.id,
        threadId: thread.id,
        userId: bot.userId,
        taskId: task.id,
        trigger: "tickets",
        status: "queued",
      },
      select: { id: true },
    });
    await recordTicketEvent(tx, {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      kind: "summoned",
      actor: { type: "user", id: input.userId },
      metadata: {
        botId: bot.id,
        botName: bot.name,
        threadId: thread.id,
        runId: run.id,
        ...(input.groupId ? { crewId: input.groupId } : {}),
      },
    });
    return { threadId: thread.id, runId: run.id, botId: bot.id };
  });
  await wakeRun(deps.jobs, run.runId);
  return run;
}
