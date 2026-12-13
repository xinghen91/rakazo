import type { Actor } from "@rakazo/contracts";
import { customTicketLinkDirection } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { archiveLinkType } from "./task-config-links.js";
import { listTicketLinks, updateTicketLink } from "./ticket-links.js";

interface MockTicket {
  id: string;
  boardId: string;
  spaceId: string;
  number: number;
  title: string;
  archivedAt: Date | null;
}

interface MockTicketLink {
  boardId: string;
  kind: string;
  fromTicketId: string;
  toTicketId: string;
}

interface MockLinkType {
  id: string;
  organizationId: string;
  linkKey: string;
  name: string;
  outwardDescription: string;
  inwardDescription: string;
  isBuiltin: boolean;
  position: number;
}

function createFakeTicketLinksDb() {
  let seq = 1;
  const state = {
    organizationId: "org-1",
    spaceId: "space-1",
    board: { id: "board-1", spaceId: "space-1", ticketPrefix: "OPS" },
    tickets: [
      {
        id: "t-1",
        boardId: "board-1",
        spaceId: "space-1",
        number: 1,
        title: "Alpha",
        archivedAt: null,
      },
      {
        id: "t-2",
        boardId: "board-1",
        spaceId: "space-1",
        number: 2,
        title: "Beta",
        archivedAt: null,
      },
      {
        id: "t-3",
        boardId: "board-1",
        spaceId: "space-1",
        number: 3,
        title: "Gamma",
        archivedAt: null,
      },
    ] as MockTicket[],
    links: [] as MockTicketLink[],
    linkTypes: [] as MockLinkType[],
  };

  function hasCycle(boardId: string, kind: string, fromId: string, toId: string): boolean {
    const visited = new Set<string>([toId]);
    const queue = [toId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === fromId) return true;
      for (const link of state.links) {
        if (link.boardId === boardId && link.kind === kind && link.fromTicketId === current) {
          if (!visited.has(link.toTicketId)) {
            visited.add(link.toTicketId);
            queue.push(link.toTicketId);
          }
        }
      }
    }
    return false;
  }

  const prisma = {
    space: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === state.spaceId ? { organizationId: state.organizationId } : null,
    },
    spaceMember: {
      findFirst: async () => ({
        organizationId: state.organizationId,
        role: "owner",
        member: { role: "owner" },
      }),
    },
    member: {
      findFirst: async () => ({
        role: "owner",
      }),
    },
    board: {
      findUnique: async ({ where }: { where: { spaceId: string } }) =>
        where.spaceId === state.spaceId ? state.board : null,
    },
    taskLinkType: {
      findMany: async ({ where }: { where: { organizationId: string } }) =>
        state.linkTypes
          .filter((row) => row.organizationId === where.organizationId)
          .sort((a, b) => a.position - b.position),
      findFirst: async ({ where }: { where: { id?: string; organizationId: string } }) =>
        state.linkTypes.find(
          (row) =>
            row.organizationId === where.organizationId &&
            (where.id === undefined || row.id === where.id),
        ) ?? null,
      createMany: async ({ data }: { data: Array<Omit<MockLinkType, "id">> }) => {
        let count = 0;
        for (const item of data) {
          if (
            state.linkTypes.some(
              (row) => row.organizationId === item.organizationId && row.linkKey === item.linkKey,
            )
          ) {
            continue;
          }
          state.linkTypes.push({ id: `lt-${seq++}`, ...item });
          count += 1;
        }
        return { count };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const index = state.linkTypes.findIndex((row) => row.id === where.id);
        if (index >= 0) state.linkTypes.splice(index, 1);
      },
    },
    ticket: {
      count: async ({
        where,
      }: {
        where: { boardId: string; spaceId: string; id: { in: string[] }; archivedAt: null };
      }) =>
        state.tickets.filter(
          (t) =>
            t.boardId === where.boardId &&
            t.spaceId === where.spaceId &&
            where.id.in.includes(t.id) &&
            t.archivedAt === null,
        ).length,
    },
    ticketLink: {
      findMany: async ({
        where,
      }: {
        where: { boardId: string; OR: Array<{ fromTicketId?: string; toTicketId?: string }> };
      }) => {
        const fromId = where.OR[0]?.fromTicketId;
        const toId = where.OR[1]?.toTicketId;
        return state.links
          .filter(
            (row) =>
              row.boardId === where.boardId &&
              (row.fromTicketId === fromId || row.toTicketId === toId),
          )
          .sort(
            (a, b) =>
              a.kind.localeCompare(b.kind) ||
              a.fromTicketId.localeCompare(b.fromTicketId) ||
              a.toTicketId.localeCompare(b.toTicketId),
          )
          .map((row) => ({
            ...row,
            fromTicket: state.tickets.find((t) => t.id === row.fromTicketId)!,
            toTicket: state.tickets.find((t) => t.id === row.toTicketId)!,
          }));
      },
      findUnique: async ({
        where,
      }: {
        where: { boardId_kind_fromTicketId_toTicketId: MockTicketLink };
      }) => {
        const edge = where.boardId_kind_fromTicketId_toTicketId;
        return (
          state.links.find(
            (row) =>
              row.boardId === edge.boardId &&
              row.kind === edge.kind &&
              row.fromTicketId === edge.fromTicketId &&
              row.toTicketId === edge.toTicketId,
          ) ?? null
        );
      },
      count: async ({
        where,
      }: {
        where: {
          boardId?: string;
          kind?: string;
          fromTicketId?: string;
          board?: { space: { organizationId: string } };
        };
      }) =>
        state.links.filter(
          (row) =>
            (where.boardId === undefined || row.boardId === where.boardId) &&
            (where.kind === undefined || row.kind === where.kind) &&
            (where.fromTicketId === undefined || row.fromTicketId === where.fromTicketId) &&
            (where.board === undefined ||
              where.board.space.organizationId === state.organizationId),
        ).length,
      create: async ({ data }: { data: MockTicketLink }) => {
        state.links.push({ ...data });
        return data;
      },
      deleteMany: async ({ where }: { where: Partial<MockTicketLink> }) => {
        const before = state.links.length;
        state.links = state.links.filter(
          (row) =>
            !(
              (where.boardId === undefined || row.boardId === where.boardId) &&
              (where.kind === undefined || row.kind === where.kind) &&
              (where.fromTicketId === undefined || row.fromTicketId === where.fromTicketId) &&
              (where.toTicketId === undefined || row.toTicketId === where.toTicketId)
            ),
        );
        return { count: before - state.links.length };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("WITH RECURSIVE")) {
        const [toTicketId, boardId, kind, fromTicketId] = values as [
          string,
          string,
          string,
          string,
        ];
        return [{ cyclic: hasCycle(boardId, kind, fromTicketId, toTicketId) }];
      }
      return [];
    },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(prisma),
  } as unknown as PrismaClient;

  return { prisma, state };
}

