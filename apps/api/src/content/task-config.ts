import type {
  Actor,
  OrgTaskStatus,
  SaveCustomFieldInput,
  SaveTaskLinkTypeInput,
  SaveTaskStatusInput,
} from "@rakazo/contracts";
import {
  CustomFieldSchema,
  OrgTaskLinkTypeSchema,
  OrgTaskStatusSchema,
  TicketStage,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { managedOrganizationId, readJsonColumn } from "@rakazo/db";
import * as z from "zod";

/**
 * Organization task configuration: the shared pools of statuses, fields and link
 * types. A space's ticket type picks from these pools, so a rename here is seen
 * by every board in the organization at once.
 */

async function organizationScope(prisma: PrismaClient, actor: Actor) {
  const organizationId = await managedOrganizationId(prisma, actor);
  return {
    organizationId,
    canManage: Boolean(organizationId),
    /** Reads go through RLS as the acting member. Writes need the managed org id. */
    readOrganizationId:
      organizationId ??
      (
        await prisma.space.findUnique({
          where: { id: actor.spaceId },
          select: { organizationId: true },
        })
      )?.organizationId ??
      "",
  };
}

async function requireManage(prisma: PrismaClient, actor: Actor) {
  const organizationId = await managedOrganizationId(prisma, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  return organizationId;
}

function statusDto(
  row: PrismaTaskStatusRow,
  usage: Map<string, { types: number; spaces: Map<string, number> }>,
  spaceNames: Map<string, string>,
): OrgTaskStatus {
  const found = usage.get(row.id) ?? { types: 0, spaces: new Map<string, number>() };
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    description: row.description,
    color: row.color,
    category: row.category as OrgTaskStatus["category"],
    position: row.position,
    isDefault: row.isDefault,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    typeUsageCount: found.types,
    spaceUsage: [...found.spaces].map(([spaceId, count]) => ({
      spaceId,
      spaceName: spaceNames.get(spaceId) ?? spaceId,
      count,
    })),
  };
}

type PrismaTaskStatusRow = {
  id: string;
  organizationId: string;
  name: string;
  description: string;
  color: string;
  category: string;
  position: number;
  isDefault: boolean;
  archivedAt: Date | null;
};

/**
 * An organization that used ticket types before the shared pools existed still has its
 * statuses and fields inside each type's JSON. The migration seeds the pools once, for
 * rows that existed when it ran; types made after that, as on a fresh install, seed them
 * here on first read. Idempotent: names and keys already in the pool are left alone.
 */
async function seedOrganizationTaskConfig(prisma: PrismaClient, organizationId: string) {
  const [statusCount, fieldCount] = await Promise.all([
    prisma.taskStatus.count({ where: { organizationId } }),
    prisma.customField.count({ where: { organizationId } }),
  ]);
  if (statusCount && fieldCount) return;
  const types = await prisma.ticketWorkflow.findMany({
    where: { space: { organizationId } },
    select: { id: true, stages: true, fields: true },
  });
  const stageCategoryToStatusCategory: Record<string, PrismaTaskStatusRow["category"]> = {
    todo: "unstarted",
    doing: "started",
    review: "started",
    blocked: "started",
    done: "completed",
    closed: "completed",
  };
  const statusColors: Record<string, string> = {
    triage: "#f59e0b",
    backlog: "#a78bfa",
    unstarted: "#94a3b8",
    started: "#3b82f6",
    completed: "#10b981",
    canceled: "#64748b",
    duplicate: "#64748b",
  };
  await prisma.$transaction(async (tx) => {
    let position = await tx.taskStatus.count({ where: { organizationId } });
    for (const type of types) {
      const stages = Array.isArray(type.stages) ? type.stages : [];
      for (const [index, raw] of stages.entries()) {
        const stage = raw as { name?: string; category?: string };
        if (!stage.name) continue;
        const category = stageCategoryToStatusCategory[stage.category ?? ""] ?? "backlog";
        const existing = await tx.taskStatus.findFirst({
          where: { organizationId, name: { equals: stage.name, mode: "insensitive" } },
          select: { id: true },
        });
        const statusId =
          existing?.id ??
          (
            await tx.taskStatus.create({
              data: {
                organizationId,
                name: stage.name,
                category,
                color: statusColors[category],
                position: position++,
              },
              select: { id: true },
            })
          ).id;
        await tx.taskStatusType.upsert({
          where: { statusId_taskTypeId: { statusId, taskTypeId: type.id } },
          update: {},
          create: { organizationId, statusId, taskTypeId: type.id, position: index },
        });
      }
      const fields = Array.isArray(type.fields) ? type.fields : [];
      for (const [index, raw] of fields.entries()) {
        const field = raw as { key?: string; name?: string; kind?: string; options?: unknown };
        if (!field.key || !field.name) continue;
        const found = await tx.customField.findFirst({
          where: { organizationId, key: field.key },
          select: { id: true },
        });
        const fieldId =
          found?.id ??
          (
            await tx.customField.create({
              data: {
                organizationId,
                key: field.key,
                name: field.name,
                kind: field.kind ?? "text",
                options: field.options as never,
              },
              select: { id: true },
            })
          ).id;
        await tx.customFieldType.upsert({
          where: { fieldId_taskTypeId: { fieldId, taskTypeId: type.id } },
          update: {},
          create: { organizationId, fieldId, taskTypeId: type.id, position: index },
        });
      }
    }
  });
}

export async function listTaskStatuses(prisma: PrismaClient, actor: Actor) {
  const { canManage, readOrganizationId: organizationId } = await organizationScope(prisma, actor);
  if (organizationId) await seedOrganizationTaskConfig(prisma, organizationId);
  const [rows, typeUsage, ticketUsage, spaces] = await Promise.all([
    prisma.taskStatus.findMany({
      where: { organizationId },
      orderBy: [
        { archivedAt: { sort: "asc", nulls: "first" } },
        { position: "asc" },
        { name: "asc" },
      ],
    }),
    prisma.taskStatusType.groupBy({
      by: ["statusId"],
      where: { organizationId },
      _count: { _all: true },
    }),
    prisma.ticket.groupBy({
      by: ["statusId", "spaceId"],
      where: { statusId: { not: null }, space: { organizationId } },
      _count: { _all: true },
    }),
    prisma.space.findMany({ where: { organizationId }, select: { id: true, name: true } }),
  ]);
  const spaceNames = new Map(spaces.map(({ id, name }) => [id, name]));
  const usage = new Map<string, { types: number; spaces: Map<string, number> }>();
  for (const row of typeUsage) {
    const found = usage.get(row.statusId) ?? { types: 0, spaces: new Map<string, number>() };
    found.types += row._count._all;
    usage.set(row.statusId, found);
  }
  for (const row of ticketUsage) {
    if (!row.statusId || !row.spaceId) continue;
    const found = usage.get(row.statusId) ?? { types: 0, spaces: new Map<string, number>() };
    found.spaces.set(row.spaceId, (found.spaces.get(row.spaceId) ?? 0) + row._count._all);
    usage.set(row.statusId, found);
  }
  return {
    canManage,
    statuses: rows.map((row) => statusDto(row, usage, spaceNames)),
  };
}

export async function saveTaskStatus(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveTaskStatusInput,
) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const before = input.id
      ? await tx.taskStatus.findFirst({ where: { id: input.id, organizationId } })
      : null;
    if (input.id && !before) throw new ClientError("NOT_FOUND", "Status not found.");
    const clash = await tx.taskStatus.findFirst({
      where: {
        organizationId,
        archivedAt: null,
        name: { equals: input.name, mode: "insensitive" },
        ...(before ? { id: { not: before.id } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw new ClientError("BAD_REQUEST", "A status already uses this name.");
    const isDefault = before?.isDefault ?? false;
    const data = {
      organizationId,
      name: input.name,
      category: input.category,
      description: input.description ?? before?.description ?? "",
      color: input.color ?? before?.color ?? "#e2e2e2",
      isDefault,
    };
    if (before?.category !== input.category) {
      const affected = await tx.ticket.count({
        where: { statusId: before?.id ?? "", space: { organizationId } },
      });
      if (affected) {
        throw new ClientError(
          "BAD_REQUEST",
          "Move tickets out of this status before changing its category.",
        );
      }
    }
    const row = before
      ? await tx.taskStatus.update({ where: { id: before.id }, data })
      : await tx.taskStatus.create({
          data: {
            ...data,
            position: await tx.taskStatus.count({ where: { organizationId, archivedAt: null } }),
          },
        });
    return OrgTaskStatusSchema.parse({
      ...row,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      typeUsageCount: 0,
      spaceUsage: [],
    });
  });
}

async function lockOrganization(tx: PrismaTransaction, organizationId: string) {
  await tx.$queryRaw`SELECT id FROM "organization" WHERE id = ${organizationId} FOR UPDATE`;
}

type PrismaTransaction = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export async function archiveTaskStatus(prisma: PrismaClient, actor: Actor, id: string) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const row = await tx.taskStatus.findFirst({ where: { id, organizationId } });
    if (!row) throw new ClientError("NOT_FOUND", "Status not found.");
    const affected = await tx.ticket.count({ where: { statusId: id } });
    if (affected) {
      throw new ClientError(
        "CONFLICT",
        `Move ${affected} ticket${affected === 1 ? "" : "s"} out of this status first.`,
      );
    }
    await tx.taskStatusType.deleteMany({ where: { statusId: id } });
    await tx.taskStatus.update({
      where: { id },
      data: { archivedAt: new Date(), isDefault: false },
    });
    return { archived: true, affected };
  });
}

