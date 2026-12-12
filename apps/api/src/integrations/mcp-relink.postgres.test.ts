import { createHash, randomUUID } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import type { Actor, RpcOutput } from "@rakazo/contracts";
import { spaceToolKey } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { handleRpcError } from "../rpc-errors.js";
import { confirmMcpRelink, previewMcpRelink } from "./mcp-relink.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("legacy MCP relink (PostgreSQL, offline)", () => {
  const id = randomUUID();
  const organizationId = `org-${id}`;
  const actor: Actor = {
    spaceId: `space-${id}`,
    userId: `user-${id}`,
    email: `${id}@example.test`,
    isDeploymentOwner: false,
  };
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const peer = { ...actor, userId: `peer-${id}`, email: `peer-${id}@example.test` };
  const other = { ...actor, spaceId: `other-${id}` };
  const botId = `reader-${id}`;
  const writer = `writer-${id}`;
  const outside = `outside-${id}`;
  const archived = `archived-${id}`;
  const privateBot = `private-${id}`;
  const source = "https://inventory.example.test/hidden-path?region=hidden-region";
  const assignments = [
    { botId, allowedTools: ["stock", "read"] },
    { botId: writer, allowedTools: ["write"] },
  ];
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;

  beforeAll(() =>
    runAsSystem("MCP relink fixtures", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = db.prisma;
      await prisma.organization.create({
        data: { id: organizationId, name: "Fixture", slug: organizationId, createdAt: new Date() },
      });
      await prisma.space.createMany({
        data: [
          { id: actor.spaceId, organizationId, name: "General", isDefault: true },
          { id: other.spaceId, organizationId, name: "Other" },
        ],
      });
      for (const member of [actor, peer]) {
        await prisma.user.create({
          data: { id: member.userId, name: "Fixture", email: member.email },
        });
        await prisma.member.create({
          data: {
            id: randomUUID(),
            organizationId,
            userId: member.userId,
            role: "member",
            createdAt: new Date(),
          },
        });
      }
      await prisma.spaceMember.create({
        data: {
          id: randomUUID(),
          organizationId,
          userId: actor.userId,
          spaceId: other.spaceId,
          createdAt: new Date(),
        },
      });
      for (const agent of [botId, writer, outside, archived, privateBot]) {
        await prisma.bot.create({
          data: {
            id: agent,
            name: agent,
            color: "blue",
            userId: agent === privateBot ? peer.userId : actor.userId,
            spaceId: agent === outside ? other.spaceId : actor.spaceId,
            conversationMode: agent === privateBot ? "private" : "shared",
            archivedAt: agent === archived ? new Date() : null,
          },
        });
      }
    }),
  );
  afterAll(() =>
    runAsSystem("remove MCP relink fixtures", async () => {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: [actor.userId, peer.userId] } } });
      await prisma.$disconnect();
      await db.pool.end();
    }),
  );

  async function install(
    secretId: string | null = null,
    endpoint = source,
    spaceId = actor.spaceId,
  ) {
    const config = {
      preset: "custom",
      auth: { type: secretId ? "bearer" : "none" },
      headers: { "X-Region": "fixture-header" },
    };
    const original = { kind: "mcp", source: endpoint, config };
    const digest = createHash("sha256").update(JSON.stringify(original)).digest("hex");
    const row = await prisma.capabilityInstall.create({
      data: {
        userId: actor.userId,
        spaceId,
        ...original,
        secretId,
        name: "Inventory",
        allSpaces: true,
        version: "1.0.0",
        digest: `sha256:${digest}`,
      },
    });
    return { installId: row.id, assignments };
  }

  async function prepare(input: Awaited<ReturnType<typeof install>>) {
    const { previewDigest } = await previewMcpRelink(prisma, actor, input);
    return { ...input, previewDigest, confirmed: true as const };
  }

  it("binds both RPCs to the session and signals only the first committed link", async () => {
    const publishSpaceChange = vi.fn(async () => {});
    const router = createRouter({
      prisma,
      events: { publishSpaceChange },
      env: { webOrigin: "https://example.test", defaultModel: "fake", defaultProvider: "fake" },
      dataDir: "/tmp/mcp-relink-test",
    } as unknown as RouterDeps);
    const handler = new RPCHandler(router, {
      clientInterceptors: [onError((error, { path }) => handleRpcError(error, path))],
    });
    async function call(
      who: Actor,
      path: "previewMcpRelink" | "confirmMcpRelink",
      json: unknown,
      status: number,
    ) {
      const { response } = await handler.handle(
        new Request(`https://example.test/rpc/capabilities/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json }),
        }),
        { prefix: "/rpc", context: { actor: who, spacePaused: false } },
      );
      if (!response) throw new Error("Missing MCP relink route");
      expect(response.status).toBe(status);
      return (await response.json()).json;
    }
    const input = await runAsTenant(actor, install);
    const preview: RpcOutput<"capabilities/previewMcpRelink"> = await call(
      actor,
      "previewMcpRelink",
      input,
      200,
    );
    expect(preview).toMatchObject({
      installId: input.installId,
      spaceId: actor.spaceId,
      origin: "https://inventory.example.test",
      previewDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(preview)).not.toMatch(
      /hidden-path|hidden-region|fixture-header|secretId|config/,
    );
    const request = { ...input, confirmed: true, previewDigest: preview.previewDigest };
    for (const who of [peer, other]) {
      const grants = who === other ? [{ botId: outside, allowedTools: ["read"] }] : assignments;
      await call(who, "previewMcpRelink", { ...input, assignments: grants }, 403);
      await call(who, "confirmMcpRelink", { ...request, assignments: grants }, 403);
    }
    const stale = await call(
      actor,
      "confirmMcpRelink",
      { ...request, assignments: [{ botId, allowedTools: ["write"] }] },
      409,
    );
    expect(stale.code).toBe("MCP_RELINK_STALE");
    expect(publishSpaceChange).not.toHaveBeenCalled();
    const linked: RpcOutput<"capabilities/confirmMcpRelink"> = await call(
      actor,
      "confirmMcpRelink",
      request,
      200,
    );
    expect(linked).toEqual({
      installId: input.installId,
      serverId: expect.any(String),
      created: true,
    });
    expect(await call(actor, "confirmMcpRelink", request, 200)).toEqual({
      ...linked,
      created: false,
    });
    expect(await call(actor, "previewMcpRelink", input, 409)).toMatchObject({
      code: "MCP_RELINK_EXISTS",
    });
    expect(publishSpaceChange.mock.calls).toEqual([[actor.spaceId, "capabilities"]]);
    await runAsTenant(actor, async () => {
      const server = await prisma.mcpServer.findUniqueOrThrow({
        where: { id: linked.serverId },
        include: { assignments: { orderBy: { botId: "asc" } } },
      });
      expect(server).toMatchObject({
        ...owner,
        installId: input.installId,
        allSpaces: false,
        allBots: false,
        endpoint: source,
        assignments: [
          { ...owner, botId, allowAllTools: false, allowedTools: ["read", "stock"] },
          { ...owner, botId: writer, allowAllTools: false, allowedTools: ["write"] },
        ],
      });
    });
  });

  it("previews one exact record without writes or credential data and serializes retries", () =>
    runAsTenant(actor, async () => {
      const secret = await prisma.secret.create({
        data: {
          userId: actor.userId,
          spaceId: null,
          kind: "connector",
          ciphertext: "fixture-only",
        },
      });
      const input = await install(secret.id);
      const sameName = await install();
      const original = await prisma.capabilityInstall.findUniqueOrThrow({
        where: { id: input.installId },
      });
      const preview = await previewMcpRelink(prisma, actor, input);
      expect(preview).toMatchObject({
        installId: input.installId,
        spaceId: actor.spaceId,
        origin: "https://inventory.example.test",
        auth: "bearer",
        assignments: [
          { botId, botName: botId, allowedTools: ["read", "stock"] },
          { botId: writer, botName: writer, allowedTools: ["write"] },
        ],
      });
      for (const hidden of [
        secret.id,
        "fixture-only",
        "hidden-path",
        "hidden-region",
        "fixture-header",
      ])
        expect(JSON.stringify(preview)).not.toContain(hidden);
      expect(await prisma.mcpServer.count({ where: { installId: input.installId } })).toBe(0);
      expect(await prisma.capabilityInstall.findUnique({ where: { id: input.installId } })).toEqual(
        original,
      );

      const request = { ...input, confirmed: true as const, previewDigest: preview.previewDigest };
      const competing = await prepare({
        ...input,
        assignments: [{ botId, allowedTools: ["another"] }],
      });
      const results = await Promise.all([
        confirmMcpRelink(prisma, actor, request),
        confirmMcpRelink(prisma, actor, { ...request, assignments: [...assignments].reverse() }),
      ]);
      expect(results.map((result) => result.created).sort()).toEqual([false, true]);
      const serverId = results[0].serverId;
      expect(results[1].serverId).toBe(serverId);
      await expect(confirmMcpRelink(prisma, actor, competing)).rejects.toMatchObject({
        code: "MCP_RELINK_EXISTS",
      });
      const servers = await prisma.mcpServer.findMany({
        where: { installId: { in: [input.installId, sameName.installId] } },
        include: { assignments: { orderBy: { botId: "asc" } } },
      });
      expect(servers).toMatchObject([
        {
          ...owner,
          id: serverId,
          installId: input.installId,
          endpoint: source,
          secretId: secret.id,
          transport: "streamable_http",
          allSpaces: false,
          allBots: false,
          enabled: true,
          healthStatus: "unknown",
          assignments: [
            { ...owner, botId, allowAllTools: false, allowedTools: ["read", "stock"] },
            { ...owner, botId: writer, allowAllTools: false, allowedTools: ["write"] },
          ],
        },
      ]);
      await expect(previewMcpRelink(prisma, actor, input)).rejects.toMatchObject({
        code: "MCP_RELINK_EXISTS",
      });
      await prisma.botMcpServer.deleteMany({ where: { serverId } });
      await prisma.mcpServer.update({ where: { id: serverId }, data: { enabled: false } });
      expect(await confirmMcpRelink(prisma, actor, request)).toMatchObject({
        created: false,
        serverId,
      });
      expect(await prisma.botMcpServer.count({ where: { serverId } })).toBe(0);
      expect((await prisma.mcpServer.findUniqueOrThrow({ where: { id: serverId } })).enabled).toBe(
        false,
      );
      await prisma.mcpServer.delete({ where: { id: serverId } });
      await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
        code: "MCP_RELINK_EXISTS",
      });
      expect(await prisma.mcpServer.count({ where: { installId: input.installId } })).toBe(0);
    }));

  it("requires specific grants, an explicit confirmation and the exact preview", () =>
    runAsTenant(actor, async () => {
      const input = await install();
      const request = await prepare(input);
      for (const bad of [
        { assignments: [] },
        { assignments: [...assignments, ...assignments] },
        ...[[], ["*"], [" "], ["stock", "stock"]].map((allowedTools) => ({
          assignments: [{ botId, allowedTools }],
        })),
        { assignments: [{ botId, allowAllTools: true, allowedTools: ["read"] }] },
        { allBots: true },
        { source },
        { secretId: "other" },
        { serverId: "other" },
        { spaceId: other.spaceId },
      ]) {
        await expect(previewMcpRelink(prisma, actor, { ...input, ...bad })).rejects.toMatchObject({
          kind: "BAD_REQUEST",
        });
        await expect(confirmMcpRelink(prisma, actor, { ...request, ...bad })).rejects.toMatchObject(
          { kind: "BAD_REQUEST" },
        );
      }
      await expect(
        confirmMcpRelink(prisma, actor, {
          ...request,
          confirmed: false,
        } as unknown as typeof request),
      ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
      for (const changed of [
        { assignments: [{ botId, allowedTools: ["write"] }] },
        await install(),
        { previewDigest: "0".repeat(64) },
      ])
        await expect(
          confirmMcpRelink(prisma, actor, { ...request, ...changed }),
        ).rejects.toMatchObject({ code: "MCP_RELINK_STALE" });
      expect(await prisma.mcpServer.count({ where: { installId: input.installId } })).toBe(0);
    }));

  it("checks the original space, actor, installation kind and bot permissions", async () => {
    const request = await runAsTenant(actor, async () => prepare(await install()));
    for (const who of [peer, other])
      await runAsTenant(who, async () => {
        const choice = {
          installId: request.installId,
          assignments: [{ botId: who === other ? outside : botId, allowedTools: ["stock"] }],
        };
        await expect(previewMcpRelink(prisma, who, choice)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        await expect(
          confirmMcpRelink(prisma, who, { ...request, ...choice }),
        ).rejects.toMatchObject({ kind: "FORBIDDEN" });
      });
    await runAsTenant(actor, async () => {
      for (const agent of [outside, archived, privateBot]) {
        const choice = {
          installId: request.installId,
          assignments: [{ botId: agent, allowedTools: ["stock"] }],
        };
        await expect(previewMcpRelink(prisma, actor, choice)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        await expect(
          confirmMcpRelink(prisma, actor, { ...request, ...choice }),
        ).rejects.toMatchObject({ kind: "FORBIDDEN" });
      }
      await prisma.capabilityInstall.update({
        where: { id: request.installId },
        data: { kind: "plugin" },
      });
      await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
        kind: "FORBIDDEN",
      });
    });
  });

  it("refuses confirmation after the selected agent is archived", () =>
    runAsTenant(actor, async () => {
      const input = await install();
      const request = await prepare(input);
      await prisma.bot.update({ where: { id: writer }, data: { archivedAt: new Date() } });
      try {
        await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        expect(await prisma.mcpServer.count({ where: { installId: input.installId } })).toBe(0);
      } finally {
        await prisma.bot.update({ where: { id: writer }, data: { archivedAt: null } });
      }
    }));

  it("rechecks membership even with a valid preview for that space", async () => {
    const choice = await runAsTenant(other, () => install(null, source, other.spaceId));
    const input = { ...choice, assignments: [{ botId: outside, allowedTools: ["stock"] }] };
    const preview = await runAsTenant(other, () => previewMcpRelink(prisma, other, input));
    const member = await runAsSystem("remove fixture membership", () =>
      prisma.spaceMember.delete({
        where: { spaceId_userId: { spaceId: other.spaceId, userId: other.userId } },
      }),
    );
    try {
      await runAsTenant(other, async () => {
        await expect(previewMcpRelink(prisma, other, input)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        await expect(
          confirmMcpRelink(prisma, other, {
            ...input,
            confirmed: true,
            previewDigest: preview.previewDigest,
          }),
        ).rejects.toMatchObject({ kind: "FORBIDDEN" });
      });
    } finally {
      await runAsSystem("restore fixture membership", () =>
        prisma.spaceMember.create({ data: member }),
      );
    }
  });

  it("refuses an existing mapping even if a different tenant owns it and it is disabled", async () => {
    const input = await runAsTenant(actor, install);
    const request = await runAsTenant(actor, () => prepare(input));
    await runAsSystem("simulate a pre-existing hidden link", () =>
      prisma.mcpServer.create({
        data: {
          ...owner,
          userId: peer.userId,
          slug: "existing",
          name: "Other",
          installId: input.installId,
          endpoint: source,
          transport: "streamable_http",
          enabled: false,
        },
      }),
    );
    await runAsTenant(actor, async () => {
      await expect(previewMcpRelink(prisma, actor, input)).rejects.toMatchObject({
        code: "MCP_RELINK_EXISTS",
      });
      await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
        code: "MCP_RELINK_EXISTS",
      });
    });
  });

  it("fails closed on changed or unsafe sources and missing or foreign credential metadata", () =>
    runAsTenant(actor, async () => {
      const request = await prepare(await install());
      await prisma.capabilityInstall.update({
        where: { id: request.installId },
        data: { source: "https://changed.example.test/mcp" },
      });
      await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
        code: "MCP_RELINK_SOURCE",
      });
      for (const url of [
        "https://localhost/mcp",
        "https://example.test/mcp?token=fixture",
        "http://example.test/mcp",
      ])
        await expect(
          previewMcpRelink(prisma, actor, await install(null, url)),
        ).rejects.toMatchObject({ code: "MCP_RELINK_SOURCE" });
      for (const who of [peer, other]) {
        const secret = await runAsSystem("foreign credential metadata", () =>
          prisma.secret.create({
            data: {
              userId: who.userId,
              spaceId: who.spaceId,
              kind: "connector",
              ciphertext: "fixture-only",
            },
          }),
        );
        await expect(
          previewMcpRelink(prisma, actor, await install(secret.id)),
        ).rejects.toMatchObject({ code: "MCP_RELINK_CREDENTIAL" });
      }
      const secret = await prisma.secret.create({
        data: { ...owner, kind: "connector", ciphertext: "fixture-only" },
      });
      const stale = await prepare(await install(secret.id));
      await prisma.secret.delete({ where: { id: secret.id } });
      await expect(confirmMcpRelink(prisma, actor, stale)).rejects.toMatchObject({
        code: "MCP_RELINK_CREDENTIAL",
      });
      expect(await prisma.mcpServer.count({ where: { installId: stale.installId } })).toBe(0);
    }));

  it("rechecks space policy under lock without adding policy entries", async () => {
    const input = await runAsTenant(actor, install);
    const request = await runAsTenant(actor, () => prepare(input));
    const spaceId = actor.spaceId;
    await runAsSystem("limit fixture tools", () =>
      prisma.spacePolicy.create({ data: { spaceId, restrictTools: true, allowedTools: [] } }),
    );
    try {
      await runAsTenant(actor, async () => {
        await expect(previewMcpRelink(prisma, actor, input)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        await expect(confirmMcpRelink(prisma, actor, request)).rejects.toMatchObject({
          kind: "FORBIDDEN",
        });
        expect(await prisma.mcpServer.count({ where: { installId: input.installId } })).toBe(0);
      });
      const allowedTools = [spaceToolKey("capability", input.installId)];
      await runAsSystem("allow the original installation", () =>
        prisma.spacePolicy.update({ where: { spaceId }, data: { allowedTools } }),
      );
      await runAsTenant(actor, async () => {
        expect(await confirmMcpRelink(prisma, actor, request)).toMatchObject({ created: true });
        expect(
          (await prisma.spacePolicy.findUniqueOrThrow({ where: { spaceId } })).allowedTools,
        ).toEqual(allowedTools);
      });
    } finally {
      await runAsSystem("remove fixture policy", () =>
        prisma.spacePolicy.delete({ where: { spaceId } }),
      );
    }
  });
});
