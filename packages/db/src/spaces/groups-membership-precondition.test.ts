import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createGroupRepos } from "./groups.js";

const actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "test@example.test",
  isDeploymentOwner: false,
};

const peer = { ...actor, userId: "peer", isDeploymentOwner: true };
const groupId = "group-1";

function fixture(activeIds: string[], leaderBotId: string | null = null, leaderConfirmed = false) {
  const member = (id: string) => ({
    botId: id,
    bot: { id, spaceId: actor.spaceId, archivedAt: null, name: id, color: "gray", runs: [] },
  });
  const record = {
    id: groupId,
    leaderBotId,
    leaderConfirmed,
    spaceId: actor.spaceId,
    userId: actor.userId,
    name: "Team",
    pinned: false,
    sectionId: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    thread: { id: "thread-1", reads: [{ unread: false }], messages: [] },
    members: activeIds.map(member),
  };
  const lock = vi.fn(async (sql: TemplateStringsArray, ...params: unknown[]) => {
    if (sql.join("").includes("FROM bots")) {
      expect(params[0]).toBe(actor.spaceId);
      expect(sql.join("")).toMatch(/"archivedAt" IS NULL\s+ORDER BY id FOR SHARE/);
      return (params[1] as string[]).filter((id) => id !== "archived").map((id) => ({ id }));
    }
    return [{ id: groupId }];
  });
  const write = vi.fn(async ({ data }: { data: Partial<typeof record> }) => {
    Object.assign(
      record,
      Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
    );
  });
  const remove = vi.fn().mockResolvedValue({ count: 2 });
  const create = vi.fn(async ({ data }: { data: { botId: string }[] }) => {
    record.members = data.map(({ botId }) => member(botId));
  });
  const read = vi.fn(async () => {
    expect(lock.mock.lastCall?.[0].join("")).toContain("FOR NO KEY UPDATE");
    return structuredClone(record);
  });
  const membership = vi.fn().mockResolvedValue({ role: "member" });
  const runs = vi.fn().mockResolvedValue([]);
  const tx = {
    $queryRaw: lock,
    spaceMember: { findUnique: membership },
    run: { findMany: runs },
    chatGroup: {
      findFirst: read,
      update: write,
      findFirstOrThrow: vi.fn().mockResolvedValue(record),
    },
    chatGroupMember: { deleteMany: remove, createMany: create },
    message: { findMany: vi.fn(async () => []) },
  };
  const prisma = {
    $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
  };
  const repos = createGroupRepos(prisma as unknown as PrismaClient);
  return { repos, write, remove, create, membership, record, runs, read };
}