export async function reorderTaskStatuses(prisma: PrismaClient, actor: Actor, statusIds: string[]) {
  const organizationId = await requireManage(prisma, actor);
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const existing = await tx.taskStatus.findMany({
      where: { organizationId, archivedAt: null },
      select: { id: true },
    });
    const known = new Set(existing.map(({ id }) => id));
    if (statusIds.some((id) => !known.has(id)) || new Set(statusIds).size !== statusIds.length) {
      throw new ClientError("BAD_REQUEST", "Reorder every active status exactly once.");
    }
    for (const [index, id] of statusIds.entries()) {
      await tx.taskStatus.update({ where: { id }, data: { position: index } });
    }
  });
  return { reordered: true as const };
}

export async function listCustomFields(prisma: PrismaClient, actor: Actor) {
  const { canManage, readOrganizationId: organizationId } = await organizationScope(prisma, actor);
  const [rows, usage] = await Promise.all([
    prisma.customField.findMany({
      where: { organizationId },
      orderBy: [
        { archivedAt: { sort: "asc", nulls: "first" } },
        { position: "asc" },
        { name: "asc" },
      ],
    }),
    prisma.customFieldType.groupBy({
      by: ["fieldId"],
      where: { organizationId },
      _count: { _all: true },
    }),
  ]);
  const counts = new Map(usage.map((row) => [row.fieldId, row._count._all]));
  return {
    canManage,
    fields: rows.map((row) =>
      CustomFieldSchema.parse({
        ...row,
        options: row.options ?? null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        typeUsageCount: counts.get(row.id) ?? 0,
      }),
    ),
  };
}

