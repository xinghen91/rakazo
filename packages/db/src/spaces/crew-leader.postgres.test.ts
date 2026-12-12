import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganizationWithDefaultSpace } from "../account/bootstrap-user.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { createGroupRepos } from "./groups.js";

const url = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

describe.skipIf(!url)("crew leader (PostgreSQL)", () => {
  const spaceId = randomUUID();
  const outside = randomUUID();
  const actor = (userId: string) => ({
    spaceId,
    userId,
    email: `${userId}@example.test`,
    isDeploymentOwner: false,
  });
  const owner = actor(randomUUID());
  const peer = actor(randomUUID());
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const foreign = randomUUID();
  let db: ReturnType<typeof createDb>;
  let repo: ReturnType<typeof createGroupRepos>;

  beforeAll(async () => {
    db = createDb(url!);
    repo = createGroupRepos(db.prisma);
    const system = asSystem(db.prisma);
    for (const { userId: id, email } of [owner, peer]) {
      await system.user.create({ data: { id, email, name: "Crew test" } });
    }
    await createOrganizationWithDefaultSpace(system, {
      userId: owner.userId,
      orgId: spaceId,
      slug: spaceId,
      name: "Crew test",
    });
    const membership = {
      organizationId: spaceId,
      userId: peer.userId,
      createdAt: new Date(),
      role: "member",
    };
    await system.member.create({ data: { id: randomUUID(), ...membership } });
    await system.space.create({
      data: { id: outside, organizationId: spaceId, name: "Elsewhere" },
    });
    for (const id of [a, b, c, foreign]) {
      await system.bot.create({
        data: {
          id,
          name: id,
          userId: owner.userId,
          spaceId: id === foreign ? outside : spaceId,
          color: "blue",
        },
      });
    }
  });
  afterAll(async () => {
    if (!db) return;
    const system = asSystem(db.prisma);
    try {
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: { in: [owner.userId, peer.userId] } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("keeps the suggested leader through reorder, confirms one concurrent change and reloads it", () =>
    runAsTenant(owner, async () => {
      const crew = await repo.createGroup(owner, { name: "巡展", botIds: [b, a, c] });
      expect(crew).toMatchObject({ leaderBotId: b, leaderConfirmed: false });
      const groupId = crew.id;
      const { group } = await repo.updateGroup(owner, {
        groupId,
        botIds: [a, c, b],
        expectedBotIds: [a, b, c],
      });
      expect(group).toMatchObject({ leaderBotId: b, leaderConfirmed: false });
      const changes = await Promise.allSettled(
        [a, c].map((leaderBotId) =>
          repo.updateGroup(owner, { groupId, leaderBotId, expectedUpdatedAt: group.updatedAt }),
        ),
      );
      const winner = changes.find((result) => result.status === "fulfilled");
      expect(winner).toBeDefined();
      expect(changes.find((result) => result.status === "rejected")?.reason).toMatchObject({
        code: "CONFLICT",
      });
      const expected = {
        id: groupId,
        leaderBotId: winner!.value.group.leaderBotId,
        leaderConfirmed: true,
      };
      const reloaded = createGroupRepos(db.prisma);
      expect(reloaded.mapGroup(await reloaded.getGroup(owner, groupId))).toMatchObject(expected);
      expect(await reloaded.listSpaceGroupsForSpaces([spaceId], owner.userId)).toContainEqual(
        expect.objectContaining(expected),
      );
    }));
  it("rejects foreign choices and requires an explicit replacement after archival", () =>
    runAsTenant(owner, async () => {
      await expect(
        repo.createGroup(owner, { name: "Invalid", botIds: [a, b, foreign], leaderBotId: foreign }),
      ).rejects.toThrow();
      const group = await repo.createGroup(owner, {
        name: "排班",
        botIds: [a, b, c],
        leaderBotId: c,
      });
      const groupId = group.id;
      const system = asSystem(db.prisma);
      await system.bot.update({ where: { id: c }, data: { archivedAt: new Date() } });
      try {
        expect(repo.mapGroup(await repo.getGroup(owner, groupId)).leaderBotId).toBeNull();
        await expect(repo.updateGroup(owner, { groupId, leaderBotId: c })).rejects.toThrow();
        await expect(repo.updateGroup(owner, { groupId, leaderBotId: foreign })).rejects.toThrow();
        const fixed = await repo.updateGroup(owner, {
          groupId,
          leaderBotId: b,
          expectedBotIds: [a, b],
        });
        expect(fixed.group).toMatchObject({ leaderBotId: b, leaderConfirmed: true });
      } finally {
        await system.bot.update({ where: { id: c }, data: { archivedAt: null } });
      }
    }));
  it("guards captain changes and removal but allows space owners to repair another creator's crew", async () => {
    const group = await runAsTenant(owner, () =>
      repo.createGroup(owner, { name: "调度", botIds: [a, b, c], leaderBotId: b }),
    );
    const groupId = group.id;
    await runAsTenant(peer, async () => {
      await expect(repo.updateGroup(peer, { groupId, leaderBotId: a })).rejects.toThrow();
      await expect(repo.updateGroup(peer, { groupId, botIds: [a, c] })).rejects.toThrow();
      expect(repo.mapGroup(await repo.getGroup(peer, groupId))).toMatchObject({ leaderBotId: b });
    });
    const shared = await runAsTenant(peer, () =>
      repo.createGroup(peer, { name: "协作", botIds: [a, b], leaderBotId: b }),
    );
    const changed = await runAsTenant(owner, () =>
      repo.updateGroup(owner, { groupId: shared.id, leaderBotId: a }),
    );
    expect(changed.group.leaderBotId).toBe(a);
  });
});
