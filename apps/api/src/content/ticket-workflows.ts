import type { Actor, SaveTicketWorkflow } from "@rakazo/contracts";
import { TicketFieldValues } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  IsolationError,
  isSpaceOwner,
  Prisma,
  requireSpaceOwner,
  validTicketField,
  workflowDto,
} from "@rakazo/db";

export async function listTicketWorkflows(prisma: PrismaClient, actor: Actor) {
  const [canManage, rows] = await Promise.all([
    isSpaceOwner(prisma, actor),
    prisma.ticketWorkflow.findMany({
      where: { spaceId: actor.spaceId },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    }),
  ]);
  return { canManage, workflows: rows.map(workflowDto) };
}

export async function saveTicketWorkflow(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveTicketWorkflow,
) {
  const { spaceId } = actor;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM spaces WHERE id = ${spaceId} FOR UPDATE`;
    await requireSpaceOwner(tx, actor);
    const { settings } = input;
    for (const field of settings.fields) {
      if (
        field.defaultValue != null &&
        !(await validTicketField(tx, spaceId, field, field.defaultValue))
      ) {
        throw new ClientError("BAD_REQUEST", "A custom field has an invalid default value.");
      }
    }
    const before = input.id
      ? await tx.ticketWorkflow.findFirst({ where: { spaceId, id: input.id } })
      : null;
    if (input.id && !before) throw new IsolationError();
    const existing = await tx.ticketWorkflow.findFirst({
      where: { spaceId, name: settings.name, ...(before ? { id: { not: before.id } } : {}) },
      select: { id: true },
    });
    if (existing) throw new ClientError("BAD_REQUEST", "A ticket type already uses this name.");
    if (before) {
      await tx.$queryRaw`SELECT id FROM ticket_workflows WHERE id = ${before.id} FOR UPDATE`;
      const configured = workflowDto(before);
      const stageCategories = new Map(settings.stages.map(({ key, category }) => [key, category]));
      const incompatible = configured.stages
        .filter(({ key, category }) => stageCategories.get(key) !== category)
        .map(({ key }) => key);
      if (
        incompatible.length &&
        (await tx.ticket.count({
          where: { spaceId, workflowId: before.id, stageKey: { in: incompatible } },
        }))
      ) {
        throw new ClientError(
          "BAD_REQUEST",
          "Move tickets out of a stage before removing it or changing its category.",
        );
      }
      for (const field of configured.fields) {
        const next = settings.fields.find(({ key }) => key === field.key);
        const optionKeys = new Set(next?.options?.map(({ key }) => key));
        if (next?.kind === field.kind && !field.options?.some(({ key }) => !optionKeys.has(key)))
          continue;
        const used = await tx.ticket.count({
          where: {
            spaceId,
            workflowId: before.id,
            fieldValues: { path: [field.key], not: Prisma.AnyNull },
          },
        });
        if (used)
          throw new ClientError(
            "BAD_REQUEST",
            "Clear saved field values before removing a field or changing its available options.",
          );
      }
    }
    if (settings.isDefault) {
      await tx.ticketWorkflow.updateMany({
        where: { spaceId, isDefault: true, ...(before ? { id: { not: before.id } } : {}) },
        data: { isDefault: false },
      });
    }
    const data = { ...settings, spaceId };
    const row = before
      ? await tx.ticketWorkflow.update({ where: { id: before.id }, data })
      : await tx.ticketWorkflow.create({ data });
    return workflowDto(row);
  });
}

export async function getTicketFields(prisma: PrismaClient, actor: Actor, ticketId: string) {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, spaceId: actor.spaceId },
    select: { fieldValues: true },
  });
  if (!ticket) throw new IsolationError();
  return TicketFieldValues.parse(ticket.fieldValues);
}