export async function saveCustomField(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveCustomFieldInput,
) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const before = input.id
      ? await tx.customField.findFirst({ where: { id: input.id, organizationId } })
      : null;
    if (input.id && !before) throw new ClientError("NOT_FOUND", "Field not found.");
    for (const [column, value] of [
      ["key", input.key],
      ["name", input.name],
    ] as const) {
      const clash = await tx.customField.findFirst({
        where: {
          organizationId,
          archivedAt: null,
          [column]: { equals: value, mode: "insensitive" },
          ...(before ? { id: { not: before.id } } : {}),
        },
        select: { id: true },
      });
      if (clash) throw new ClientError("BAD_REQUEST", `A field already uses this ${column}.`);
    }
    const data = {
      organizationId,
      key: input.key,
      name: input.name,
      kind: input.kind,
      description: input.description ?? before?.description ?? "",
      required: input.required ?? before?.required ?? false,
      options: input.options ?? before?.options ?? undefined,
      defaultValue: input.defaultValue ?? before?.defaultValue ?? undefined,
    };
    const row = before
      ? await tx.customField.update({ where: { id: before.id }, data })
      : await tx.customField.create({
          data: {
            ...data,
            position: await tx.customField.count({ where: { organizationId, archivedAt: null } }),
          },
        });
    return CustomFieldSchema.parse({
      ...row,
      options: row.options ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      typeUsageCount: 0,
    });
  });
}

export async function archiveCustomField(prisma: PrismaClient, actor: Actor, id: string) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const row = await tx.customField.findFirst({ where: { id, organizationId } });
    if (!row) throw new ClientError("NOT_FOUND", "Field not found.");
    const bindings = await tx.customFieldType.count({ where: { fieldId: id } });
    if (bindings) {
      throw new ClientError(
        "CONFLICT",
        `Unbind the field from ${bindings} ticket type${bindings === 1 ? "" : "s"} first.`,
      );
    }
    await tx.customField.update({ where: { id }, data: { archivedAt: new Date() } });
    return { archived: true, affected: bindings };
  });
}

