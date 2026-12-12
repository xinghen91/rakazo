import { randomBytes, randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { createDb, LocalKeyProvider, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import type { CoordinationPlanner } from "./planner.js";

const plan: CoordinationPlan = {
  title: "Delivery",
  summary: "Prepare a delivery schedule",
  facts: [],
  rules: [],
  deliverables: ["schedule"],
  nodes: [
    { key: "stock", title: "Stock", role: "materials", needs: [], output: "inventory" },
    { key: "load", title: "Capacity", role: "scheduler", needs: [], output: "hours" },
    {
      key: "final",
      title: "Review",
      role: "reviewer",
      needs: ["stock", "load"],
      output: "schedule",
    },
  ],
};
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("private coordination drafts (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  const org = randomUUID(),
    spaceId = randomUUID(),
    otherSpace = randomUUID(),
    userId = randomUUID(),
    peer = randomUUID();
  const actor: Actor = {
    spaceId,
    userId,
    email: `${userId}@rakazo.test`,
    isDeploymentOwner: false,
  };
  const client = (coordinationPlanner: CoordinationPlanner, caller = actor) =>
    createRouterClient(
      createRouter({
        prisma: db.prisma,
        env: { deploymentLabs: ["board"] },
        coordinationPlanner,
      } as unknown as RouterDeps),
      { context: { actor: caller } },
    ).coordination;
  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!, {
      encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: "draft-test", key: randomBytes(32) }]),
    });
    await runAsSystem("coordination fixtures", async () => {
      const prisma = db.prisma;
      await prisma.organization.create({
        data: { id: org, name: "Drafts", slug: org, createdAt: new Date() },
      });
      for (const id of [spaceId, otherSpace])
        await prisma.space.create({
          data: { id, organizationId: org, name: id, isDefault: id === spaceId },
        });
      for (const id of [userId, peer]) {
        await prisma.user.create({
          data: { id, name: id, email: `${id}@rakazo.test`, emailVerified: false },
        });
        const member = { organizationId: org, userId: id, role: "owner", createdAt: new Date() };
        await prisma.member.create({ data: { ...member, id: randomUUID() } });
        await prisma.spaceMember.create({
          data: { ...member, id: randomUUID(), spaceId: otherSpace },
        });
      }
    });
  });
  afterAll(async () => {
    if (!db) return;
    await runAsSystem("coordination cleanup", async () => {
      await db.prisma.organization.deleteMany({ where: { id: org } });
      await db.prisma.user.deleteMany({ where: { id: { in: [userId, peer] } } });
    });
    await db.prisma.$disconnect();
    await db.pool.end();
  });
  it("persists a private encrypted proposal and never issues a second inference for a replay", async () => {
    const generate = vi.fn(async () => plan);
    const input = {
      requestId: randomUUID(),
      business: "Schedule cabinet delivery",
      rules: "Check stock first",
    };
    const draft = await client(generate).propose(input);
    expect(draft.decisions).toMatchObject({
      stock: { status: "ready" },
      load: { status: "ready" },
      final: { status: "waiting" },
    });
    expect(await client(generate).propose(input)).toEqual(draft);
    await expect(client(generate).propose({ ...input, rules: "Changed" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await client(generate).get({ id: draft.id })).toEqual(draft);
    const [raw] = await runAsTenant(
      actor,
      () =>
        db.prisma.$queryRaw<
          { content: string }[]
        >`SELECT content FROM coordination_drafts WHERE id=${draft.id}`,
    );
    expect(raw?.content).toBeTruthy();
    expect(raw?.content).not.toContain(input.business);
    for (const caller of [
      { ...actor, spaceId: otherSpace },
      { ...actor, userId: peer, email: `${peer}@rakazo.test` },
    ]) {
      expect(await client(generate, caller).list()).toEqual([]);
      await expect(client(generate, caller).get({ id: draft.id })).rejects.toThrow();
      expect(
        await runAsTenant(caller, () =>
          db.prisma.coordinationDraft.count({ where: { id: draft.id } }),
        ),
      ).toBe(0);
    }
  });
  it("rejects a duplicate in flight and allows a retry after a failed model response", async () => {
    const started = deferred(),
      release = deferred();
    const input = { requestId: randomUUID(), business: "Manufacturing plan" };
    const api = client(async () => {
      started.resolve();
      await release.promise;
      throw new ClientError("SERVICE_UNAVAILABLE", "model failed");
    });
    const pending = api.propose(input);
    await started.promise;
    try {
      await expect(api.propose(input)).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      release.resolve();
    }
    await expect(pending).rejects.toMatchObject({ kind: "SERVICE_UNAVAILABLE" });
    const replay = await client(async () => plan).propose(input);
    expect(replay.revision).toBe(2);
    expect((await api.list()).filter((row) => row.id === replay.id)).toHaveLength(1);
  });
});
