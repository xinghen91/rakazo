import type { SaveSpaceTaskSettings } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import {
  calendarDateInTimeZone,
  planAutoSprintCadence,
  planSprintTicketAutoInclusions,
} from "./sprint-cadence.js";
import { reconcileSpaceSprints, saveTicketPlan } from "./ticket-plans.js";

type StoredSprint = {
  id: string;
  spaceId: string;
  kind: "sprint" | "project";
  name: string;
  description: string | null;
  state: "planned" | "active" | "completed" | "canceled";
  startsOn: Date | null;
  endsOn: Date | null;
  sourceKey: string | null;
  archivedAt: Date | null;
};

type StoredTicket = {
  id: string;
  spaceId: string;
  number: number;
  sprintId: string | null;
  status: string;
  statusCategory: string | null;
  archivedAt: Date | null;
  triagePending: boolean;
  dueDate: Date | null;
};

type RecordedEvent = {
  ticketId: string;
  kind: string;
  metadata: Record<string, unknown>;
};

function sprintStore(initial: {
  settings: Partial<SaveSpaceTaskSettings>;
  sprints?: StoredSprint[];
  tickets?: StoredTicket[];
}) {
  const state = {
    settings: { ...DEFAULT_SPACE_TASK_SETTINGS, ...initial.settings },
    sprints: [...(initial.sprints ?? [])],
    tickets: [...(initial.tickets ?? [])],
    events: [] as RecordedEvent[],
  };

  const prisma = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const pending = {
        settings: structuredClone(state.settings),
        sprints: state.sprints.map((sprint) => ({
          ...sprint,
          startsOn: sprint.startsOn ? new Date(sprint.startsOn) : null,
          endsOn: sprint.endsOn ? new Date(sprint.endsOn) : null,
          archivedAt: sprint.archivedAt ? new Date(sprint.archivedAt) : null,
        })),
        tickets: state.tickets.map((ticket) => ({
          ...ticket,
          archivedAt: ticket.archivedAt ? new Date(ticket.archivedAt) : null,
          dueDate: ticket.dueDate ? new Date(ticket.dueDate) : null,
        })),
        events: structuredClone(state.events),
      };

      const tx = {
        $queryRaw: async () => [{ sprintEnabled: pending.settings.sprintEnabled }],
        spaceTaskSettings: {
          findUnique: async () => ({ spaceId: "space-1", ...pending.settings }),
        },
        ticketPlan: {
          findMany: async ({
            where,
          }: {
            where: {
              spaceId: string;
              kind?: string;
              archivedAt?: null;
              sourceKey?: { in: string[] };
            };
          }) =>
            pending.sprints.filter(
              (sprint) =>
                sprint.spaceId === where.spaceId &&
                (!where.kind || sprint.kind === where.kind) &&
                (where.archivedAt === undefined || sprint.archivedAt === null) &&
                (!where.sourceKey ||
                  (sprint.sourceKey && where.sourceKey.in.includes(sprint.sourceKey))),
            ),
          findFirst: async ({
            where,
          }: {
            where: { id: string; spaceId: string; kind?: string };
          }) => {
            const found = pending.sprints.find(
              (sprint) =>
                sprint.id === where.id &&
                sprint.spaceId === where.spaceId &&
                (!where.kind || sprint.kind === where.kind),
            );
            return found ? { ...found } : null;
          },
          create: async ({ data }: { data: Omit<StoredSprint, "id" | "archivedAt"> }) => {
            const row: StoredSprint = {
              ...data,
              id: `sprint-${pending.sprints.length + 1}`,
              archivedAt: null,
            };
            pending.sprints.push(row);
            return row;
          },
          createMany: async ({
            data,
            skipDuplicates,
          }: {
            data: Array<Omit<StoredSprint, "id" | "archivedAt">>;
            skipDuplicates?: boolean;
          }) => {
            let count = 0;
            for (const item of data) {
              const duplicate = pending.sprints.some(
                (existing) =>
                  existing.spaceId === item.spaceId &&
                  existing.sourceKey !== null &&
                  existing.sourceKey === item.sourceKey,
              );
              if (duplicate && skipDuplicates) continue;
              pending.sprints.push({
                ...item,
                id: `sprint-${pending.sprints.length + 1}`,
                archivedAt: null,
              });
              count += 1;
            }
            return { count };
          },
          updateMany: async ({
            where,
            data,
          }: {
            where: { spaceId: string; id?: string | { in: string[] }; kind?: string };
            data: Partial<StoredSprint>;
          }) => {
            let count = 0;
            for (const sprint of pending.sprints) {
              const idMatches =
                where.id === undefined
                  ? true
                  : typeof where.id === "string"
                    ? sprint.id === where.id
                    : where.id.in.includes(sprint.id);
              if (
                sprint.spaceId === where.spaceId &&
                idMatches &&
                (!where.kind || sprint.kind === where.kind)
              ) {
                Object.assign(sprint, data);
                count += 1;
              }
            }
            return { count };
          },
        },
        ticket: {
          findFirst: async ({ where }: { where: { id: string; spaceId: string } }) =>
            pending.tickets.find(
              (ticket) => ticket.id === where.id && ticket.spaceId === where.spaceId,
            ) ?? null,
          findMany: async ({
            where,
          }: {
            where: { spaceId: string; sprintId: string | null; archivedAt: null };
          }) =>
            pending.tickets
              .filter(
                (ticket) =>
                  ticket.spaceId === where.spaceId &&
                  ticket.sprintId === where.sprintId &&
                  ticket.archivedAt === null,
              )
              .map((ticket) => ({
                ...ticket,
                statusRow: ticket.statusCategory ? { category: ticket.statusCategory } : null,
              })),
          updateMany: async ({
            where,
            data,
          }: {
            where: {
              spaceId: string;
              sprintId?: string | null;
              id?: string | { in: string[] };
              archivedAt?: null;
            };
            data: Partial<StoredTicket>;
          }) => {
            let count = 0;
            for (const ticket of pending.tickets) {
              const idMatches =
                where.id === undefined
                  ? true
                  : typeof where.id === "string"
                    ? ticket.id === where.id
                    : where.id.in.includes(ticket.id);
              if (
                ticket.spaceId === where.spaceId &&
                idMatches &&
                (where.sprintId === undefined || ticket.sprintId === where.sprintId) &&
                (where.archivedAt === undefined || ticket.archivedAt === null)
              ) {
                Object.assign(ticket, data);
                count += 1;
              }
            }
            return { count };
          },
        },
        ticketEvent: {
          create: async ({ data }: { data: RecordedEvent }) => {
            pending.events.push({
              ticketId: data.ticketId,
              kind: data.kind,
              metadata: data.metadata,
            });
            return { id: `event-${pending.events.length}` };
          },
        },
      };

      const result = await work(tx);
      Object.assign(state, pending);
      return result;
    },
  } as unknown as PrismaClient;

  return { prisma, state };
}

