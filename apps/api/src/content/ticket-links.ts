import type { ChangeTicketLink, TicketLinkDirection } from "@rakazo/contracts";
import {
  customTicketLinkDirection,
  parseCustomTicketLinkDirection,
  TicketLinkKind,
  ticketRef,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { ensureBoard } from "@rakazo/db";
import type { SpaceTaskLinkType } from "./task-config-links.js";
import { BUILTIN_LINK_TYPES, loadSpaceTaskLinkTypes } from "./task-config-links.js";

const CUSTOM_KIND_PREFIX = "custom:";
const BUILTIN_DEFAULTS_BY_KEY = new Map<string, (typeof BUILTIN_LINK_TYPES)[number]>(
  BUILTIN_LINK_TYPES.map((item) => [item.linkKey, item]),
);

function isSymmetricLinkType(linkType: SpaceTaskLinkType | undefined): boolean {
  if (!linkType) return false;
  const outward = linkType.outwardDescription.trim() || linkType.name.trim();
  const inward = linkType.inwardDescription.trim();
  return inward.length === 0 || inward === outward;
}

function customLabelForSide(
  linkType: SpaceTaskLinkType | undefined,
  linkKey: string,
  side: "outward" | "inward",
): string {
  if (!linkType) return linkKey;
  const outward = linkType.outwardDescription.trim() || linkType.name.trim() || linkKey;
  if (side === "outward") return outward;
  return linkType.inwardDescription.trim() || outward;
}

function customizedBuiltinLabel(
  linkType: SpaceTaskLinkType | undefined,
  linkKey: "blocks" | "relates_to",
  side: "outward" | "inward",
): string | undefined {
  if (!linkType) return undefined;
  const defaults = BUILTIN_DEFAULTS_BY_KEY.get(linkKey);
  const description =
    side === "outward" ? linkType.outwardDescription.trim() : linkType.inwardDescription.trim();
  const defaultDescription =
    side === "outward" ? defaults?.outwardDescription : defaults?.inwardDescription;
  if (!description || description === defaultDescription) return undefined;
  return description;
}

function normalizeDirection(direction: TicketLinkDirection): TicketLinkDirection {
  const custom = parseCustomTicketLinkDirection(direction);
  if (!custom) return direction;
  if (custom.linkKey === "blocks") {
    return custom.side === "outward" ? "blocks" : "blockedBy";
  }
  if (custom.linkKey === "relates_to") {
    return "related";
  }
  return direction;
}

export async function listTicketLinks(prisma: PrismaClient, spaceId: string, ticketId: string) {
  const board = await ensureBoard(prisma, spaceId);
  const select = { id: true, title: true, number: true, archivedAt: true } as const;
  const rows = await prisma.ticketLink.findMany({
    where: { boardId: board.id, OR: [{ fromTicketId: ticketId }, { toTicketId: ticketId }] },
    include: { fromTicket: { select }, toTicket: { select } },
    orderBy: [{ kind: "asc" }, { fromTicketId: "asc" }, { toTicketId: "asc" }],
  });
  if (rows.length === 0) return [];

  const linkTypes = await loadSpaceTaskLinkTypes(prisma, spaceId, {
    seedBuiltins: rows.some((row) => row.kind.startsWith(CUSTOM_KIND_PREFIX)),
  });
  const linkTypeByKey = new Map(linkTypes.map((item) => [item.linkKey, item]));

  return rows.map((row) => {
    const outgoing = row.fromTicketId === ticketId;
    const target = outgoing ? row.toTicket : row.fromTicket;
    const targetInfo = {
      id: target.id,
      title: target.title,
      ref: ticketRef(board.ticketPrefix, target.number),
      archived: Boolean(target.archivedAt),
    };

    if (row.kind.startsWith(CUSTOM_KIND_PREFIX)) {
      const linkKey = row.kind.slice(CUSTOM_KIND_PREFIX.length);
      const linkType = linkTypeByKey.get(linkKey);
      const side: "outward" | "inward" =
        isSymmetricLinkType(linkType) || outgoing ? "outward" : "inward";
      return {
        direction: customTicketLinkDirection(linkKey, side),
        label: customLabelForSide(linkType, linkKey, side),
        linkTypeKey: linkKey,
        target: targetInfo,
      };
    }

    const kind = TicketLinkKind.parse(row.kind);
    const direction: TicketLinkDirection =
      kind === "related" || outgoing ? kind : kind === "parent" ? "child" : "blockedBy";
    const builtinKey = kind === "blocks" ? "blocks" : kind === "related" ? "relates_to" : undefined;
    const customLabel = builtinKey
      ? customizedBuiltinLabel(
          linkTypeByKey.get(builtinKey),
          builtinKey,
          kind === "related" || outgoing ? "outward" : "inward",
        )
      : undefined;
    return {
      direction,
      ...(customLabel ? { label: customLabel, linkTypeKey: builtinKey } : {}),
      target: targetInfo,
    };
  });
}

/** Caller holds the board lock, so concurrent edits cannot pass separate cycle checks. */
export async function changeTicketLink(
  tx: Prisma.TransactionClient,
  boardId: string,
  spaceId: string,
  input: ChangeTicketLink,
  replaceParent = true,
): Promise<boolean> {
  const { ticketId, targetId, remove } = input;
  const direction = normalizeDirection(input.direction);
  if (ticketId === targetId)
    throw new ClientError("BAD_REQUEST", "A ticket cannot link to itself.");

  const custom = parseCustomTicketLinkDirection(direction);
  if (custom) {
    const linkTypes = await loadSpaceTaskLinkTypes(tx, spaceId, { seedBuiltins: !remove });
    const linkType = linkTypes.find((item) => item.linkKey === custom.linkKey);
    if (!remove && !linkType) {
      throw new ClientError("BAD_REQUEST", "Unknown task link type.");
    }
    const symmetric = isSymmetricLinkType(linkType);
    const kind = `${CUSTOM_KIND_PREFIX}${custom.linkKey}`;
    const reversed = symmetric ? ticketId > targetId : custom.side === "inward";
    const fromTicketId = reversed ? targetId : ticketId;
    const toTicketId = reversed ? ticketId : targetId;
    const edge = { boardId, kind, fromTicketId, toTicketId };

    if (remove) {
      const primary = await tx.ticketLink.deleteMany({ where: edge });
      if (primary.count > 0) return true;
      if (!linkType) {
        const fallback = await tx.ticketLink.deleteMany({
          where: { boardId, kind, fromTicketId: toTicketId, toTicketId: fromTicketId },
        });
        return Boolean(fallback.count);
      }
      return false;
    }

    const key = { boardId_kind_fromTicketId_toTicketId: edge };
    if (await tx.ticketLink.findUnique({ where: key, select: { kind: true } })) return false;
    const tickets = await tx.ticket.count({
      where: { boardId, spaceId, id: { in: [fromTicketId, toTicketId] }, archivedAt: null },
    });
    if (tickets !== 2)
      throw new ClientError("NOT_FOUND", "Choose two active tickets from this space.");
    await tx.ticketLink.create({ data: edge });
    return true;
  }

  const reversed =
    direction === "child" ||
    direction === "blockedBy" ||
    (direction === "related" && ticketId > targetId);
  const kind = direction === "child" ? "parent" : direction === "blockedBy" ? "blocks" : direction;
  const fromTicketId = reversed ? targetId : ticketId;
  const toTicketId = reversed ? ticketId : targetId;
  const edge = { boardId, kind, fromTicketId, toTicketId };
  if (remove) return Boolean((await tx.ticketLink.deleteMany({ where: edge })).count);

  const key = { boardId_kind_fromTicketId_toTicketId: edge };
  if (await tx.ticketLink.findUnique({ where: key, select: { kind: true } })) return false;
  const tickets = await tx.ticket.count({
    where: { boardId, spaceId, id: { in: [fromTicketId, toTicketId] }, archivedAt: null },
  });
  if (tickets !== 2)
    throw new ClientError("NOT_FOUND", "Choose two active tickets from this space.");
  if (kind !== "related") {
    const [result] = await tx.$queryRaw<{ cyclic: boolean }[]>`
      WITH RECURSIVE reachable(id) AS (
        SELECT ${toTicketId}::text
        UNION
        SELECT links."toTicketId" FROM ticket_links AS links JOIN reachable
          ON links."fromTicketId" = reachable.id
        WHERE links."boardId" = ${boardId} AND links.kind = ${kind}
      )
      SELECT EXISTS (SELECT FROM reachable WHERE id = ${fromTicketId}) AS cyclic
    `;
    if (result?.cyclic) throw new ClientError("BAD_REQUEST", "This link would create a cycle.");
  }
  if (kind === "parent") {
    const previous = { boardId, kind, fromTicketId };
    if (replaceParent) await tx.ticketLink.deleteMany({ where: previous });
    else if (await tx.ticketLink.count({ where: previous })) return false;
  }
  await tx.ticketLink.create({ data: edge });
  return true;
}

export async function updateTicketLink(
  prisma: PrismaClient,
  spaceId: string,
  input: ChangeTicketLink,
) {
  const board = await ensureBoard(prisma, spaceId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM boards WHERE id = ${board.id} FOR UPDATE`;
    return changeTicketLink(tx, board.id, spaceId, input);
  });
}
