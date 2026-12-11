import type {
  AssignTicketPlanInput,
  SaveProjectSpacesInput,
  SaveTicketPlanInput,
  SprintBurnup,
  TicketPlan,
} from "@rakazo/contracts";
import { TICKET_COMPLETED_STATUSES, TicketPlanKind, TicketPlanState } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { ensureBoard, managedOrganizationId } from "@rakazo/db";

export async function listTicketPlans(
  prisma: PrismaClient,
  spaceId: string,
): Promise<TicketPlan[]> {
  const countable = { spaceId, archivedAt: null };
  const organizationId = await organizationIdOf(prisma, spaceId);
  const completed = { ...countable, status: { in: [...TICKET_COMPLETED_STATUSES] } };
  // A project's own counts span every space it gathers from, so its progress is not split
  // by which space the viewer is in.
  const projectCountable = { archivedAt: null, space: { organizationId } };
  const [plans, byProject, bySprint, projectSpaces, spaceNames] = await Promise.all([
    prisma.ticketPlan.findMany({
      where: { spaceId },
      orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { kind: "asc" }, { name: "asc" }],
      include: {
        _count: {
          select: {
            projectTickets: { where: countable },
            sprintTickets: { where: countable },
          },
        },
        projectSpaces: { select: { spaceId: true } },
      },
    }),
    prisma.ticket.groupBy({
      by: ["projectId"],
      where: { ...projectCountable, projectId: { not: null }, status: { in: [...TICKET_COMPLETED_STATUSES] } },
      _count: { _all: true },
    }),
    prisma.ticket.groupBy({
      by: ["sprintId"],
      where: { ...completed, sprintId: { not: null } },
      _count: { _all: true },
    }),
    prisma.ticket.groupBy({
      by: ["projectId", "spaceId"],
      where: { archivedAt: null, projectId: { not: null }, space: { organizationId } },
      _count: { _all: true },
    }),
    prisma.space.findMany({
      where: { organizationId },
      select: { id: true, name: true },
    }),
  ]);
  const completedCounts = new Map([
    ...byProject.flatMap((row) =>
      row.projectId ? [[row.projectId, row._count._all] as const] : [],
    ),
    ...bySprint.flatMap((row) =>
      row.sprintId ? [[row.sprintId, row._count._all] as const] : [],
    ),
  ]);
  const names = new Map(spaceNames.map((space) => [space.id, space.name]));
  const projectCounts = new Map<string, Map<string, number>>();
  for (const row of projectSpaces) {
    if (!row.projectId) continue;
    const bySpace = projectCounts.get(row.projectId) ?? new Map<string, number>();
    bySpace.set(row.spaceId, (bySpace.get(row.spaceId) ?? 0) + row._count._all);
    projectCounts.set(row.projectId, bySpace);
  }
  const memberships = new Map<string, string[]>();
  for (const row of plans.flatMap((plan) => plan.projectSpaces.map((item) => ({ plan, item })))) {
    memberships.set(row.plan.id, [...(memberships.get(row.plan.id) ?? []), row.item.spaceId]);
  }
  return plans.map((plan) => ({
    id: plan.id,
    kind: TicketPlanKind.parse(plan.kind),
    name: plan.name,
    description: plan.description,
    state: TicketPlanState.parse(plan.state),
    startsOn: plan.startsOn?.toISOString().slice(0, 10) ?? null,
    endsOn: plan.endsOn?.toISOString().slice(0, 10) ?? null,
    archivedAt: plan.archivedAt?.toISOString() ?? null,
    tickets:
      plan.kind === "project"
        ? [...(projectCounts.get(plan.id)?.values() ?? [])].reduce((sum, count) => sum + count, 0)
        : plan._count.sprintTickets,
    completed: completedCounts.get(plan.id) ?? 0,
    spaces:
      plan.kind === "project"
        ? (memberships.get(plan.id) ?? []).map((spaceId) => ({
            spaceId,
            name: names.get(spaceId) ?? spaceId,
            tickets: projectCounts.get(plan.id)?.get(spaceId) ?? 0,
          }))
        : [{ spaceId, name: names.get(spaceId) ?? spaceId, tickets: plan._count.sprintTickets }],
  }));
}

async function organizationIdOf(prisma: PrismaClient, spaceId: string) {
  const space = await prisma.space.findUnique({ where: { id: spaceId }, select: { organizationId: true } });
  return space?.organizationId ?? "";
}

export async function saveTicketPlan(
  prisma: PrismaClient,
  spaceId: string,
  input: SaveTicketPlanInput,
) {
  const { id, kind, archived, startsOn, endsOn, ...fields } = input;
  const data = {
    ...fields,
    startsOn: startsOn ? new Date(startsOn) : null,
    endsOn: endsOn ? new Date(endsOn) : null,
    ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
  };
  if (!id) {
    const row = await prisma.ticketPlan.create({ data: { ...data, spaceId, kind } });
    return { id: row.id };
  }
  const result = await prisma.ticketPlan.updateMany({ where: { id, spaceId, kind }, data });
  if (!result.count) throw new ClientError("NOT_FOUND", "Plan not found in this space.");
  return { id };
}