describe("sprint automatic cadence, cooldown and timezone boundaries", () => {
  it("resolves calendar dates in the requested time zone and rejects invalid zones", () => {
    const instant = new Date("2026-01-18T17:00:00.000Z");
    expect(calendarDateInTimeZone(instant, "UTC")).toBe("2026-01-18");
    expect(calendarDateInTimeZone(instant, "Asia/Shanghai")).toBe("2026-01-19");
    expect(() => calendarDateInTimeZone(instant, "Mars/Olympus")).toThrow(
      expect.objectContaining({ kind: "BAD_REQUEST" }),
    );
  });

  it("generates an aligned active sprint plus upcoming sprints separated by cooldown days", () => {
    const plan = planAutoSprintCadence({
      settings: {
        ...DEFAULT_SPACE_TASK_SETTINGS,
        sprintEnabled: true,
        sprintMode: "auto",
        sprintLengthDays: 14,
        sprintCooldownDays: 7,
        sprintAutoCreate: 2,
        sprintStartWeekday: 1,
      },
      existingSprints: [],
      today: "2026-01-07",
    });

    expect(plan.inCooldown).toBe(false);
    expect(plan.create).toEqual([
      {
        name: "Sprint 1",
        state: "active",
        startsOn: "2026-01-05",
        endsOn: "2026-01-18",
        sourceKey: "auto-sprint:2026-01-05:2026-01-18",
      },
      {
        name: "Sprint 2",
        state: "planned",
        startsOn: "2026-01-26",
        endsOn: "2026-02-08",
        sourceKey: "auto-sprint:2026-01-26:2026-02-08",
      },
      {
        name: "Sprint 3",
        state: "planned",
        startsOn: "2026-02-16",
        endsOn: "2026-03-01",
        sourceKey: "auto-sprint:2026-02-16:2026-03-01",
      },
    ]);
  });

  it("enters cooldown between sprints without activating early and points rollover to the next planned sprint", () => {
    const plan = planAutoSprintCadence({
      settings: {
        ...DEFAULT_SPACE_TASK_SETTINGS,
        sprintEnabled: true,
        sprintMode: "auto",
        sprintLengthDays: 14,
        sprintCooldownDays: 7,
        sprintAutoCreate: 2,
        sprintStartWeekday: 1,
      },
      existingSprints: [
        {
          id: "sprint-1",
          name: "Sprint 1",
          state: "active",
          startsOn: "2026-01-05",
          endsOn: "2026-01-18",
          sourceKey: "auto-sprint:2026-01-05:2026-01-18",
        },
        {
          id: "sprint-2",
          name: "Sprint 2",
          state: "planned",
          startsOn: "2026-01-26",
          endsOn: "2026-02-08",
          sourceKey: "auto-sprint:2026-01-26:2026-02-08",
        },
      ],
      today: "2026-01-20",
    });

    expect(plan.inCooldown).toBe(true);
    expect(plan.cooldownStartsOn).toBe("2026-01-19");
    expect(plan.cooldownEndsOn).toBe("2026-01-25");
    expect(plan.completeIds).toEqual(["sprint-1"]);
    expect(plan.activateIds).toEqual([]);
    expect(plan.activeSprintKey).toBeNull();
    expect(plan.rolloverTargetKey).toBe("sprint-2");
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0]).toMatchObject({
      state: "planned",
      startsOn: "2026-02-16",
      endsOn: "2026-03-01",
    });
  });

  it("matches due dates only inside sprint windows and skips triage or cooldown gaps", () => {
    const assignments = planSprintTicketAutoInclusions({
      settings: {
        sprintAutoIncludeActive: true,
        sprintAutoIncludeCompleted: true,
        sprintAutoMatchDueDate: true,
      },
      sprints: [
        {
          id: "sprint-1",
          name: "Sprint 1",
          state: "active",
          startsOn: "2026-01-05",
          endsOn: "2026-01-18",
          sourceKey: null,
        },
        {
          id: "sprint-2",
          name: "Sprint 2",
          state: "planned",
          startsOn: "2026-01-26",
          endsOn: "2026-02-08",
          sourceKey: null,
        },
      ],
      activeSprintId: "sprint-1",
      tickets: [
        {
          id: "due-in-next",
          sprintId: null,
          status: "todo",
          statusCategory: "unstarted",
          archivedAt: null,
          dueDate: new Date("2026-01-28T00:00:00.000Z"),
        },
        {
          id: "due-in-cooldown",
          sprintId: null,
          status: "todo",
          statusCategory: "unstarted",
          archivedAt: null,
          dueDate: new Date("2026-01-21T00:00:00.000Z"),
        },
        {
          id: "active-work",
          sprintId: null,
          status: "doing",
          statusCategory: "started",
          archivedAt: null,
        },
        {
          id: "triage-work",
          sprintId: null,
          status: "doing",
          statusCategory: "triage",
          triagePending: true,
          archivedAt: null,
        },
        {
          id: "done-work",
          sprintId: null,
          status: "done",
          statusCategory: "completed",
          archivedAt: null,
        },
        {
          id: "canceled-work",
          sprintId: null,
          status: "closed",
          statusCategory: "canceled",
          archivedAt: null,
        },
      ],
    });

    expect(assignments).toEqual([
      { ticketId: "due-in-next", sprintId: "sprint-2", reason: "due_date" },
      { ticketId: "active-work", sprintId: "sprint-1", reason: "active_status" },
      { ticketId: "done-work", sprintId: "sprint-1", reason: "completed_status" },
    ]);
  });
});

