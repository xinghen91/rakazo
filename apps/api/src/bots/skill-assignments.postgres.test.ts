import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import {
  listAgentSkillRecords,
  skillDeleteFromTool,
  skillReadFromTool,
  skillUpdateFromTool,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("ordinary skill assignments (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const secondSpace = randomUUID();
  const userId = randomUUID();
  const other = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const outside = randomUUID();
  const peer = randomUUID();
  const actor: Actor = {
    spaceId,
    userId,
    email: `${userId}@rakazo.test`,
    isDeploymentOwner: false,
  };
  const client = (caller = actor) =>
    createRouterClient(createRouter({ prisma, env: {} } as unknown as RouterDeps), {
      context: { actor: caller },
    }).agentSkills;
  const read = (
    botId: string,
    input: { skillId?: string; name?: string; file?: string },
    caller = actor,
  ) => runAsTenant(caller, () => skillReadFromTool(prisma, { ...caller, botId }, input));
  const hasSkill = (skillId: string, botId?: string) =>
    runAsTenant(actor, async () =>
      (await listAgentSkillRecords(prisma, { ...actor, botId })).some(
        (entry) => entry.id === skillId,
      ),
    );

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    await runAsSystem("skill assignment fixtures", async () => {
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Assignment",
          slug: organizationId,
          createdAt: new Date(),
        },
      });
      for (const id of [spaceId, secondSpace]) {
        await prisma.space.create({
          data: { id, name: id, organizationId, isDefault: id === spaceId },
        });
      }
      for (const id of [userId, other]) {
        await prisma.user.create({
          data: { id, name: id, email: `${id}@rakazo.test`, emailVerified: false },
        });
        const data = { organizationId, userId: id, role: "owner", createdAt: new Date() };
        await prisma.member.create({ data: { ...data, id: randomUUID() } });
        // Organization membership also creates the default space seat.
        await prisma.spaceMember.create({
          data: { ...data, spaceId: secondSpace, id: randomUUID() },
        });
      }
      await prisma.bot.createMany({
        data: [a, b, outside, peer].map((id) => ({
          id,
          name: id,
          color: "blue",
          spaceId: id === outside ? secondSpace : spaceId,
          userId: id === peer ? other : userId,
        })),
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("skill assignment cleanup", async () => {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("keeps the catalog, document, attached file and mutations in sync through revocation", async () => {
    const api = client();
    const name = "process-review";
    const { id: skillId } = await api.create({
      name,
      description: "Review order",
      body: "Check it",
    });
    const file = { path: "notes.txt", content: "Order notes" };
    await api.update({ skillId, file });
    expect(await api.assignment({ skillId })).toMatchObject({
      mode: "inherit",
      revision: 0,
      botIds: [],
    });
    expect(await hasSkill(skillId, b)).toBe(true);
    const saved = await api.assign({
      skillId,
      mode: "selected",
      botIds: [a, a],
      expectedRevision: 0,
    });
    expect(saved.botIds).toEqual([a]);
    expect(saved.agents.map((agent) => agent.id).sort()).toEqual([a, b].sort());
    expect(await client().assignment({ skillId })).toEqual(saved);
    expect(await hasSkill(skillId, a)).toBe(true);
    expect(await hasSkill(skillId, b)).toBe(false);
    expect(await hasSkill(skillId)).toBe(false);
    expect(await read(a, { name })).toMatchObject({ name });
    expect(await read(a, { skillId, file: file.path })).toMatchObject({ content: file.content });
    const denied = { error: "Skill not found." };
    expect(await read(b, { name })).toEqual(denied);
    expect(await read(b, { skillId, file: file.path })).toEqual(denied);
    await runAsTenant(actor, async () => {
      const owner = { ...actor, botId: b };
      expect(await skillUpdateFromTool(prisma, owner, { skillId, body: "replace" })).toEqual(
        denied,
      );
      expect(await skillDeleteFromTool(prisma, owner, { skillId })).toEqual(denied);
    });
    const none = await api.assign({
      skillId,
      mode: "selected",
      botIds: [],
      expectedRevision: saved.revision,
    });
    expect(none).toMatchObject({ mode: "selected", botIds: [] });
    expect(await read(a, { skillId })).toEqual(denied);
    expect(await read(a, { skillId, file: file.path })).toEqual(denied);
    expect(await read(outside, { skillId }, { ...actor, spaceId: secondSpace })).toMatchObject({
      name,
    });
    await api.assign({ skillId, mode: "inherit", botIds: [], expectedRevision: none.revision });
    expect(await read(b, { skillId })).toMatchObject({ name });
  });

  it("isolates shared policies by identity and rejects foreign agents and stale revisions", async () => {
    const api = client();
    const { id: skillId } = await api.create({
      name: "shared-review",
      description: "Review",
      organization: true,
    });
    const input = { skillId, mode: "selected" as const, expectedRevision: 0 };
    for (const botId of [outside, peer]) {
      await expect(api.assign({ ...input, botIds: [botId] })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    const writes = await Promise.allSettled(
      [a, b].map((id) => api.assign({ ...input, botIds: [id] })),
    );
    expect(writes.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(writes.find((item) => item.status === "rejected")?.reason).toMatchObject({
      code: "CONFLICT",
    });
    const { botIds, revision } = await api.assignment({ skillId });
    expect(revision).toBe(1);
    expect(botIds).toHaveLength(1);
    const teammate = { ...actor, userId: other, email: `${other}@rakazo.test` };
    expect(
      await runAsTenant(teammate, () => prisma.agentSkillPolicy.count({ where: { skillId } })),
    ).toBe(0);
    expect(
      await runAsTenant(teammate, () => prisma.botSkillBinding.count({ where: { skillId } })),
    ).toBe(0);
    await api.assign({ skillId, mode: "disabled", botIds: [], expectedRevision: revision });
    expect(await hasSkill(skillId, a)).toBe(false);
    expect(await hasSkill(skillId, b)).toBe(false);
    expect(await read(peer, { skillId }, teammate)).toMatchObject({ name: "shared-review" });
  });
});