export async function assignTicketPlan(
  prisma: PrismaClient,
  spaceId: string,
  input: AssignTicketPlanInput,
) {
  const { id, kind, planId } = input;
  const board = await ensureBoard(prisma, spaceId);
  await prisma.$transaction(async (tx) => {
    if (planId) {
      // Hold the plan row through assignment so archiving cannot race this check.
      const [plan] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM ticket_plans
        WHERE id = ${planId} AND "spaceId" = ${spaceId} AND kind = ${kind} AND "archivedAt" IS NULL
        FOR UPDATE
      `;
      if (!plan) throw new ClientError("NOT_FOUND", "Active plan not found in this space.");
    }
    const result = await tx.ticket.updateMany({
      where: { id, boardId: board.id, spaceId },
      data: kind === "project" ? { projectId: planId } : { sprintId: planId },
    });
    if (!result.count) throw new ClientError("NOT_FOUND", "Ticket not found in this space.");
  });
}

/**
 * Choose which spaces a project gathers work from. The spaces must belong to the same
 * organization as the caller's, so a project never reaches into another company's work.
 */
export async function saveProjectSpaces(
  prisma: PrismaClient,
  actor: { spaceId: string; userId: string },
  input: SaveProjectSpacesInput,
) {
  const organizationId = await managedOrganizationId(prisma, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  const project = await prisma.ticketPlan.findFirst({
    where: { id: input.projectId, kind: "project", space: { organizationId } },
    select: { id: true },
  });
  if (!project) throw new ClientError("NOT_FOUND", "Project not found in this organization.");
  const spaces = await prisma.space.findMany({
    where: { id: { in: input.spaceIds }, organizationId },
    select: { id: true },
  });
  const known = new Set(spaces.map(({ id }) => id));
  if (input.spaceIds.some((id) => !known.has(id))) {
    throw new ClientError("BAD_REQUEST", "Choose spaces in this organization.");
  }
  await prisma.$transaction(async (tx) => {
    await tx.projectSpace.deleteMany({ where: { projectId: project.id } });
    await tx.projectSpace.createMany({
      data: [...new Set(input.spaceIds)].map((spaceId) => ({ projectId: project.id, spaceId })),
    });
  });
  return { saved: true as const };
}

const DAY_MS = 86_400_000;

/**
 * A sprint's burn-up by day. Work counts as done on the day its ticket completed, and the
 * scope is how many tickets were in the sprint that day, so scope changes mid-sprint show
 * as the line stepping up or down rather than the chart lying about the target.
 */
export async function sprintBurnup(
  prisma: PrismaClient,
  spaceId: string,
  sprintId: string,
): Promise<SprintBurnup> {
  const sprint = await prisma.ticketPlan.findFirst({
    where: { id: sprintId, spaceId, kind: "sprint" },
    select: { startsOn: true, endsOn: true },
  });
  if (!sprint) throw new ClientError("NOT_FOUND", "Sprint not found in this space.");
  const tickets = await prisma.ticket.findMany({
    where: { spaceId, sprintId, archivedAt: null },
    select: { createdAt: true, completedAt: true },
  });
  const today = new Date();
  const start = sprint.startsOn ?? earliest(tickets.map(({ createdAt }) => createdAt)) ?? today;
  const end = sprint.endsOn ?? today;
  const startDay = dayNumber(start);
  const endDay = Math.max(dayNumber(end), startDay);
  // A ticket counts toward scope from the day it was created, and as done from the day it completed.
  const scopeByDay = new Map<number, number>();
  const doneByDay = new Map<number, number>();
  for (const ticket of tickets) {
    const created = Math.max(dayNumber(ticket.createdAt), startDay);
    scopeByDay.set(created, (scopeByDay.get(created) ?? 0) + 1);
    if (ticket.completedAt) {
      const done = Math.max(dayNumber(ticket.completedAt), startDay);
      doneByDay.set(done, (doneByDay.get(done) ?? 0) + 1);
    }
  }
  let scope = 0;
  let done = 0;
  const points: SprintBurnup["points"] = [];
  for (let day = startDay; day <= endDay; day += 1) {
    scope += scopeByDay.get(day) ?? 0;
    done += doneByDay.get(day) ?? 0;
    points.push({ date: dayIso(day), completed: done, total: scope });
  }
  const last = points.at(-1);
  return {
    sprintId,
    points,
    completed: last?.completed ?? 0,
    total: last?.total ?? tickets.length,
    daysLeft: sprint.endsOn ? Math.max(dayNumber(sprint.endsOn) - dayNumber(today), 0) : null,
  };
}

/** Days since the epoch in UTC, so a chart's days line up with the sprint's date columns. */
function dayNumber(date: Date | string): number {
  const value = typeof date === "string" ? Date.parse(`${date}T00:00:00Z`) : date.getTime();
  return Math.floor(value / DAY_MS);
}

function dayIso(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function earliest(dates: readonly Date[]): Date | undefined {
  return dates.length ? new Date(Math.min(...dates.map((date) => date.getTime()))) : undefined;
}