describe("ticket links with task_link_types", () => {
  it("preserves built-in parent/child/blocks/blockedBy/related semantics, cycle detection, and single-parent replacement", async () => {
    const { prisma } = createFakeTicketLinksDb();

    // Parent / child + single-parent replacement.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-2",
        targetId: "t-1",
        direction: "parent",
      }),
    ).toBe(true);
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-2",
        targetId: "t-3",
        direction: "parent",
      }),
    ).toBe(true);
    expect(await listTicketLinks(prisma, "space-1", "t-2")).toEqual([
      { direction: "parent", target: { id: "t-3", title: "Gamma", ref: "OPS-3", archived: false } },
    ]);
    expect(await listTicketLinks(prisma, "space-1", "t-3")).toEqual([
      { direction: "child", target: { id: "t-2", title: "Beta", ref: "OPS-2", archived: false } },
    ]);

    // Cycle check on parent.
    await expect(
      updateTicketLink(prisma, "space-1", {
        ticketId: "t-3",
        targetId: "t-2",
        direction: "parent",
      }),
    ).rejects.toThrow("This link would create a cycle.");

    // Blocks / blockedBy + cycle check.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: "blocks",
      }),
    ).toBe(true);
    await expect(
      updateTicketLink(prisma, "space-1", {
        ticketId: "t-2",
        targetId: "t-1",
        direction: "blocks",
      }),
    ).rejects.toThrow("This link would create a cycle.");

    // Related symmetry + dedupe.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-2",
        targetId: "t-1",
        direction: "related",
      }),
    ).toBe(true);
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: "related",
      }),
    ).toBe(false);
  });

  it("supports seeded and custom organization task_link_types with outward/inward labels and symmetric deduplication", async () => {
    const { prisma, state } = createFakeTicketLinksDb();
    state.linkTypes.push(
      {
        id: "lt-custom-dep",
        organizationId: "org-1",
        linkKey: "depends_on",
        name: "依赖",
        outwardDescription: "依赖于",
        inwardDescription: "被依赖",
        isBuiltin: false,
        position: 10,
      },
      {
        id: "lt-custom-sym",
        organizationId: "org-1",
        linkKey: "same_epic",
        name: "同史诗",
        outwardDescription: "同史诗",
        inwardDescription: "同史诗",
        isBuiltin: false,
        position: 11,
      },
    );

    // Seeded org link type `duplicates` works immediately (auto-seeded) with directional labels.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: customTicketLinkDirection("duplicates", "outward"),
      }),
    ).toBe(true);
    expect(await listTicketLinks(prisma, "space-1", "t-1")).toEqual([
      {
        direction: "custom:duplicates:outward",
        label: "重复",
        linkTypeKey: "duplicates",
        target: { id: "t-2", title: "Beta", ref: "OPS-2", archived: false },
      },
    ]);
    expect(await listTicketLinks(prisma, "space-1", "t-2")).toEqual([
      {
        direction: "custom:duplicates:inward",
        label: "被重复",
        linkTypeKey: "duplicates",
        target: { id: "t-1", title: "Alpha", ref: "OPS-1", archived: false },
      },
    ]);

    // Custom asymmetric link type `depends_on` can be created and removed from either end.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-3",
        direction: customTicketLinkDirection("depends_on", "outward"),
      }),
    ).toBe(true);
    expect(await listTicketLinks(prisma, "space-1", "t-3")).toEqual([
      {
        direction: "custom:depends_on:inward",
        label: "被依赖",
        linkTypeKey: "depends_on",
        target: { id: "t-1", title: "Alpha", ref: "OPS-1", archived: false },
      },
    ]);
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-3",
        targetId: "t-1",
        direction: customTicketLinkDirection("depends_on", "inward"),
        remove: true,
      }),
    ).toBe(true);
    expect(await listTicketLinks(prisma, "space-1", "t-3")).toEqual([]);

    // Custom symmetric link type `same_epic` deduplicates reverse direction and removes cleanly.
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-2",
        targetId: "t-3",
        direction: customTicketLinkDirection("same_epic", "outward"),
      }),
    ).toBe(true);
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-3",
        targetId: "t-2",
        direction: customTicketLinkDirection("same_epic", "outward"),
      }),
    ).toBe(false);
    expect(await listTicketLinks(prisma, "space-1", "t-3")).toEqual([
      {
        direction: "custom:same_epic:outward",
        label: "同史诗",
        linkTypeKey: "same_epic",
        target: { id: "t-2", title: "Beta", ref: "OPS-2", archived: false },
      },
    ]);
  });

  it("rejects unknown custom link keys on create, reports affected count on archive, and allows unlinking archived types", async () => {
    const { prisma, state } = createFakeTicketLinksDb();
    state.linkTypes.push({
      id: "lt-custom-qa",
      organizationId: "org-1",
      linkKey: "verifies",
      name: "验证",
      outwardDescription: "验证",
      inwardDescription: "被验证",
      isBuiltin: false,
      position: 5,
    });

    await expect(
      updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: customTicketLinkDirection("nonexistent_type", "outward"),
      }),
    ).rejects.toThrow("Unknown task link type.");

    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: customTicketLinkDirection("verifies", "outward"),
      }),
    ).toBe(true);

    const actor: Actor = {
      spaceId: "space-1",
      userId: "owner-1",
      email: "owner@rakazo.test",
      isDeploymentOwner: false,
    };
    const archived = await archiveLinkType(prisma, actor, "lt-custom-qa");
    expect(archived).toEqual({ archived: true, affected: 1 });

    // Existing links remain readable with fallback label and can still be unlinked.
    expect(await listTicketLinks(prisma, "space-1", "t-1")).toEqual([
      {
        direction: "custom:verifies:outward",
        label: "verifies",
        linkTypeKey: "verifies",
        target: { id: "t-2", title: "Beta", ref: "OPS-2", archived: false },
      },
    ]);
    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: customTicketLinkDirection("verifies", "outward"),
        remove: true,
      }),
    ).toBe(true);
    expect(await listTicketLinks(prisma, "space-1", "t-1")).toEqual([]);
  });

  it("applies customized built-in blocks descriptions and normalizes custom:blocks/relates_to directions", async () => {
    const { prisma, state } = createFakeTicketLinksDb();
    state.linkTypes.push({
      id: "lt-blocks",
      organizationId: "org-1",
      linkKey: "blocks",
      name: "前置阻塞",
      outwardDescription: "前置阻塞",
      inwardDescription: "等待解锁",
      isBuiltin: true,
      position: 0,
    });

    expect(
      await updateTicketLink(prisma, "space-1", {
        ticketId: "t-1",
        targetId: "t-2",
        direction: customTicketLinkDirection("blocks", "outward"),
      }),
    ).toBe(true);
    expect(state.links).toEqual([
      { boardId: "board-1", kind: "blocks", fromTicketId: "t-1", toTicketId: "t-2" },
    ]);
    expect(await listTicketLinks(prisma, "space-1", "t-1")).toEqual([
      {
        direction: "blocks",
        label: "前置阻塞",
        linkTypeKey: "blocks",
        target: { id: "t-2", title: "Beta", ref: "OPS-2", archived: false },
      },
    ]);
    expect(await listTicketLinks(prisma, "space-1", "t-2")).toEqual([
      {
        direction: "blockedBy",
        label: "等待解锁",
        linkTypeKey: "blocks",
        target: { id: "t-1", title: "Alpha", ref: "OPS-1", archived: false },
      },
    ]);
  });
});
