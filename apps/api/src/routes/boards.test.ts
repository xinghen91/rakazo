import { createRouterClient } from "@orpc/server";
import type { Actor, Ticket } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { boardsRoutes } from "./boards.js";
import { createRouterContext } from "./context.js";

const ticketToolMocks = vi.hoisted(() => ({
  createTicket: vi.fn(),
  updateTicket: vi.fn(),
  commentTicket: vi.fn(),
  summonTicket: vi.fn(),
}));

const sprintPlanMocks = vi.hoisted(() => ({
  reconcileSpaceSprints: vi.fn(),
}));

vi.mock("@rakazo/adapters", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rakazo/adapters")>();
  return {
    ...actual,
    createTicket: ticketToolMocks.createTicket,
    updateTicket: ticketToolMocks.updateTicket,
    commentTicket: ticketToolMocks.commentTicket,
    summonTicket: ticketToolMocks.summonTicket,
  };
});

vi.mock("../content/ticket-plans.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../content/ticket-plans.js")>();
  return {
    ...actual,
    reconcileSpaceSprints: sprintPlanMocks.reconcileSpaceSprints,
  };
});

vi.mock("../tasks/task-event-routines.js", () => ({
  wakeTaskEventRoutines: vi.fn(async () => undefined),
}));

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

function makeTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "ticket-1",
    boardId: "board-1",
    spaceId: actor.spaceId,
    number: 1,
    ref: "RAK-1",
    title: "Track priority",
    description: null,
    status: "todo",
    priority: "normal",
    assigneeBotId: null,
    assigneeGroupId: null,
    assigneeUserId: null,
    createdByBotId: null,
    createdByUserId: actor.userId,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    completedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

function setupBoardsClient(
  options: {
    priorityLevels?: 4 | 5;
    existingPriority?: string | null;
    actorOverride?: Actor | null;
    userLabs?: string[];
  } = {},
) {
  const priorityLevels = options.priorityLevels ?? 4;
  const notify = vi.fn(async () => undefined);
  const prisma = {
    space: {
      findUnique: vi.fn(async () => ({
        id: actor.spaceId,
        pausedAt: null,
        organization: { priorityLevels },
      })),
    },
    ticket: {
      findFirst: vi.fn(async () =>
        options.existingPriority === undefined ? null : { priority: options.existingPriority },
      ),
    },
  };
  const deps = {
    prisma,
    env: { deploymentLabs: [] },
    boardEvents: { notify },
    events: {},
  } as unknown as RouterDeps;
  const routes = boardsRoutes(createRouterContext(deps));
  const client = createRouterClient(routes, {
    context: {
      actor: options.actorOverride === undefined ? actor : options.actorOverride,
      spacePaused: false,
      userLabs: options.userLabs ?? ["board"],
    },
  });
  return { client, prisma, notify };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("boardsRoutes ticket priority validation", () => {
  it("rejects creating a lowest-priority ticket when the organization uses 4 levels", async () => {
    const { client } = setupBoardsClient({ priorityLevels: 4 });

    await expect(
      client.tickets.create({ title: "Low urgency cleanup", priority: "lowest" }),
    ).rejects.toMatchObject({
      kind: "BAD_REQUEST",
      message: "Lowest priority is unavailable when the organization uses 4 priority levels.",
    });
    expect(ticketToolMocks.createTicket).not.toHaveBeenCalled();
  });

  it("allows creating a lowest-priority ticket when the organization uses 5 levels", async () => {
    const { client } = setupBoardsClient({ priorityLevels: 5 });
    ticketToolMocks.createTicket.mockResolvedValue({
      ticket: makeTicket({ priority: "lowest" }),
    });

    const created = await client.tickets.create({
      title: "Low urgency cleanup",
      priority: "lowest",
    });
    expect(created.priority).toBe("lowest");
    expect(ticketToolMocks.createTicket).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        spaceId: actor.spaceId,
        priority: "lowest",
      }),
    );
  });

  it("blocks switching a normal ticket to lowest in 4-level mode but preserves legacy lowest tickets", async () => {
    const blocked = setupBoardsClient({ priorityLevels: 4, existingPriority: "normal" });
    await expect(
      blocked.client.tickets.update({ id: "ticket-1", priority: "lowest" }),
    ).rejects.toMatchObject({
      kind: "BAD_REQUEST",
      message: "Lowest priority is unavailable when the organization uses 4 priority levels.",
    });
    expect(ticketToolMocks.updateTicket).not.toHaveBeenCalled();

    const preserved = setupBoardsClient({ priorityLevels: 4, existingPriority: "lowest" });
    ticketToolMocks.updateTicket.mockResolvedValue({
      ticket: makeTicket({ priority: "lowest" }),
    });
    const saved = await preserved.client.tickets.update({ id: "ticket-1", priority: "lowest" });
    expect(saved.priority).toBe("lowest");
    expect(ticketToolMocks.updateTicket).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: "ticket-1",
        priority: "lowest",
      }),
    );

    const raised = setupBoardsClient({ priorityLevels: 4, existingPriority: "lowest" });
    ticketToolMocks.updateTicket.mockResolvedValue({
      ticket: makeTicket({ priority: "low" }),
    });
    const updated = await raised.client.tickets.update({ id: "ticket-1", priority: "low" });
    expect(updated.priority).toBe("low");
  });

  it("allows updating a ticket to lowest when the organization uses 5 levels", async () => {
    const { client } = setupBoardsClient({ priorityLevels: 5, existingPriority: "normal" });
    ticketToolMocks.updateTicket.mockResolvedValue({
      ticket: makeTicket({ priority: "lowest" }),
    });

    const updated = await client.tickets.update({ id: "ticket-1", priority: "lowest" });
    expect(updated.priority).toBe("lowest");
    expect(ticketToolMocks.updateTicket).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "ticket-1", priority: "lowest" }),
    );
  });
});

