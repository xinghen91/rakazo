import { mcpToolName, TOKEN_REFRESH_SKEW_MS } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coordinationMcpTools } from "./capabilities-mcp.js";
import { coordinationDiscovery } from "./discovery.js";

type Check = Parameters<ReturnType<typeof coordinationDiscovery>["record"]>[0];
const actor = { spaceId: "space", userId: "owner" };
const now = Date.UTC(2026, 11, 13);
const read = mcpToolName("warehouse", "get_inventory");

function checked(time = now): Check {
  const observedAt = new Date(time);
  const server = { id: "id", slug: "warehouse", revision: 3, enabled: true, secretId: null };
  return {
    actor,
    server,
    observedAt,
    oauth: {
      status: "none",
      clientId: null,
      authorizationServer: null,
      credential: false,
      hasBearerToken: false,
      defaultClient: false,
    },
    probe: {
      status: "ok",
      toolCount: 2,
      message: "omitted",
      tools: [{ name: "get_inventory", approvalKey: read, readOnly: true, description: "omitted" }],
    },
    saved: {
      ...server,
      hasSecret: false,
      oauthStatus: "none",
      oauthClientId: null,
      health: { status: "ok", toolCount: 2, checkedAt: observedAt.toISOString(), message: null },
    },
  };
}

function connected(): Check {
  const check = checked();
  check.server.secretId = "reference";
  check.saved.hasSecret = true;
  check.oauth.credential = true;
  check.oauth.status = check.saved.oauthStatus = "connected";
  return check;
}

function root() {
  return {} as PrismaClient;
}

