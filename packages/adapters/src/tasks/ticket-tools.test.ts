import {
  TICKET_COMMENT_MAX_LENGTH,
  TICKET_DESCRIPTION_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
  taskStatusStageKey,
} from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { TOOL_RESULT_TEXT_LIMIT } from "../runtime/pi/pi-runtime-limits.js";
import {
  commentTicket,
  createTicket,
  getTicket,
  listBoardTickets,
  TICKET_COMMENT_INLINE_MAX_LENGTH,
  updateTicket,
} from "./ticket-tools.js";

const NOW = new Date("2026-01-01T00:00:00.000Z");

function board(overrides: Record<string, unknown> = {}) {
  return {
    id: "board-1",
    spaceId: "ws",
    name: "Personal",
    ticketPrefix: "RAK",
    nextNumber: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function boardSpace() {
  const row = board();
  return {
    board: {
      findUnique: vi.fn(async () => row),
      createMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...row, ...data })),
    },
    space: { findUnique: vi.fn(async () => ({ name: "Personal" })) },
  };
}

function ticket(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    boardId: "board-1",
    spaceId: "ws",
    number: 1,
    title: "Ticket",
    description: null,
    status: "todo",
    priority: null,
    assigneeBotId: "bot-1",
    assigneeGroupId: null,
    assigneeUserId: null,
    stageKey: null,
    statusId: null,
    space: { organizationId: "org" },
    board: { ticketPrefix: "RAK" },
    createdByBotId: null,
    createdByUserId: null,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

describe("ticket tools", () => {
  it("lists tickets strictly within the space and board", async () => {
    const findMany = vi.fn(async () => [ticket({ number: 1, status: "doing" })]);
    const prisma = {
      ...boardSpace(),
      ticket: { findMany },
    };

    const result = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      status: "doing",
    });

    expect(findMany).toHaveBeenCalledWith({
      where: { spaceId: "ws", boardId: "board-1", archivedAt: null, status: "doing" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 51,
    });
    expect(result).toEqual({ tickets: [expect.objectContaining({ ref: "RAK-1" })] });
  });

  it("leaves closed tickets out of an unfiltered list and shortens descriptions", async () => {
    const findMany = vi.fn(async () => [ticket({ number: 2, description: "x".repeat(500) })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "ws", boardId: "board-1", archivedAt: null, status: { not: "closed" } },
        take: 51,
      }),
    );
    const listed = (result as { tickets: { description: string }[] }).tickets[0]!;
    expect(listed.description).toHaveLength(200);
    expect(listed.description.endsWith("…")).toBe(true);
  });

  it("does not split an emoji when it shortens a description", async () => {
    const description = `${"x".repeat(198)}😀tail`;
    const findMany = vi.fn(async () => [ticket({ number: 2, description })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma, ticketBoardEnabled: true } as never, {
      spaceId: "ws",
    });

    const listed = (result as { tickets: { description: string }[] }).tickets[0]!;
    expect(listed.description).toBe(`${"x".repeat(198)}…`);
  });

  it("can list archived tickets regardless of whether their status is closed", async () => {
    const findMany = vi.fn(async () => [ticket({ status: "closed", archivedAt: NOW })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    await expect(
      listBoardTickets({ prisma } as never, { spaceId: "ws", archived: true }),
    ).resolves.toEqual({
      tickets: [expect.objectContaining({ status: "closed", archivedAt: NOW.toISOString() })],
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "ws", boardId: "board-1", archivedAt: { not: null } },
      }),
    );
  });

  it("pages older tickets with a cursor and rejects a bad one", async () => {
    const rows = Array.from({ length: 51 }, (_, index) =>
      ticket({
        id: `t${String(index).padStart(2, "0")}`,
        number: index + 1,
        createdAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const findMany = vi.fn(async (_query: unknown) => rows);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const first = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
    });
    expect(first).toEqual({
      tickets: expect.any(Array),
      nextCursor: expect.any(String),
    });
    const page = first as { tickets: { id: string }[]; nextCursor: string };
    expect(page.tickets).toHaveLength(50);
    expect(page.tickets[49]?.id).toBe("t49");

    await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      cursor: page.nextCursor,
    });
    expect(findMany.mock.calls[1]?.[0]).toEqual({
      where: {
        spaceId: "ws",
        boardId: "board-1",
        archivedAt: null,
        status: { not: "closed" },
        OR: [
          { createdAt: { lt: rows[49]!.createdAt } },
          { createdAt: rows[49]!.createdAt, id: { lt: "t49" } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 51,
    });

    const invalid = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      cursor: "not-a-cursor",
    });
    expect(invalid).toEqual({ error: "cursor is invalid." });
  });

  it("returns compact rows for scanning and omits board, space, and creator detail fields", async () => {
    const findMany = vi.fn(async () => [
      ticket({
        id: "t1",
        number: 1,
        title: "Ship release",
        description: "Short note",
        priority: "high",
        createdByBotId: "bot-creator",
        createdByUserId: "user-1",
        completedAt: NOW,
      }),
    ]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma } as never, { spaceId: "ws" });

    expect(result).toEqual({
      tickets: [
        {
          id: "t1",
          ref: "RAK-1",
          title: "Ship release",
          description: "Short note",
          status: "todo",
          priority: "high",
          assigneeBotId: "bot-1",
          updatedAt: NOW.toISOString(),
        },
      ],
    });
  });

  it("keeps every page within the tool result limit and walks all tickets via nextCursor", async () => {
    const allRows = Array.from({ length: 60 }, (_, index) =>
      ticket({
        id: `cma_ticket_${String(index).padStart(14, "0")}`,
        boardId: "cma_board_000000000000001",
        spaceId: "cma_space_000000000000001",
        number: index + 1,
        title: `Ticket ${index + 1}: ${'"'.repeat(40)}`,
        description: `${'"'.repeat(180)} detail ${index + 1}`,
        assigneeBotId: "cma_bot_00000000000000001",
        createdByBotId: "cma_bot_00000000000000002",
        createdByUserId: "cma_user_0000000000000001",
        createdAt: new Date(NOW.getTime() - index * 1000),
        updatedAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const findMany = vi.fn(
      async (query: {
        where: { OR?: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }] };
        take: number;
      }) => {
        const filtered = query.where.OR
          ? allRows.filter((row) => {
              const cursorTime = query.where.OR![0].createdAt.lt.getTime();
              const cursorId = query.where.OR![1].id.lt;
              return (
                row.createdAt.getTime() < cursorTime ||
                (row.createdAt.getTime() === cursorTime && row.id < cursorId)
              );
            })
          : allRows;
        return filtered.slice(0, query.take);
      },
    );
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const seenIds: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = (await listBoardTickets({ prisma } as never, {
        spaceId: "ws",
        cursor,
      })) as { tickets: { id: string }[]; nextCursor?: string };
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
      expect(page.tickets.length).toBeGreaterThan(0);
      seenIds.push(...page.tickets.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages <= 20);

    expect(cursor).toBeUndefined();
    expect(pages).toBeGreaterThan(2);
    expect(seenIds).toEqual(allRows.map((row) => row.id));
  });

  it("shortens oversized legacy titles without splitting emojis so pages stay within budget", async () => {
    const oversizedTitle = `${"x".repeat(TICKET_TITLE_MAX_LENGTH - 2)}😀tail`;
    const findMany = vi.fn(async () => [
      ticket({ id: "t1", number: 1, title: oversizedTitle }),
      ticket({ id: "t2", number: 2, title: "Next", createdAt: new Date(NOW.getTime() - 1000) }),
    ]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = (await listBoardTickets({ prisma } as never, { spaceId: "ws" })) as {
      tickets: { title: string }[];
    };

    expect(JSON.stringify(result).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(result.tickets[0]?.title).toBe(`${"x".repeat(TICKET_TITLE_MAX_LENGTH - 2)}…`);
    expect(result.tickets).toHaveLength(2);
  });

  it("falls back to ticket id as ref when an imported board prefix exceeds the tool result limit", async () => {
    const oversizedBoard = board({ ticketPrefix: "A".repeat(TOOL_RESULT_TEXT_LIMIT) });
    const rows = Array.from({ length: 52 }, (_, index) =>
      ticket({
        id: `t${String(index).padStart(2, "0")}`,
        number: index + 1,
        title: `Ticket ${index + 1}`,
        createdAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const prisma = {
      ...boardSpace(),
      board: {
        ...boardSpace().board,
        findUnique: vi.fn(async () => oversizedBoard),
      },
      ticket: { findMany: vi.fn(async () => rows.slice(0, 51)) },
    };

    const result = (await listBoardTickets({ prisma } as never, { spaceId: "ws" })) as {
      tickets: { id: string; ref: string }[];
      nextCursor?: string;
    };

    expect(JSON.stringify(result).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(result.tickets).toHaveLength(50);
    expect(result.tickets[0]).toMatchObject({ id: "t00", ref: "t00" });
    expect(result.tickets[49]).toMatchObject({ id: "t49", ref: "t49" });
    expect(result.nextCursor).toEqual(expect.any(String));
  });
});

function mutationDeps(initial = ticket()) {
  let current = initial;
  const changes = vi.fn(async (_change: { wakeAssignee: boolean }) => {});
  const events = vi.fn();
  let eventNumber = 0;
  const spaceBoard = boardSpace();
  const chatGroup = {
    findFirst: vi.fn(async () => ({
      leaderBotId: "leader",
      leaderConfirmed: true,
      members: [{ botId: "other" }, { botId: "leader" }],
    })),
  };
  const tx = {
    ...spaceBoard,
    board: {
      ...spaceBoard.board,
      update: vi.fn(async () => ({ nextNumber: 2 })),
    },
    chatGroup,
    ticketEvent: { create: vi.fn(async () => ({ id: `event-${++eventNumber}` })) },
    spaceMember: { findMany: vi.fn(async () => []) },
    run: { updateManyAndReturn: vi.fn(async () => []) },
    spaceTaskSettings: { findUnique: vi.fn().mockResolvedValue({ triageEnabled: true }) },
    ticketWorkflow: { findFirst: vi.fn().mockResolvedValue(null) },
    ticket: {
      findFirst: vi.fn(async () => current),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = ticket(data);
        return current;
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return current;
      }),
    },
    ticketAttachment: {
      count: vi.fn(async () => 0),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "att-1", ...data })),
    },
    ticketComment: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "comment-1",
        createdAt: NOW,
        updatedAt: NOW,
        authorBot: { name: "Planner" },
        authorUser: null,
        ...data,
      })),
    },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(" ");
      if (sql.includes("FROM chat_groups")) return [{ id: String(values[0] ?? "group-1") }];
      if (sql.includes("JOIN chat_group_members")) return [{ id: String(values[1] ?? "leader") }];
      return [];
    }),
  };
  const prisma = {
    ...spaceBoard,
    bot: { findFirst: vi.fn(async () => ({ id: "bot-2" })) },
    chatGroup,
    ticket: tx.ticket,
    ticketComment: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return {
    deps: { prisma, onTicketChange: changes, onTicketEvent: events } as never,
    prisma,
    tx,
    changes,
    events,
  };
}

