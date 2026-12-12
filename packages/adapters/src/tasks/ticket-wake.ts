import type { JobPublisher } from "@rakazo/adapter-kit";
import type { LabFeature } from "@rakazo/contracts";
import { hasLab, resolveLabs } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { coordinationWakePrompt, ticketWakePrompt } from "../runs/wakeups/wakes.prompt.js";
import {
  ASSIGNMENT_PREFIX,
  canDispatchTicket,
  createTicketRun,
  lockTicket,
  ticketCrewLeader,
  ticketStatusInclude,
} from "./ticket-dispatch.js";

type WakeDeps = {
  prisma: PrismaClient;
  jobs: JobPublisher;
  deploymentLabs?: readonly LabFeature[];
};
type TicketTarget = { spaceId: string; ticketId: string };

export function wakeTicketAssignee(deps: WakeDeps, input: TicketTarget & { botId: string }) {
  return wakeAssignment(deps, input);
}

export function wakeTicketCrewLeader(deps: WakeDeps, input: TicketTarget & { groupId: string }) {
  return wakeAssignment(deps, input);
}

async function wakeAssignment(
  deps: WakeDeps,
  input: TicketTarget & ({ botId: string } | { groupId: string }),
) {
  const { spaceId, ticketId } = input;
  const run = await deps.prisma.$transaction(async (tx) => {
    await lockTicket(tx, spaceId, ticketId);
    const ticket = await tx.ticket.findFirst({
      where: {
        id: ticketId,
        spaceId,
        ...("groupId" in input
          ? { assigneeGroupId: input.groupId, assigneeBotId: null }
          : { assigneeBotId: input.botId, assigneeGroupId: null }),
      },
      include: { ...ticketStatusInclude, board: { select: { ticketPrefix: true } } },
    });
    if (!ticket || !canDispatchTicket(ticket)) return null;
    const botId =
      "groupId" in input ? await ticketCrewLeader(tx, spaceId, input.groupId) : input.botId;
    if (!botId) return null;
    const bot = await tx.bot.findFirst({
      where: { id: botId, spaceId, archivedAt: null },
      select: { id: true, userId: true },
    });
    if (!bot) return null;
    const owner = await tx.user.findUnique({ where: { id: bot.userId }, select: { labs: true } });
    if (!hasLab(resolveLabs(owner?.labs, deps.deploymentLabs), "board")) return null;
    const clientNonce = `${ASSIGNMENT_PREFIX}${ticketId}:${ticket.updatedAt.toISOString()}:${bot.id}`;
    const existing = await tx.run.findFirst({
      where: {
        spaceId,
        botId,
        trigger: "tickets",
        thread: { spaceId, ticketId },
        OR: [
          { clientNonce },
          {
            clientNonce: { startsWith: ASSIGNMENT_PREFIX },
            status: { in: [...ACTIVE_RUN_STATUSES] },
          },
        ],
      },
      select: { id: true },
    });
    if (existing) return null;
    const prompt = ticket.sourceKey?.startsWith("coordination/")
      ? coordinationWakePrompt
      : ticketWakePrompt;
    return createTicketRun(tx, {
      spaceId,
      ticketId,
      threadUserId: bot.userId,
      bot,
      prompt: prompt(`${ticket.board.ticketPrefix}-${ticket.number}`),
      clientNonce,
    });
  });
  if (run) await wakeRun(deps.jobs, run.runId);
}
