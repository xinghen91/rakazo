import type { SecretStore } from "@rakazo/adapter-kit";
import type { PluginRepoFetcher } from "@rakazo/adapters";
import { pluginPreviewDto, previewPluginInstall } from "@rakazo/adapters";
import type { Actor, PluginPart, RpcInput } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { appHandler, handle } from "../router-test-support.js";
import {
  detectCapabilityPermissionChanges,
  rollbackCapabilityInstall,
  upgradeCapabilityInstall,
} from "./lifecycle.js";

const source = "https://github.com/example/plugin";
const shaV1 = "1".repeat(40);
const shaV2 = "2".repeat(40);
const shaV3 = "3".repeat(40);

const ownerActor: Actor = {
  spaceId: "space-1",
  userId: "user-owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};

const memberActor: Actor = {
  spaceId: "space-1",
  userId: "user-member",
  email: "member@example.test",
  isDeploymentOwner: false,
};

type RepoRevision = {
  resolvedSha: string;
  files: Array<{ path: string; content: string }>;
};

function makeRevision(
  sha: string,
  options: {
    skills?: Array<{ name: string; description: string; body: string; extraFile?: string }>;
    servers?: Record<
      string,
      { type: "http" | "sse"; url: string; headers?: Record<string, string> }
    >;
  },
): RepoRevision {
  const files: Array<{ path: string; content: string }> = [
    { path: ".grok-plugin/plugin.json", content: JSON.stringify({ name: "example-plugin" }) },
  ];
  for (const skill of options.skills ?? []) {
    files.push({
      path: `skills/${skill.name}/SKILL.md`,
      content: `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.body}\n`,
    });
    if (skill.extraFile) {
      files.push({
        path: `skills/${skill.name}/${skill.extraFile}`,
        content: "reference content",
      });
    }
  }
  if (options.servers && Object.keys(options.servers).length > 0) {
    files.push({
      path: ".mcp.json",
      content: JSON.stringify({ mcpServers: options.servers }),
    });
  }
  return { resolvedSha: sha, files };
}

const v1Repo = makeRevision(shaV1, {
  skills: [
    { name: "audit-skill", description: "Audit v1", body: "Audit instructions v1" },
    { name: "legacy-skill", description: "Legacy v1", body: "Legacy instructions v1" },
  ],
  servers: {
    inventory: {
      type: "http",
      url: "https://inventory.example.test/mcp",
      headers: { "X-Tenant": "tenant-v1" },
    },
  },
});

// Safe in-place upgrade: updates existing skill text only, no new permissions/servers/skills/files.
const v2SafeRepo = makeRevision(shaV2, {
  skills: [{ name: "audit-skill", description: "Audit v2", body: "Audit instructions v2" }],
  servers: {
    inventory: {
      type: "http",
      url: "https://inventory.example.test/mcp",
      headers: { "X-Tenant": "tenant-v2" },
    },
  },
});

// Permission-expanding upgrade: changes MCP endpoint, adds a new server and adds a new skill.
const v3ExpandedRepo = makeRevision(shaV3, {
  skills: [
    {
      name: "audit-skill",
      description: "Audit v3",
      body: "Audit instructions v3",
      extraFile: "references/checklist.md",
    },
    { name: "billing-skill", description: "Billing v3", body: "Billing instructions v3" },
  ],
  servers: {
    inventory: {
      type: "http",
      url: "https://inventory-v3.example.test/mcp",
      headers: { "X-Tenant": "tenant-v3", "X-Admin-Scope": "write" },
    },
    billing: {
      type: "http",
      url: "https://billing.example.test/mcp",
    },
  },
});

function createRevisionFetcher(revisions: Record<string, RepoRevision>): PluginRepoFetcher {
  return async ({ ref }) => {
    const entry = ref ? revisions[ref] : undefined;
    if (!entry) throw new Error(`Unknown revision ${String(ref)}`);
    return entry;
  };
}

type StoredSkill = {
  id: string;
  installId: string;
  spaceId: string | null;
  userId: string | null;
  organizationId: string | null;
  allSpaces: boolean;
  name: string;
  description: string;
  content: string;
  files: unknown;
  source: string;
};

type StoredServer = {
  id: string;
  installId: string;
  spaceId: string | null;
  userId: string | null;
  organizationId: string | null;
  allSpaces: boolean;
  name: string;
  description: string;
  slug: string;
  transport: string;
  endpoint: string | null;
  headers: Record<string, boolean>;
  secretId: string | null;
  enabled: boolean;
  allBots: boolean;
  revision: number;
};

async function createHarness(options?: {
  organizationId?: string | null;
  isOrgAdmin?: boolean;
  initialParts?: PluginPart[];
  initialServerEnabled?: boolean;
  initialServerAllBots?: boolean;
  initialServerCustomName?: string;
  initialServerSecretId?: string | null;
  initialSkillPolicies?: Array<{ skillId: string; mode: string; revision: number }>;
  hasSkillReceipt?: boolean;
  revisions?: Record<string, RepoRevision>;
}) {
  const revisions = options?.revisions ?? {
    [shaV1]: v1Repo,
    [shaV2]: v2SafeRepo,
    [shaV3]: v3ExpandedRepo,
  };
  const fetcher = createRevisionFetcher(revisions);
  const v1Loaded = await previewPluginInstall({ source: `${source}@${shaV1}`, fetcher });
  const v2Loaded = await previewPluginInstall({ source: `${source}@${shaV2}`, fetcher });
  const v3Loaded = await previewPluginInstall({ source: `${source}@${shaV3}`, fetcher });

  const organizationId = options?.organizationId ?? null;
  const parts: PluginPart[] = options?.initialParts ?? ["connector", "skills"];

  let installRow = {
    id: "install-1",
    kind: "plugin",
    name: "Example Plugin",
    source,
    version: v1Loaded.resolvedSha,
    digest: v1Loaded.digest,
    secretId: null as string | null,
    spaceId: organizationId ? null : ownerActor.spaceId,
    userId: organizationId ? null : ownerActor.userId,
    organizationId,
    allSpaces: !organizationId,
    availableIn: [] as Array<{ spaceId: string }>,
    config: {
      ...pluginPreviewDto(v1Loaded),
      requestedRef: shaV1,
      subdir: null,
      parts,
    } as Record<string, unknown>,
    createdAt: new Date(0),
  };

  const skills: StoredSkill[] = parts.includes("skills")
    ? v1Loaded.skills.map((skill, index) => ({
        id: `skill-${index + 1}`,
        installId: installRow.id,
        spaceId: installRow.spaceId,
        userId: installRow.userId,
        organizationId: installRow.organizationId,
        allSpaces: installRow.allSpaces,
        name: skill.name,
        description: skill.description,
        content: skill.content,
        files: skill.files ?? null,
        source: "plugin",
      }))
    : [];

  const skillPolicies: Array<{
    skillId: string;
    spaceId: string;
    userId: string;
    mode: string;
    revision: number;
  }> = (options?.initialSkillPolicies ?? []).map((entry) => ({
    ...entry,
    spaceId: ownerActor.spaceId,
    userId: ownerActor.userId,
  }));

  const servers: StoredServer[] = parts.includes("connector")
    ? v1Loaded.mcpServers.map((server, index) => ({
        id: `server-${index + 1}`,
        installId: installRow.id,
        spaceId: installRow.spaceId,
        userId: installRow.userId,
        organizationId: installRow.organizationId,
        allSpaces: installRow.allSpaces,
        name: options?.initialServerCustomName ?? `${v1Loaded.name}: ${server.name}`,
        description: "User-tuned server description",
        slug: `example-${index + 1}`,
        transport: server.transport,
        endpoint: server.endpoint,
        headers: { "X-Tenant": true },
        secretId:
          options?.initialServerSecretId !== undefined
            ? options.initialServerSecretId
            : "user-secret-1",
        enabled: options?.initialServerEnabled ?? true,
        allBots: options?.initialServerAllBots ?? Boolean(organizationId),
        revision: 1,
      }))
    : [];

  const removedServerIds: string[] = [];
  let secretCounter = 0;
  let skillCounter = skills.length;
  let serverCounter = servers.length;

  const prisma = {
    spacePolicy: { findUnique: async () => null, findMany: async () => [] },
    space: {
      findUnique: vi.fn(async () => (organizationId ? { organizationId } : null)),
    },
    member: {
      findFirst: vi.fn(async () =>
        organizationId && (options?.isOrgAdmin ?? true) ? { role: "admin" } : { role: "member" },
      ),
    },
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn().mockResolvedValue([{ bypass: null }]),
    capabilityInstall: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === installRow.id ? { ...installRow } : null,
      ),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        installRow = { ...installRow, ...data } as typeof installRow;
        return { ...installRow };
      }),
    },
    skillInstallReceipt: {
      findFirst: vi.fn(async () => (options?.hasSkillReceipt ? { requestId: "orig-req" } : null)),
    },
    agentSkillPolicy: {
      findFirst: vi.fn(async ({ where }: { where: { skillId?: { in?: string[] } } }) => {
        const ids = new Set(where.skillId?.in ?? []);
        return (
          skillPolicies.find(
            (policy) =>
              ids.has(policy.skillId) && (policy.mode === "selected" || policy.mode === "disabled"),
          ) ?? null
        );
      }),
      create: vi.fn(
        async ({
          data,
        }: {
          data: {
            skillId: string;
            spaceId: string;
            userId: string;
            mode: string;
            revision: number;
          };
        }) => {
          skillPolicies.push(data);
          return data;
        },
      ),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    botSkillBinding: {
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    agentSkill: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(
        async (args?: { where?: { installId?: string; name?: { equals?: string } } }) => {
          const where = args?.where;
          return skills
            .filter((skill) => {
              if (where?.installId && skill.installId !== where.installId) return false;
              if (
                where?.name?.equals &&
                skill.name.toLowerCase() !== where.name.equals.toLowerCase()
              ) {
                return false;
              }
              return true;
            })
            .map((skill) => ({ ...skill, availableIn: [] }));
        },
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<StoredSkill> }) => {
          const row = skills.find((skill) => skill.id === where.id);
          if (!row) throw new Error(`Missing skill ${where.id}`);
          Object.assign(row, data);
          return { ...row };
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<StoredSkill, "id"> }) => {
        skillCounter += 1;
        const created: StoredSkill = { ...data, id: `skill-${skillCounter}` };
        skills.push(created);
        return { ...created };
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id?: { in?: string[] } } }) => {
        const drop = new Set(where.id?.in ?? []);
        for (let idx = skills.length - 1; idx >= 0; idx -= 1) {
          if (drop.has(skills[idx]!.id)) skills.splice(idx, 1);
        }
        return { count: drop.size };
      }),
    },
    agentSkillSpace: { createMany: vi.fn() },
    mcpServer: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => servers.map((server) => ({ ...server }))),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown> & { revision?: { increment: number } };
        }) => {
          const row = servers.find((server) => server.id === where.id);
          if (!row) throw new Error(`Missing server ${where.id}`);
          const { revision, ...rest } = data;
          Object.assign(row, rest);
          if (revision?.increment) row.revision += revision.increment;
          return { ...row };
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<StoredServer, "id" | "revision"> }) => {
        serverCounter += 1;
        const created: StoredServer = { ...data, id: `server-${serverCounter}`, revision: 1 };
        servers.push(created);
        return { ...created };
      }),
    },
    mcpServerSpace: { createMany: vi.fn() },
    botMcpServer: {
      createMany: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    secret: {
      create: vi.fn(async () => ({ id: "secret-row" })),
      count: vi.fn(async () => 1),
    },
    botSecret: { count: vi.fn(async () => 0) },
    vaultCredential: { count: vi.fn(async () => 0) },
    integrationProviderConfig: { count: vi.fn(async () => 0) },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (run: (tx: typeof prisma) => unknown) =>
    run(prisma),
  );

  const secrets = {
    put: vi.fn(async () => {
      secretCounter += 1;
      return { id: `secret-new-${secretCounter}`, ciphertext: "encrypted-material" };
    }),
    delete: vi.fn(async () => undefined),
  } as unknown as SecretStore;

  const removeServers = vi.fn(async (_tx: unknown, toRemove: { id: string }[]) => {
    for (const server of toRemove) {
      removedServerIds.push(server.id);
      const idx = servers.findIndex((item) => item.id === server.id);
      if (idx >= 0) servers.splice(idx, 1);
    }
  });
  const onOrganizationChange = vi.fn(async () => undefined);
  const onSpaceChange = vi.fn(async () => undefined);

  return {
    v1Loaded,
    v2Loaded,
    v3Loaded,
    prisma,
    secrets,
    skills,
    skillPolicies,
    servers,
    removedServerIds,
    onOrganizationChange,
    onSpaceChange,
    getInstall: () => installRow,
    deps: {
      prisma: prisma as never,
      secrets,
      fetcher,
      assertEndpoint: vi.fn(async () => undefined),
      removeServers,
      onOrganizationChange,
      onSpaceChange,
    },
  };
}

