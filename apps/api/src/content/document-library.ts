import type {
  Actor,
  CreateDocumentItemInput,
  CreateDocumentLibraryInput,
  DocumentContent,
  DocumentItemDetail,
  DocumentItemKey,
  DocumentItemSummary,
  DocumentLibrarySummary,
  ImportDocumentItemsInput,
  ListDocumentItemsInput,
  UpdateDocumentItemInput,
  UpdateDocumentLibraryInput,
} from "@rakazo/contracts";
import {
  DOCUMENT_FILE_MAX_BYTES,
  DocumentItemKind,
  DocumentLibraryAccess,
} from "@rakazo/contracts";
import { ClientError, escapeSearchWildcards } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";

type ActorInLibrary = Pick<Actor, "spaceId" | "userId">;
type Db = Pick<Prisma.TransactionClient, "docLibrary" | "docItem" | "spaceMember" | "$queryRaw">;
const itemSelect = {
  id: true,
  libraryId: true,
  parentId: true,
  name: true,
  kind: true,
  updatedAt: true,
} as const;
type ItemRow = Prisma.DocItemGetPayload<{ select: typeof itemSelect }>;
type LibraryRow = Prisma.DocLibraryGetPayload<Record<string, never>>;
const PAGE_SIZE = 100;

const libraryVisibility = ({ spaceId, userId }: ActorInLibrary) => ({
  spaceId,
  OR: [{ privateOwnerId: null }, { privateOwnerId: userId }],
});

async function membership(prisma: Db, actor: ActorInLibrary, writing = false) {
  const { spaceId, userId } = actor;
  const member = writing
    ? (
        await prisma.$queryRaw<Array<{ role: string }>>`
        SELECT role FROM space_members WHERE "spaceId" = ${spaceId} AND "userId" = ${userId}
        FOR SHARE
      `
      )[0]
    : await prisma.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId, userId } },
        select: { role: true },
      });
  if (!member) throw new IsolationError();
  return member;
}

function summary(
  row: LibraryRow,
  actor: ActorInLibrary,
  member: { role: string },
): DocumentLibrarySummary {
  const access = DocumentLibraryAccess.parse(row.access);
  const canManage = row.privateOwnerId
    ? row.privateOwnerId === actor.userId
    : row.createdByUserId === actor.userId || member.role === "owner";
  return {
    id: row.id,
    name: row.name,
    scope: row.privateOwnerId ? "private" : "shared",
    access,
    canManage,
    canEdit: canManage || access === "members",
  };
}

