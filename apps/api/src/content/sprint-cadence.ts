import type { SaveSpaceTaskSettings, TicketPlanState } from "@rakazo/contracts";
import { isTicketCompletedStatus, TicketStatusSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";

const DAY_MS = 86_400_000;
const TERMINAL_STATUS_CATEGORIES = new Set(["completed", "canceled", "duplicate"]);
const ACTIVE_TICKET_STATUSES = new Set(["doing", "review", "blocked"]);

export type SprintCadenceSettings = Pick<
  SaveSpaceTaskSettings,
  | "sprintEnabled"
  | "sprintMode"
  | "sprintLengthDays"
  | "sprintCooldownDays"
  | "sprintAutoCreate"
  | "sprintStartWeekday"
  | "sprintAutoIncludeActive"
  | "sprintAutoIncludeCompleted"
  | "sprintAutoMatchDueDate"
>;

export type ExistingSprintRow = {
  id: string;
  name: string;
  state: TicketPlanState;
  startsOn: string | null;
  endsOn: string | null;
  sourceKey: string | null;
};

export type PlannedAutoSprint = {
  name: string;
  state: "planned" | "active";
  startsOn: string;
  endsOn: string;
  sourceKey: string;
};

export type SprintCadencePlan = {
  today: string;
  inCooldown: boolean;
  cooldownStartsOn: string | null;
  cooldownEndsOn: string | null;
  activateIds: string[];
  completeIds: string[];
  create: PlannedAutoSprint[];
  activeSprintKey: string | null;
  rolloverTargetKey: string | null;
};

export type RolloverTicketCandidate = {
  id: string;
  sprintId: string | null;
  status: string;
  statusCategory?: string | null;
  archivedAt: Date | null;
  triagePending?: boolean;
  dueDate?: Date | null;
};

/** Converts an instant to a local `YYYY-MM-DD` calendar date in the requested IANA time zone. */
export function calendarDateInTimeZone(now: Date, timeZone = "UTC"): string {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    throw new ClientError("BAD_REQUEST", `Invalid time zone "${timeZone}".`);
  }
  const parts = formatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) {
    throw new ClientError("BAD_REQUEST", `Could not format date for time zone "${timeZone}".`);
  }
  return `${year}-${month}-${day}`;
}

