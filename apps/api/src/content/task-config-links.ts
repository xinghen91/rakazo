import type { Actor, SaveTaskLinkTypeInput } from "@rakazo/contracts";
import { OrgTaskLinkTypeSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { managedOrganizationId } from "@rakazo/db";

export type TaskConfigTransaction = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export async function organizationScope(prisma: PrismaClient, actor: Actor) {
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

export async function requireManage(prisma: PrismaClient, actor: Actor) {
  const organizationId = await managedOrganizationId(prisma, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  return organizationId;
}

export async function lockOrganization(tx: TaskConfigTransaction, organizationId: string) {
  await tx.$queryRaw`SELECT id FROM "organization" WHERE id = ${organizationId} FOR UPDATE`;
}

/** The link types every organization starts with, matching how HiFox relates tickets. */
export const BUILTIN_LINK_TYPES = [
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

export interface SpaceTaskLinkType {
  id: string;
  linkKey: string;
  name: string;
  outwardDescription: string;
  inwardDescription: string;
  isBuiltin: boolean;
}

/**
 * Seeds the builtin link types. Safe to call on every read: organizations that already had the
 * first three only receive the ones they are missing, so a new builtin reaches existing data.
 */
async function seedBuiltinLinkTypes(
  prisma: Pick<PrismaClient, "taskLinkType">,
  organizationId: string,
) {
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
    skipDuplicates: true,
  });
}

export async function loadSpaceTaskLinkTypes(
  db: Pick<PrismaClient, "space" | "taskLinkType">,
  spaceId: string,
  options: { seedBuiltins?: boolean } = {},
): Promise<SpaceTaskLinkType[]> {
  if (
    typeof db.space?.findUnique !== "function" ||
    typeof db.taskLinkType?.findMany !== "function"
  ) {
    return [];
  }
  const space = await db.space.findUnique({
    where: { id: spaceId },
    select: { organizationId: true },
  });
  const organizationId = space?.organizationId;
  if (!organizationId) return [];
  if (options.seedBuiltins) {
    await seedBuiltinLinkTypes(db, organizationId);
  }
  return db.taskLinkType.findMany({
    where: { organizationId },
    orderBy: { position: "asc" },
    select: {
      id: true,
      linkKey: true,
      name: true,
      outwardDescription: true,
      inwardDescription: true,
      isBuiltin: true,
    },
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
    const affected = await tx.ticketLink.count({
      where: {
        kind: `custom:${row.linkKey}`,
        board: { space: { organizationId } },
      },
    });
    await tx.taskLinkType.delete({ where: { id } });
    return { archived: true, affected };
  });
}
