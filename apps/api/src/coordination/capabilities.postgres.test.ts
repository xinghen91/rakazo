import { randomUUID } from "node:crypto";
import { mcpToolName } from "@rakazo/adapters";
import { asSystem, createDb, IsolationError, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchCoordinationCapabilities } from "./capabilities.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "tenant coordination capabilities (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    const organizationId = randomUUID();
    const spaceId = randomUUID();
    const elsewhere = randomUUID();
    const userId = randomUUID();
    const peer = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const actor = { spaceId, userId };
    const fixtures = () => asSystem(db.prisma);
    type Deps = Parameters<typeof matchCoordinationCapabilities>[0];
    const match = (capabilities: string[], discoveries?: Deps["discoveries"]) =>
      runAsTenant(actor, async () => {
        const [result] = await matchCoordinationCapabilities(
          {
            prisma: db.prisma,
            billingEnabled: false,
            discoveries,
            defaults: { deployment: { provider: "openai", model: "test" }, env: {} },
          },
          actor,
          { nodes: [{ key: "stock", capabilities }] },
        );
        return result!.candidates.map((item) => item.botId);
      });

    beforeAll(async () => {
      db = createDb(url!);
      const prisma = fixtures();
      const createdAt = new Date();
      await prisma.organization.create({
        data: { id: organizationId, name: "Coordination", slug: organizationId, createdAt },
      });
      for (const id of [spaceId, elsewhere]) {
        // Keep the actor in a non-default space of a live organization.
        await prisma.space.create({
          data: { id, name: id, organizationId, isDefault: id === elsewhere },
        });
      }
      for (const id of [userId, peer]) {
        await prisma.user.create({
          data: { id, name: id, email: `${id}@example.test`, labs: ["board"] },
        });
        await prisma.member.create({
          data: { id: randomUUID(), organizationId, userId: id, role: "member", createdAt },
        });
        await prisma.spaceMember.create({
          data: {
            id: randomUUID(),
            organizationId,
            userId: id,
            spaceId,
            role: "member",
            createdAt,
          },
        });
      }
      const base = { ...actor, name: "Inventory", color: "blue" };
      for (const data of [
        { ...base, id: first, position: 1 },
        { ...base, id: second, position: 2 },
        { ...base, archivedAt: createdAt },
        { ...base, disabledBuiltinTools: ["ticket_get"] },
        { ...base, userId: peer },
        { ...base, spaceId: elsewhere },
      ])
        await prisma.bot.create({ data });
    });
    afterAll(async () => {
      if (!db) return;
      const prisma = fixtures();
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: [userId, peer] } } });
      await db.prisma.$disconnect();
      await db.pool.end();
    });

    it("scopes configured agents, filters membership on every call and never infers skills from names", async () => {
      expect(await match([])).toEqual([first, second]);
      expect(await match(["skill:Inventory"])).toEqual([]);
      const prisma = fixtures();
      await prisma.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
      try {
        await expect(match([])).rejects.toThrow(IsolationError);
      } finally {
        await prisma.space.update({ where: { id: spaceId }, data: { pausedAt: null } });
      }
    });

    it("uses runtime skill visibility including legacy inheritance, empty selection, binding and revocation", async () => {
      const prisma = fixtures();
      const skill = await prisma.agentSkill.create({
        data: {
          ...actor,
          name: "count-stock",
          description: "Count",
          content: "Private instructions",
        },
      });
      const selection = { ...actor, skillId: skill.id };
      const needs = ["skill:count-stock", `skill-id:${skill.id}`];
      expect(await match(needs)).toEqual([first, second]);
      await prisma.agentSkillPolicy.create({ data: { ...selection, mode: "selected" } });
      expect(await match(needs)).toEqual([]);
      await prisma.botSkillBinding.create({ data: { ...selection, botId: second } });
      expect(await match(needs)).toEqual([second]);
      await prisma.botSkillBinding.deleteMany({ where: selection });
      expect(await match(needs)).toEqual([]);

      const lesson = await prisma.taughtSkill.create({
        data: { ...actor, botId: first, goal: "Count", status: "saved" },
      });
      const taught = [`taught:${lesson.id}`];
      expect(await match(taught)).toEqual([first]);
      await prisma.taughtSkill.update({
        where: { id: lesson.id },
        data: { expiresAt: new Date(0) },
      });
      expect(await match(taught)).toEqual([]);
    });

    it("intersects observed tools with role, assignment, space policy, approval and enabled state", async () => {
      const prisma = fixtures();
      const checkedAt = new Date(Date.now() - 1000);
      const server = await prisma.mcpServer.create({
        data: {
          ...actor,
          name: "Warehouse",
          slug: "warehouse",
          transport: "streamable_http",
          endpoint: "https://warehouse.invalid/mcp",
          healthStatus: "ok",
          healthCheckedAt: checkedAt,
          healthToolCount: 2,
        },
      });
      const tools = ["get_stock", "list_orders"].map((name) => ({
        name,
        approvalKey: mcpToolName(server.slug, name),
        readOnly: true,
      }));
      const discoveries = [
        {
          ...actor,
          serverId: server.id,
          revision: server.revision,
          checkedAt,
          validUntil: new Date(Date.now() + 120_000),
          tools,
          auth: { status: "public" as const },
        },
      ];
      const read = [tools[0]!.approvalKey];
      expect(await match(read, discoveries)).toEqual([]);
      const grant = await prisma.botMcpServer.create({
        data: {
          ...actor,
          botId: first,
          serverId: server.id,
          allowAllTools: false,
          allowedTools: ["get_stock"],
        },
      });
      expect(await match(read)).toEqual([]);
      expect(await match(read, discoveries)).toEqual([first]);
      expect(await match(["mcp:warehouse:list_orders"], discoveries)).toEqual([]);
      await prisma.botMcpServer.update({ where: { id: grant.id }, data: { allowedTools: [] } });
      expect(await match(read, discoveries)).toEqual([]);
      await prisma.mcpServer.update({ where: { id: server.id }, data: { allBots: true } });
      expect(await match(read, discoveries)).toEqual([second]);
      await prisma.spacePolicy.create({ data: { spaceId, restrictTools: true } });
      expect(await match(read, discoveries)).toEqual([]);
      await prisma.spacePolicy.update({
        where: { spaceId },
        data: { allowedTools: [`mcp:${server.id}`] },
      });
      expect(await match(read, discoveries)).toEqual([second]);
      const deny = await prisma.userActionApprovalRule.create({
        data: { userId, effect: "deny", matchKind: "tool", matchValue: tools[0]!.approvalKey },
      });
      expect(await match(read, discoveries)).toEqual([]);
      await prisma.userActionApprovalRule.delete({ where: { id: deny.id } });
      expect(await match(read, discoveries)).toEqual([second]);
      await prisma.mcpServer.update({ where: { id: server.id }, data: { enabled: false } });
      expect(await match(read, discoveries)).toEqual([]);
    });
  },
);
