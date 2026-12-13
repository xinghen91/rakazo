import { mcpToolName } from "@rakazo/adapters";
import type { ActionApprovalRule } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { matchCoordinationCapabilities } from "./capabilities.js";

type Deps = Parameters<typeof matchCoordinationCapabilities>[0];
type Discovery = NonNullable<Deps["discoveries"]>[number];
const scope = { spaceId: "space", userId: "member" };
const read = "mcp:stock:get_items";
const write = "mcp:stock:update_item";

function fixture() {
  const checkedAt = new Date(Date.now() - 1000);
  const validUntil = new Date(Date.now() + 60_000);
  const discovery: Discovery = {
    ...scope,
    serverId: "inventory",
    revision: 2,
    checkedAt,
    validUntil,
    auth: { status: "connected", secretId: "private-ref", expiresAt: validUntil },
    tools: ["get_items", "update_item"].map((name) => ({
      name,
      approvalKey: mcpToolName("stock", name),
      readOnly: name === "get_items",
    })),
  };
  const server = {
    id: discovery.serverId,
    slug: "stock",
    revision: discovery.revision,
    healthCheckedAt: checkedAt,
    healthStatus: "ok",
    healthToolCount: 2,
    secretId: "private-ref",
    transport: "streamable_http",
    organizationId: null as string | null,
    allBots: false,
    assignments: [{ botId: "a", allowAllTools: false, allowedTools: ["get_items"] }],
  };
  const servers = [server];
  const rules: ActionApprovalRule[] = [];
  const bots = ["a", "b"].map((id) => ({
    id,
    name: id,
    maxTaskConcurrency: 5,
    disabledBuiltinTools: [] as string[],
    computerId: null as string | null,
    computerSwitching: false,
    computer: null as null | {
      spaceId: string;
      kind?: string;
      state: string;
      restorePending: boolean;
      controlHolder?: string;
      controlLeaseExpiresAt?: Date | null;
      controlBotId?: string | null;
    },
    _count: { runs: 0 },
  }));
  const secrets = [{ id: server.secretId }];
  const skills = [
    {
      id: "tracking",
      name: "Inventory",
      description: read,
      content: "private body",
      source: "user",
    },
  ];
  const labs = ["board"];
  const prisma = {
    spaceMember: {
      findFirst: async () => ({ member: { user: { labs } } }),
      findUnique: async () => null,
    },
    bot: { findMany: async () => [...bots] },
    user: { findUnique: async () => ({ hiddenBuiltinSkills: [] }) },
    space: { findFirst: async () => null },
    agentSkill: { findMany: async () => skills },
    spacePolicy: { findUnique: async () => null },
    spaceSettingOverride: { findUnique: async () => null },
    userModelRoleChoice: { findMany: async () => [] },
    mcpServer: { findMany: async () => servers },
    secret: { findMany: async () => secrets },
    userActionApprovalRule: { findMany: async () => rules },
  } as unknown as PrismaClient;
  const deps: Deps = {
    prisma,
    billingEnabled: false,
    discoveries: [discovery],
    defaults: { deployment: { provider: "openai", model: "test" }, env: {} },
  };
  const match = (...requirements: string[][]) =>
    runAsTenant(scope, () =>
      matchCoordinationCapabilities(deps, scope, {
        nodes: requirements.map((capabilities, index) => ({ key: String(index), capabilities })),
      }),
    );
  const ids = async (...needs: string[]) => (await match(needs))[0]!.candidates.map((c) => c.botId);
  return { match, ids, deps, bots, rules, discovery, server, servers, secrets, labs, skills };
}

