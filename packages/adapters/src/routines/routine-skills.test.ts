import type { SkillRecord } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { expect, it } from "vitest";
import { blockedRoutineSkill } from "./routine-skills.js";

const scope = { spaceId: "space", userId: "caller", botId: "bot", routineId: "routine" };
const skill: SkillRecord = {
  name: "Audit",
  description: "Review",
  source: "user",
  readOnly: false,
  content: "Current body",
};
const shared = { spaceId: scope.spaceId, archivedAt: null, conversationMode: "shared" };
const privateBot = { ...shared, conversationMode: "private" };
const routine = {
  id: scope.routineId,
  spaceId: scope.spaceId,
  botId: scope.botId,
  userId: "owner",
  memberUserId: null,
  bot: shared,
  thread: null,
  prompt: "/Audit",
};

// Apply the actual visibility predicate to a row, including nested relation filters.
function matches(row: unknown, filter: unknown): boolean {
  if (filter === null || typeof filter !== "object") return row === filter;
  return Object.entries(filter).every(([key, value]) => {
    if (key === "AND") return value.every((part: unknown) => matches(row, part));
    if (key === "OR") return value.some((part: unknown) => matches(row, part));
    if (key === "not") return !matches(row, value);
    return row !== null && typeof row === "object" && matches(Reflect.get(row, key), value);
  });
}

function blocked(
  row: object,
  catalog: SkillRecord[] = [skill],
  disabledBuiltinTools: string[] = [],
  clientNonce: string | null = "routine-run:caller:test",
) {
  const prisma = {
    routine: {
      findFirst: async ({ where }: { where: Prisma.RoutineWhereInput }) =>
        matches(row, where) ? row : null,
    },
  } as unknown as PrismaClient;
  return blockedRoutineSkill(
    prisma,
    { ...scope, clientNonce },
    "Use skill: Audit\n\nCurrent body",
    { disabledBuiltinTools },
    catalog,
  );
}

it("allows another member's shared routine only with the caller's current skill", async () => {
  expect(await blocked(routine)).toBe(false);
  expect(await blocked(routine, [])).toBe(true);
  expect(await blocked(routine, [{ ...skill, content: "Changed" }])).toBe(true);
  expect(await blocked(routine, [skill], ["skill_read"])).toBe(true);
});

it("never transfers a scheduled job to another owner or accepts a different caller's nonce", async () => {
  expect(await blocked(routine, [skill], [], null)).toBe(true);
  expect(await blocked(routine, [skill], [], "routine-run:owner:test")).toBe(true);
  expect(await blocked({ ...routine, userId: scope.userId }, [skill], [], null)).toBe(false);
});

it("keeps member routines private even if the Bot switches to shared before execution", async () => {
  const own = { ...routine, userId: scope.userId, memberUserId: scope.userId, bot: privateBot };
  expect(await blocked(own)).toBe(false);
  expect(await blocked({ ...own, bot: shared })).toBe(true);
  expect(await blocked({ ...own, memberUserId: "other" })).toBe(true);
});

it("rechecks owner and group visibility for a private Bot without a member binding", async () => {
  const row = { ...routine, bot: privateBot };
  expect(await blocked(row)).toBe(true);
  expect(await blocked({ ...row, userId: scope.userId })).toBe(false);
  expect(await blocked({ ...row, thread: { groupId: "group" } })).toBe(false);
});

it("requires the same routine, space and available Bot even for the owner", async () => {
  const own = { ...routine, userId: scope.userId };
  expect(await blocked({ ...own, id: "other" })).toBe(true);
  expect(await blocked({ ...own, spaceId: "other" })).toBe(true);
  expect(await blocked({ ...own, botId: "other" })).toBe(true);
  expect(await blocked({ ...own, bot: { ...shared, spaceId: "other" } })).toBe(true);
  expect(await blocked({ ...own, bot: { ...shared, archivedAt: new Date(0) } })).toBe(true);
});
