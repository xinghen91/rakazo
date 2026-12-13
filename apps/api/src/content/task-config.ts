import type {
  Actor,
  OrgTaskStatus,
  SaveCustomFieldInput,
  SaveTaskLinkTypeInput,
  SaveTaskStatusInput,
  SaveTicketWorkflow,
} from "@rakazo/contracts";
import {
  CustomFieldSchema,
  OrgTaskLinkTypeSchema,
  OrgTaskStatusSchema,
  SaveTicketTypeStatusesInput,
  TicketFieldValue,
  TicketWorkflowSettings,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  lockManagedOrganization,
  managedOrganizationId,
  Prisma,
  readJsonColumn,
  requireSpaceOwner,
  runAsSystemInTransaction,
  validTicketField,
} from "@rakazo/db";
import {
  buildBoundWorkflowFields,
  resolveEffectiveWorkflowFields,
  validateCustomFieldDefinition,
} from "./task-config-fields.js";
import {
  organizationStatusCategory,
  planTypeStatuses,
  workflowStatusSelection,
} from "./task-config-workflow.js";
import { saveTicketWorkflow } from "./ticket-workflows.js";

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
    category: organizationStatusCategory(row.category),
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
    await lockOrganization(tx, organizationId);
    const types = await tx.ticketWorkflow.findMany({
      where: { space: { organizationId } },
      select: {
        id: true,
        stages: true,
        fields: true,
        statusTypes: { select: { statusId: true }, take: 1 },
      },
    });
    let position = await tx.taskStatus.count({ where: { organizationId } });
    for (const type of types) {
      const stages = !type.statusTypes.length && Array.isArray(type.stages) ? type.stages : [];
      for (const [index, raw] of stages.entries()) {
        const stage = raw as { name?: string; category?: string };
        if (!stage?.name) continue;
        const category = organizationStatusCategory(stage.category ?? "backlog");
        const existing = await tx.taskStatus.findFirst({
          where: {
            organizationId,
            archivedAt: null,
            name: { equals: stage.name, mode: "insensitive" },
          },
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
  return prisma.$transaction(async (tx) => {
    const organizationId = await lockStatusPool(tx, actor);
    const before = input.id
      ? await tx.taskStatus.findFirst({ where: { id: input.id, organizationId, archivedAt: null } })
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
    if (before && organizationStatusCategory(before.category) !== input.category) {
      await requireUnusedStatus(tx, organizationId, before.id);
    }
    const row = before
      ? await tx.taskStatus.update({ where: { id: before.id }, data })
      : await tx.taskStatus.create({
          data: {
            ...data,
            position: await tx.taskStatus.count({ where: { organizationId, archivedAt: null } }),
          },
        });
    if (before && (before.name !== row.name || before.category !== row.category)) {
      await syncBoundWorkflows(tx, organizationId, before);
    }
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

async function lockStatusPool(tx: PrismaTransaction, actor: Actor) {
  const organizationId = await lockManagedOrganization(tx, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  await lockOrganization(tx, organizationId);
  return organizationId;
}

async function requireUnusedStatus(
  tx: PrismaTransaction,
  organizationId: string,
  statusId: string,
) {
  const affected = await runAsSystemInTransaction(
    tx,
    "count tickets using a managed organization status",
    () => tx.ticket.count({ where: { statusId, space: { organizationId } } }),
  );
  if (affected) {
    throw new ClientError(
      "CONFLICT",
      `Move ${affected} ticket${affected === 1 ? "" : "s"} out of this status first.`,
    );
  }
}

export async function archiveTaskStatus(prisma: PrismaClient, actor: Actor, id: string) {
  return prisma.$transaction(async (tx) => {
    const organizationId = await lockStatusPool(tx, actor);
    const row = await tx.taskStatus.findFirst({ where: { id, organizationId } });
    if (!row) throw new ClientError("NOT_FOUND", "Status not found.");
    const bindings = await tx.taskStatusType.count({ where: { organizationId, statusId: id } });
    if (bindings) {
      throw new ClientError(
        "CONFLICT",
        `Unbind the status from ${bindings} ticket type${bindings === 1 ? "" : "s"} first.`,
      );
    }
    await requireUnusedStatus(tx, organizationId, id);
    await tx.taskStatus.update({
      where: { id },
      data: { archivedAt: new Date(), isDefault: false },
    });
    return { archived: true, affected: 0 };
  });
}

export async function reorderTaskStatuses(prisma: PrismaClient, actor: Actor, statusIds: string[]) {
  await prisma.$transaction(async (tx) => {
    const organizationId = await lockStatusPool(tx, actor);
    const existing = await tx.taskStatus.findMany({
      where: { organizationId, archivedAt: null },
      select: { id: true },
    });
    const known = new Set(existing.map(({ id }) => id));
    if (known.size !== statusIds.length || statusIds.some((id) => !known.delete(id))) {
      throw new ClientError("BAD_REQUEST", "Reorder every active status exactly once.");
    }
    for (const [index, id] of statusIds.entries()) {
      await tx.taskStatus.update({ where: { id }, data: { position: index } });
    }
    await syncBoundWorkflows(tx, organizationId);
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

function fieldOptionsFromRow(value: unknown): Array<{ key: string; name: string }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const valid = value.filter(
    (item): item is { key: string; name: string } =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as { key?: unknown }).key === "string" &&
      typeof (item as { name?: unknown }).name === "string",
  );
  return valid.length ? valid : undefined;
}

function isSelectKind(kind: string) {
  return kind === "select" || kind === "multiSelect";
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
      ? await tx.customField.findFirst({
          where: { id: input.id, organizationId, archivedAt: null },
        })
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
    const nextOptions = isSelectKind(input.kind)
      ? (input.options ?? fieldOptionsFromRow(before?.options))
      : input.options;
    const nextDefault =
      input.defaultValue !== undefined
        ? input.defaultValue
        : before && before.kind === input.kind && before.defaultValue != null
          ? readJsonColumn(
              TicketFieldValue,
              before.defaultValue,
              { table: "custom_fields", column: "defaultValue", id: before.id },
              "reject",
            )
          : undefined;
    const nextRequired = input.required ?? before?.required ?? false;
    const validated = validateCustomFieldDefinition({
      key: input.key,
      name: input.name,
      kind: input.kind,
      options: nextOptions,
      defaultValue: nextDefault,
      required: nextRequired,
    });
    if (before) {
      const previousOptions = fieldOptionsFromRow(before.options) ?? [];
      const nextOptionKeys = new Set(validated.options?.map(({ key }) => key));
      const incompatible =
        before.key !== validated.key ||
        before.kind !== validated.kind ||
        previousOptions.some(({ key }) => !nextOptionKeys.has(key));
      if (incompatible) {
        const used = await runAsSystemInTransaction(
          tx,
          "count tickets using a managed organization custom field",
          () =>
            tx.ticket.count({
              where: {
                space: { organizationId },
                workflow: { fieldTypes: { some: { fieldId: before.id } } },
                fieldValues: { path: [before.key], not: Prisma.AnyNull },
              },
            }),
        );
        if (used) {
          throw new ClientError("CONFLICT", "Clear saved field values before changing the field.");
        }
      }
    }
    const data = {
      organizationId,
      key: validated.key,
      name: validated.name,
      kind: validated.kind,
      description: input.description ?? before?.description ?? "",
      required: validated.required,
      options: validated.options ?? Prisma.DbNull,
      defaultValue: validated.defaultValue ?? Prisma.DbNull,
    };
    const row = before
      ? await tx.customField.update({ where: { id: before.id }, data })
      : await tx.customField.create({
          data: {
            ...data,
            position: await tx.customField.count({ where: { organizationId, archivedAt: null } }),
          },
        });
    if (before) {
      await syncBoundFieldWorkflows(tx, organizationId, row.id);
    }
    const typeUsageCount = await tx.customFieldType.count({ where: { fieldId: row.id } });
    return CustomFieldSchema.parse({
      ...row,
      options: row.options ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      typeUsageCount,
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

/** The link types every organization starts with, matching how HiFox relates tickets. */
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

function activeStatuses(tx: PrismaTransaction, organizationId: string) {
  return tx.taskStatus.findMany({
    where: { organizationId, archivedAt: null },
    orderBy: [{ position: "asc" }, { name: "asc" }],
    select: { id: true, name: true, category: true, isDefault: true },
  });
}

async function checkStageChanges(
  tx: PrismaTransaction,
  type: { id: string; spaceId: string },
  plan: ReturnType<typeof planTypeStatuses>,
) {
  if (!plan.removedKeys.length && !plan.removedIds.length) return;
  const affected = await tx.ticket.count({
    where: {
      spaceId: type.spaceId,
      workflowId: type.id,
      OR: [{ stageKey: { in: plan.removedKeys } }, { statusId: { in: plan.removedIds } }],
    },
  });
  if (affected) {
    throw new ClientError(
      "CONFLICT",
      `Move ${affected} ticket${affected === 1 ? "" : "s"} out of the affected statuses first.`,
    );
  }
}

async function writeStatusBindings(
  tx: PrismaTransaction,
  organizationId: string,
  taskTypeId: string,
  statusIds: string[],
) {
  await tx.taskStatusType.deleteMany({ where: { organizationId, taskTypeId } });
  await tx.taskStatusType.createMany({
    data: statusIds.map((statusId, position) => ({
      organizationId,
      taskTypeId,
      statusId,
      position,
    })),
  });
}

async function syncBoundWorkflows(
  tx: PrismaTransaction,
  organizationId: string,
  previousStatus?: PrismaTaskStatusRow,
) {
  const pool = await activeStatuses(tx, organizationId);
  await runAsSystemInTransaction(
    tx,
    "sync the managed organization's bound workflow stages",
    async () => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT workflow.id FROM ticket_workflows workflow
      JOIN spaces space ON space.id = workflow."spaceId"
      WHERE space."organizationId" = ${organizationId} AND EXISTS (
        SELECT 1 FROM task_status_types binding
        WHERE binding."taskTypeId" = workflow.id AND binding."organizationId" = ${organizationId}
        ${previousStatus ? Prisma.sql`AND binding."statusId" = ${previousStatus.id}` : Prisma.empty}
      ) ORDER BY workflow.id FOR UPDATE OF workflow`;
      if (!locked.length) return;
      const types = await tx.ticketWorkflow.findMany({
        where: { id: { in: locked.map(({ id }) => id) }, space: { organizationId } },
        select: {
          id: true,
          spaceId: true,
          stages: true,
          defaultStage: true,
          statusTypes: { where: { organizationId }, select: { statusId: true, position: true } },
        },
      });
      for (const type of types) {
        const statusIds = type.statusTypes.map(({ statusId }) => statusId);
        const plan = planTypeStatuses(pool, statusIds, type, undefined, previousStatus);
        await checkStageChanges(tx, type, plan);
        await tx.ticketWorkflow.update({
          where: { id: type.id },
          data: { stages: plan.stages, defaultStage: plan.defaultStage },
        });
        if (
          type.statusTypes.some(({ statusId, position }) => plan.statusIds[position] !== statusId)
        ) {
          await writeStatusBindings(tx, organizationId, type.id, plan.statusIds);
        }
      }
    },
  );
}

async function syncBoundFieldWorkflows(
  tx: PrismaTransaction,
  organizationId: string,
  fieldId: string,
) {
  await runAsSystemInTransaction(
    tx,
    "sync the managed organization's bound workflow fields",
    async () => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT workflow.id FROM ticket_workflows workflow
      JOIN spaces space ON space.id = workflow."spaceId"
      WHERE space."organizationId" = ${organizationId} AND EXISTS (
        SELECT 1 FROM custom_field_types binding
        WHERE binding."taskTypeId" = workflow.id
          AND binding."organizationId" = ${organizationId}
          AND binding."fieldId" = ${fieldId}
      ) ORDER BY workflow.id FOR UPDATE OF workflow`;
      if (!locked.length) return;
      const types = await tx.ticketWorkflow.findMany({
        where: { id: { in: locked.map(({ id }) => id) }, space: { organizationId } },
        select: {
          id: true,
          fields: true,
          fieldTypes: {
            where: { organizationId },
            orderBy: { position: "asc" },
            select: {
              required: true,
              position: true,
              field: {
                select: {
                  id: true,
                  key: true,
                  name: true,
                  kind: true,
                  required: true,
                  options: true,
                  defaultValue: true,
                  archivedAt: true,
                },
              },
            },
          },
        },
      });
      for (const type of types) {
        const existing = TicketWorkflowSettings.shape.fields.safeParse(type.fields);
        const synced = resolveEffectiveWorkflowFields(
          existing.success ? existing.data : [],
          type.fieldTypes,
        );
        await tx.ticketWorkflow.update({ where: { id: type.id }, data: { fields: synced } });
      }
    },
  );
}

export async function saveTypeStatuses(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveTicketTypeStatusesInput,
) {
  const parsed = SaveTicketTypeStatusesInput.safeParse(input);
  if (!parsed.success)
    throw new ClientError("BAD_REQUEST", "Check the task type and its statuses.");
  await saveBoundType(prisma, actor, parsed.data);
  return { saved: true as const };
}

export async function saveBoardWorkflow(
  prisma: PrismaClient,
  actor: Actor,
  input: SaveTicketWorkflow,
) {
  // Standalone workflows predate the organization pool and may use arbitrary local stages.
  const poolKeys = input.settings.stages.some(
    ({ key }) => key.startsWith("status:") || key.startsWith("status_"),
  );
  if (
    !poolKeys &&
    !(
      input.id &&
      (await prisma.ticketWorkflow.findFirst({
        where: { id: input.id, spaceId: actor.spaceId, statusTypes: { some: {} } },
        select: { id: true },
      }))
    )
  ) {
    return saveTicketWorkflow(prisma, actor, input);
  }
  return saveBoundType(prisma, actor, { taskTypeId: input.id, settings: input.settings });
}

async function saveBoundType(
  prisma: PrismaClient,
  actor: Actor,
  input:
    | SaveTicketTypeStatusesInput
    | { taskTypeId?: string; settings: SaveTicketWorkflow["settings"] },
) {
  const { taskTypeId, settings } = input;
  const { spaceId } = actor;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM spaces WHERE id = ${spaceId} FOR UPDATE`;
    await requireSpaceOwner(tx, actor);
    const space = await tx.space.findUnique({
      where: { id: spaceId },
      select: { organizationId: true },
    });
    if (!space) throw new ClientError("NOT_FOUND", "Space not found.");
    const { organizationId } = space;
    await lockOrganization(tx, organizationId);
    if (taskTypeId) {
      await tx.$queryRaw`SELECT id FROM ticket_workflows WHERE id = ${taskTypeId} AND "spaceId" = ${spaceId} FOR UPDATE`;
    }
    const before = taskTypeId
      ? await tx.ticketWorkflow.findFirst({
          where: { id: taskTypeId, spaceId, archivedAt: null },
          include: { statusTypes: { where: { organizationId }, select: { statusId: true } } },
        })
      : null;
    if (taskTypeId && !before) throw new ClientError("NOT_FOUND", "Ticket type not found.");
    const pool = await activeStatuses(tx, organizationId);
    const { statusIds, defaultStatusId } =
      "statusIds" in input ? input : workflowStatusSelection(pool, input.settings);
    const plan = planTypeStatuses(pool, statusIds, before ?? undefined, defaultStatusId);
    const workflow = TicketWorkflowSettings.safeParse({
      ...(settings ?? before),
      fields: settings?.fields ?? before?.fields ?? [],
      stages: plan.stages,
      defaultStage: plan.defaultStage,
    });
    if (!workflow.success) throw new ClientError("BAD_REQUEST", "Check the ticket type settings.");
    if (before) await checkStageChanges(tx, before, plan);
    if (settings) {
      const existing = await tx.ticketWorkflow.findFirst({
        where: { spaceId, name: settings.name, ...(before ? { id: { not: before.id } } : {}) },
        select: { id: true },
      });
      if (existing) throw new ClientError("BAD_REQUEST", "A ticket type already uses this name.");
    }
    if (settings?.fields) {
      for (const field of settings.fields) {
        if (
          field.defaultValue != null &&
          !(await validTicketField(tx, spaceId, field, field.defaultValue))
        ) {
          throw new ClientError("BAD_REQUEST", "A custom field has an invalid default value.");
        }
      }
      if (before) {
        const previous = TicketWorkflowSettings.shape.fields.safeParse(before.fields);
        if (!previous.success) throw new ClientError("CONFLICT", "Review the saved fields first.");
        for (const field of previous.data) {
          const next = settings.fields.find(({ key }) => key === field.key);
          const options = new Set(next?.options?.map(({ key }) => key));
          if (next?.kind === field.kind && !field.options?.some(({ key }) => !options.has(key)))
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
              "CONFLICT",
              "Clear saved field values before changing the field.",
            );
        }
      }
    }
    if (settings?.isDefault) {
      await tx.ticketWorkflow.updateMany({
        where: { spaceId, isDefault: true, ...(before ? { id: { not: before.id } } : {}) },
        data: { isDefault: false },
      });
    }
    const row = before
      ? await tx.ticketWorkflow.update({ where: { id: before.id }, data: workflow.data })
      : await tx.ticketWorkflow.create({ data: { ...workflow.data, spaceId } });
    await writeStatusBindings(tx, organizationId, row.id, plan.statusIds);
    return { id: row.id, ...workflow.data };
  });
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
    await requireSpaceOwner(tx, actor);
    const space = await tx.space.findUnique({
      where: { id: actor.spaceId },
      select: { organizationId: true },
    });
    if (!space) throw new ClientError("NOT_FOUND", "Space not found.");
    const { organizationId } = space;
    await lockOrganization(tx, organizationId);
    await tx.$queryRaw`SELECT id FROM ticket_workflows WHERE id = ${input.taskTypeId} AND "spaceId" = ${actor.spaceId} FOR UPDATE`;
    const type = await tx.ticketWorkflow.findFirst({
      where: { id: input.taskTypeId, spaceId: actor.spaceId, archivedAt: null },
      select: {
        id: true,
        fields: true,
        fieldTypes: {
          where: { organizationId },
          select: {
            fieldId: true,
            field: { select: { key: true } },
          },
        },
      },
    });
    if (!type) throw new ClientError("NOT_FOUND", "Ticket type not found.");
    const requestedIds = input.fields.map(({ fieldId }) => fieldId);
    if (new Set(requestedIds).size !== requestedIds.length) {
      throw new ClientError("BAD_REQUEST", "Choose each custom field at most once.");
    }
    const fields = await tx.customField.findMany({
      where: { organizationId, archivedAt: null, id: { in: requestedIds } },
    });
    if (fields.length !== requestedIds.length) {
      throw new ClientError("BAD_REQUEST", "Choose fields from the organization pool.");
    }
    const boundFields = buildBoundWorkflowFields(fields, input.fields);
    const nextKeys = new Set(boundFields.map(({ key }) => key));
    const removedKeys = type.fieldTypes
      .map(({ field }) => field.key)
      .filter((key) => !nextKeys.has(key));
    for (const key of removedKeys) {
      const used = await tx.ticket.count({
        where: {
          spaceId: actor.spaceId,
          workflowId: type.id,
          fieldValues: { path: [key], not: Prisma.AnyNull },
        },
      });
      if (used) {
        throw new ClientError("CONFLICT", "Clear saved field values before removing the field.");
      }
    }
    const existingStored = TicketWorkflowSettings.shape.fields.safeParse(type.fields);
    const priorBoundKeys = new Set(type.fieldTypes.map(({ field }) => field.key));
    const localOnlyFields = existingStored.success
      ? existingStored.data.filter(({ key }) => !priorBoundKeys.has(key) && !nextKeys.has(key))
      : [];
    await tx.customFieldType.deleteMany({ where: { taskTypeId: type.id } });
    if (input.fields.length) {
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
    }
    await tx.ticketWorkflow.update({
      where: { id: type.id },
      data: { fields: [...boundFields, ...localOnlyFields] },
    });
  });
  return { saved: true as const };
}