describe("boardsRoutes sprint reconciliation", () => {
  it("reconciles sprints for the actor's space and notifies board listeners only on changes", async () => {
    const { client, prisma, notify } = setupBoardsClient();
    sprintPlanMocks.reconcileSpaceSprints.mockResolvedValueOnce({
      enabled: true,
      mode: "auto",
      today: "2026-12-13",
      inCooldown: false,
      cooldownStartsOn: null,
      cooldownEndsOn: null,
      activeSprintId: "sprint-2",
      createdSprintIds: ["sprint-3"],
      activatedSprintIds: ["sprint-2"],
      completedSprintIds: ["sprint-1"],
      rolledOver: [{ ticketId: "ticket-1", fromSprintId: "sprint-1", toSprintId: "sprint-2" }],
      autoIncluded: [],
    });

    const first = await client.boards.sprints.reconcile({ timeZone: "Asia/Shanghai" });
    expect(first.rolledOver).toEqual([
      { ticketId: "ticket-1", fromSprintId: "sprint-1", toSprintId: "sprint-2" },
    ]);
    expect(sprintPlanMocks.reconcileSpaceSprints).toHaveBeenCalledWith(prisma, actor.spaceId, {
      timeZone: "Asia/Shanghai",
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(actor.spaceId);

    sprintPlanMocks.reconcileSpaceSprints.mockResolvedValueOnce({
      enabled: true,
      mode: "auto",
      today: "2026-12-13",
      inCooldown: false,
      cooldownStartsOn: null,
      cooldownEndsOn: null,
      activeSprintId: "sprint-2",
      createdSprintIds: [],
      activatedSprintIds: [],
      completedSprintIds: [],
      rolledOver: [],
      autoIncluded: [],
    });

    const second = await client.boards.sprints.reconcile();
    expect(second.rolledOver).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("requires authenticated space membership and board access for sprint reconciliation", async () => {
    const unauthenticated = setupBoardsClient({ actorOverride: null });
    await expect(unauthenticated.client.boards.sprints.reconcile()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    const withoutBoardLab = setupBoardsClient({ userLabs: [] });
    await expect(withoutBoardLab.client.boards.sprints.reconcile()).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(sprintPlanMocks.reconcileSpaceSprints).not.toHaveBeenCalled();
  });
});