function inspectionType() {
  const organizationId = "org";
  const statuses = [
    { id: "a", name: "首检", category: "started" },
    { id: "b", name: "复检", category: "started" },
    { id: "triage", name: "分拣", category: "triage" },
    { id: "ready", name: "就绪", category: "unstarted" },
    { id: "cancel", name: "取消", category: "canceled" },
    { id: "duplicate", name: "重复", category: "duplicate" },
  ];
  return {
    id: "inspection",
    spaceId: "ws",
    space: { organizationId },
    name: "质检",
    description: "",
    active: true,
    isDefault: true,
    defaultStage: taskStatusStageKey("a"),
    fields: [],
    stages: statuses.map(({ id, name, category }) => ({
      key: id === "b" ? "old_review" : taskStatusStageKey(id),
      name: id === "a" ? "初检" : name,
      category,
    })),
    statusTypes: statuses.map((status) => ({
      organizationId,
      status: { ...status, organizationId, archivedAt: null },
    })),
  };
}

describe("ticket mutations", () => {
  it("keeps Chinese stages distinct, including a legacy name, and clears the ID on detach", async () => {
    const { deps, tx, changes, events } = mutationDeps();
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    const first = taskStatusStageKey("a");
    const second = taskStatusStageKey("b");
    tx.ticketWorkflow.findFirst.mockResolvedValue(inspectionType());
    expect(
      await createTicket(deps, { ...input, title: "质检", ownerBotId: "bot-2" }),
    ).toMatchObject({
      ticket: { workflowId: "inspection", stageKey: first, statusId: "a", status: "doing" },
    });
    expect(await updateTicket(deps, { ...input, stageKey: second })).toMatchObject({
      ticket: { stageKey: "old_review", statusId: "b", status: "doing" },
    });
    expect(await updateTicket(deps, { ...input, status: "doing" })).toMatchObject({
      ticket: { stageKey: "old_review", statusId: "b" },
    });
    expect(events).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([true, false, false]);
    expect(await updateTicket(deps, { ...input, workflowId: null })).toMatchObject({
      ticket: { statusId: null },
    });
    expect(tx.ticket.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workflowId: null, stageKey: null, statusId: null }),
      }),
    );
  });

  it("repairs a missing ID on an old ticket without a transition or wake", async () => {
    const { deps, tx, changes, events } = mutationDeps(
      ticket({
        workflowId: "inspection",
        stageKey: "old_review",
        status: "doing",
      }),
    );
    tx.ticketWorkflow.findFirst.mockResolvedValue(inspectionType());
    expect(
      await updateTicket(deps, { spaceId: "ws", userId: "user-1", id: "t1", title: "新标题" }),
    ).toMatchObject({
      ticket: { statusId: "b", stageKey: "old_review" },
    });
    expect(events).not.toHaveBeenCalled();
    expect(changes.mock.calls[0]?.[0].wakeAssignee).toBe(false);
  });

  it("accepts a historic triage binding without its pending flag and wakes only on acceptance", async () => {
    const { deps, tx, changes } = mutationDeps(
      ticket({
        workflowId: "inspection",
        stageKey: taskStatusStageKey("triage"),
        statusId: "triage",
        statusRow: { category: "triage" },
        triagePending: false,
      }),
    );
    tx.ticketWorkflow.findFirst.mockResolvedValue(inspectionType());
    tx.ticket.update.mockImplementationOnce(async ({ data }) =>
      ticket({ ...data, statusRow: { category: "unstarted" } }),
    );
    const result = await updateTicket(deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      triage: "accept",
    });
    expect(result).toMatchObject({ ticket: { statusId: "ready", triagePending: false } });
    expect(changes.mock.calls[0]?.[0].wakeAssignee).toBe(true);
  });

  it("resolves a unique older alias to the workflow key and preserves an exact Chinese legacy key", async () => {
    const { deps, tx } = mutationDeps();
    const workflow = inspectionType();
    tx.ticketWorkflow.findFirst.mockResolvedValue({
      ...workflow,
      stages: workflow.stages.map((stage) =>
        stage.key === "old_review"
          ? { ...stage, key: "status_" }
          : stage.key === taskStatusStageKey("a")
            ? { ...stage, name: "First check" }
            : stage,
      ),
    });
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    expect(
      await createTicket(deps, { ...input, title: "测试", stageKey: "status_first_check" }),
    ).toMatchObject({
      ticket: { stageKey: taskStatusStageKey("a"), statusId: "a" },
    });
    expect(await updateTicket(deps, { ...input, stageKey: "status_" })).toMatchObject({
      ticket: { stageKey: "status_", statusId: "b" },
    });
  });

  it("keeps local workflow stages usable but refuses an unbound organization triage stage", async () => {
    const { deps, tx, changes } = mutationDeps();
    const local = { ...inspectionType(), defaultStage: "local", statusTypes: [] };
    const input = { spaceId: "ws", userId: "user-1", title: "本地任务", ownerBotId: "bot-2" };
    tx.ticketWorkflow.findFirst.mockResolvedValue({
      ...local,
      stages: [{ key: "local", name: "分拣", category: "triage" }],
    });
    expect(await createTicket(deps, input)).toHaveProperty("error");
    expect(changes).not.toHaveBeenCalled();
    tx.ticketWorkflow.findFirst.mockResolvedValue({
      ...local,
      stages: [{ key: "local", name: "检查", category: "review" }],
    });
    expect(await createTicket(deps, input)).toMatchObject({
      ticket: { statusId: null, stageKey: "local", status: "review" },
    });
  });

  it("refuses ambiguous aliases, missing and foreign bindings, archived statuses and category drift", async () => {
    const { deps, tx, changes } = mutationDeps();
    const ordinary = inspectionType();
    const binding = ordinary.statusTypes[0]!;
    const wrong = (patch: Record<string, unknown>) => ({
      ...ordinary,
      statusTypes: [
        { ...binding, status: { ...binding.status, ...patch } },
        ...ordinary.statusTypes.slice(1),
      ],
    });
    for (const [workflow, stageKey] of [
      [ordinary, "status_"],
      [ordinary, taskStatusStageKey("outside")],
      [{ ...ordinary, statusTypes: [] }, undefined],
      [wrong({ organizationId: "elsewhere" }), undefined],
      [wrong({ archivedAt: NOW }), undefined],
      [wrong({ category: "duplicate" }), undefined],
      [
        {
          ...ordinary,
          stages: ordinary.stages.map((stage) =>
            stage.category === "triage" ? { ...stage, category: "unstarted" } : stage,
          ),
        },
        undefined,
      ],
    ] as const) {
      tx.ticketWorkflow.findFirst.mockResolvedValue(workflow);
      expect(
        await createTicket(deps, { spaceId: "ws", userId: "user-1", title: "质检", stageKey }),
      ).toHaveProperty("error");
    }
    expect(tx.ticket.create).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
  });

  it("blocks explicit and workflow triage entry only for the configured space", async () => {
    const { deps, tx, changes } = mutationDeps();
    tx.spaceTaskSettings.findUnique.mockImplementation(async ({ where }) => ({
      triageEnabled: where.spaceId !== "ws",
    }));
    const actor = { spaceId: "ws", userId: "user-1" };
    const create = { ...actor, title: "Review", triagePending: true };
    const update = { ...actor, id: "t1" };
    const disabled = { error: "Triage is disabled in this space." };
    expect(await createTicket(deps, create)).toEqual(disabled);
    expect(await updateTicket(deps, { ...update, triage: "send" })).toEqual(disabled);
    const workflow = { ...inspectionType(), defaultStage: taskStatusStageKey("triage") };
    tx.ticketWorkflow.findFirst.mockResolvedValue(workflow);
    expect(await createTicket(deps, { ...actor, title: "Review" })).toEqual(disabled);
    expect(
      await updateTicket(deps, {
        ...update,
        workflowId: workflow.id,
        stageKey: workflow.defaultStage,
      }),
    ).toEqual(disabled);
    expect(tx.board.update).not.toHaveBeenCalled();
    expect(tx.ticket.update).not.toHaveBeenCalled();
    expect(tx.ticketEvent.create).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
    tx.ticketWorkflow.findFirst.mockResolvedValue(null);
    expect(await createTicket(deps, { ...create, spaceId: "other" })).toMatchObject({
      ticket: { triagePending: true },
    });
  });

  it("can archive a legacy pending stage and still wakes an ordinary assignment", async () => {
    const { deps, tx, changes } = mutationDeps(
      ticket({
        workflowId: "inspection",
        stageKey: taskStatusStageKey("triage"),
        triagePending: true,
      }),
    );
    tx.spaceTaskSettings.findUnique.mockResolvedValue({ triageEnabled: false });
    tx.ticketWorkflow.findFirst.mockResolvedValue(inspectionType());
    const actor = { spaceId: "ws", userId: "user-1" };
    expect(await updateTicket(deps, { ...actor, id: "t1", archived: true })).toMatchObject({
      ticket: { archivedAt: expect.any(String), triagePending: true },
    });
    expect(
      await createTicket(deps, { ...actor, title: "Review", ownerBotId: "bot-2" }),
    ).toMatchObject({
      ticket: { statusId: "a" },
    });
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([false, true]);
  });

  it("drains a disabled queue without snoozing or waking the assignee before acceptance", async () => {
    const { deps, tx, changes } = mutationDeps(
      ticket({ triagePending: true, triageSnoozedUntil: NOW }),
    );
    tx.spaceTaskSettings.findUnique.mockResolvedValue({ triageEnabled: false });
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    for (const triage of ["tomorrow", "nextWeek", "send"] as const) {
      expect(await updateTicket(deps, { ...input, triage })).toHaveProperty("error");
    }
    expect(await updateTicket(deps, { ...input, title: "Edited" })).toMatchObject({
      ticket: { triagePending: true },
    });
    expect(await updateTicket(deps, { ...input, triage: "accept" })).toMatchObject({
      ticket: { triagePending: false, triageSnoozedUntil: null },
    });
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([false, true]);
  });

  it("keeps triage pending until an explicit acceptance and blocks terminal transitions", async () => {
    const { deps, tx, changes } = mutationDeps();
    const workflow = inspectionType();
    const key = taskStatusStageKey;
    tx.ticketWorkflow.findFirst.mockResolvedValue({ ...workflow, defaultStage: key("triage") });
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    expect(
      await createTicket(deps, { ...input, title: "分拣", ownerBotId: "bot-2" }),
    ).toMatchObject({
      ticket: { triagePending: true, statusId: "triage", status: "todo" },
    });
    expect(await updateTicket(deps, { ...input, triage: "accept" })).toMatchObject({
      ticket: { triagePending: false, statusId: "ready", stageKey: key("ready") },
    });
    expect(await updateTicket(deps, { ...input, status: "closed" })).toHaveProperty("error");
    for (const statusId of ["cancel", "duplicate"]) {
      expect(await updateTicket(deps, { ...input, stageKey: key(statusId) })).toMatchObject({
        ticket: { statusId, status: "closed", completedAt: expect.any(String) },
      });
    }
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(tx.run.updateManyAndReturn).toHaveBeenCalledTimes(1);
  });

  it("uses the new type's binding when the same old stage key appears in both types", async () => {
    const { deps, tx } = mutationDeps(
      ticket({
        workflowId: "old",
        stageKey: "old_review",
        statusId: "old-status",
        status: "doing",
      }),
    );
    tx.ticketWorkflow.findFirst.mockResolvedValue(inspectionType());
    const result = await updateTicket(deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      workflowId: "inspection",
      stageKey: "old_review",
    });
    expect(result).toMatchObject({ ticket: { statusId: "b", stageKey: "old_review" } });
    expect(tx.ticketEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "status_changed",
          metadata: expect.objectContaining({
            fromStatusId: "old-status",
            toStatusId: "b",
          }),
        }),
      }),
    );
  });

  it("switches executors atomically and emits only actual changes", async () => {
    const { deps, changes, events } = mutationDeps();
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    await updateTicket(deps, { ...input, assigneeGroupId: "group-1" });
    await updateTicket(deps, {
      ...input,
      ownerGroupId: "group-1",
      title: "Renamed",
      status: "todo",
    });
    await updateTicket(deps, { ...input, ownerGroupId: "group-2" });
    await updateTicket(deps, { ...input, archived: true });
    await updateTicket(deps, { ...input, archived: false });
    await updateTicket(deps, { ...input, assigneeGroupId: null });
    await updateTicket(deps, { ...input, assigneeGroupId: "group-1", status: "doing" });
    await updateTicket(deps, { ...input, ownerBotId: "bot-2" });
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      true,
    ]);
    expect(changes.mock.calls[0]?.[0]).toMatchObject({
      assigneeBotId: null,
      assigneeGroupId: "group-1",
    });
    expect(changes.mock.calls[7]?.[0]).toMatchObject({
      assigneeBotId: "bot-2",
      assigneeGroupId: null,
    });
    expect(events.mock.calls.map(([event]) => event.kind)).toEqual([
      "assignee_changed",
      "assignee_changed",
      "assignee_changed",
      "status_changed",
      "assignee_changed",
      "assignee_changed",
    ]);
  });

  it("holds a crew assignment in triage until accepted and prevents a leader waking itself", async () => {
    const { deps, changes } = mutationDeps();
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    await createTicket(deps, {
      ...input,
      title: "Plan",
      assigneeGroupId: "crew",
      triagePending: true,
    });
    await updateTicket(deps, { ...input, triage: "accept" });
    await updateTicket(deps, { ...input, botId: "leader", assigneeGroupId: "other-crew" });
    await updateTicket(deps, { ...input, ownerBotId: "bot-2", status: "closed" });
    expect(changes.mock.calls.map(([change]) => change.wakeAssignee)).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it("archives and restores a ticket without changing its status or reference", async () => {
    const { deps } = mutationDeps();
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    const archived = await updateTicket(deps, { ...input, archived: true });
    expect(archived).toHaveProperty("ticket.archivedAt", expect.any(String));
    await expect(updateTicket(deps, { ...input, archived: false })).resolves.toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1", status: "todo", archivedAt: null }),
    });
  });

  it("wakes the existing assignee once when an archived ticket is restored", async () => {
    const { deps, changes } = mutationDeps(ticket({ archivedAt: NOW }));
    const restore = { spaceId: "ws", userId: "user-1", id: "t1", archived: false };

    await updateTicket(deps, restore);
    await updateTicket(deps, restore);

    expect(changes).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ assigneeBotId: "bot-1", wakeAssignee: true }),
    );
    expect(changes).toHaveBeenNthCalledWith(2, expect.objectContaining({ wakeAssignee: false }));
  });

  it("restores another member's archived ticket without waking that member's bot", async () => {
    const s = mutationDeps(ticket({ archivedAt: NOW }));
    s.prisma.bot.findFirst.mockResolvedValue(null as never);

    await expect(
      updateTicket(s.deps, { spaceId: "ws", userId: "user-2", id: "t1", archived: false }),
    ).resolves.toEqual({ ticket: expect.objectContaining({ archivedAt: null }) });

    expect(s.prisma.bot.findFirst).toHaveBeenCalledWith({
      where: { id: "bot-1", spaceId: "ws", userId: "user-2", archivedAt: null },
      select: { id: true },
    });
    expect(s.changes).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeBotId: "bot-1", wakeAssignee: false }),
    );
  });

  it.each([
    ["create", "title", TICKET_TITLE_MAX_LENGTH],
    ["create", "description", TICKET_DESCRIPTION_MAX_LENGTH],
    ["update", "title", TICKET_TITLE_MAX_LENGTH],
    ["update", "description", TICKET_DESCRIPTION_MAX_LENGTH],
    ["comment", "body", TICKET_COMMENT_MAX_LENGTH],
  ] as const)(
    "explains an oversized %s %s before database access",
    async (operation, field, limit) => {
      const s = mutationDeps();
      const value = "x".repeat(limit + 1);
      const input = { spaceId: "ws", userId: "user-1", botId: "bot-1", id: "t1" };
      const result =
        operation === "create"
          ? await createTicket(s.deps, { ...input, title: "Ship", [field]: value })
          : operation === "update"
            ? await updateTicket(s.deps, { ...input, [field]: value })
            : await commentTicket(s.deps, { ...input, body: value });

      expect(result).toHaveProperty("error", expect.stringContaining(field));
      expect(result).toHaveProperty("error", expect.stringContaining(String(limit)));
      expect(result).toHaveProperty("error", expect.not.stringContaining(value));
      expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
      expect(s.prisma.bot.findFirst).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
      expect(s.changes).not.toHaveBeenCalled();
    },
  );

  it("preserves complete values at the existing length limits", async () => {
    const s = mutationDeps();
    const title = "x".repeat(TICKET_TITLE_MAX_LENGTH);
    const description = "x".repeat(TICKET_DESCRIPTION_MAX_LENGTH);
    const body = "x".repeat(TICKET_COMMENT_MAX_LENGTH);
    const input = { spaceId: "ws", userId: "user-1", botId: "bot-1", id: "t1" };

    await expect(
      createTicket(s.deps, { ...input, title: ` ${title} `, description }),
    ).resolves.toHaveProperty("ticket.title", title);
    expect(s.tx.ticket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title, description }) }),
    );
    await expect(
      updateTicket(s.deps, { ...input, title: ` ${title} `, description }),
    ).resolves.toHaveProperty("ticket.description", description);
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title, description }) }),
    );
    // A comment at the limit is a document, so it lands as an attachment with a short summary.
    const long = await commentTicket(s.deps, { ...input, body: ` ${body} ` });
    expect(long).toHaveProperty("comment.body", expect.stringContaining("全文已作为附件"));
    expect(s.tx.ticketAttachment.create).toHaveBeenCalledTimes(1);
    const attached = s.tx.ticketAttachment.create.mock.calls[0]![0].data as {
      mimeType: string;
      content: Uint8Array;
    };
    expect(attached.mimeType).toBe("text/markdown");
    expect(Buffer.from(attached.content).toString("utf8")).toBe(body);
    const short = "x".repeat(TICKET_COMMENT_INLINE_MAX_LENGTH);
    await expect(commentTicket(s.deps, { ...input, body: short })).resolves.toHaveProperty(
      "comment.body",
      short,
    );
    expect(s.tx.ticketAttachment.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["title", " "],
    ["priority", "invalid-marker"],
    ["status", "invalid-marker"],
  ])("keeps invalid %s updates rejected with field-level feedback", async (field, value) => {
    const s = mutationDeps();
    const result = await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      [field]: value,
    });
    expect(result).toHaveProperty("error", expect.stringContaining(field));
    expect(result).toHaveProperty("error", expect.not.stringContaining("invalid-marker"));
    expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("uses public parameter names and keeps blank comments rejected", async () => {
    const s = mutationDeps();
    await expect(
      createTicket(s.deps, { spaceId: "ws", userId: "user-1", title: "Ship", ownerBotId: "" }),
    ).resolves.toHaveProperty("error", expect.stringContaining("ownerBotId"));
    const result = await commentTicket(s.deps, { spaceId: "ws", id: "", body: " " });
    expect(result).toHaveProperty("error", expect.stringContaining("id:"));
    expect(result).toHaveProperty("error", expect.stringContaining("body:"));
    expect(result).toHaveProperty("error", expect.not.stringContaining("ticketId"));
    expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("does not look up or wake a bot for an unassigned ticket", async () => {
    const { deps, changes, prisma } = mutationDeps();
    const result = await createTicket(deps, { spaceId: "ws", userId: "user-1", title: "Triage" });
    expect(result).toHaveProperty("ticket.assigneeBotId", null);
    expect(prisma.bot.findFirst).not.toHaveBeenCalled();
    expect(changes).toHaveBeenCalledOnce();
    expect(changes).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeBotId: null, wakeAssignee: false }),
    );
  });

  it("clears an existing assignee without waking a bot", async () => {
    const { deps, changes, prisma } = mutationDeps(ticket({ assigneeBotId: "bot-2" }));
    const result = await updateTicket(deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: null,
    });
    expect(result).toHaveProperty("ticket.assigneeBotId", null);
    expect(prisma.bot.findFirst).not.toHaveBeenCalled();
    expect(changes).toHaveBeenCalledOnce();
    expect(changes).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeBotId: null, wakeAssignee: false }),
    );
  });

  it("allocates a number and wakes the assigned bot once", async () => {
    const s = mutationDeps();
    const result = await createTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-1",
      userId: "user-1",
      title: "  Ship  ",
      ownerBotId: "bot-2",
    });
    expect(result).toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1", title: "Ship", assigneeBotId: "bot-2" }),
    });
    expect(s.tx.board.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { nextNumber: { increment: 1 } } }),
    );
    expect(s.changes).toHaveBeenCalledOnce();
    expect(s.changes).toHaveBeenCalledWith(expect.objectContaining({ wakeAssignee: true }));
  });
  it("wakes on an actual reassignment once, and never on status edits or repeated assignment", async () => {
    const s = mutationDeps();
    await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      status: "doing",
    });
    expect(s.changes).toHaveBeenCalledWith(
      expect.objectContaining({ wakeAssignee: true, assigneeBotId: "bot-2" }),
    );
    await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      status: "done",
    });
    expect(
      s.changes.mock.calls.map(([value]) => (value as { wakeAssignee: boolean }).wakeAssignee),
    ).toEqual([true, false]);
    expect(s.tx.ticket.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "done", completedAt: expect.any(Date) }),
      }),
    );
  });
  it("does not wake a bot creating or assigning a ticket to itself", async () => {
    const s = mutationDeps();
    await createTicket(s.deps, { spaceId: "ws", userId: "user-1", botId: "bot-1", title: "Ship" });
    await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      botId: "bot-2",
    });
    expect(s.changes.mock.calls.map(([value]) => value.wakeAssignee)).toEqual([false, false]);
  });
  it("comments without waking the owner", async () => {
    const s = mutationDeps();
    const result = await commentTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-1",
      id: "t1",
      body: " Ready ",
    });
    expect(result).toHaveProperty("comment.authorName", "Planner");
    expect(s.tx.ticketComment.create).toHaveBeenCalledWith({
      include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
      data: expect.objectContaining({ body: "Ready", ticketId: "t1" }),
    });
    expect(s.changes).toHaveBeenCalledWith(expect.objectContaining({ wakeAssignee: false }));
  });
  it("reads tickets with their comments", async () => {
    const s = mutationDeps();
    await expect(getTicket(s.deps, { spaceId: "ws", ref: "RAK-1" })).resolves.toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1" }),
      comments: [],
    });
    expect(s.prisma.ticket.findFirst).toHaveBeenCalledWith({
      where: { number: 1, spaceId: "ws", boardId: "board-1" },
    });
  });
  it("only assigns the acting user's own bots", async () => {
    const s = mutationDeps();
    s.prisma.bot.findFirst.mockResolvedValue(null as never);
    await expect(
      createTicket(s.deps, {
        spaceId: "ws",
        botId: "bot-1",
        userId: "user-1",
        title: "Ship",
        ownerBotId: "other-members-bot",
      }),
    ).resolves.toEqual({ error: "Unknown bot." });
    await expect(
      updateTicket(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        id: "t1",
        ownerBotId: "other-members-bot",
      }),
    ).resolves.toEqual({ error: "Unknown bot." });
    for (const [query] of s.prisma.bot.findFirst.mock.calls as unknown as [unknown][]) {
      expect(query).toEqual({
        where: { id: "other-members-bot", spaceId: "ws", userId: "user-1", archivedAt: null },
        select: { id: true },
      });
    }
    expect(s.prisma.bot.findFirst).toHaveBeenCalledTimes(2);
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });
  it("rejects invalid input and foreign owners before a write", async () => {
    const s = mutationDeps();
    await expect(
      createTicket(s.deps, { spaceId: "ws", userId: "user-1", botId: "bot-1", title: " " }),
    ).resolves.toHaveProperty("error");
    s.prisma.bot.findFirst.mockResolvedValueOnce(null as never);
    await expect(
      updateTicket(s.deps, { spaceId: "ws", userId: "user-1", id: "t1", ownerBotId: "foreign" }),
    ).resolves.toHaveProperty("error");
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });
});