describe("membership replacement precondition", () => {
  it("checks under the existing group lock and preserves a concurrently added member", async () => {
    const f = fixture(["a", "b", "other"]);
    await expect(
      f.repos.updateGroup(actor, {
        groupId: "group-1",
        botIds: ["a", "b", "c"],
        expectedBotIds: ["a", "b"],
      }),
    ).rejects.toThrow("Group members changed");
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });

  it("refuses a stale roster even when its length is unchanged", async () => {
    const f = fixture(["a", "other"]);
    await expect(
      f.repos.updateGroup(actor, {
        groupId: "group-1",
        botIds: ["a", "b", "c"],
        expectedBotIds: ["a", "b"],
      }),
    ).rejects.toThrow("Group members changed");
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("accepts an unchanged set regardless of the client's member order", async () => {
    const f = fixture(["a", "b"]);
    const result = await f.repos.updateGroup(actor, {
      groupId: "group-1",
      botIds: ["a", "b", "c"],
      expectedBotIds: ["b", "a"],
    });
    expect(result.group.members.map((member) => member.botId)).toEqual(["a", "b", "c"]);
    expect(result.cancelledRunIds).toEqual([]);
    expect(f.create).toHaveBeenCalledOnce();
  });
});

describe("队长变更与成员替换", () => {
  it("在重排前按旧名单固定待确认队长，只有明确指定才确认", async () => {
    const f = fixture(["b", "a"]);
    const reordered = await f.repos.updateGroup(peer, { groupId, botIds: ["a", "c", "b"] });
    expect(f.read).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          members: expect.objectContaining({ orderBy: [{ createdAt: "asc" }, { botId: "asc" }] }),
        }),
      }),
    );
    expect(f.record).toMatchObject({ leaderBotId: "b", leaderConfirmed: false });
    expect(reordered.group).toMatchObject({ leaderBotId: "b", leaderConfirmed: false });
    const confirmed = await f.repos.updateGroup(actor, {
      groupId,
      expectedUpdatedAt: reordered.group.updatedAt,
      leaderBotId: "b",
    });
    expect(confirmed.group).toMatchObject({ leaderBotId: "b", leaderConfirmed: true });
    expect(f.membership).not.toHaveBeenCalled();
  });

  it("同一毫秒内第二次提交旧版本也会冲突，不替换成员或清理运行", async () => {
    const f = fixture(["a", "b", "c"], "b", true);
    f.record.updatedAt = new Date("2099-01-01T00:00:00.000Z");
    const expectedUpdatedAt = f.record.updatedAt.toISOString();
    const first = await f.repos.updateGroup(actor, {
      groupId,
      leaderBotId: "a",
      expectedUpdatedAt,
    });
    expect(Date.parse(first.group.updatedAt)).toBeGreaterThan(Date.parse(expectedUpdatedAt));
    await expect(
      f.repos.updateGroup(actor, {
        groupId,
        expectedUpdatedAt,
        expectedBotIds: ["a", "b", "c"],
        botIds: ["b", "c"],
        leaderBotId: "c",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.write).toHaveBeenCalledOnce();
    expect(f.record.leaderBotId).toBe("a");
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.runs).not.toHaveBeenCalled();
  });

  it.each([
    { current: "b", confirmed: true, input: { leaderBotId: "a" } },
    { current: "b", confirmed: false, input: { leaderBotId: "b" } },
    { current: "b", confirmed: true, input: { botIds: ["a", "c"] } },
    { current: null, confirmed: false, input: { botIds: ["b", "c"] } },
    { current: "b", confirmed: true, input: { botIds: ["a", "c"], leaderBotId: "c" } },
  ])("普通成员不能换人、确认或移除队长 $current $input", async ({ current, confirmed, input }) => {
    const f = fixture(["a", "b", "c"], current, confirmed);
    await expect(f.repos.updateGroup(peer, { groupId, ...input })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.membership).toHaveBeenCalledWith({
      where: { spaceId_userId: { spaceId: actor.spaceId, userId: peer.userId } },
      select: { role: true },
    });
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.runs).not.toHaveBeenCalled();
  });

  it("空间所有者可以同时添加并指定新队长，普通成员仍可置顶及整理其他成员", async () => {
    const f = fixture(["a", "b"], "b", true);
    f.membership.mockResolvedValueOnce({ role: "member,owner" });
    const changed = await f.repos.updateGroup(peer, {
      groupId,
      botIds: ["a", "c"],
      leaderBotId: "c",
    });
    expect(changed.group).toMatchObject({ leaderBotId: "c", leaderConfirmed: true });
    const pinned = await f.repos.updateGroup(peer, { groupId, pinned: true });
    expect(pinned.group).toMatchObject({ pinned: true, leaderBotId: "c", leaderConfirmed: true });
    const edited = await f.repos.updateGroup(peer, {
      groupId,
      botIds: ["c", "b"],
      leaderBotId: "c",
    });
    expect(edited.group).toMatchObject({ leaderBotId: "c", leaderConfirmed: true });
    expect(f.membership).toHaveBeenCalledOnce();
  });

  it("兼容旧调用移除队长，原标识保留，重新加入须明确选定", async () => {
    const f = fixture(["a", "b", "c"], "b", true);
    const removed = await f.repos.updateGroup(actor, { groupId, botIds: ["c", "a"] });
    expect(removed.group).toMatchObject({ leaderBotId: null, leaderConfirmed: false });
    expect(f.record.leaderBotId).toBe("b");
    expect(f.runs).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ botId: { in: ["b"] } }),
      }),
    );
    const renamed = await f.repos.updateGroup(peer, { groupId, name: "改名" });
    expect(renamed.group.leaderBotId).toBeNull();
    const botIds = ["b", "c", "a"];
    await expect(f.repos.updateGroup(actor, { groupId, botIds })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      f.repos.updateGroup(peer, { groupId, botIds, leaderBotId: "b" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const repaired = await f.repos.updateGroup(actor, { groupId, botIds, leaderBotId: "c" });
    expect(repaired.group).toMatchObject({ leaderBotId: "c", leaderConfirmed: true });
  });

  it("拒绝名单外、将被移除及加锁时已归档的队长", async () => {
    const f = fixture(["a", "b"], "a", true);
    await expect(f.repos.updateGroup(actor, { groupId, leaderBotId: "c" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      f.repos.updateGroup(actor, { groupId, botIds: ["b", "c"], leaderBotId: "a" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      f.repos.updateGroup(actor, { groupId, botIds: ["b", "archived"], leaderBotId: "archived" }),
    ).rejects.toThrow("Resource not found");
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.runs).not.toHaveBeenCalled();
  });
});