describe("reconcileSpaceSprints and manual completion rollover", () => {
  it("rolls over unfinished tickets across cooldown boundary idempotently and preserves finished ones", async () => {
    const { prisma, state } = sprintStore({
      settings: {
        sprintEnabled: true,
        sprintMode: "auto",
        sprintLengthDays: 14,
        sprintCooldownDays: 7,
        sprintAutoCreate: 2,
        sprintStartWeekday: 1,
        sprintAutoIncludeActive: true,
        sprintAutoIncludeCompleted: false,
        sprintAutoMatchDueDate: true,
      },
      sprints: [
        {
          id: "sprint-1",
          spaceId: "space-1",
          kind: "sprint",
          name: "Sprint 1",
          description: null,
          state: "active",
          startsOn: new Date("2026-01-05T00:00:00.000Z"),
          endsOn: new Date("2026-01-18T00:00:00.000Z"),
          sourceKey: "auto-sprint:2026-01-05:2026-01-18",
          archivedAt: null,
        },
        {
          id: "sprint-2",
          spaceId: "space-1",
          kind: "sprint",
          name: "Sprint 2",
          description: null,
          state: "planned",
          startsOn: new Date("2026-01-26T00:00:00.000Z"),
          endsOn: new Date("2026-02-08T00:00:00.000Z"),
          sourceKey: "auto-sprint:2026-01-26:2026-02-08",
          archivedAt: null,
        },
      ],
      tickets: [
        {
          id: "t-open",
          spaceId: "space-1",
          number: 1,
          sprintId: "sprint-1",
          status: "doing",
          statusCategory: "started",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
        {
          id: "t-done",
          spaceId: "space-1",
          number: 2,
          sprintId: "sprint-1",
          status: "done",
          statusCategory: "completed",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
        {
          id: "t-canceled",
          spaceId: "space-1",
          number: 3,
          sprintId: "sprint-1",
          status: "closed",
          statusCategory: "canceled",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
        {
          id: "t-archived",
          spaceId: "space-1",
          number: 4,
          sprintId: "sprint-1",
          status: "todo",
          statusCategory: "unstarted",
          archivedAt: new Date("2026-01-10T00:00:00.000Z"),
          triagePending: false,
          dueDate: null,
        },
        {
          id: "t-unassigned-active",
          spaceId: "space-1",
          number: 5,
          sprintId: null,
          status: "doing",
          statusCategory: "started",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
      ],
    });

    const firstRun = await reconcileSpaceSprints(prisma, "space-1", {
      now: new Date("2026-01-18T17:00:00.000Z"),
      timeZone: "Asia/Shanghai",
    });

    expect(firstRun.today).toBe("2026-01-19");
    expect(firstRun.inCooldown).toBe(true);
    expect(firstRun.cooldownEndsOn).toBe("2026-01-25");
    expect(firstRun.activeSprintId).toBeNull();
    expect(firstRun.completedSprintIds).toEqual(["sprint-1"]);
    expect(firstRun.createdSprintIds).toHaveLength(1);
    expect(firstRun.rolledOver).toEqual([
      { ticketId: "t-open", fromSprintId: "sprint-1", toSprintId: "sprint-2" },
    ]);
    expect(firstRun.autoIncluded).toEqual([]);
    expect(state.tickets.find((ticket) => ticket.id === "t-open")?.sprintId).toBe("sprint-2");
    expect(state.tickets.find((ticket) => ticket.id === "t-done")?.sprintId).toBe("sprint-1");
    expect(state.tickets.find((ticket) => ticket.id === "t-canceled")?.sprintId).toBe("sprint-1");
    expect(state.tickets.find((ticket) => ticket.id === "t-archived")?.sprintId).toBe("sprint-1");
    expect(state.events).toEqual([
      {
        ticketId: "t-open",
        kind: "moved",
        metadata: { reason: "sprint_rollover", fromSprintId: "sprint-1", toSprintId: "sprint-2" },
      },
    ]);

    const secondRun = await reconcileSpaceSprints(prisma, "space-1", {
      now: new Date("2026-01-18T17:00:00.000Z"),
      timeZone: "Asia/Shanghai",
    });
    expect(secondRun.createdSprintIds).toEqual([]);
    expect(secondRun.rolledOver).toEqual([]);
    expect(state.events).toHaveLength(1);

    const afterCooldown = await reconcileSpaceSprints(prisma, "space-1", {
      now: new Date("2026-01-26T01:00:00.000Z"),
      timeZone: "Asia/Shanghai",
    });
    expect(afterCooldown.inCooldown).toBe(false);
    expect(afterCooldown.activeSprintId).toBe("sprint-2");
    expect(afterCooldown.activatedSprintIds).toEqual(["sprint-2"]);
    expect(afterCooldown.autoIncluded).toEqual([
      { ticketId: "t-unassigned-active", sprintId: "sprint-2", reason: "active_status" },
    ]);
  });

  it("rolls over unfinished tickets when saveTicketPlan manually marks a sprint completed", async () => {
    const { prisma, state } = sprintStore({
      settings: { sprintEnabled: true, sprintMode: "manual" },
      sprints: [
        {
          id: "sprint-1",
          spaceId: "space-1",
          kind: "sprint",
          name: "Sprint 1",
          description: null,
          state: "active",
          startsOn: new Date("2026-02-01T00:00:00.000Z"),
          endsOn: new Date("2026-02-14T00:00:00.000Z"),
          sourceKey: null,
          archivedAt: null,
        },
        {
          id: "sprint-2",
          spaceId: "space-1",
          kind: "sprint",
          name: "Sprint 2",
          description: null,
          state: "planned",
          startsOn: new Date("2026-02-15T00:00:00.000Z"),
          endsOn: new Date("2026-02-28T00:00:00.000Z"),
          sourceKey: null,
          archivedAt: null,
        },
      ],
      tickets: [
        {
          id: "t-leftover",
          spaceId: "space-1",
          number: 1,
          sprintId: "sprint-1",
          status: "review",
          statusCategory: "started",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
        {
          id: "t-finished",
          spaceId: "space-1",
          number: 2,
          sprintId: "sprint-1",
          status: "done",
          statusCategory: "completed",
          archivedAt: null,
          triagePending: false,
          dueDate: null,
        },
      ],
    });

    await saveTicketPlan(prisma, "space-1", {
      id: "sprint-1",
      kind: "sprint",
      name: "Sprint 1",
      description: null,
      state: "completed",
      startsOn: "2026-02-01",
      endsOn: "2026-02-14",
    });

    expect(state.tickets.find((ticket) => ticket.id === "t-leftover")?.sprintId).toBe("sprint-2");
    expect(state.tickets.find((ticket) => ticket.id === "t-finished")?.sprintId).toBe("sprint-1");
    expect(state.events).toHaveLength(1);
  });
});