/** The link types every organization starts with, matching how Rakazo relates tickets. */
const BUILTIN_LINK_TYPES = [
  {
    linkKey: "blocks",
    name: "阻塞",
    outwardDescription: "阻塞",
    inwardDescription: "被阻塞",
  },
  {
    linkKey: "relates_to",
    name: "关联",
    outwardDescription: "关联",
    inwardDescription: "关联",
  },
  {
    linkKey: "duplicates",
    name: "重复",
    outwardDescription: "重复",
    inwardDescription: "被重复",
  },
  {
    linkKey: "clones",
    name: "克隆",
    outwardDescription: "克隆",
    inwardDescription: "被克隆",
  },
] as const;

/**
 * Seeds the builtin link types. Safe to call on every read: organizations that already had the
 * first three only receive the ones they are missing, so a new builtin reaches existing data.
 */
async function seedBuiltinLinkTypes(prisma: PrismaClient, organizationId: string) {
  const existing = await prisma.taskLinkType.findMany({
    where: { organizationId },
    select: { linkKey: true },
  });
  const existingKeys = new Set(existing.map((row) => row.linkKey));
  const missing = BUILTIN_LINK_TYPES.filter((type) => !existingKeys.has(type.linkKey));
  if (!missing.length) return;
  const nextPosition = existing.length;
  await prisma.taskLinkType.createMany({
    data: missing.map((type, index) => ({
      organizationId,
      linkKey: type.linkKey,
      name: type.name,
      outwardDescription: type.outwardDescription,
      inwardDescription: type.inwardDescription,
      isBuiltin: true,
      position: nextPosition + index,
    })),
  });
}

export async function listLinkTypes(prisma: PrismaClient, actor: Actor) {
  const { canManage, readOrganizationId: organizationId } = await organizationScope(prisma, actor);
  if (organizationId) await seedBuiltinLinkTypes(prisma, organizationId);
  const rows = await prisma.taskLinkType.findMany({
    where: { organizationId },
    orderBy: { position: "asc" },
  });
  return {
    canManage,
    linkTypes: rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      linkKey: row.linkKey,
      name: row.name,
      outwardDescription: row.outwardDescription,
      inwardDescription: row.inwardDescription,
      isBuiltin: row.isBuiltin,
      position: row.position,
    })),
  };
}

export async function saveLinkType(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveTaskLinkTypeInput,
) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const before = input.id
      ? await tx.taskLinkType.findFirst({ where: { id: input.id, organizationId } })
      : null;
    if (input.id && !before) throw new ClientError("NOT_FOUND", "Link type not found.");
    if (before?.isBuiltin && input.linkKey !== before.linkKey) {
      throw new ClientError("BAD_REQUEST", "Built-in link types keep their key.");
    }
    const clash = await tx.taskLinkType.findFirst({
      where: {
        organizationId,
        linkKey: input.linkKey,
        ...(before ? { id: { not: before.id } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw new ClientError("BAD_REQUEST", "A link type already uses this key.");
    const data = {
      organizationId,
      linkKey: input.linkKey,
      name: input.name,
      outwardDescription: input.outwardDescription ?? before?.outwardDescription ?? "",
      inwardDescription: input.inwardDescription ?? before?.inwardDescription ?? "",
    };
    const row = before
      ? await tx.taskLinkType.update({ where: { id: before.id }, data })
      : await tx.taskLinkType.create({
          data: {
            ...data,
            position: await tx.taskLinkType.count({ where: { organizationId } }),
          },
        });
    return OrgTaskLinkTypeSchema.parse(row);
  });
}

export async function archiveLinkType(prisma: PrismaClient, actor: Actor, id: string) {
  const organizationId = await requireManage(prisma, actor);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const row = await tx.taskLinkType.findFirst({ where: { id, organizationId } });
    if (!row) throw new ClientError("NOT_FOUND", "Link type not found.");
    if (row.isBuiltin)
      throw new ClientError("BAD_REQUEST", "Built-in link types cannot be removed.");
    await tx.taskLinkType.delete({ where: { id } });
    return { archived: true, affected: 0 };
  });
}

