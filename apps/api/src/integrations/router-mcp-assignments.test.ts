import type { Actor, BotMcpServer } from "@rakazo/contracts";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { appHandler, handle } from "../router-test-support.js";

const actor: Actor = {
  userId: "member",
  spaceId: "space",
  email: "member@example.test",
  isDeploymentOwner: false,
};
const botId = "reader";
const stock = { serverId: "inventory", allowAllTools: false, allowedTools: ["stock"] };
const other = { serverId: "catalog", allowAllTools: false, allowedTools: ["view"] };
const edited = { ...other, allowedTools: [] };

function fixture(initial = [stock, other]) {
  let serial = 0;
  const row = (grant: typeof stock) => ({
    ...grant,
    id: `grant-${++serial}`,
    botId,
    userId: actor.userId,
    spaceId: actor.spaceId,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  let rows = initial.map(row);
  const deleteMany = vi.fn(async ({ where }: { where: { id?: { in: string[] } } }) => {
    const before = rows.length;
    rows = rows.filter((item) => where.id && !where.id.in.includes(item.id));
    return { count: before - rows.length };
  });
  const createMany = vi.fn(async ({ data }: { data: (typeof stock)[] }) => {
    rows.push(...data.map(row));
  });
  const prisma = {
    bot: {
      findFirst: async ({ where }: { where: { id: string; spaceId: string } }) =>
        where.id === botId && where.spaceId === actor.spaceId ? { id: botId } : null,
    },
    mcpServer: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        [stock, other]
          .filter((item) => where.id.in.includes(item.serverId))
          .map(({ serverId }) => ({ id: serverId })),
    },
    botMcpServer: {
      findMany: async () => structuredClone(rows),
      deleteMany,
      createMany,
    },
    thread: { findMany: async () => [] },
    $executeRaw: vi.fn(async () => 1),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  };
  const handler = appHandler({
    prisma,
    env: { webOrigin: "https://example.test", defaultModel: "fake", defaultProvider: "fake" },
  } as unknown as RouterDeps);
  const call = (method: string, input: unknown) =>
    handle(
      handler,
      new Request(`https://example.test/rpc/mcp/assignments/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
  const list = async (): Promise<BotMcpServer[]> => {
    const response = await call("list", { botId });
    expect(response.status).toBe(200);
    return (await response.json()).json;
  };
  const replace = (
    expectedAssignments: BotMcpServer[] | undefined,
    assignments: (typeof stock)[],
  ) => call("replace", { botId, expectedAssignments, assignments });
  return { list, replace, deleteMany, createMany, rows: () => rows };
}

it("a stale edit to another server cannot restore a revoked inventory grant", async () => {
  const { list, replace, deleteMany, createMany } = fixture();
  const before = await list();
  expect((await replace(before, [other])).status).toBe(200);
  const response = await replace(before, [stock, edited]);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ json: { code: "CONFLICT" } });
  expect(await list()).toMatchObject([other]);
  expect(deleteMany).toHaveBeenCalledOnce();
  expect(createMany).toHaveBeenCalledOnce();
  expect((await replace(await list(), [edited])).status).toBe(200);
  expect(await list()).toMatchObject([edited]);
});

it("compares a complete, unordered snapshot, including tool changes without a new timestamp", async () => {
  const { list, replace, rows, deleteMany } = fixture();
  const before = await list();
  expect((await replace(undefined, [stock])).status).toBe(409);
  expect((await replace([], [stock])).status).toBe(409);
  expect((await replace([before[0]!, before[0]!], [stock])).status).toBe(409);
  rows()[0]!.allowedTools = [];
  expect((await replace(before, [stock, edited])).status).toBe(409);
  expect(deleteMany).not.toHaveBeenCalled();
  const fresh = await list();
  expect((await replace(fresh.toReversed(), [other])).status).toBe(200);
  expect(await list()).toMatchObject([other]);
});

it("requires an explicit empty snapshot for a first write and rejects its replay", async () => {
  const { list, replace } = fixture([]);
  expect((await replace(undefined, [stock])).status).toBe(409);
  expect((await replace([], [stock])).status).toBe(200);
  expect((await replace([], [other])).status).toBe(409);
  expect(await list()).toMatchObject([stock]);
});

it("does not recreate a grant removed between the snapshot check and deletion", async () => {
  const { list, replace, rows, deleteMany, createMany } = fixture([stock]);
  const before = await list();
  deleteMany.mockImplementationOnce(async () => {
    rows().pop();
    return { count: 0 };
  });
  expect((await replace(before, [stock, edited])).status).toBe(409);
  expect(createMany).not.toHaveBeenCalled();
  expect(await list()).toEqual([]);
});

it("rejects an old grant identity even after the same tools have been assigned again", async () => {
  const { list, replace } = fixture([stock]);
  const before = await list();
  expect((await replace(before, [])).status).toBe(200);
  expect((await replace([], [stock])).status).toBe(200);
  expect((await replace(before, [])).status).toBe(409);
  expect(await list()).toMatchObject([stock]);
});
