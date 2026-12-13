import type { Actor, OrgPriorityLevels } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { managedOrganizationId, runAsSystem } from "@rakazo/db";

/** Full 5-level priority scale ordered from lowest to highest urgency. */
export const TASK_PRIORITIES = ["lowest", "low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const FOUR_LEVEL_TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const FIVE_LEVEL_TASK_PRIORITIES = TASK_PRIORITIES;

export const TASK_PRIORITY_RANK: Record<TaskPriority, number> = {
  lowest: 0,
  low: 1,
  normal: 2,
  high: 3,
  urgent: 4,
};

const VALID_PRIORITIES = new Set<string>(TASK_PRIORITIES);

export function normalizeOrgPriorityLevels(value: number | null | undefined): OrgPriorityLevels {
  return value === 5 ? 5 : 4;
}

export function allowedPrioritiesForLevels(levels: OrgPriorityLevels): readonly TaskPriority[] {
  return levels === 5 ? FIVE_LEVEL_TASK_PRIORITIES : FOUR_LEVEL_TASK_PRIORITIES;
}

/**
 * Reads a stored ticket priority without collapsing legacy `lowest` rows to `normal`.
 * Unknown or blank legacy values fall back to `normal`.
 */
export function parseStoredTaskPriority(value: string | null | undefined): TaskPriority {
  if (typeof value !== "string") return "normal";
  const normalized = value.trim().toLowerCase();
  return VALID_PRIORITIES.has(normalized) ? (normalized as TaskPriority) : "normal";
}

export function isLegacyLowestPriority(
  storedPriority: string | null | undefined,
  priorityLevels: OrgPriorityLevels,
): boolean {
  return priorityLevels === 4 && parseStoredTaskPriority(storedPriority) === "lowest";
}

/**
 * Enforces 4-level vs 5-level priority rules on writes while preserving legacy `lowest` tickets.
 * In 4-level mode, new tickets and priority changes cannot select `lowest`, but editing another
 * field on an existing `lowest` ticket keeps its stored value intact until explicitly raised.
 */
export function assertPriorityAllowedForWrite(input: {
  priorityLevels: OrgPriorityLevels;
  nextPriority: string | null | undefined;
  currentPriority?: string | null;
  isCreate?: boolean;
}): TaskPriority | undefined {
  const { priorityLevels, nextPriority, currentPriority, isCreate = false } = input;
  if (nextPriority === undefined) {
    return isCreate ? "normal" : undefined;
  }
  if (nextPriority === null) {
    return "normal";
  }
  const normalized = nextPriority.trim().toLowerCase();
  if (!VALID_PRIORITIES.has(normalized)) {
    throw new ClientError(
      "BAD_REQUEST",
      `Priority must be one of ${allowedPrioritiesForLevels(priorityLevels).join(", ")}.`,
    );
  }
  const target = normalized as TaskPriority;
  if (priorityLevels === 5 || target !== "lowest") {
    return target;
  }
  const previous = currentPriority == null ? null : parseStoredTaskPriority(currentPriority);
  if (!isCreate && previous === "lowest") {
    return "lowest";
  }
  throw new ClientError(
    "BAD_REQUEST",
    "Lowest priority is unavailable when the organization uses 4 priority levels.",
  );
}

/** Deterministic priority ordering that keeps legacy `lowest` rows strictly below `low`. */
export function compareTaskPriority(
  left: string | null | undefined,
  right: string | null | undefined,
  direction: "asc" | "desc" = "desc",
): number {
  const diff =
    TASK_PRIORITY_RANK[parseStoredTaskPriority(left)] -
    TASK_PRIORITY_RANK[parseStoredTaskPriority(right)];
  return direction === "asc" ? diff : -diff;
}

/**
 * Filters tickets by priority across 4-level and 5-level scales.
 * In 4-level mode, legacy `lowest` tickets remain reachable both by explicit `lowest` filter and
 * (by default) under the `low` bucket so switching 5 -> 4 never hides existing tickets.
 */
export function matchesPriorityFilter(
  storedPriority: string | null | undefined,
  filterPriorities: readonly string[] | undefined,
  priorityLevels: OrgPriorityLevels,
  options: { includeLegacyLowestInLow?: boolean } = {},
): boolean {
  if (!filterPriorities?.length) return true;
  const normalizedFilter = new Set(filterPriorities.map((item) => item.trim().toLowerCase()));
  const stored = parseStoredTaskPriority(storedPriority);
  if (normalizedFilter.has(stored)) return true;
  const includeLegacyLowestInLow = options.includeLegacyLowestInLow ?? true;
  return (
    priorityLevels === 4 &&
    includeLegacyLowestInLow &&
    stored === "lowest" &&
    normalizedFilter.has("low")
  );
}

export async function readOrganizationPriorityLevels(
  prisma: Pick<PrismaClient, "space">,
  spaceId: string,
): Promise<OrgPriorityLevels> {
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: { organization: { select: { priorityLevels: true } } },
  });
  return normalizeOrgPriorityLevels(space?.organization.priorityLevels);
}

export async function validateTicketPriorityForSpace(
  prisma: Pick<PrismaClient, "space">,
  spaceId: string,
  input: {
    nextPriority: string | null | undefined;
    currentPriority?: string | null;
    isCreate?: boolean;
  },
): Promise<{ priorityLevels: OrgPriorityLevels; priority: TaskPriority | undefined }> {
  const priorityLevels = await readOrganizationPriorityLevels(prisma, spaceId);
  const priority = assertPriorityAllowedForWrite({
    priorityLevels,
    nextPriority: input.nextPriority,
    currentPriority: input.currentPriority,
    isCreate: input.isCreate,
  });
  return { priorityLevels, priority };
}

/**
 * Reports the impact of switching between 4-level and 5-level priority scales without mutating
 * legacy tickets. Switching 5 -> 4 keeps existing `lowest` tickets readable, sortable and intact.
 */
export async function inspectPriorityScaleSwitch(
  prisma: PrismaClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  targetLevels: OrgPriorityLevels,
) {
  const organizationId = await managedOrganizationId(prisma, actor);
  if (!organizationId) throw new ClientError("FORBIDDEN", "Organization admin required.");
  const [organization, legacyLowestTickets] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: { priorityLevels: true },
    }),
    runAsSystem("count legacy lowest-priority tickets in managed organization", () =>
      prisma.ticket.count({
        where: {
          space: { organizationId },
          archivedAt: null,
          priority: "lowest",
        },
      }),
    ),
  ]);
  if (!organization) throw new ClientError("NOT_FOUND", "Organization not found.");
  const currentLevels = normalizeOrgPriorityLevels(organization.priorityLevels);
  return {
    organizationId,
    currentLevels,
    targetLevels,
    allowedPriorities: [...allowedPrioritiesForLevels(targetLevels)],
    legacyLowestTickets,
    preservesLegacyData: true as const,
  };
}