describe("coordination capability matching", () => {
  it("keeps the tenant transaction scoped and rechecks the selected organization model separately", async () => {
    const { deps, ids } = fixture();
    Object.assign(deps.prisma.spaceMember, {
      findUnique: async () => ({
        organizationModelConnectionId: "shared",
        organizationModelProvider: "openai",
        organizationModelId: "test",
      }),
    });
    expect(await ids()).toEqual([]);
    let connected = true;
    deps.organizationModelPrisma = {
      $transaction: async () => {},
      organizationModelConnection: { findFirst: async () => (connected ? { id: "shared" } : null) },
    } as unknown as PrismaClient;
    expect(await ids()).toEqual(["a", "b"]);
    connected = false;
    expect(await ids()).toEqual([]);
  });

  it("rejects unscoped or mismatched actors and rechecks board access", async () => {
    const { deps, labs, ids } = fixture();
    const call = () => matchCoordinationCapabilities(deps, scope, { nodes: [] });
    await expect(call()).rejects.toThrow(IsolationError);
    await expect(runAsTenant({ ...scope, spaceId: "other" }, call)).rejects.toThrow(IsolationError);
    await expect(runAsTenant({ ...scope, userId: "other" }, call)).rejects.toThrow(IsolationError);
    labs.length = 0;
    await expect(ids()).rejects.toThrow(IsolationError);
  });

  it("requires all capabilities on the same agent and keeps independent nodes available", async () => {
    const { match, bots, ids, skills } = fixture();
    bots[0]!.disabledBuiltinTools.push("skill_read");
    const results = await match(
      [read, "skill:Inventory"],
      ["inventory", "skill-id:tracking"],
      [read],
      ["unknown"],
    );
    expect(results[0]).toMatchObject({
      nodeKey: "0",
      candidates: [],
      missingCapabilities: ["skill:Inventory"],
      excluded: [
        { botId: "a", missingCapabilities: ["skill:Inventory"] },
        { botId: "b", missingCapabilities: [read] },
      ],
    });
    expect(results[1]?.candidates).toMatchObject([{ botId: "b" }]);
    expect(results[2]?.candidates).toMatchObject([{ botId: "a" }]);
    expect(results[3]?.missingCapabilities).toEqual(["unknown"]);
    expect(JSON.stringify(results)).not.toMatch(/private body|private-ref/);
    skills.length = 0;
    expect(await ids("skill:Inventory")).toEqual([]);
  });

  it("orders available agents by load and excludes unready agents even for empty requirements", async () => {
    const { bots, ids, deps, match } = fixture();
    bots[0]!._count.runs = 1;
    expect(await ids()).toEqual(["b", "a"]);
    expect(await ids("agent:a")).toEqual(["a"]);
    bots[1]!.computerSwitching = true;
    bots[0]!.maxTaskConcurrency = 1;
    expect((await match([]))[0]?.excluded.map((item) => item.reason)).toEqual([
      "computer",
      "capacity",
    ]);
    bots[1]!.computerSwitching = false;
    bots[0]!.disabledBuiltinTools.push("ticket_comment");
    expect((await match([]))[0]?.excluded.map((item) => item.reason)).toEqual(["ticket_comment"]);
    bots[0]!.disabledBuiltinTools.push("ticket_get");
    deps.defaults = { env: {} };
    expect((await match([]))[0]?.excluded.map((item) => item.reason)).toEqual([
      "model",
      "ticket_get",
    ]);
    deps.billingEnabled = true;
    expect((await match([]))[0]?.excluded[0]?.reason).toBe("quota");
  });

  it("allows lazy-bootable or sandbox-less computers while blocking damaged or transitional ones", async () => {
    const { bots, ids, match } = fixture();
    bots[0]!.computerId = "pc-a";
    bots[1]!.computerId = "pc-b";
    bots[0]!.computer = {
      spaceId: scope.spaceId,
      kind: "docker",
      state: "stopped",
      restorePending: false,
    };
    bots[1]!.computer = {
      spaceId: scope.spaceId,
      kind: "docker",
      state: "suspended",
      restorePending: false,
    };
    expect(await ids()).toEqual(["a", "b"]);

    bots[0]!.computer.state = "quarantined";
    bots[1]!.computer.state = "error";
    expect((await match([]))[0]?.excluded.map((item) => item.reason)).toEqual([
      "computer",
      "computer",
    ]);

    bots[1]!.computer = {
      spaceId: scope.spaceId,
      kind: "none",
      state: "error",
      restorePending: false,
    };
    expect(await ids()).toEqual(["b"]);
  });

  it("never infers access from registration, health, a skill description or the grant alone", async () => {
    const { ids, deps, server, discovery } = fixture();
    expect(await ids(read)).toEqual(["a"]);
    expect(await ids("mcp:stock")).toEqual([]);
    expect(await ids("mcp:stock:GET_ITEMS")).toEqual([]);
    server.assignments[0]!.allowAllTools = true;
    expect(await ids("mcp:stock:list_unseen")).toEqual([]);
    discovery.userId = "other";
    expect(await ids(read)).toEqual([]);
    deps.discoveries = [];
    expect(await ids(read)).toEqual([]);
  });

  it("rechecks explicit grants before allBots and uses the runtime approval identity", async () => {
    const { ids, rules, server } = fixture();
    server.allBots = true;
    server.assignments[0]!.allowedTools = [];
    const name = mcpToolName("stock", "get_items");
    expect(await ids(name)).toEqual(["b"]);
    expect(await ids(write)).toEqual([]);
    rules.push({
      matchKind: "tool",
      matchValue: mcpToolName("stock", "update_item"),
      effect: "always_allow",
    });
    expect(await ids(write)).toEqual(["b"]);
    rules.push({ matchKind: "tool", matchValue: name, effect: "require_approval" });
    expect(await ids(read)).toEqual([]);
    rules.push({
      matchKind: "tool",
      matchValue: mcpToolName("stock", "update_item"),
      effect: "deny",
    });
    expect(await ids(write)).toEqual([]);
    server.allBots = false;
    rules.length = 0;
    expect(await ids(read)).toEqual([]);
  });

  it("never falls through a shadowing personal server to a same-slug organization grant", async () => {
    const { ids, server, servers } = fixture();
    server.organizationId = "org";
    server.allBots = true;
    servers.push({
      ...server,
      organizationId: null,
      id: "own",
      allBots: false,
      assignments: [{ botId: "a", allowAllTools: false, allowedTools: [] }],
    });
    expect(await ids(read)).toEqual(["b"]);
  });

  it("rejects stale or revoked authorizations, including a secret removed without a revision bump", async () => {
    const { discovery, secrets, ids } = fixture();
    expect(await ids(read)).toEqual(["a"]);
    discovery.auth = { status: "revoked" };
    expect(await ids(read)).toEqual([]);
    discovery.auth = { status: "connected", secretId: "private-ref", expiresAt: new Date(0) };
    expect(await ids(read)).toEqual([]);
    discovery.auth.expiresAt = null;
    secrets.length = 0;
    expect(await ids(read)).toEqual([]);
  });

  it("invalidates the list after a new probe, config change, failed check, expiry or machine policy change", async () => {
    const { server, discovery, ids } = fixture();
    server.healthCheckedAt = new Date(0);
    expect(await ids(read)).toEqual([]);
    server.healthCheckedAt = discovery.checkedAt;
    server.revision++;
    expect(await ids(read)).toEqual([]);
    server.revision--;
    server.healthStatus = "error";
    expect(await ids(read)).toEqual([]);
    server.healthStatus = "ok";
    server.transport = "stdio";
    expect(await ids(read)).toEqual([]);
    server.transport = "streamable_http";
    discovery.validUntil = new Date(0);
    expect(await ids(read)).toEqual([]);
  });
});
