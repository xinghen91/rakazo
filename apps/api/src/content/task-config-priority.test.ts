import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  allowedPrioritiesForLevels,
  assertPriorityAllowedForWrite,
  compareTaskPriority,
  inspectPriorityScaleSwitch,
  isLegacyLowestPriority,
  matchesPriorityFilter,
  normalizeOrgPriorityLevels,
  parseStoredTaskPriority,
  validateTicketPriorityForSpace,
} from "./task-config-priority.js";

describe("4-level and 5-level priority scale constraints", () => {
  it("exposes 4 levels without lowest and 5 levels with lowest", () => {
    expect(normalizeOrgPriorityLevels(4)).toBe(4);
    expect(normalizeOrgPriorityLevels(5)).toBe(5);
    expect(normalizeOrgPriorityLevels(undefined)).toBe(4);
    expect(allowedPrioritiesForLevels(4)).toEqual(["low", "normal", "high", "urgent"]);
    expect(allowedPrioritiesForLevels(5)).toEqual(["lowest", "low", "normal", "high", "urgent"]);
  });

  it("allows lowest in 5-level mode and blocks assigning lowest in 4-level mode", () => {
    expect(
      assertPriorityAllowedForWrite({
        priorityLevels: 5,
        nextPriority: "lowest",
        isCreate: true,
      }),
    ).toBe("lowest");

    expect(() =>
      assertPriorityAllowedForWrite({
        priorityLevels: 4,
        nextPriority: "lowest",
        isCreate: true,
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    expect(() =>
      assertPriorityAllowedForWrite({
        priorityLevels: 4,
        nextPriority: "lowest",
        currentPriority: "low",
        isCreate: false,
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    expect(() =>
      assertPriorityAllowedForWrite({
        priorityLevels: 5,
        nextPriority: "blocker",
        isCreate: true,
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));
  });

  it("preserves legacy lowest tickets in 4-level mode across reads, edits, sorting and filtering", () => {
    expect(parseStoredTaskPriority("lowest")).toBe("lowest");
    expect(parseStoredTaskPriority(" LOWEST ")).toBe("lowest");
    expect(parseStoredTaskPriority("unknown")).toBe("normal");
    expect(isLegacyLowestPriority("lowest", 4)).toBe(true);
    expect(isLegacyLowestPriority("lowest", 5)).toBe(false);

    // Editing another field or re-sending unchanged lowest on a legacy ticket succeeds in 4-level mode.
    expect(
      assertPriorityAllowedForWrite({
        priorityLevels: 4,
        nextPriority: undefined,
        currentPriority: "lowest",
        isCreate: false,
      }),
    ).toBeUndefined();
    expect(
      assertPriorityAllowedForWrite({
        priorityLevels: 4,
        nextPriority: "lowest",
        currentPriority: "lowest",
        isCreate: false,
      }),
    ).toBe("lowest");
    // Raising a legacy lowest ticket into the 4-level set succeeds.
    expect(
      assertPriorityAllowedForWrite({
        priorityLevels: 4,
        nextPriority: "low",
        currentPriority: "lowest",
        isCreate: false,
      }),
    ).toBe("low");

    const sortedDesc = ["low", "lowest", "urgent", "normal", "high"].sort((left, right) =>
      compareTaskPriority(left, right, "desc"),
    );
    expect(sortedDesc).toEqual(["urgent", "high", "normal", "low", "lowest"]);
    const sortedAsc = [...sortedDesc].sort((left, right) =>
      compareTaskPriority(left, right, "asc"),
    );
    expect(sortedAsc).toEqual(["lowest", "low", "normal", "high", "urgent"]);

    // 4-level low filter keeps legacy lowest tickets reachable, while 5-level separates them.
    expect(matchesPriorityFilter("lowest", ["low"], 4)).toBe(true);
    expect(matchesPriorityFilter("lowest", ["lowest"], 4)).toBe(true);
    expect(matchesPriorityFilter("lowest", ["low"], 4, { includeLegacyLowestInLow: false })).toBe(
      false,
    );
    expect(matchesPriorityFilter("lowest", ["low"], 5)).toBe(false);
    expect(matchesPriorityFilter("lowest", ["lowest"], 5)).toBe(true);
  });

  it("reads organization priority policy for a space and inspects scale switches without mutating data", async () => {
    const ticketUpdate = vi.fn();
    const prisma = {
      space: {
        findUnique: vi.fn(async () => ({
          organizationId: "org-1",
          organization: { priorityLevels: 4 },
        })),
      },
      member: {
        findFirst: vi.fn(async ({ where }: { where: { userId: string } }) =>
          where.userId === "admin-1" ? { role: "owner" } : { role: "member" },
        ),
      },
      organization: {
        findUnique: vi.fn(async () => ({ priorityLevels: 5 })),
      },
      ticket: {
        count: vi.fn(async () => 3),
        updateMany: ticketUpdate,
      },
    } as unknown as PrismaClient;

    await expect(
      validateTicketPriorityForSpace(prisma, "space-1", {
        nextPriority: "lowest",
        isCreate: true,
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    await expect(
      validateTicketPriorityForSpace(prisma, "space-1", {
        nextPriority: "lowest",
        currentPriority: "lowest",
        isCreate: false,
      }),
    ).resolves.toEqual({ priorityLevels: 4, priority: "lowest" });

    await expect(
      inspectPriorityScaleSwitch(prisma, { spaceId: "space-1", userId: "member-1" }, 4),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    await expect(
      inspectPriorityScaleSwitch(prisma, { spaceId: "space-1", userId: "admin-1" }, 4),
    ).resolves.toEqual({
      organizationId: "org-1",
      currentLevels: 5,
      targetLevels: 4,
      allowedPriorities: ["low", "normal", "high", "urgent"],
      legacyLowestTickets: 3,
      preservesLegacyData: true,
    });
    expect(ticketUpdate).not.toHaveBeenCalled();
  });
});
