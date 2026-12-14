import { createHash, randomUUID } from "node:crypto";
import type { JobPublisher, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { ACTIVE_RUN_STATUSES, ClientError } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { recordTicketEvent } from "@rakazo/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { ticketWakePrompt } from "../runs/wakeups/wakes.prompt.js";
import { notifyTicketLifecycleEmail } from "./ticket-email-notifications.js";

import {
  canDispatchTicket,
  createTicketRun,
  lockTicket,
  ticketCrewLeader,
  ticketStatusInclude,
} from "./ticket-dispatch.js";

/**
 * Ask an agent or a crew to look at a ticket now. As in HiFox, this opens the ticket's
 * own conversation and starts a run in it at once, leaving the ticket's owner and
 * assignee as they were. A crew is asked through its leader, who splits the work.
 */
export async function summonTicket(
  deps: {
    prisma: PrismaClient;
    jobs: JobPublisher;
    email?: TransactionalEmailProvider;
    notificationEmail?: TransactionalEmailProvider;
    inboundEmailDomain?: string;
    events?: Partial<Pick<ThreadEvents, "publishSpaceChange">>;
    publicUrl?: string;
  },
  input: {
    spaceId: string;
    userId: string;
    ticketId: string;
    botId?: string;
    groupId?: string;
    expectedLeaderBotId?: string;
    message?: string;
  },
) {
  if (Boolean(input.botId) === Boolean(input.groupId)) {
    throw new ClientError("BAD_REQUEST", "Choose an agent or a crew, not both.");
  }
  const { run, created } = await deps.prisma.$transaction(async (tx) => {
    await lockTicket(tx, input.spaceId, input.ticketId);
    const ticket = await tx.ticket.findFirst({
      where: { id: input.ticketId, spaceId: input.spaceId },
      include: { ...ticketStatusInclude, board: { select: { ticketPrefix: true } } },
    });
    if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found.");
    if (!canDispatchTicket(ticket)) {
      throw new ClientError(
        "BAD_REQUEST",
        "Reopen the ticket or finish triage before summoning an agent.",
      );
    }
    const botId = input.groupId
      ? await ticketCrewLeader(tx, input.spaceId, input.groupId)
      : input.botId;
    if (!botId) throw new ClientError("BAD_REQUEST", "That crew has no agent to run it.");
    if (input.expectedLeaderBotId && (!input.groupId || input.expectedLeaderBotId !== botId)) {
      throw new ClientError("CONFLICT", "小队队长已变更，请刷新后重新确认。");
    }
    const bot = await tx.bot.findFirst({
      where: { id: botId, spaceId: input.spaceId, archivedAt: null },
      select: { id: true, userId: true, name: true },
    });
    if (!bot) throw new ClientError("NOT_FOUND", "Agent not found in this space.");
    const message = input.message?.trim() ?? "";
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([input.groupId, message]))
      .digest("hex");
    const prefix = `ticket-summon:${fingerprint}:`;
    const existing = await tx.run.findFirst({
      where: {
        spaceId: input.spaceId,
        botId,
        thread: { ticketId: ticket.id, spaceId: input.spaceId, userId: input.userId },
        trigger: "tickets",
        status: { in: [...ACTIVE_RUN_STATUSES] },
        clientNonce: { startsWith: prefix },
      },
      select: { id: true, threadId: true },
    });
    if (existing) {
      return { run: { threadId: existing.threadId, runId: existing.id, botId }, created: false };
    }
    const ref = `${ticket.board.ticketPrefix}-${ticket.number}`;
    const prompt = [
      ticketWakePrompt(ref),
      ...(message ? [`The requester wrote: ${message}`] : []),
    ].join("\n");
    const { taskId, ...run } = await createTicketRun(tx, {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      threadUserId: input.userId,
      bot,
      prompt,
      clientNonce: `${prefix}${randomUUID()}`,
    });
    await recordTicketEvent(tx, {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      kind: "summoned",
      actor: { type: "user", id: input.userId },
      metadata: {
        ...run,
        botName: bot.name,
        taskId,
        ...(input.groupId ? { crewId: input.groupId } : {}),
      },
    });
    return { run, created: true };
  });
  if (created) {
    await wakeRun(deps.jobs, run.runId);
    await notifyTicketLifecycleEmail(deps, {
      spaceId: input.spaceId,
      ticketId: input.ticketId,
      kind: "started",
      eventId: `run:${run.runId}`,
      actorBotId: run.botId,
      summary: "已召唤执行智能体/小队开工执行任务",
      detail: input.message?.trim() || undefined,
    });
  }
  return run;
}
