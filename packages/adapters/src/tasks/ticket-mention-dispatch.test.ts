import { describe, expect, it, vi } from "vitest";

const createTicketMock = vi.hoisted(() => vi.fn());
const wakeTicketAssigneeMock = vi.hoisted(() => vi.fn(async () => {}));
const ensureBoardMock = vi.hoisted(() => vi.fn(async () => ({ id: "board-1" })));

vi.mock("./ticket-tools.js", () => ({ createTicket: createTicketMock }));
vi.mock("./ticket-wake.js", () => ({ wakeTicketAssignee: wakeTicketAssigneeMock }));
vi.mock("@rakazo/db", () => ({ ensureBoard: ensureBoardMock }));

import { dispatchMentionedWork } from "./ticket-mention-dispatch.js";

type PrismaMock = ReturnType<typeof buildPrisma>;

function buildPrisma(existing: unknown = null, cyclic = false) {
  const ticketLinkCreate = vi.fn(async () => ({}));
  const prisma = {
    ticket: {
      findFirst: vi.fn(async () => existing),
      findMany: vi.fn(async () => [{ id: "parent-1" }]),
    },
    ticketLink: {
      findFirst: vi.fn(async () => null),
      create: ticketLinkCreate,
    },
    $queryRaw: vi.fn(async () => [{ cyclic }]),
    ticketLinkCreate,
  };
  return prisma;
}

describe("dispatchMentionedWork", () => {
  it("creates a ticket and wakes a named bot at once", async () => {
    createTicketMock.mockResolvedValueOnce({
      ticket: { id: "ticket-1", ref: "RAK-1" },
    });
    const result = await dispatchMentionedWork({
      prisma: buildPrisma() as never,
      jobs: { enqueue: vi.fn() } as never,
      spaceId: "space-1",
      userId: "user-1",
      text: "@规划助手 请整理一份需求清单",
      targets: [{ kind: "bot", id: "bot-1", name: "规划助手" }],
      source: { threadId: "thread-1", kind: "chat" },
    });

    expect(result.created).toEqual([
      { id: "ticket-1", ref: "RAK-1", kind: "bot", assigneeId: "bot-1" },
    ]);
    expect(wakeTicketAssigneeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ticketId: "ticket-1", botId: "bot-1" }),
    );
  });

  it("creates a to-do for a named person without waking a run", async () => {
    createTicketMock.mockResolvedValueOnce({
      ticket: { id: "ticket-2", ref: "RAK-2" },
    });
    await dispatchMentionedWork({
      prisma: buildPrisma() as never,
      jobs: { enqueue: vi.fn() } as never,
      spaceId: "1",
      userId: "u",
      text: "@张三 请审阅合同文档",
      targets: [{ kind: "member", id: "user-2", name: "张三" }],
      source: { kind: "chat", threadId: "t" },
    });

    expect(createTicketMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ assigneeUserId: "user-2" }),
    );
    expect(wakeTicketAssigneeMock).not.toHaveBeenCalled();
  });

  it("does not create the same mention ticket twice", async () => {
    const existing = { id: "ticket-9", number: 9, board: { ticketPrefix: "RAK" } };
    const prisma = buildPrisma(existing);
    const result = await dispatchMentionedWork({
      prisma: prisma as never,
      jobs: {} as never,
      spaceId: "1",
      userId: "u",
      text: "@张三 请审阅合同文档",
      targets: [{ kind: "member", id: "user-2", name: "张三" }],
      source: { kind: "chat", threadId: "t" },
    });
    expect(createTicketMock).not.toHaveBeenCalled();
    expect(result.created).toEqual([
      { id: "ticket-9", ref: "RAK-9", kind: "member", assigneeId: "user-2" },
    ]);
  });

  it("links a ticket born from a comment to its source ticket as the parent", async () => {
    createTicketMock.mockResolvedValueOnce({
      ticket: { id: "ticket-27", ref: "RAK-27" },
    });
    const prisma = buildPrisma();
    await dispatchMentionedWork({
      prisma: prisma as never,
      jobs: {} as never,
      spaceId: "space-1",
      userId: "u",
      text: "@演示用户 请在周五前完成本任务的立项章程初稿",
      targets: [{ kind: "member", id: "user-2", name: "演示用户" }],
      source: { kind: "ticket_comment", ticketId: "ticket-1" },
    });

    expect(prisma.ticketLinkCreate).toHaveBeenCalledWith({
      data: {
        boardId: "board-1",
        kind: "parent",
        fromTicketId: "ticket-1",
        toTicketId: "ticket-27",
      },
    });
  });

  it("does not link when the source ticket is already a descendant of the new ticket", async () => {
    createTicketMock.mockResolvedValueOnce({
      ticket: { id: "ticket-27", ref: "RAK-27" },
    });
    const prisma = buildPrisma(null, true);
    await dispatchMentionedWork({
      prisma: prisma as never,
      jobs: {} as never,
      spaceId: "space-1",
      userId: "u",
      text: "@演示用户 请在周五前完成本任务的立项章程初稿",
      targets: [{ kind: "member", id: "user-2", name: "演示用户" }],
      source: { kind: "ticket_comment", ticketId: "ticket-1" },
    });

    expect(prisma.ticketLinkCreate).not.toHaveBeenCalled();
  });
});