async function requireLibrary(
  prisma: Db,
  actor: ActorInLibrary,
  libraryId: string,
  scope: "read" | "edit" | "manage",
) {
  const member = await membership(prisma, actor, scope !== "read");
  if (scope !== "read") {
    const owners = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM doc_libraries WHERE id = ${libraryId} AND "spaceId" = ${actor.spaceId}
      AND ("privateOwnerId" IS NULL OR "privateOwnerId" = ${actor.userId}) FOR UPDATE
    `;
    if (!owners.length) throw new IsolationError();
  }
  const row = await prisma.docLibrary.findFirst({
    where: { id: libraryId, ...libraryVisibility(actor) },
  });
  if (!row) throw new IsolationError();
  const access = summary(row, actor, member);
  if ((scope === "manage" && !access.canManage) || (scope === "edit" && !access.canEdit)) {
    throw new ClientError(
      "FORBIDDEN",
      "You do not have permission to update this document library.",
    );
  }
  return { row, member };
}

function itemSummary(row: ItemRow): DocumentItemSummary {
  return { ...row, kind: DocumentItemKind.parse(row.kind), updatedAt: row.updatedAt.toISOString() };
}

function storedContent(content: DocumentContent) {
  if (content.kind === "folder") return { kind: content.kind, body: null, mimeType: null };
  if (content.kind !== "file") return { kind: content.kind, body: content.text, mimeType: null };
  const bytes = Buffer.from(content.base64, "base64");
  if (
    !bytes.length ||
    bytes.length > DOCUMENT_FILE_MAX_BYTES ||
    bytes.toString("base64") !== content.base64
  ) {
    throw new ClientError("BAD_REQUEST", "The document file is invalid or exceeds 1 MB.");
  }
  return { kind: content.kind, body: content.base64, mimeType: content.mimeType };
}

export async function listDocumentLibraries(prisma: Db, actor: ActorInLibrary) {
  const member = await membership(prisma, actor);
  const rows = await prisma.docLibrary.findMany({
    where: libraryVisibility(actor),
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => summary(row, actor, member));
}

export function createDocumentLibrary(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: CreateDocumentLibraryInput,
) {
  return prisma.$transaction(async (tx) => {
    const member = await membership(tx, actor, true);
    const row = await tx.docLibrary.create({
      data: {
        spaceId: actor.spaceId,
        privateOwnerId: input.scope === "private" ? actor.userId : null,
        createdByUserId: actor.userId,
        name: input.name,
        access: input.scope === "private" ? "managers" : input.access,
      },
    });
    return summary(row, actor, member);
  });
}

export function updateDocumentLibrary(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: UpdateDocumentLibraryInput,
) {
  return prisma.$transaction(async (tx) => {
    const { row, member } = await requireLibrary(tx, actor, input.libraryId, "manage");
    const saved = await tx.docLibrary.update({
      where: { id: row.id },
      data: { name: input.name, access: row.privateOwnerId ? "managers" : input.access },
    });
    return summary(saved, actor, member);
  });
}

export function removeDocumentLibrary(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  libraryId: string,
) {
  return prisma.$transaction(async (tx) => {
    await requireLibrary(tx, actor, libraryId, "manage");
    await tx.docLibrary.delete({ where: { id: libraryId } });
  });
}

async function requireFolder(prisma: Db, libraryId: string, folderId: string) {
  const folder = await prisma.docItem.findFirst({
    where: { id: folderId, libraryId, kind: "folder" },
    select: itemSelect,
  });
  if (!folder)
    throw new ClientError("NOT_FOUND", "This folder does not exist in the document library.");
  return folder;
}

export function listDocumentItems(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: ListDocumentItemsInput,
) {
  return prisma.$transaction(async (tx) => {
    const { libraryId, parentId, query, after, onlyFolders } = input;
    await requireLibrary(tx, actor, libraryId, "read");
    const location = parentId ? await requireFolder(tx, libraryId, parentId) : null;
    const rows = await tx.docItem.findMany({
      where: {
        libraryId,
        ...(onlyFolders ? { kind: "folder" } : {}),
        ...(query
          ? { name: { contains: escapeSearchWildcards(query), mode: "insensitive" } }
          : onlyFolders
            ? {}
            : { parentId: parentId ?? null }),
        ...(after ? { id: { gt: after } } : {}),
      },
      select: itemSelect,
      orderBy: { id: "asc" },
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    return {
      items: page.map(itemSummary),
      location: location ? itemSummary(location) : null,
      next: rows.length > PAGE_SIZE ? page.at(-1)!.id : null,
    };
  });
}

export function getDocumentItem(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: DocumentItemKey,
): Promise<DocumentItemDetail> {
  return prisma.$transaction(async (tx) => {
    await requireLibrary(tx, actor, input.libraryId, "read");
    const row = await tx.docItem.findUnique({
      where: { libraryId_id: { libraryId: input.libraryId, id: input.itemId } },
      select: { ...itemSelect, body: true, mimeType: true },
    });
    if (!row) throw new IsolationError();
    const item = itemSummary(row);
    const { kind } = item;
    const content: DocumentContent =
      kind === "folder"
        ? { kind }
        : kind === "file"
          ? { kind, mimeType: row.mimeType!, base64: row.body! }
          : { kind, text: row.body! };
    return { ...item, content };
  });
}

export function createDocumentItem(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: CreateDocumentItemInput,
) {
  const content = storedContent(input.content);
  return prisma.$transaction(async (tx) => {
    await requireLibrary(tx, actor, input.libraryId, "edit");
    if (input.parentId) await requireFolder(tx, input.libraryId, input.parentId);
    const row = await tx.docItem.create({
      data: {
        ...content,
        spaceId: actor.spaceId,
        libraryId: input.libraryId,
        parentId: input.parentId,
        name: input.name,
      },
      select: itemSelect,
    });
    return itemSummary(row);
  });
}

export function updateDocumentItem(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: UpdateDocumentItemInput,
) {
  return prisma.$transaction(async (tx) => {
    const { libraryId, itemId, parentId, name } = input;
    await requireLibrary(tx, actor, libraryId, "edit");
    const where = { libraryId_id: { libraryId, id: itemId } };
    const row = await tx.docItem.findUnique({ where, select: { kind: true } });
    if (!row) throw new IsolationError();
    if (input.content && input.content.kind !== row.kind) {
      throw new ClientError("BAD_REQUEST", "The document type cannot change.");
    }
    if (parentId) {
      await requireFolder(tx, libraryId, parentId);
      const [result] = await tx.$queryRaw<Array<{ cyclic: boolean }>>`
        WITH RECURSIVE ancestors(id, "parentId") AS (
          SELECT id, "parentId" FROM doc_items WHERE "libraryId" = ${libraryId} AND id = ${parentId}
          UNION
          SELECT item.id, item."parentId" FROM doc_items item
          JOIN ancestors a ON a."parentId" = item.id WHERE item."libraryId" = ${libraryId}
        )
        SELECT EXISTS (SELECT FROM ancestors WHERE id = ${itemId}) AS cyclic
      `;
      if (result?.cyclic)
        throw new ClientError("BAD_REQUEST", "A folder cannot be moved inside itself.");
    }
    const saved = await tx.docItem.update({
      where: { id: itemId, libraryId },
      data: { name, parentId, ...(input.content && storedContent(input.content)) },
      select: itemSelect,
    });
    return itemSummary(saved);
  });
}

export function removeDocumentItem(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: DocumentItemKey,
) {
  return prisma.$transaction(async (tx) => {
    await requireLibrary(tx, actor, input.libraryId, "edit");
    const result = await tx.docItem.deleteMany({
      where: { id: input.itemId, libraryId: input.libraryId },
    });
    return result.count > 0;
  });
}

export function importDocumentItems(
  prisma: PrismaClient,
  actor: ActorInLibrary,
  input: ImportDocumentItemsInput,
) {
  const { libraryId, parentId, file } = input;
  const byKey = new Map(file.items.map((item) => [item.key, item]));
  const payloads = new Map(file.items.map((item) => [item.key, storedContent(item.content)]));
  return prisma.$transaction(async (tx) => {
    await requireLibrary(tx, actor, libraryId, "edit");
    if (parentId) await requireFolder(tx, libraryId, parentId);
    const existing = await tx.docItem.findMany({
      where: { libraryId, sourceKey: { in: [...byKey.keys()] } },
      select: { id: true, sourceKey: true, kind: true },
    });
    const saved = new Map(existing.map((row) => [row.sourceKey!, row]));
    let added = 0;
    async function add(key: string): Promise<string> {
      const item = byKey.get(key)!;
      const previous = saved.get(key);
      if (previous) {
        if (previous.kind !== item.content.kind) {
          throw new ClientError(
            "BAD_REQUEST",
            "A source key conflicts with an existing document type.",
          );
        }
        return previous.id;
      }
      const parent = item.parentKey ? await add(item.parentKey) : parentId;
      const row = await tx.docItem.create({
        data: {
          ...payloads.get(key)!,
          spaceId: actor.spaceId,
          libraryId,
          parentId: parent,
          name: item.name,
          sourceKey: key,
        },
        select: { id: true, sourceKey: true, kind: true },
      });
      saved.set(key, row);
      added++;
      return row.id;
    }
    for (const key of byKey.keys()) await add(key);
    return { added, skipped: existing.length };
  });
}