describe("server-side coordination discovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does no work on a miss and stores only isolated copies of permission metadata", () =>
    runAsTenant(actor, () => {
      const prisma = root();
      const store = coordinationDiscovery(prisma);
      expect(store.read(actor)).toEqual([]);
      const check = checked();
      store.record(check);
      check.probe.tools![0]!.name = "changed";
      check.observedAt.setTime(0);
      const [snapshot] = coordinationDiscovery(prisma).read(actor);
      expect(snapshot?.tools).toEqual([
        { name: "get_inventory", approvalKey: read, readOnly: true },
      ]);
      expect(snapshot?.auth).toEqual({ status: "public" });
      expect(snapshot?.checkedAt.getTime()).toBe(now);
      expect(JSON.stringify(snapshot)).not.toContain("omitted");
      snapshot!.validUntil.setTime(0);
      snapshot!.tools[0]!.readOnly = false;
      expect(store.read(actor)[0]?.tools[0]?.readOnly).toBe(true);
      expect(coordinationDiscovery(root()).read(actor)).toEqual([]);
      vi.setSystemTime(now + 300_000);
      expect(store.read(actor)).toEqual([]);
    }));

  it("refuses unscoped and mismatched actors on both sides", async () => {
    const store = coordinationDiscovery(root());
    expect(() => store.read(actor)).toThrow(IsolationError);
    await runAsTenant(actor, () => store.record(checked()));
    for (const peer of [
      { ...actor, userId: "peer" },
      { ...actor, spaceId: "other" },
    ]) {
      await runAsTenant(peer, () => {
        expect(store.read(peer)).toEqual([]);
        expect(() => store.read(actor)).toThrow(IsolationError);
        expect(() => store.record(checked())).toThrow(IsolationError);
      });
    }
  });

  it("rejects uncommitted, stale, inconsistent or ambiguous probe evidence", () =>
    runAsTenant(actor, () => {
      const mutations: Array<(c: Check) => void> = [
        (c) => {
          c.saved.health.checkedAt = null;
        },
        (c) => {
          c.saved.revision++;
        },
        (c) => {
          c.saved.enabled = false;
        },
        (c) => {
          c.saved.health.toolCount = 4;
        },
        (c) => {
          c.probe.status = "error";
        },
        (c) => {
          delete c.probe.tools;
        },
        (c) => {
          c.probe.tools![0]!.approvalKey = mcpToolName("elsewhere", "get_inventory");
        },
        (c) => {
          c.probe.tools!.push(c.probe.tools![0]!);
        },
        (c) => {
          c.oauth.defaultClient = true;
        },
      ];
      for (const mutate of mutations) {
        const store = coordinationDiscovery(root());
        const check = checked();
        mutate(check);
        store.record(check);
        expect(store.read(actor)).toEqual([]);
      }
      const store = coordinationDiscovery(root());
      store.record(checked(now - 300_000));
      store.record(checked(now + 1));
      expect(store.read(actor)).toEqual([]);
    }));

  it("requires trusted expiry for OAuth and leaves the runtime refresh window free", () =>
    runAsTenant(actor, () => {
      for (const expiry of [undefined, null, Number.NaN, now - 1, now + TOKEN_REFRESH_SKEW_MS]) {
        const store = coordinationDiscovery(root());
        store.record({ ...connected(), credentialExpiresAt: expiry });
        expect(store.read(actor)).toEqual([]);
      }
      const store = coordinationDiscovery(root());
      const expiry = now + TOKEN_REFRESH_SKEW_MS + 5_000;
      store.record({ ...connected(), credentialExpiresAt: expiry });
      expect(store.read(actor)[0]).toMatchObject({
        validUntil: new Date(now + 5_000),
        auth: { status: "connected", secretId: "reference", expiresAt: new Date(expiry) },
      });
      vi.setSystemTime(now + 5_000);
      expect(store.read(actor)).toEqual([]);
    }));

  it("does not elevate an OAuth registration, reconnect state or missing credential", () =>
    runAsTenant(actor, () => {
      const registration = connected();
      registration.oauth.status = registration.saved.oauthStatus = "none";
      registration.oauth.clientId = registration.saved.oauthClientId = "registered";
      const reconnect = connected();
      reconnect.oauth.status = reconnect.saved.oauthStatus = "reconnect";
      const missing = connected();
      missing.saved.hasSecret = false;
      for (const check of [registration, reconnect, missing]) {
        const store = coordinationDiscovery(root());
        store.record({ ...check, credentialExpiresAt: now + 120_000 });
        expect(store.read(actor)).toEqual([]);
      }
    }));

  it("drops an older result and invalidates on a subsequent failed check", () =>
    runAsTenant(actor, () => {
      const store = coordinationDiscovery(root());
      store.record(checked(now - 1));
      store.record(checked(now - 10));
      expect(store.read(actor)[0]?.checkedAt.getTime()).toBe(now - 1);
      const failed = checked();
      failed.probe = { status: "error" };
      failed.saved.health.status = "error";
      store.record(failed);
      expect(store.read(actor)).toEqual([]);
      store.record(checked(now - 2));
      store.record(checked(now));
      expect(store.read(actor)).toEqual([]);
      vi.setSystemTime(now + 1);
      store.record(checked(now + 1));
      expect(store.read(actor)).toHaveLength(1);
    }));

  it("does not let a later result with an indistinguishable timestamp substitute new tools", () =>
    runAsTenant(actor, () => {
      const store = coordinationDiscovery(root());
      store.record(checked());
      const collision = checked();
      const tool = collision.probe.tools![0]!;
      tool.name = "get_other";
      tool.approvalKey = mcpToolName("warehouse", tool.name);
      store.record(collision);
      store.record(checked());
      expect(store.read(actor)).toEqual([]);
    }));

  it("feeds the real matcher without caching agent permissions or credential validity", () =>
    runAsTenant(actor, async () => {
      const check = connected();
      const grant = { botId: "bot", allowAllTools: false, allowedTools: ["get_inventory"] };
      const server = {
        ...check.server,
        healthCheckedAt: check.observedAt,
        healthToolCount: 2,
        healthStatus: "ok",
        transport: "streamable_http",
        allBots: false,
        assignments: [grant],
      };
      const prisma = {
        spacePolicy: { findUnique: async () => null },
        mcpServer: { findMany: async () => [server] },
        secret: { findMany: async () => [{ id: "reference" }] },
        spaceSettingOverride: { findUnique: async () => null },
        userActionApprovalRule: { findMany: async () => [] },
      } as unknown as PrismaClient;
      const store = coordinationDiscovery(prisma);
      store.record({ ...check, credentialExpiresAt: now + 180_000 });
      const permitted = async () => {
        const tools = await coordinationMcpTools({ prisma, discoveries: store.read(actor) }, [
          "bot",
          "peer",
        ]);
        expect(tools.get("peer")?.size).toBe(0);
        return tools.get("bot")?.has(read);
      };
      expect(await permitted()).toBe(true);
      grant.allowedTools = [];
      expect(await permitted()).toBe(false);
      grant.allowedTools.push("get_inventory");
      server.healthCheckedAt = new Date(now + 1);
      expect(await permitted()).toBe(false);
      server.healthCheckedAt = check.observedAt;
      server.secretId = "rotated";
      expect(await permitted()).toBe(false);
    }));
});
