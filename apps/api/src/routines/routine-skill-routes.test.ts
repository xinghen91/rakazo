import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { currentDbContext } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router-test-support.js";

const actor: Actor = {
  spaceId: "space",
  userId: "caller",
  email: "caller@example.test",
  isDeploymentOwner: false,
};

function fixture() {
  const disabled = new Set<string>();
  const granted = new Set(["a"]);
  const tasks: { botId: string; userId: string; prompt: string }[] = [];
  const runs: { id: string; clientNonce: string; thread: { groupId: null } }[] = [];
  const routines = [
    { id: "daily", botId: "a", prompt: "Run @Audit then report" },
    { id: "forced", botId: "a", prompt: "/Audit" },
    { id: "weekly", botId: "b", prompt: "Run @Audit then report" },
    { id: "builtin", botId: "b", prompt: "Use skill: Rakazo" },
  ];
  const skill = {
    id: "audit",
    name: "Audit",
    description: "Review",
    source: "user",
    content: "PRIVATE_AUDIT_BODY",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    availableIn: [],
  };
  type Selection = {
    spaceId: string;
    userId: string;
    NOT: { OR: { bindings?: { some: { botId: string } } }[] };
  };
  const findSkills = vi.fn(async ({ where }: { where: { policies?: { none: Selection } } }) => {
    expect(currentDbContext()).toEqual({ kind: "tenant", spaceId: "space", userId: "caller" });
    const scope = where.policies?.none;
    // An unfiltered management query sees the document regardless of its Bot assignment.
    if (!scope || scope.userId !== actor.userId || scope.spaceId !== actor.spaceId) return [skill];
    const target = scope.NOT.OR.find((rule) => rule.bindings)?.bindings?.some.botId;
    return target && granted.has(target) ? [skill] : [];
  });
  const prisma = {
    space: { findFirst: async () => null },
    user: { findUnique: async () => ({ hiddenBuiltinSkills: [] }) },
    routine: {
      findFirst: async ({ where }: { where: { id: string; spaceId: string } }) => {
        const row = routines.find((item) => item.id === where.id);
        return row && where.spaceId === actor.spaceId
          ? { ...row, userId: actor.userId, spaceId: actor.spaceId, threadId: null }
          : null;
      },
      findUnique: async () => ({ modelProvider: null, modelId: null, thinkingLevel: null }),
    },
    bot: {
      findFirst: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        thread: { id: `thread-${where.id}` },
        disabledBuiltinTools: disabled.has(where.id) ? ["skill_read"] : [],
      }),
    },
    agentSkill: { findMany: findSkills },
    thread: { findUnique: async () => ({ bot: { conversationMode: "shared" } }) },
    task: {
      create: async ({ data }: { data: (typeof tasks)[number] }) => {
        tasks.push(data);
        return { id: `task-${tasks.length}` };
      },
    },
    run: {
      findFirst: async ({ where }: { where: { clientNonce: string } }) =>
        runs.find((run) => run.clientNonce === where.clientNonce) ?? null,
      findMany: async ({ where }: { where: { clientNonce: { in: string[] } } }) =>
        runs.filter((run) => where.clientNonce.in.includes(run.clientNonce)),
      create: async ({ data }: { data: { clientNonce: string } }) => {
        const run = { ...data, id: `run-${runs.length}`, thread: { groupId: null } };
        runs.push(run);
        return run;
      },
    },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  };
  const enqueue = vi.fn(async () => undefined);
  const client = createRouterClient(
    createRouter({
      prisma,
      jobs: { enqueue },
      env: { sandboxProvider: "fake" },
    } as unknown as RouterDeps),
    { context: { actor } },
  );
  return { client, disabled, granted, tasks, findSkills, enqueue };
}

it("rechecks the target Bot on manual runs, including revocation, disable and re-enable", async () => {
  const { client, disabled, granted, tasks, findSkills } = fixture();
  const run = (routineId: string) => client.routines.testRun({ routineId });
  await run("daily");
  await run("weekly");
  expect(tasks[0]?.prompt).toContain("PRIVATE_AUDIT_BODY");
  expect(tasks[1]?.prompt).toBe("Run @Audit then report");
  granted.clear();
  await run("forced");
  expect(tasks[2]?.prompt).toBe("/Audit");
  granted.add("a");
  disabled.add("a");
  disabled.add("b");
  findSkills.mockClear();
  await run("forced");
  await run("builtin");
  expect(findSkills).not.toHaveBeenCalled();
  expect(tasks[3]?.prompt).toBe("/Audit");
  expect(tasks[4]?.prompt).toBe("Use skill: Rakazo");
  disabled.clear();
  await run("forced");
  await run("builtin");
  expect(tasks[5]?.prompt).toContain("PRIVATE_AUDIT_BODY");
  expect(tasks[6]?.prompt).toContain("Use skill: Rakazo\n\n");
});

it("isolates each mentioned Bot from the chat Bot and replays the submission only once", async () => {
  const { client, tasks, disabled, findSkills, enqueue } = fixture();
  const input = {
    botId: "chat",
    clientNonce: "mention",
    routineIds: ["weekly", "daily", "forced", "daily"],
  };
  const receipt = await client.threads.sendWithRoutines(input);
  expect(receipt.routineRunIds).toHaveLength(3);
  expect(tasks.map((task) => task.botId)).toEqual(["b", "a", "a"]);
  expect(tasks[0]?.prompt).toBe("Run @Audit then report");
  expect(tasks[1]?.prompt).toContain("PRIVATE_AUDIT_BODY");
  expect(tasks[2]?.prompt).toContain("PRIVATE_AUDIT_BODY");
  expect(findSkills).toHaveBeenCalledTimes(2);
  disabled.add("a");
  await expect(client.threads.sendWithRoutines(input)).resolves.toEqual(receipt);
  expect(tasks).toHaveLength(3);
  expect(enqueue).toHaveBeenCalledTimes(3);
  findSkills.mockClear();
  await client.threads.sendWithRoutines({ ...input, clientNonce: "next" });
  expect(tasks.slice(3).map((task) => task.prompt)).toEqual([
    "Run @Audit then report",
    "Run @Audit then report",
    "/Audit",
  ]);
  expect(findSkills).toHaveBeenCalledOnce();
});

it("writes and queues nothing if a mentioned routine is inaccessible or its skill lookup fails", async () => {
  const { client, tasks, enqueue, findSkills } = fixture();
  const send = (id: string) =>
    client.threads.sendWithRoutines({
      botId: "chat",
      clientNonce: "batch",
      routineIds: ["daily", id],
    });
  await expect(send("missing")).rejects.toThrow();
  expect(findSkills).not.toHaveBeenCalled();
  findSkills.mockRejectedValueOnce(new Error("catalog unavailable"));
  await expect(send("weekly")).rejects.toThrow("catalog unavailable");
  expect(tasks).toEqual([]);
  expect(enqueue).not.toHaveBeenCalled();
});