export function calendarDateToUtcMidnight(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

export function addCalendarDays(isoDate: string, days: number): string {
  const baseMs = Date.parse(`${isoDate}T00:00:00.000Z`);
  return new Date(baseMs + days * DAY_MS).toISOString().slice(0, 10);
}

export function weekdayOfCalendarDate(isoDate: string): number {
  return calendarDateToUtcMidnight(isoDate).getUTCDay();
}

export function autoSprintSourceKey(startsOn: string, endsOn: string): string {
  return `auto-sprint:${startsOn}:${endsOn}`;
}

function sprintCoversDate(
  sprint: { startsOn: string | null; endsOn: string | null },
  date: string,
) {
  return Boolean(
    sprint.startsOn && sprint.endsOn && sprint.startsOn <= date && date <= sprint.endsOn,
  );
}

/**
 * Computes state transitions, cooldown status, and new auto-generated sprints for a space.
 * Deterministic: depends only on `settings`, `existingSprints`, and `today`.
 */
export function planAutoSprintCadence(input: {
  settings: SprintCadenceSettings;
  existingSprints: readonly ExistingSprintRow[];
  today: string;
}): SprintCadencePlan {
  const { settings, existingSprints, today } = input;
  const activeSprints = existingSprints
    .filter((sprint) => sprint.state !== "canceled")
    .sort((left, right) => {
      const leftStart = left.startsOn ?? "9999-12-31";
      const rightStart = right.startsOn ?? "9999-12-31";
      return leftStart.localeCompare(rightStart) || left.id.localeCompare(right.id);
    });

  const activateIds: string[] = [];
  const completeIds: string[] = [];
  const projected = activeSprints.map((sprint) => {
    let state = sprint.state;
    if (sprint.endsOn && sprint.endsOn < today && state !== "completed") {
      state = "completed";
      completeIds.push(sprint.id);
    } else if (sprintCoversDate(sprint, today) && state === "planned") {
      state = "active";
      activateIds.push(sprint.id);
    }
    return { ...sprint, state };
  });

  const currentActive = projected.find((sprint) => sprint.state === "active") ?? null;
  const datedSprints = projected.filter(
    (sprint): sprint is typeof sprint & { startsOn: string; endsOn: string } =>
      Boolean(sprint.startsOn && sprint.endsOn),
  );
  const latestEnded = [...datedSprints]
    .filter((sprint) => sprint.endsOn < today)
    .sort((left, right) => right.endsOn.localeCompare(left.endsOn))[0];

  let inCooldown = false;
  let cooldownStartsOn: string | null = null;
  let cooldownEndsOn: string | null = null;

  if (!currentActive && latestEnded && settings.sprintCooldownDays > 0) {
    const start = addCalendarDays(latestEnded.endsOn, 1);
    const end = addCalendarDays(latestEnded.endsOn, settings.sprintCooldownDays);
    if (today >= start && today <= end) {
      inCooldown = true;
      cooldownStartsOn = start;
      cooldownEndsOn = end;
    }
  }

  const create: PlannedAutoSprint[] = [];
  if (settings.sprintEnabled && settings.sprintMode === "auto") {
    const stride = settings.sprintLengthDays + settings.sprintCooldownDays;
    const existingKeys = new Set(
      existingSprints
        .map((sprint) => sprint.sourceKey)
        .filter((key): key is string => Boolean(key)),
    );
    let nextSequence = existingSprints.length + 1;

    let cursorStart: string;
    const latestDated = datedSprints.at(-1);
    if (latestDated) {
      cursorStart = addCalendarDays(latestDated.endsOn, 1 + settings.sprintCooldownDays);
      while (addCalendarDays(cursorStart, settings.sprintLengthDays - 1) < today) {
        cursorStart = addCalendarDays(cursorStart, stride);
      }
    } else {
      const delta = (weekdayOfCalendarDate(today) - settings.sprintStartWeekday + 7) % 7;
      let aligned = addCalendarDays(today, -delta);
      while (addCalendarDays(aligned, stride - 1) < today) {
        aligned = addCalendarDays(aligned, stride);
      }
      const alignedEnd = addCalendarDays(aligned, settings.sprintLengthDays - 1);
      if (today > alignedEnd && settings.sprintCooldownDays > 0) {
        inCooldown = true;
        cooldownStartsOn = addCalendarDays(alignedEnd, 1);
        cooldownEndsOn = addCalendarDays(alignedEnd, settings.sprintCooldownDays);
        cursorStart = addCalendarDays(aligned, stride);
      } else {
        cursorStart = aligned;
      }
    }

    const needsActive = !currentActive && !inCooldown && cursorStart <= today;
    let plannedUpcoming = projected.filter(
      (sprint) => sprint.state === "planned" && sprint.startsOn && sprint.startsOn > today,
    ).length;

    const targetUpcoming = settings.sprintAutoCreate;
    let safetyCounter = 0;
    while (
      (needsActive && create.every((item) => item.state !== "active")) ||
      plannedUpcoming < targetUpcoming
    ) {
      safetyCounter += 1;
      if (safetyCounter > 32) break;
      const startsOn = cursorStart;
      const endsOn = addCalendarDays(startsOn, settings.sprintLengthDays - 1);
      cursorStart = addCalendarDays(endsOn, 1 + settings.sprintCooldownDays);
      const sourceKey = autoSprintSourceKey(startsOn, endsOn);
      if (existingKeys.has(sourceKey)) continue;
      const coversToday = startsOn <= today && today <= endsOn;
      const state: "active" | "planned" = coversToday ? "active" : "planned";
      create.push({
        name: `Sprint ${nextSequence}`,
        state,
        startsOn,
        endsOn,
        sourceKey,
      });
      existingKeys.add(sourceKey);
      nextSequence += 1;
      if (state === "planned" && startsOn > today) {
        plannedUpcoming += 1;
      }
      if (!needsActive && plannedUpcoming >= targetUpcoming) break;
    }
  }

  const activeFromExisting = currentActive?.id ?? null;
  const activeFromCreate = create.find((item) => item.state === "active")?.sourceKey ?? null;
  const activeSprintKey = activeFromExisting ?? activeFromCreate;

  const upcomingExisting = projected
    .filter((sprint) => sprint.state === "planned" && (!sprint.startsOn || sprint.startsOn > today))
    .sort((left, right) =>
      (left.startsOn ?? "9999-12-31").localeCompare(right.startsOn ?? "9999-12-31"),
    );
  const upcomingCreated = create.filter((item) => item.state === "planned");

  const rolloverTargetKey =
    activeSprintKey ?? upcomingExisting[0]?.id ?? upcomingCreated[0]?.sourceKey ?? null;

  return {
    today,
    inCooldown,
    cooldownStartsOn,
    cooldownEndsOn,
    activateIds,
    completeIds,
    create,
    activeSprintKey,
    rolloverTargetKey,
  };
}

/** Returns true when a ticket is unfinished and eligible to roll over to the next sprint. */
export function isTicketUnfinishedForRollover(ticket: RolloverTicketCandidate): boolean {
  if (ticket.archivedAt) return false;
  const status = TicketStatusSchema.safeParse(ticket.status);
  if (status.success && isTicketCompletedStatus(status.data)) return false;
  if (ticket.statusCategory && TERMINAL_STATUS_CATEGORIES.has(ticket.statusCategory)) return false;
  return true;
}

/** Picks the next non-archived active or earliest planned sprint after `completedSprint`. */
export function selectRolloverTargetSprint(
  sprints: readonly ExistingSprintRow[],
  completedSprint: Pick<ExistingSprintRow, "id" | "endsOn">,
): ExistingSprintRow | null {
  const candidates = sprints.filter(
    (sprint) =>
      sprint.id !== completedSprint.id && (sprint.state === "active" || sprint.state === "planned"),
  );
  const active = candidates.find((sprint) => sprint.state === "active");
  if (active) return active;
  const afterEnd = candidates
    .filter(
      (sprint) =>
        !completedSprint.endsOn || !sprint.startsOn || sprint.startsOn > completedSprint.endsOn,
    )
    .sort((left, right) => {
      const leftStart = left.startsOn ?? "9999-12-31";
      const rightStart = right.startsOn ?? "9999-12-31";
      return leftStart.localeCompare(rightStart) || left.id.localeCompare(right.id);
    });
  return afterEnd[0] ?? null;
}

export type AutoSprintInclusionReason = "active_status" | "completed_status" | "due_date";

/**
 * Evaluates automatic sprint assignment rules for unassigned non-archived tickets:
 * - `sprintAutoMatchDueDate`: matches a ticket's due date into the sprint covering that day
 * - `sprintAutoIncludeActive`: assigns in-progress non-triage tickets to the current active sprint
 * - `sprintAutoIncludeCompleted`: assigns completed (`done`) tickets to the current active sprint
 */
export function planSprintTicketAutoInclusions(input: {
  settings: Pick<
    SprintCadenceSettings,
    "sprintAutoIncludeActive" | "sprintAutoIncludeCompleted" | "sprintAutoMatchDueDate"
  >;
  sprints: readonly ExistingSprintRow[];
  activeSprintId: string | null;
  tickets: readonly RolloverTicketCandidate[];
  timeZone?: string;
}): Array<{ ticketId: string; sprintId: string; reason: AutoSprintInclusionReason }> {
  const { settings, sprints, activeSprintId, tickets, timeZone = "UTC" } = input;
  const openDatedSprints = sprints
    .filter(
      (sprint): sprint is ExistingSprintRow & { startsOn: string; endsOn: string } =>
        (sprint.state === "active" || sprint.state === "planned") &&
        Boolean(sprint.startsOn && sprint.endsOn),
    )
    .sort((left, right) => left.startsOn.localeCompare(right.startsOn));

  const assignments: Array<{
    ticketId: string;
    sprintId: string;
    reason: AutoSprintInclusionReason;
  }> = [];

  for (const ticket of tickets) {
    if (ticket.archivedAt || ticket.sprintId !== null) continue;
    if (ticket.triagePending || ticket.statusCategory === "triage") continue;

    if (settings.sprintAutoMatchDueDate && ticket.dueDate) {
      const dueDay = calendarDateInTimeZone(ticket.dueDate, timeZone);
      const matched = openDatedSprints.find(
        (sprint) => sprint.startsOn <= dueDay && dueDay <= sprint.endsOn,
      );
      if (matched) {
        assignments.push({ ticketId: ticket.id, sprintId: matched.id, reason: "due_date" });
        continue;
      }
    }

    if (!activeSprintId) continue;

    const isActiveWork =
      ACTIVE_TICKET_STATUSES.has(ticket.status) || ticket.statusCategory === "started";
    if (settings.sprintAutoIncludeActive && isActiveWork) {
      assignments.push({
        ticketId: ticket.id,
        sprintId: activeSprintId,
        reason: "active_status",
      });
      continue;
    }

    const isCompletedWork = ticket.status === "done" || ticket.statusCategory === "completed";
    if (settings.sprintAutoIncludeCompleted && isCompletedWork) {
      assignments.push({
        ticketId: ticket.id,
        sprintId: activeSprintId,
        reason: "completed_status",
      });
    }
  }

  return assignments;
}