describe("capabilities lifecycle (R5 upgrade & rollback)", () => {
  it("upgrades in place, preserves skill/server IDs & user settings, records revision history, and replays requestId idempotently", async () => {
    const h = await createHarness({
      initialServerEnabled: false,
      initialServerAllBots: false,
      initialServerCustomName: "My Custom Inventory Server",
      initialSkillPolicies: [{ skillId: "skill-1", mode: "disabled", revision: 3 }],
    });

    const request: RpcInput<"capabilities/upgrade"> = {
      installId: "install-1",
      expectedDigest: h.v1Loaded.digest,
      expectedVersion: shaV1,
      targetSource: `${source}@${shaV2}`,
      targetDigest: h.v2Loaded.digest,
      approvedPermissionChanges: false,
      requestId: "req-upgrade-v2",
    };

    const result = await upgradeCapabilityInstall(h.deps, ownerActor, request);
    expect(result.upgraded).toBe(true);
    expect(result.previousRevisionId).toMatch(/^rev_[a-f0-9]{16}$/);
    expect(result.install.version).toBe(shaV2);
    expect(result.install.digest).toBe(h.v2Loaded.digest);

    // Existing audit-skill was updated in place (same ID, disabled policy preserved); legacy-skill removed.
    expect(h.skills).toHaveLength(1);
    expect(h.skills[0]).toMatchObject({
      id: "skill-1",
      name: "audit-skill",
      description: "Audit v2",
    });
    expect(h.skills[0]?.content).toContain("Audit instructions v2");
    expect(h.prisma.agentSkillPolicy.update).not.toHaveBeenCalled();
    expect(h.prisma.agentSkillPolicy.deleteMany).not.toHaveBeenCalled();

    // Existing server updated in place without overwriting user-configured enabled/allBots/name/description/secret.
    expect(h.servers).toHaveLength(1);
    expect(h.servers[0]).toMatchObject({
      id: "server-1",
      name: "My Custom Inventory Server",
      description: "User-tuned server description",
      enabled: false,
      allBots: false,
      secretId: "user-secret-1",
      revision: 2,
    });
    expect(h.prisma.botMcpServer.createMany).not.toHaveBeenCalled();
    expect(h.prisma.botMcpServer.updateMany).not.toHaveBeenCalled();
    expect(h.onSpaceChange).toHaveBeenCalledWith(ownerActor.spaceId);

    // Replaying with the exact same requestId returns the original result without mutating again.
    const updateCallsBefore = h.prisma.capabilityInstall.update.mock.calls.length;
    const replayed = await upgradeCapabilityInstall(h.deps, ownerActor, request);
    expect(replayed).toEqual(result);
    expect(h.prisma.capabilityInstall.update).toHaveBeenCalledTimes(updateCallsBefore);
  });

  it("rejects digest or version conflicts with 409 CONFLICT and leaves the old version intact", async () => {
    const h = await createHarness();
    const snapshotBefore = structuredClone(h.getInstall());

    await expect(
      upgradeCapabilityInstall(h.deps, ownerActor, {
        installId: "install-1",
        expectedDigest: `sha256:${"f".repeat(64)}`,
        expectedVersion: shaV1,
        targetSource: `${source}@${shaV2}`,
        targetDigest: h.v2Loaded.digest,
        approvedPermissionChanges: true,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    await expect(
      upgradeCapabilityInstall(h.deps, ownerActor, {
        installId: "install-1",
        expectedDigest: h.v1Loaded.digest,
        expectedVersion: "0".repeat(40),
        targetSource: `${source}@${shaV2}`,
        targetDigest: h.v2Loaded.digest,
        approvedPermissionChanges: true,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.getInstall()).toEqual(snapshotBefore);
    expect(h.skills.map((skill) => skill.name)).toEqual(["audit-skill", "legacy-skill"]);
  });

  it("blocks upgrades introducing new permissions or sensitive capabilities until approvedPermissionChanges is true", async () => {
    const h = await createHarness();
    const changes = detectCapabilityPermissionChanges(
      pluginPreviewDto(h.v1Loaded),
      ["connector", "skills"],
      pluginPreviewDto(h.v3Loaded),
      ["connector", "skills"],
    );
    expect(changes.length).toBeGreaterThan(0);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.stringContaining("added skill:billing-skill"),
        expect.stringContaining("changed mcp endpoint:inventory"),
        expect.stringContaining("added mcp server:billing"),
      ]),
    );

    // Unapproved upgrade is rejected without touching the database.
    await expect(
      upgradeCapabilityInstall(h.deps, ownerActor, {
        installId: "install-1",
        expectedDigest: h.v1Loaded.digest,
        expectedVersion: shaV1,
        targetSource: `${source}@${shaV3}`,
        targetDigest: h.v3Loaded.digest,
        approvedPermissionChanges: false,
      }),
    ).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "PERMISSION_CHANGES_APPROVAL_REQUIRED",
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.getInstall().version).toBe(shaV1);

    // Explicit confirmation allows the upgrade to succeed.
    const upgraded = await upgradeCapabilityInstall(h.deps, ownerActor, {
      installId: "install-1",
      expectedDigest: h.v1Loaded.digest,
      expectedVersion: shaV1,
      targetSource: `${source}@${shaV3}`,
      targetDigest: h.v3Loaded.digest,
      approvedPermissionChanges: true,
    });
    expect(upgraded.upgraded).toBe(true);
    expect(upgraded.install.version).toBe(shaV3);
    expect(h.servers).toHaveLength(2);
  });

  it("rolls back to a stable revision without restoring revoked permissions or overwriting user config", async () => {
    const h = await createHarness({
      initialServerEnabled: false,
      initialServerAllBots: false,
      initialServerCustomName: "Custom Ops Inventory",
      initialSkillPolicies: [{ skillId: "skill-1", mode: "disabled", revision: 2 }],
      hasSkillReceipt: true,
    });

    const upgraded = await upgradeCapabilityInstall(h.deps, ownerActor, {
      installId: "install-1",
      expectedDigest: h.v1Loaded.digest,
      expectedVersion: shaV1,
      targetSource: `${source}@${shaV2}`,
      targetDigest: h.v2Loaded.digest,
      approvedPermissionChanges: false,
    });
    expect(h.skills).toHaveLength(1);

    // Roll back to v1 using the recorded previousRevisionId.
    const rolledBack = await rollbackCapabilityInstall(h.deps, ownerActor, {
      installId: "install-1",
      targetRevisionId: upgraded.previousRevisionId,
      expectedDigest: h.v2Loaded.digest,
      requestId: "req-rollback-v1",
    });
    expect(rolledBack.rolledBackFromDigest).toBe(h.v2Loaded.digest);
    expect(rolledBack.install.version).toBe(shaV1);
    expect(rolledBack.install.digest).toBe(h.v1Loaded.digest);

    // Matched audit-skill kept its original ID & disabled policy; recreated legacy-skill starts locked down (selected, 0 bindings).
    const audit = h.skills.find((skill) => skill.name === "audit-skill");
    const legacy = h.skills.find((skill) => skill.name === "legacy-skill");
    expect(audit).toMatchObject({ id: "skill-1", description: "Audit v1" });
    expect(audit?.content).toContain("Audit instructions v1");
    expect(legacy).toBeDefined();
    expect(h.skillPolicies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ skillId: "skill-1", mode: "disabled", revision: 2 }),
        expect.objectContaining({ skillId: legacy!.id, mode: "selected", revision: 1 }),
      ]),
    );
    expect(h.prisma.botSkillBinding.createMany).not.toHaveBeenCalled();

    // Existing MCP server kept enabled=false, allBots=false, custom name, and BotMcpServer untouched.
    expect(h.servers[0]).toMatchObject({
      id: "server-1",
      name: "Custom Ops Inventory",
      enabled: false,
      allBots: false,
      endpoint: "https://inventory.example.test/mcp",
    });
    expect(h.prisma.botMcpServer.createMany).not.toHaveBeenCalled();
    expect(h.prisma.botMcpServer.updateMany).not.toHaveBeenCalled();
  });

  it("creates recreated MCP connectors disabled with allBots=false on rollback and rejects stale expectedDigest with 409", async () => {
    const h = await createHarness();
    const upgraded = await upgradeCapabilityInstall(h.deps, ownerActor, {
      installId: "install-1",
      expectedDigest: h.v1Loaded.digest,
      expectedVersion: shaV1,
      targetSource: `${source}@${shaV2}`,
      targetDigest: h.v2Loaded.digest,
      approvedPermissionChanges: false,
      parts: ["skills"],
    });
    // Connector was removed when upgrading to skills-only.
    expect(h.servers).toHaveLength(0);
    expect(h.removedServerIds).toEqual(["server-1"]);

    // Stale expectedDigest fails with 409 CONFLICT.
    await expect(
      rollbackCapabilityInstall(h.deps, ownerActor, {
        installId: "install-1",
        targetRevisionId: upgraded.previousRevisionId,
        expectedDigest: h.v1Loaded.digest,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    // Valid rollback recreates the connector disabled and with allBots=false.
    const rolledBack = await rollbackCapabilityInstall(h.deps, ownerActor, {
      installId: "install-1",
      targetRevisionId: upgraded.previousRevisionId,
      expectedDigest: h.v2Loaded.digest,
    });
    expect(rolledBack.install.version).toBe(shaV1);
    expect(h.servers).toHaveLength(1);
    expect(h.servers[0]).toMatchObject({
      enabled: false,
      allBots: false,
      endpoint: "https://inventory.example.test/mcp",
    });
  });

  it("blocks non-admin members from upgrading or rolling back organization-owned installs with 403 FORBIDDEN", async () => {
    const h = await createHarness({ organizationId: "org-1", isOrgAdmin: false });

    await expect(
      upgradeCapabilityInstall(h.deps, memberActor, {
        installId: "install-1",
        expectedDigest: h.v1Loaded.digest,
        expectedVersion: shaV1,
        targetSource: `${source}@${shaV2}`,
        targetDigest: h.v2Loaded.digest,
        approvedPermissionChanges: true,
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    await expect(
      rollbackCapabilityInstall(h.deps, memberActor, {
        installId: "install-1",
        targetRevisionId: "rev_1234567890abcdef",
        expectedDigest: h.v1Loaded.digest,
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("keeps the previous version running intact when loading the target revision fails", async () => {
    const h = await createHarness();
    const before = structuredClone(h.getInstall());
    const failingDeps = {
      ...h.deps,
      fetcher: async () => {
        throw new Error("remote registry unreachable");
      },
    };

    await expect(
      upgradeCapabilityInstall(failingDeps, ownerActor, {
        installId: "install-1",
        expectedDigest: h.v1Loaded.digest,
        expectedVersion: shaV1,
        targetSource: `${source}@${shaV2}`,
        targetDigest: h.v2Loaded.digest,
        approvedPermissionChanges: true,
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.getInstall()).toEqual(before);
    expect(h.skills.map((skill) => skill.name)).toEqual(["audit-skill", "legacy-skill"]);
    expect(h.servers).toHaveLength(1);
  });
});

describe("capabilities upgrade & rollback oRPC HTTP boundary", () => {
  it("enforces authentication, active space, strict schema validation, and maps conflict/forbidden errors", async () => {
    const h = await createHarness({ organizationId: "org-1", isOrgAdmin: false });
    const handler = appHandler({
      prisma: h.prisma as never,
      secrets: h.secrets,
      pluginRepoFetcher: h.deps.fetcher,
      env: { webOrigin: "https://example.test", defaultModel: "fake", defaultProvider: "fake" },
      dataDir: "/tmp/capabilities-lifecycle-test",
    } as unknown as RouterDeps);

    const call = (
      path: "upgrade" | "rollback",
      json: unknown,
      who: Actor | null = memberActor,
      spacePaused = false,
    ) =>
      handle(
        handler,
        new Request(`https://example.test/rpc/capabilities/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json }),
        }),
        { prefix: "/rpc", context: { actor: who, spacePaused } },
      );

    const validUpgrade = {
      installId: "install-1",
      expectedDigest: h.v1Loaded.digest,
      expectedVersion: shaV1,
      targetSource: `${source}@${shaV2}`,
      targetDigest: h.v2Loaded.digest,
      approvedPermissionChanges: true,
    };
    const validRollback = {
      installId: "install-1",
      targetRevisionId: "rev_1234567890abcdef",
      expectedDigest: h.v1Loaded.digest,
    };

    // Unauthenticated -> 401; paused space -> 403 SPACE_PAUSED
    expect((await call("upgrade", validUpgrade, null)).status).toBe(401);
    expect((await call("rollback", validRollback, null)).status).toBe(401);
    const paused = await call("upgrade", validUpgrade, memberActor, true);
    expect(paused.status).toBe(403);
    expect(await paused.json()).toMatchObject({ json: { code: "SPACE_PAUSED" } });

    // Extra spoofed field -> 400 BAD_REQUEST
    expect((await call("upgrade", { ...validUpgrade, organizationId: "org-1" })).status).toBe(400);
    expect((await call("rollback", { ...validRollback, userId: "other" })).status).toBe(400);

    // Non-admin member targeting org-owned install -> 403 FORBIDDEN
    expect((await call("upgrade", validUpgrade, memberActor)).status).toBe(403);
    expect((await call("rollback", validRollback, memberActor)).status).toBe(403);
  });
});
