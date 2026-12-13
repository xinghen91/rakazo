import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import {
  EncryptedSecretStore,
  InstalledConnectorProvider,
  withSecretPersistence,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("legacy MCP installation (PostgreSQL, offline MCP)", () => {
  const id = randomUUID();
  const organizationId = `org-${id}`;
  const actor: Actor = {
    spaceId: `space-${id}`,
    userId: `user-${id}`,
    email: `${id}@example.test`,
    isDeploymentOwner: false,
  };
  const owner = { userId: actor.userId, spaceId: actor.spaceId };
  const otherSpace = `other-${id}`;
  const botId = `reader-${id}`;
  const otherBot = `other-agent-${id}`;
  const archived = `archived-${id}`;
  const outside = `outside-${id}`;
  const secrets = new EncryptedSecretStore("fixture-key-only");
  const calls: string[] = [];
  const source = "https://inventory.example.test/mcp";
  const input = {
    kind: "mcp" as const,
    name: "Inventory",
    source,
    credential: "fixture-inventory-token",
    config: {
      auth: { type: "bearer" },
      requestKey: "first",
      assignments: [{ botId, allowedTools: ["stock"] }],
    },
  };
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { method, id, params } = await request.json();
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize")
      return reply({
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      });
    if (method === "tools/list")
      return reply({
        tools: ["stock", "order"].map((name) => ({
          name,
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: name === "stock" },
        })),
      });
    if (method === "tools/call") {
      if (request.headers.get("authorization") !== `Bearer ${input.credential}`)
        return new Response(null, { status: 401 });
      calls.push(params.name);
      return reply({ content: [{ type: "text", text: "12" }] });
    }
    return new Response(null, { status: 202 });
  });
  const remote = {
    fetch: fetch as typeof globalThis.fetch,
    resolveHostname: async () => [{ address: "203.0.113.10", family: 4 as const }],
  };
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const client = (who = actor) =>
    createRouterClient(
      createRouter({
        prisma,
        secrets,
        remoteConnectors: remote,
        events: { notify: vi.fn() },
        env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
        dataDir: "/tmp/mcp-install-test",
      } as unknown as RouterDeps),
      { context: { actor: who } },
    );

  beforeAll(() =>
    runAsSystem("MCP installation fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = withSecretPersistence(db.prisma, secrets);
      await prisma.user.create({ data: { id: actor.userId, name: "Fixture", email: actor.email } });
      await prisma.organization.create({
        data: { id: organizationId, name: "Fixture", slug: organizationId, createdAt: new Date() },
      });
      await prisma.space.createMany({
        data: [
          { id: actor.spaceId, organizationId, name: "General", isDefault: true },
          { id: otherSpace, organizationId, name: "Other" },
        ],
      });
      await prisma.member.create({
        data: {
          id: `member-${id}`,
          organizationId,
          userId: actor.userId,
          role: "member",
          createdAt: new Date(),
        },
      });
      for (const agent of [botId, otherBot, outside, archived]) {
        await prisma.bot.create({
          data: {
            id: agent,
            userId: actor.userId,
            spaceId: agent === outside ? otherSpace : actor.spaceId,
            name: agent,
            color: "blue",
            archivedAt: agent === archived ? new Date() : null,
          },
        });
      }
    }),
  );
  afterAll(() =>
    runAsSystem("MCP installation fixture", async () => {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: actor.userId } });
      await prisma.$disconnect();
      await db.pool.end();
      await secrets.close();
    }),
  );

  it("creates one scoped grant across concurrent retries and never restores a revocation", () =>
    runAsTenant(actor, async () => {
      const rpc = client();
      const [first, second] = await Promise.all([
        rpc.capabilities.install(input),
        rpc.capabilities.install(input),
      ]);
      expect(first.id).toBe(second.id);
      expect(first.availability).toEqual({ allSpaces: false, spaceIds: [actor.spaceId] });
      expect(JSON.stringify(first)).not.toContain(input.credential);
      const servers = await prisma.mcpServer.findMany({ where: { installId: first.id } });
      expect(servers).toMatchObject([
        { ...owner, endpoint: source, allSpaces: false, allBots: false, enabled: true },
      ]);
      const server = servers[0]!;
      const secret = await prisma.secret.findFirstOrThrow({ where: { id: server.secretId! } });
      expect(secret).toMatchObject(owner);
      expect(
        (await prisma.capabilityInstall.findUniqueOrThrow({ where: { id: first.id } })).secretId,
      ).toBe(secret.id);
      const grants = () => prisma.botMcpServer.findMany({ where: { serverId: server.id } });
      expect(await grants()).toMatchObject([
        { ...owner, botId, allowAllTools: false, allowedTools: ["stock"] },
      ]);
      const provider = new InstalledConnectorProvider(prisma, secrets, remote);
      const context = (botId: string) => ({
        ...owner,
        botId,
        signal: new AbortController().signal,
        operationId: "read",
        traceId: "fixture",
      });
      try {
        const tools = await provider.discoverTools(context(botId));
        expect(tools).toMatchObject([
          { readOnly: true, route: { resourceId: first.id, toolName: "stock" } },
        ]);
        expect(await provider.discoverTools(context(otherBot))).toEqual([]);
        const call = async () => {
          const events = [];
          for await (const event of provider.execute(
            { tool: tools[0]!.name, args: {}, route: tools[0]!.route, executionId: "read" },
            context(botId),
          ))
            events.push(event);
          return events;
        };
        expect(await call()).toMatchObject([
          { type: "result", data: { content: [{ text: "12" }] } },
        ]);
        const expectedAssignments = await rpc.mcp.assignments.list({ botId });
        await rpc.mcp.assignments.replace({ botId, expectedAssignments, assignments: [] });
        await expect(
          rpc.mcp.assignments.replace({
            botId,
            expectedAssignments,
            assignments: [{ serverId: server.id, allowAllTools: false, allowedTools: ["stock"] }],
          }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect((await rpc.capabilities.install(input)).id).toBe(first.id);
        expect(await grants()).toEqual([]);
        expect(await call()).toMatchObject([{ type: "error" }]);
        expect(calls).toEqual(["stock"]);
        await rpc.capabilities.remove({ id: first.id });
        expect(await prisma.mcpServer.count({ where: { id: server.id } })).toBe(0);
        expect(await prisma.secret.count({ where: { id: secret.id } })).toBe(0);
      } finally {
        await provider.close();
      }
    }));

  it("keeps an untargeted legacy request unassigned and distinguishes explicit accounts with the same name", () =>
    runAsTenant(actor, async () => {
      const rpc = client();
      const legacy = {
        kind: "mcp" as const,
        name: input.name,
        source,
        config: { auth: { type: "none" } },
      };
      const first = await rpc.capabilities.install(legacy);
      expect((await rpc.capabilities.install(legacy)).id).toBe(first.id);
      const second = await rpc.capabilities.install({
        ...legacy,
        config: { ...legacy.config, requestKey: "second" },
      });
      expect(second.id).not.toBe(first.id);
      const rows = await prisma.mcpServer.findMany({
        where: { installId: { in: [first.id, second.id] } },
        include: { assignments: true },
      });
      expect(rows).toHaveLength(2);
      for (const row of rows)
        expect(row).toMatchObject({ ...owner, allSpaces: false, allBots: false, assignments: [] });
      await expect(
        rpc.capabilities.install({ ...input, config: { ...input.config, requestKey: "second" } }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }));

  it("rejects foreign, archived or ambiguous targets before verification or saving a credential", () =>
    runAsTenant(actor, async () => {
      const rpc = client();
      fetch.mockClear();
      const before = await prisma.capabilityInstall.count();
      for (const target of [outside, archived, "unknown"]) {
        await expect(
          rpc.capabilities.install({
            ...input,
            config: { ...input.config, assignments: [{ botId: target, allowAllTools: true }] },
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      await expect(
        rpc.capabilities.install({ ...input, config: { ...input.config, serverId: "unrelated" } }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const other = { ...actor, spaceId: otherSpace };
      await expect(
        runAsTenant(other, () => client(other).capabilities.install(input)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fetch).not.toHaveBeenCalled();
      expect(await prisma.capabilityInstall.count()).toBe(before);
    }));

  it("cannot add the capability to a space policy as an ordinary member", () =>
    runAsTenant(actor, async () => {
      const rpc = client();
      await runAsSystem("restrict fixture tools", () =>
        prisma.spacePolicy.create({ data: { spaceId: actor.spaceId, restrictTools: true } }),
      );
      fetch.mockClear();
      try {
        await expect(rpc.capabilities.install(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        await runAsSystem("restore fixture tools", () =>
          prisma.spacePolicy.delete({ where: { spaceId: actor.spaceId } }),
        );
      }
    }));
});
