import type { Actor, ImportTicketsInput } from "@rakazo/contracts";
import { isTicketCompletedStatus } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  ensureBoard,
  requireSpaceOwner,
  requireSprintWrites,
  resolveTicketWorkflow,
  validTicketField,
} from "@rakazo/db";
import { addTicketAttachments } from "./ticket-attachments.js";
import { changeTicketLink } from "./ticket-links.js";

export async function importBoardTickets(
  prisma: PrismaClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: ImportTicketsInput,
) {
  const { spaceId, userId } = actor;
  const board = await ensureBoard(prisma, spaceId);
  return prisma.$transaction(async (tx) => {
    if (input.version === 2 && input.plans.some((plan) => plan.kind === "sprint")) {
      await requireSprintWrites(tx, spaceId);
    }
    // Use the same board-row lock as normal ticket creation before checking for duplicate imports.
    await tx.$queryRaw`SELECT id FROM boards WHERE id = ${board.id} FOR UPDATE`;
    const workflows = input.version === 2 ? (input.workflows ?? []) : [];
    const types = new Map<string, string>();
    let workflowsCreated = 0;
    if (workflows.length) {
      await tx.$queryRaw`SELECT id FROM spaces WHERE id = ${spaceId} FOR UPDATE`;
      const saved = await tx.ticketWorkflow.findMany({ where: { spaceId } });
      let hasDefault = saved.some(({ isDefault }) => isDefault);
      for (const { sourceKey, settings } of workflows) {
        const previous = saved.find((type) => type.sourceKey === sourceKey);
        if (previous) {
          types.set(sourceKey, previous.id);
          continue;
        }
        await requireSpaceOwner(tx, actor);
        for (const field of settings.fields) {
          if (
            field.defaultValue != null &&
            !(await validTicketField(tx, spaceId, field, field.defaultValue))
          ) {
            throw new ClientError("BAD_REQUEST", "A custom field has an invalid default value.");
          }
        }
        const isDefault = settings.isDefault && !hasDefault;
        const row = await tx.ticketWorkflow.create({
          data: { ...settings, isDefault, spaceId, sourceKey },
        });
        types.set(sourceKey, row.id);
        workflowsCreated += 1;
        hasDefault ||= isDefault;
      }
    }
    const plans = input.version === 2 ? input.plans : [];
    const planResult = plans.length
      ? await tx.ticketPlan.createMany({
          data: plans.map(({ startsOn, endsOn, ...plan }) => ({
            ...plan,
            spaceId,
            startsOn: startsOn ? new Date(startsOn) : null,
            endsOn: endsOn ? new Date(endsOn) : null,
          })),
          skipDuplicates: true,
        })
      : null;
    const savedPlans = plans.length
      ? await tx.ticketPlan.findMany({
          where: { spaceId, sourceKey: { in: plans.map(({ sourceKey }) => sourceKey) } },
          select: { id: true, sourceKey: true, kind: true },
        })
      : [];
    const byKey = new Map(savedPlans.map((plan) => [plan.sourceKey, plan]));
    const counts = input.version === 2 ? { plansCreated: planResult?.count ?? 0 } : {};
    const existing = await tx.ticket.findMany({
      where: {
        boardId: board.id,
        spaceId,
        sourceKey: { in: input.tickets.map((row) => row.sourceKey) },
      },
      select: { id: true, sourceKey: true },
    });
    const existingKeys = new Set(existing.map((row) => row.sourceKey));
    const rows = input.tickets.filter((row) => !existingKeys.has(row.sourceKey));
    for (const row of input.tickets) {
      if (
        (row.projectKey && byKey.get(row.projectKey)?.kind !== "project") ||
        (row.sprintKey && byKey.get(row.sprintKey)?.kind !== "sprint")
      ) {
        throw new ClientError("BAD_REQUEST", "An imported plan conflicts with an existing plan.");
      }
    }

    const ticketsByKey = new Map(existing.map((ticket) => [ticket.sourceKey, ticket.id]));
    let ticketsTyped = 0;
    const configurations = new Map<
      string,
      Awaited<ReturnType<typeof resolveTicketWorkflow>>["data"]
    >();
    for (const ticket of input.tickets) {
      if (!ticket.workflow) continue;
      const id = types.get(ticket.workflow.sourceKey);
      if (!id) throw new ClientError("BAD_REQUEST", "Unknown workflow in ticket import.");
      const currentId = ticketsByKey.get(ticket.sourceKey);
      if (currentId) {
        await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${currentId} FOR UPDATE`;
        const previous = await tx.ticket.findFirstOrThrow({ where: { id: currentId, spaceId } });
        if (previous.workflowId || previous.status !== ticket.status) continue;
      }
      const match = await resolveTicketWorkflow(tx, spaceId, {
        workflowId: id,
        stageKey: ticket.workflow.stageKey,
        status: ticket.status,
        fieldValues: ticket.workflow.fieldValues,
      });
      if (match.error !== undefined) throw new ClientError("BAD_REQUEST", match.error);
      if (currentId) {
        const { status: _status, completedAt: _completedAt, ...data } = match.data;
        await tx.ticket.update({ where: { id: currentId }, data });
        ticketsTyped += 1;
      } else {
        configurations.set(ticket.sourceKey, match.data);
      }
    }

    if (rows.length) {
      const counter = await tx.board.update({
        where: { id: board.id },
        data: { nextNumber: { increment: rows.length } },
        select: { nextNumber: true },
      });
      const firstNumber = counter.nextNumber - rows.length;
      const now = new Date();
      const inserted = await tx.ticket.createManyAndReturn({
        // Import history directly. Assignment or an execution run requires a later user action.
        data: rows.map((row, index) => ({
          ...configurations.get(row.sourceKey),
          boardId: board.id,
          spaceId,
          createdByUserId: userId,
          number: firstNumber + index,
          sourceKey: row.sourceKey,
          sourceRef: row.sourceRef,
          projectId: row.projectKey ? byKey.get(row.projectKey)?.id : null,
          sprintId: row.sprintKey ? byKey.get(row.sprintKey)?.id : null,
          title: row.title,
          description: row.description,
          status: row.status,
          priority: row.priority,
          triagePending: row.triagePending ?? false,
          triageSnoozedUntil: row.triagePending ? row.triageSnoozedUntil : null,
          createdAt: row.createdAt ?? now,
          completedAt: isTicketCompletedStatus(row.status) ? (row.completedAt ?? now) : null,
        })),
        select: { id: true, sourceKey: true },
      });
      for (const ticket of inserted) ticketsByKey.set(ticket.sourceKey, ticket.id);
    }
    let attachmentsCreated = 0;
    for (const row of input.tickets) {
      if (!row.attachments?.length) continue;
      const inserted = await addTicketAttachments(
        tx,
        spaceId,
        ticketsByKey.get(row.sourceKey)!,
        row.attachments,
      );
      attachmentsCreated += inserted.length;
    }
    const conversations = input.tickets.flatMap((row) => {
      if (!row.conversation) return [];
      const { sourceKey, title, messages } = row.conversation;
      return [
        {
          spaceId,
          ticketId: ticketsByKey.get(row.sourceKey)!,
          sourceKey,
          title,
          body: JSON.stringify(messages),
        },
      ];
    });
    const conversationsCreated = conversations.length
      ? (await tx.ticketConversation.createMany({ data: conversations, skipDuplicates: true }))
          .count
      : 0;
    const links = input.version === 2 ? (input.links ?? []) : [];
    if (links.length) {
      const linkKeys = [...new Set(links.flatMap(({ fromKey, toKey }) => [fromKey, toKey]))];
      const targets = await tx.ticket.findMany({
        where: { spaceId, boardId: board.id, sourceKey: { in: linkKeys } },
        select: { id: true, sourceKey: true },
      });
      for (const target of targets) ticketsByKey.set(target.sourceKey, target.id);
    }

    let linksCreated = 0;
    for (const link of links) {
      const ticketId = ticketsByKey.get(link.fromKey);
      const targetId = ticketsByKey.get(link.toKey);
      if (!ticketId || !targetId) {
        throw new ClientError("BAD_REQUEST", "Import both tickets before importing their link.");
      }
      if (
        await changeTicketLink(
          tx,
          board.id,
          spaceId,
          { ticketId, targetId, direction: link.kind },
          false,
        )
      ) {
        linksCreated += 1;
      }
    }
    return {
      created: rows.length,
      ...(workflowsCreated ? { workflowsCreated } : {}),
      ...(ticketsTyped ? { ticketsTyped } : {}),
      skipped: existing.length,
      ...counts,
      ...(conversationsCreated ? { conversationsCreated } : {}),
      ...(attachmentsCreated ? { attachmentsCreated } : {}),
      ...(linksCreated ? { linksCreated } : {}),
    };
  });
}