/** Replace which organization statuses a space's ticket type offers. */
export async function saveTypeStatuses(
  prisma: PrismaClient,
  actor: Actor,
  input: { taskTypeId: string; statusIds: string[] },
) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM spaces WHERE id = ${actor.spaceId} FOR UPDATE`;
    const type = await tx.ticketWorkflow.findFirst({
      where: { id: input.taskTypeId, spaceId: actor.spaceId },
    });
    if (!type) throw new ClientError("NOT_FOUND", "Ticket type not found.");
    const organizationId = (
      await tx.space.findUnique({ where: { id: actor.spaceId }, select: { organizationId: true } })
    )?.organizationId;
    if (!organizationId) throw new ClientError("NOT_FOUND", "Space not found.");
    const known = await tx.taskStatus.findMany({
      where: { organizationId, archivedAt: null },
      select: { id: true },
    });
    const knownIds = new Set(known.map(({ id }) => id));
    if (input.statusIds.some((id) => !knownIds.has(id))) {
      throw new ClientError("BAD_REQUEST", "Choose statuses from the organization pool.");
    }
    const removed = readJsonColumn(
      z.array(TicketStage),
      type.stages,
      { table: "ticket_workflows", column: "stages", id: type.id },
      { fallback: [] },
    );
    const nextKeys = new Set(
      (
        await tx.taskStatus.findMany({
          where: { id: { in: input.statusIds } },
          select: { name: true, category: true, color: true },
        })
      ).map((status) => statusKey(status)),
    );
    const removedKeys = removed.filter(({ key }) => !nextKeys.has(key)).map(({ key }) => key);
    if (removedKeys.length) {
      const affected = await tx.ticket.count({
        where: { spaceId: actor.spaceId, workflowId: type.id, stageKey: { in: removedKeys } },
      });
      if (affected) {
        throw new ClientError(
          "CONFLICT",
          `Move ${affected} ticket${affected === 1 ? "" : "s"} out of the removed statuses first.`,
        );
      }
    }
    // Mirror the organization statuses into the type's legacy stage list so every
    // existing caller keeps working during the move to the shared pool.
    const stages = await tx.taskStatus.findMany({
      where: { organizationId, id: { in: input.statusIds } },
      orderBy: { position: "asc" },
    });
    const nextStages = stages.map((status) => ({
      key: statusKey(status),
      name: status.name,
      category: status.category,
    }));
    if (!nextStages.length) throw new ClientError("BAD_REQUEST", "Keep at least one status.");
    const defaultStage = nextStages.some(({ key }) => key === type.defaultStage)
      ? type.defaultStage
      : nextStages[0]!.key;
    await tx.ticketWorkflow.update({
      where: { id: type.id },
      data: { stages: nextStages, defaultStage },
    });
    await tx.taskStatusType.deleteMany({ where: { taskTypeId: type.id } });
    if (input.statusIds.length) {
      await tx.taskStatusType.createMany({
        data: input.statusIds.map((statusId, position) => ({
          organizationId,
          statusId,
          taskTypeId: type.id,
          position,
        })),
      });
    }
  });
  return { saved: true as const };
}

function statusKey(status: { name: string; category: string }) {
  return `status_${status.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")}`;
}

export async function saveTypeFields(
  prisma: PrismaClient,
  actor: Actor,
  input: {
    taskTypeId: string;
    fields: {
      fieldId: string;
      required: boolean;
      position: number;
      showInTableByDefault: boolean;
    }[];
  },
) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM spaces WHERE id = ${actor.spaceId} FOR UPDATE`;
    const type = await tx.ticketWorkflow.findFirst({
      where: { id: input.taskTypeId, spaceId: actor.spaceId },
    });
    if (!type) throw new ClientError("NOT_FOUND", "Ticket type not found.");
    const organizationId = (
      await tx.space.findUnique({ where: { id: actor.spaceId }, select: { organizationId: true } })
    )?.organizationId;
    if (!organizationId) throw new ClientError("NOT_FOUND", "Space not found.");
    const fields = await tx.customField.findMany({
      where: { organizationId, id: { in: input.fields.map(({ fieldId }) => fieldId) } },
    });
    if (fields.length !== new Set(input.fields.map(({ fieldId }) => fieldId)).size) {
      throw new ClientError("BAD_REQUEST", "Choose fields from the organization pool.");
    }
    await tx.customFieldType.deleteMany({ where: { taskTypeId: type.id } });
    await tx.customFieldType.createMany({
      data: input.fields.map((field) => ({
        organizationId,
        fieldId: field.fieldId,
        taskTypeId: type.id,
        required: field.required,
        position: field.position,
        showInTableByDefault: field.showInTableByDefault,
      })),
    });
  });
  return { saved: true as const };
}
