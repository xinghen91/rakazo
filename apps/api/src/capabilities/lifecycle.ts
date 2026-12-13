import { createHash, randomUUID } from "node:crypto";
import type { PluginMcpServerEntry } from "@rakazo/adapters";
import {
  buildMcpCredentialBlob,
  MCP_DYNAMIC_REGISTRATION_UNSUPPORTED,
  parsePluginSource,
  persistPreparedSecret,
  pluginPreviewDto,
  previewPluginInstall,
} from "@rakazo/adapters";
import type {
  Actor,
  CapabilityInstall,
  PluginPart,
  PluginPreview,
  RpcInput,
  RpcOutput,
} from "@rakazo/contracts";
import { Id, PluginPartSchema, PluginPreviewSchema, spaceToolKey } from "@rakazo/contracts";
import { ClientError, installedPluginParts } from "@rakazo/core";
import {
  AVAILABILITY_SELECT,
  allowConnectedTool,
  assertNameFreeWhereAvailable,
  assertOwnsSpacesAllowing,
  assertToolAllowed,
  isUniqueViolation,
  lockOwner,
  managedOrganizationId,
  NameTakenError,
  OrganizationAdminRequiredError,
  Prisma,
  personalOrManagedOrganizationItemIn,
  personalOrOrganizationItemIn,
  runAsSystemInTransaction,
  spaceAvailability,
} from "@rakazo/db";
import * as z from "zod";
import { assertNotInOrganization } from "../integrations/mcp-servers.js";
import type {
  PluginInstallDeps,
  PluginInstallOAuthInspection,
} from "../integrations/plugin-installs.js";
import {
  installConfig,
  lockPluginInstalls,
  rethrowUnlessPluginSourceFailed,
} from "../integrations/plugin-installs.js";

const MAX_REVISION_HISTORY = 20;
const MAX_LIFECYCLE_RECEIPTS = 20;

const DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

const RevisionRecordSchema = z.object({
  id: Id,
  source: z.string().min(1).max(2048),
  pinnedSource: z.string().min(1).max(2048),
  version: z.string().min(1).max(200),
  digest: DigestSchema,
  parts: z.array(PluginPartSchema).min(1).max(2),
  recordedAt: z.string(),
  preview: PluginPreviewSchema,
});
export type CapabilityRevisionRecord = z.infer<typeof RevisionRecordSchema>;

const LifecycleReceiptSchema = z.object({
  requestId: Id.max(128),
  action: z.enum(["upgrade", "rollback"]),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  previousRevisionId: Id.optional(),
  rolledBackFromDigest: DigestSchema.optional(),
  resultingDigest: DigestSchema,
  resultingVersion: z.string().min(1).max(200),
  recordedAt: z.string(),
});
type CapabilityLifecycleReceipt = z.infer<typeof LifecycleReceiptSchema>;

export type CapabilityLifecycleDeps = PluginInstallDeps & {
  onSpaceChange?: (spaceId: string) => Promise<void>;
  removeServer: (
    tx: Prisma.TransactionClient,
    server: { id: string; secretId: string | null; organizationId: string | null },
  ) => Promise<unknown>;
};

type LoadedPlugin = Awaited<ReturnType<typeof previewPluginInstall>>;
type PreparedServer = {
  server: PluginMcpServerEntry;
  stored: Awaited<ReturnType<PluginInstallDeps["secrets"]["put"]>> | null;
  index: number;
  oauth: PluginInstallOAuthInspection;
};

type InstallPlacement = {
  id: string;
  organizationId: string | null;
  spaceId: string | null;
  userId: string | null;
  allSpaces: boolean;
  availableIn: Array<{ spaceId: string }>;
};

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function canonicalSource(source: string) {
  try {
    const parsed = parsePluginSource(source);
    return {
      gitUrl: parsed.gitUrl,
      subdir: parsed.subdir ?? null,
      ref: parsed.ref ?? null,
      installedSource: `${parsed.gitUrl}${parsed.subdir ? `#${parsed.subdir}` : ""}`,
    };
  } catch {
    throw new ClientError("BAD_REQUEST", "Invalid plugin source address.");
  }
}

function buildPinnedSource(source: string, version: string): string {
  const parsed = canonicalSource(source);
  return `${parsed.gitUrl}@${version}${parsed.subdir ? `#${parsed.subdir}` : ""}`;
}

function availableParts(plugin: LoadedPlugin, wanted: readonly PluginPart[]): PluginPart[] {
  return wanted.filter((part) =>
    part === "connector" ? plugin.mcpServers.length > 0 : plugin.skills.length > 0,
  );
}

function activePartsOf(config: Record<string, unknown>, preview: PluginPreview): PluginPart[] {
  const legacy = config.parts === undefined;
  return installedPluginParts(config).filter(
    (part) =>
      !legacy || (part === "skills" ? preview.skills.length > 0 : preview.mcpServers.length > 0),
  );
}

function sameParts(left: readonly PluginPart[], right: readonly PluginPart[]): boolean {
  return left.length === right.length && left.every((part) => right.includes(part));
}

function readRevisionHistory(config: Record<string, unknown>): CapabilityRevisionRecord[] {
  if (!Array.isArray(config.revisionHistory)) return [];
  const parsed = z.array(RevisionRecordSchema).safeParse(config.revisionHistory);
  return parsed.success ? parsed.data : [];
}

function readLifecycleReceipts(config: Record<string, unknown>): CapabilityLifecycleReceipt[] {
  if (!Array.isArray(config.lifecycleReceipts)) return [];
  const parsed = z.array(LifecycleReceiptSchema).safeParse(config.lifecycleReceipts);
  return parsed.success ? parsed.data : [];
}

function appendBounded<T>(items: readonly T[], next: T, limit: number): T[] {
  const combined = [...items, next];
  return combined.length > limit ? combined.slice(combined.length - limit) : combined;
}

function enrichedPluginPreview(plugin: LoadedPlugin, prepared: PreparedServer[]): PluginPreview {
  const dto = pluginPreviewDto(plugin);
  if (!prepared.length) return dto;
  const byIndex = new Map(prepared.map((item) => [item.index, item.oauth]));
  return {
    ...dto,
    mcpServers: dto.mcpServers.map((server, index) => {
      const oauth = byIndex.get(index);
      return {
        ...server,
        ...(oauth?.oauthClientRequired ? { oauthClientRequired: true } : {}),
        ...(oauth?.authorizationServer
          ? { oauthAuthorizationServer: oauth.authorizationServer }
          : {}),
      };
    }),
  };
}

function installDto(
  row: {
    id: string;
    spaceId: string | null;
    organizationId?: string | null;
    allSpaces: boolean;
    availableIn?: Array<{ spaceId: string }>;
    name: string;
    source: string;
    version: string | null;
    digest: string | null;
    config: unknown;
    createdAt: Date;
  },
  manageableOrganization: boolean,
): CapabilityInstall {
  return {
    id: row.id,
    kind: "plugin",
    name: row.name,
    source: row.source,
    version: row.version,
    digest: row.digest,
    secretConfigured: false,
    config: installConfig(row),
    ...(row.organizationId
      ? { organization: true, manageable: manageableOrganization }
      : { availability: spaceAvailability(row) }),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Detect permission or sensitive capability expansions introduced by an upgrade.
 * Any added part, MCP server, endpoint/auth/header expansion, added skill, added
 * companion file, or new skipped/unsupported item requires explicit caller approval.
 */
export function detectCapabilityPermissionChanges(
  currentPreview: PluginPreview,
  currentParts: readonly PluginPart[],
  targetPreview: PluginPreview,
  targetParts: readonly PluginPart[],
): string[] {
  const changes: string[] = [];

  for (const part of targetParts) {
    if (!currentParts.includes(part)) {
      changes.push(`added part:${part}`);
    }
  }

  if (targetParts.includes("skills")) {
    const currentSkills = new Map(
      (currentParts.includes("skills") ? currentPreview.skills : []).map((skill) => [
        skill.name.trim().toLowerCase(),
        skill,
      ]),
    );
    for (const skill of targetPreview.skills) {
      const previous = currentSkills.get(skill.name.trim().toLowerCase());
      if (!previous) {
        changes.push(`added skill:${skill.name}`);
        continue;
      }
      const oldFiles = new Set(previous.files ?? []);
      const addedFiles = (skill.files ?? []).filter((file) => !oldFiles.has(file)).sort();
      if (addedFiles.length > 0) {
        changes.push(`added skill files:${skill.name}(${addedFiles.join(",")})`);
      }
    }
  }

  if (targetParts.includes("connector")) {
    const currentServers = currentParts.includes("connector") ? currentPreview.mcpServers : [];
    const byName = new Map(
      currentServers.map((server) => [server.name.trim().toLowerCase(), server]),
    );
    for (const server of targetPreview.mcpServers) {
      const previous =
        byName.get(server.name.trim().toLowerCase()) ??
        currentServers.find((candidate) => candidate.endpoint === server.endpoint);
      if (!previous) {
        changes.push(`added mcp server:${server.name}`);
        continue;
      }
      if (previous.endpoint !== server.endpoint) {
        changes.push(`changed mcp endpoint:${server.name}`);
      }
      if (previous.transport !== server.transport) {
        changes.push(`changed mcp transport:${server.name}`);
      }
      if (previous.oauthAuthorizationServer !== server.oauthAuthorizationServer) {
        changes.push(`changed mcp oauth issuer:${server.name}`);
      }
      if (Boolean(previous.oauthClientRequired) !== Boolean(server.oauthClientRequired)) {
        changes.push(`changed mcp oauth requirement:${server.name}`);
      }
      const oldHeaders = new Set(previous.staticHeaderKeys.map((key) => key.toLowerCase()));
      const addedHeaders = server.staticHeaderKeys
        .map((key) => key.toLowerCase())
        .filter((key) => !oldHeaders.has(key))
        .sort();
      if (addedHeaders.length > 0) {
        changes.push(`added mcp headers:${server.name}(${addedHeaders.join(",")})`);
      }
    }
  }

  const previousSkipped = new Set(
    currentPreview.skipped.map((item) => `${item.kind}:${item.name}`),
  );
  for (const skipped of targetPreview.skipped) {
    const marker = `${skipped.kind}:${skipped.name}`;
    if (!previousSkipped.has(marker)) {
      changes.push(`new skipped capability:${marker}`);
    }
  }

  return changes;
}

async function loadVerifiedPlugin(
  deps: CapabilityLifecycleDeps,
  source: string,
  expectedDigest: string,
  expectedVersion: string | null,
  signal?: AbortSignal,
): Promise<LoadedPlugin> {
  let loaded: LoadedPlugin;
  try {
    loaded = await previewPluginInstall({ source, fetcher: deps.fetcher, signal });
  } catch (error) {
    rethrowUnlessPluginSourceFailed(error, signal);
    throw new ClientError("BAD_REQUEST", "Could not load target plugin revision from repository.");
  }
  if (loaded.digest !== expectedDigest && loaded.legacyDigest !== expectedDigest) {
    throw new ClientError("CONFLICT", "Target plugin content changed; preview and confirm again.");
  }
  if (expectedVersion && loaded.resolvedSha !== expectedVersion) {
    throw new ClientError(
      "CONFLICT",
      "Target plugin commit no longer matches the recorded revision.",
    );
  }
  return loaded;
}

function withPreparedServers<T>(
  deps: CapabilityLifecycleDeps,
  actor: Actor,
  operationId: string,
  servers: PluginMcpServerEntry[],
  signal: AbortSignal | undefined,
  commit: (prepared: PreparedServer[]) => Promise<T>,
): Promise<T> {
  const prepared: PreparedServer[] = [];
  async function prepare(index: number): Promise<T> {
    const server = servers[index];
    if (!server) return commit(prepared);
    await deps.assertEndpoint(server.endpoint);
    const oauth =
      deps.inspectOAuth && !Object.keys(server.headers).length
        ? await deps.inspectOAuth(server.endpoint, signal)
        : { oauthClientRequired: false, authorizationServer: null };
    signal?.throwIfAborted();
    const material = buildMcpCredentialBlob({ headers: server.headers });
    const stored = material
      ? await deps.secrets.put(material, {
          operationId,
          traceId: operationId,
          spaceId: actor.spaceId,
          userId: actor.userId,
          signal: signal ?? new AbortController().signal,
        })
      : null;
    prepared.push({ server, stored, index, oauth });
    return persistPreparedSecret(deps.prisma, deps.secrets, stored ?? undefined, () =>
      prepare(index + 1),
    );
  }
  return prepare(0);
}

function extraSpaces(install: InstallPlacement): string[] {
  return install.availableIn
    .map((entry) => entry.spaceId)
    .filter((spaceId) => spaceId !== install.spaceId);
}

function lockOrganizationEndpoints(
  tx: Prisma.TransactionClient,
  organizationId: string | null | undefined,
  servers: unknown[],
) {
  return organizationId && servers.length
    ? lockOwner(tx, organizationId, "mcp-endpoints")
    : undefined;
}

async function assertAuthorizedToManage(
  db: Pick<Prisma.TransactionClient, "space" | "member">,
  actor: Actor,
  install: { organizationId: string | null; userId: string | null },
) {
  if (install.organizationId) {
    const managedId = await managedOrganizationId(db, actor);
    if (managedId !== install.organizationId) {
      throw new OrganizationAdminRequiredError();
    }
    return managedId;
  }
  if (install.userId !== actor.userId) {
    throw new ClientError("FORBIDDEN", "Only the installation owner can manage this capability.");
  }
  return null;
}

function matchExistingServer<T extends { id: string; name: string; endpoint: string | null }>(
  existing: readonly T[],
  matchedIds: ReadonlySet<string>,
  server: PluginMcpServerEntry,
  pluginNames: readonly string[],
): T | undefined {
  const candidates = existing.filter((row) => !matchedIds.has(row.id));
  const normalizedTargets = new Set(
    pluginNames.map((pluginName) => `${pluginName}: ${server.name}`.slice(0, 120).toLowerCase()),
  );
  const suffix = `: ${server.name}`.toLowerCase();
  return (
    candidates.find((row) => normalizedTargets.has(row.name.toLowerCase())) ??
    candidates.find((row) => row.name.toLowerCase().endsWith(suffix)) ??
    candidates.find((row) => row.endpoint === server.endpoint)
  );
}

async function syncPluginSkillsInPlace(
  tx: Prisma.TransactionClient,
  actor: Actor,
  install: InstallPlacement,
  plugin: LoadedPlugin,
  includeSkills: boolean,
  mode: "upgrade" | "rollback",
) {
  const existingSkills = await tx.agentSkill.findMany({
    where: { installId: install.id, source: "plugin" },
    select: { id: true, name: true },
  });
  const existingByName = new Map(
    existingSkills.map((skill) => [skill.name.trim().toLowerCase(), skill]),
  );
  const targetSkills = includeSkills ? plugin.skills : [];
  const retainedIds = new Set<string>();

  let restrictNewSkills = mode === "rollback";
  if (
    !restrictNewSkills &&
    install.spaceId &&
    install.userId &&
    tx.skillInstallReceipt?.findFirst
  ) {
    const receipt = await tx.skillInstallReceipt.findFirst({
      where: { installId: install.id },
      select: { requestId: true },
    });
    if (receipt) restrictNewSkills = true;
  }
  if (
    !restrictNewSkills &&
    install.spaceId &&
    install.userId &&
    existingSkills.length > 0 &&
    tx.agentSkillPolicy?.findFirst
  ) {
    const restrictedPolicy = await tx.agentSkillPolicy.findFirst({
      where: {
        skillId: { in: existingSkills.map((skill) => skill.id) },
        mode: { in: ["selected", "disabled"] },
      },
      select: { skillId: true },
    });
    if (restrictedPolicy) restrictNewSkills = true;
  }

  const additions: LoadedPlugin["skills"] = [];
  const updates: Array<{ id: string; skill: LoadedPlugin["skills"][number] }> = [];
  for (const skill of targetSkills) {
    const match = existingByName.get(skill.name.trim().toLowerCase());
    if (match) {
      retainedIds.add(match.id);
      updates.push({ id: match.id, skill });
    } else {
      additions.push(skill);
    }
  }

  const removedIds = existingSkills
    .filter((skill) => !retainedIds.has(skill.id))
    .map((skill) => skill.id);

  if (install.spaceId && additions.length > 0) {
    for (const skill of additions) {
      try {
        await assertNameFreeWhereAvailable(
          tx,
          "skill",
          actor,
          skill.name,
          spaceAvailability(install),
        );
      } catch (error) {
        if (!(error instanceof NameTakenError)) throw error;
        throw new ClientError("CONFLICT", "A plugin skill name is already in use.");
      }
    }
  }

  await runAsSystemInTransaction(tx, `sync plugin skills during ${mode}`, async () => {
    for (const { id, skill } of updates) {
      await tx.agentSkill.update({
        where: { id },
        data: {
          name: skill.name,
          description: skill.description,
          content: skill.content,
          files: skill.files ?? Prisma.DbNull,
        },
      });
    }

    for (const skill of additions) {
      const created = await tx.agentSkill.create({
        data: {
          spaceId: install.spaceId,
          userId: install.userId,
          allSpaces: install.allSpaces,
          organizationId: install.organizationId,
          ...skill,
          source: "plugin",
          installId: install.id,
        },
      });
      if (install.userId && extraSpaces(install).length > 0) {
        await tx.agentSkillSpace.createMany({
          data: extraSpaces(install).map((spaceId) => ({
            skillId: created.id,
            spaceId,
            userId: install.userId!,
          })),
        });
      }
      if (restrictNewSkills && install.spaceId && install.userId && tx.agentSkillPolicy?.create) {
        await tx.agentSkillPolicy.create({
          data: {
            skillId: created.id,
            spaceId: install.spaceId,
            userId: install.userId,
            mode: "selected",
            revision: 1,
          },
        });
      }
    }

    if (removedIds.length > 0) {
      await tx.agentSkill.deleteMany({
        where: { id: { in: removedIds }, installId: install.id, source: "plugin" },
      });
    }
  });
}

async function syncPluginServersInPlace(
  tx: Prisma.TransactionClient,
  deps: CapabilityLifecycleDeps,
  actor: Actor,
  install: InstallPlacement,
  plugin: LoadedPlugin,
  previousPluginName: string,
  prepared: PreparedServer[],
  includeConnector: boolean,
  mode: "upgrade" | "rollback",
) {
  const existingServers = await tx.mcpServer.findMany({
    where: { installId: install.id },
    select: {
      id: true,
      name: true,
      endpoint: true,
      secretId: true,
      organizationId: true,
      enabled: true,
      allBots: true,
      headers: true,
    },
  });
  const targetPrepared = includeConnector ? prepared : [];
  const matchedIds = new Set<string>();
  const shared = install.allSpaces || extraSpaces(install).length > 0;
  const pluginNames = [...new Set([plugin.name, previousPluginName])];

  await runAsSystemInTransaction(tx, `sync plugin servers during ${mode}`, async () => {
    for (const item of targetPrepared) {
      const { server, stored, index, oauth } = item;
      const existing = matchExistingServer(existingServers, matchedIds, server, pluginNames);
      if (existing) {
        matchedIds.add(existing.id);
        if (install.organizationId && existing.endpoint !== server.endpoint) {
          await assertNotInOrganization(tx, actor, server.endpoint);
        }
        let nextSecretId: string | undefined;
        let nextHeaders: Record<string, boolean> | undefined;
        if (stored && !existing.secretId) {
          await tx.secret.create({
            data: {
              organizationId: install.organizationId,
              userId: install.userId,
              spaceId: shared ? null : install.spaceId,
              id: stored.id,
              kind: "mcp",
              ciphertext: stored.ciphertext,
            },
          });
          nextSecretId = stored.id;
          nextHeaders = Object.fromEntries(Object.keys(server.headers).map((key) => [key, true]));
        }
        await tx.mcpServer.update({
          where: { id: existing.id },
          data: {
            transport: server.transport,
            endpoint: server.endpoint,
            revision: { increment: 1 },
            ...(nextSecretId ? { secretId: nextSecretId } : {}),
            ...(nextHeaders ? { headers: nextHeaders } : {}),
            ...(oauth.oauthClientRequired
              ? {
                  healthStatus: "error",
                  healthMessage: MCP_DYNAMIC_REGISTRATION_UNSUPPORTED,
                  healthCheckedAt: new Date(),
                }
              : {}),
          },
        });
        continue;
      }

      if (install.organizationId) {
        await assertNotInOrganization(tx, actor, server.endpoint);
      }
      if (stored) {
        await tx.secret.create({
          data: {
            organizationId: install.organizationId,
            userId: install.userId,
            spaceId: shared ? null : install.spaceId,
            id: stored.id,
            kind: "mcp",
            ciphertext: stored.ciphertext,
          },
        });
      }
      const suffix = createHash("sha256")
        .update(`${install.id}:${server.name}:${index}:${plugin.resolvedSha}`)
        .digest("hex")
        .slice(0, 12);
      const created = await tx.mcpServer.create({
        data: {
          spaceId: install.spaceId,
          userId: install.userId,
          allSpaces: install.allSpaces,
          installId: install.id,
          organizationId: install.organizationId,
          allBots: mode === "rollback" ? false : Boolean(install.organizationId),
          slug: `${plugin.name.slice(0, 48)}-${suffix}`,
          name: `${plugin.name}: ${server.name}`.slice(0, 120),
          description: `Installed from plugin ${plugin.name}`,
          transport: server.transport,
          endpoint: server.endpoint,
          args: [],
          env: {},
          headers: Object.fromEntries(Object.keys(server.headers).map((key) => [key, true])),
          secretId: stored?.id,
          enabled: mode !== "rollback",
          ...(oauth.oauthClientRequired
            ? {
                healthStatus: "error",
                healthMessage: MCP_DYNAMIC_REGISTRATION_UNSUPPORTED,
                healthCheckedAt: new Date(),
              }
            : {}),
        },
      });
      if (install.userId && extraSpaces(install).length > 0) {
        await tx.mcpServerSpace.createMany({
          data: extraSpaces(install).map((spaceId) => ({
            serverId: created.id,
            spaceId,
            userId: install.userId!,
          })),
        });
      }
    }

    for (const server of existingServers) {
      if (!matchedIds.has(server.id)) {
        await deps.removeServer(tx, server);
      }
    }
  });
}

function replayUpgradeReceipt(
  install: Parameters<typeof installDto>[0] & { version: string | null; digest: string | null },
  config: Record<string, unknown>,
  requestId: string | undefined,
  requestDigest: string,
): RpcOutput<"capabilities/upgrade"> | null {
  if (!requestId) return null;
  const receipt = readLifecycleReceipts(config).find(
    (entry) => entry.requestId === requestId && entry.action === "upgrade",
  );
  if (!receipt) return null;
  if (receipt.requestDigest !== requestDigest) {
    throw new ClientError(
      "CONFLICT",
      "This requestId was already used with different upgrade parameters.",
    );
  }
  if (
    install.digest !== receipt.resultingDigest ||
    install.version !== receipt.resultingVersion ||
    !receipt.previousRevisionId
  ) {
    throw new ClientError(
      "CONFLICT",
      "Capability install changed after the original upgrade request.",
    );
  }
  return {
    install: installDto(install, Boolean(install.organizationId)),
    previousRevisionId: receipt.previousRevisionId,
    upgraded: true,
  };
}

function replayRollbackReceipt(
  install: Parameters<typeof installDto>[0] & { version: string | null; digest: string | null },
  config: Record<string, unknown>,
  requestId: string | undefined,
  requestDigest: string,
): RpcOutput<"capabilities/rollback"> | null {
  if (!requestId) return null;
  const receipt = readLifecycleReceipts(config).find(
    (entry) => entry.requestId === requestId && entry.action === "rollback",
  );
  if (!receipt) return null;
  if (receipt.requestDigest !== requestDigest) {
    throw new ClientError(
      "CONFLICT",
      "This requestId was already used with different rollback parameters.",
    );
  }
  if (
    install.digest !== receipt.resultingDigest ||
    install.version !== receipt.resultingVersion ||
    !receipt.rolledBackFromDigest
  ) {
    throw new ClientError(
      "CONFLICT",
      "Capability install changed after the original rollback request.",
    );
  }
  return {
    install: installDto(install, Boolean(install.organizationId)),
    rolledBackFromDigest: receipt.rolledBackFromDigest,
  };
}

function makeRevisionSnapshot(
  install: { source: string; version: string; digest: string },
  preview: PluginPreview,
  parts: PluginPart[],
): CapabilityRevisionRecord {
  return {
    id: `rev_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    source: install.source,
    pinnedSource: buildPinnedSource(install.source, install.version),
    version: install.version,
    digest: install.digest,
    parts,
    recordedAt: new Date().toISOString(),
    preview,
  };
}

/**
 * Upgrade an installed plugin or skill pack in place, verifying optimistic concurrency,
 * repository identity, permission/capability changes, and recording a rollback snapshot.
 */
export async function upgradeCapabilityInstall(
  deps: CapabilityLifecycleDeps,
  actor: Actor,
  input: RpcInput<"capabilities/upgrade">,
  signal?: AbortSignal,
): Promise<RpcOutput<"capabilities/upgrade">> {
  const requestDigest = sha256Hex([
    "upgrade",
    actor.spaceId,
    actor.userId,
    input.installId,
    input.expectedDigest,
    input.expectedVersion,
    input.targetSource,
    input.targetDigest,
    input.approvedPermissionChanges,
    input.parts ?? null,
  ]);

  const existing = await deps.prisma.capabilityInstall.findFirst({
    where: { id: input.installId, ...personalOrOrganizationItemIn(actor) },
    include: { availableIn: AVAILABILITY_SELECT },
  });
  if (!existing) {
    throw new ClientError("NOT_FOUND", "Capability install not found.");
  }
  await assertAuthorizedToManage(deps.prisma, actor, existing);
  if (existing.kind !== "plugin") {
    throw new ClientError("BAD_REQUEST", "Only plugin and skill-pack installs can be upgraded.");
  }

  const existingConfig = installConfig(existing, "reject");
  const replayed = replayUpgradeReceipt(existing, existingConfig, input.requestId, requestDigest);
  if (replayed) return replayed;

  if (
    !existing.version ||
    !existing.digest ||
    existing.digest !== input.expectedDigest ||
    existing.version !== input.expectedVersion
  ) {
    throw new ClientError(
      "CONFLICT",
      "Capability install version or digest changed; refresh before upgrading.",
    );
  }

  const currentPreview = PluginPreviewSchema.safeParse(existingConfig).data;
  if (!currentPreview) {
    throw new ClientError("CONFLICT", "The installed revision manifest cannot be verified.");
  }
  const existingSource = canonicalSource(existing.source);
  const targetSource = canonicalSource(input.targetSource);
  if (
    targetSource.gitUrl !== existingSource.gitUrl ||
    targetSource.subdir !== existingSource.subdir
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Upgrade target source must belong to the same plugin repository.",
    );
  }

  const loaded = await loadVerifiedPlugin(
    deps,
    input.targetSource,
    input.targetDigest,
    null,
    signal,
  );
  const currentParts = activePartsOf(existingConfig, currentPreview);
  const wantedParts = input.parts ?? currentParts;
  const targetParts = availableParts(loaded, wantedParts);
  if (!targetParts.length || (input.parts && targetParts.length !== input.parts.length)) {
    throw new ClientError(
      "BAD_REQUEST",
      "Target plugin revision does not provide the requested parts.",
    );
  }
  if (
    loaded.digest === existing.digest &&
    loaded.resolvedSha === existing.version &&
    sameParts(currentParts, targetParts)
  ) {
    throw new ClientError("CONFLICT", "Capability install is already at the target version.");
  }

  const targetServers = targetParts.includes("connector") ? loaded.mcpServers : [];
  if (targetServers.length > 0) {
    await assertToolAllowed(deps.prisma, actor);
  }

  return withPreparedServers(
    deps,
    actor,
    "capabilities.upgrade",
    targetServers,
    signal,
    async (prepared) => {
      const targetPreview = enrichedPluginPreview(loaded, prepared);
      const permissionChanges = detectCapabilityPermissionChanges(
        currentPreview,
        currentParts,
        targetPreview,
        targetParts,
      );
      if (permissionChanges.length > 0 && input.approvedPermissionChanges !== true) {
        throw new ClientError(
          "CONFLICT",
          "Upgrade introduces new permissions or sensitive capability changes; confirm permission changes before upgrading.",
          "PERMISSION_CHANGES_APPROVAL_REQUIRED",
          { details: { changes: permissionChanges } },
        );
      }

      try {
        const outcome = await deps.prisma.$transaction(
          async (tx) => {
            await lockPluginInstalls(tx, actor, existing.organizationId);
            await lockOrganizationEndpoints(tx, existing.organizationId, targetServers);
            const managedId = await assertAuthorizedToManage(tx, actor, existing);
            const install = await tx.capabilityInstall.findFirst({
              where: {
                ...personalOrManagedOrganizationItemIn(actor, managedId),
                id: existing.id,
                kind: "plugin",
              },
              include: { availableIn: AVAILABILITY_SELECT },
            });
            if (!install) {
              throw new ClientError("NOT_FOUND", "Capability install not found.");
            }

            const lockedConfig = installConfig(install, "reject");
            const lockedReplay = replayUpgradeReceipt(
              install,
              lockedConfig,
              input.requestId,
              requestDigest,
            );
            if (lockedReplay) return { result: lockedReplay, changed: false };

            if (
              !install.version ||
              !install.digest ||
              install.digest !== input.expectedDigest ||
              install.version !== input.expectedVersion
            ) {
              throw new ClientError(
                "CONFLICT",
                "Capability install version or digest changed; refresh before upgrading.",
              );
            }

            const lockedPreview = PluginPreviewSchema.safeParse(lockedConfig).data;
            if (!lockedPreview) {
              throw new ClientError(
                "CONFLICT",
                "The installed revision manifest cannot be verified.",
              );
            }
            const lockedParts = activePartsOf(lockedConfig, lockedPreview);
            const lockedChanges = detectCapabilityPermissionChanges(
              lockedPreview,
              lockedParts,
              targetPreview,
              targetParts,
            );
            if (lockedChanges.length > 0 && input.approvedPermissionChanges !== true) {
              throw new ClientError(
                "CONFLICT",
                "Upgrade introduces new permissions or sensitive capability changes; confirm permission changes before upgrading.",
                "PERMISSION_CHANGES_APPROVAL_REQUIRED",
                { details: { changes: lockedChanges } },
              );
            }

            if (targetServers.length > 0) {
              const key = spaceToolKey("capability", install.id);
              await allowConnectedTool(tx, actor, [key]);
              await assertOwnsSpacesAllowing(tx, actor.userId, [key]);
            }

            await syncPluginSkillsInPlace(
              tx,
              actor,
              install,
              loaded,
              targetParts.includes("skills"),
              "upgrade",
            );
            await syncPluginServersInPlace(
              tx,
              deps,
              actor,
              install,
              loaded,
              lockedPreview.name,
              prepared,
              targetParts.includes("connector"),
              "upgrade",
            );

            const previousSnapshot = makeRevisionSnapshot(
              { source: install.source, version: install.version, digest: install.digest },
              lockedPreview,
              lockedParts,
            );
            const revisionHistory = appendBounded(
              readRevisionHistory(lockedConfig),
              previousSnapshot,
              MAX_REVISION_HISTORY,
            );
            const existingReceipts = readLifecycleReceipts(lockedConfig);
            const lifecycleReceipts = input.requestId
              ? appendBounded(
                  existingReceipts,
                  {
                    requestId: input.requestId,
                    action: "upgrade" as const,
                    requestDigest,
                    previousRevisionId: previousSnapshot.id,
                    resultingDigest: loaded.digest,
                    resultingVersion: loaded.resolvedSha,
                    recordedAt: new Date().toISOString(),
                  },
                  MAX_LIFECYCLE_RECEIPTS,
                )
              : existingReceipts;

            const nextConfig = {
              ...targetPreview,
              requestedRef: loaded.source.ref ?? null,
              subdir: loaded.source.subdir ?? null,
              parts: targetParts,
              revisionHistory,
              ...(lifecycleReceipts.length > 0 ? { lifecycleReceipts } : {}),
            };

            const updated = await tx.capabilityInstall.update({
              where: { id: install.id },
              data: {
                version: loaded.resolvedSha,
                digest: loaded.digest,
                config: nextConfig as Prisma.InputJsonValue,
              },
            });

            return {
              changed: true,
              organizationId: install.organizationId,
              result: {
                install: installDto(
                  { ...updated, availableIn: install.availableIn },
                  Boolean(install.organizationId),
                ),
                previousRevisionId: previousSnapshot.id,
                upgraded: true as const,
              },
            };
          },
          { timeout: 60_000 },
        );

        if (outcome.changed) {
          if (outcome.organizationId) await deps.onOrganizationChange?.(outcome.organizationId);
          else await deps.onSpaceChange?.(actor.spaceId);
        }
        return outcome.result;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ClientError("CONFLICT", "A plugin skill or connector name is already in use.");
        }
        throw error;
      }
    },
  );
}

/**
 * Roll an installed plugin or skill pack back to a previously recorded stable revision.
 * Preserves user customizations and never restores revoked permissions or agent bindings.
 */
export async function rollbackCapabilityInstall(
  deps: CapabilityLifecycleDeps,
  actor: Actor,
  input: RpcInput<"capabilities/rollback">,
  signal?: AbortSignal,
): Promise<RpcOutput<"capabilities/rollback">> {
  const requestDigest = sha256Hex([
    "rollback",
    actor.spaceId,
    actor.userId,
    input.installId,
    input.targetRevisionId,
    input.expectedDigest,
  ]);

  const existing = await deps.prisma.capabilityInstall.findFirst({
    where: { id: input.installId, ...personalOrOrganizationItemIn(actor) },
    include: { availableIn: AVAILABILITY_SELECT },
  });
  if (!existing) {
    throw new ClientError("NOT_FOUND", "Capability install not found.");
  }
  await assertAuthorizedToManage(deps.prisma, actor, existing);
  if (existing.kind !== "plugin") {
    throw new ClientError("BAD_REQUEST", "Only plugin and skill-pack installs can be rolled back.");
  }

  const existingConfig = installConfig(existing, "reject");
  const replayed = replayRollbackReceipt(existing, existingConfig, input.requestId, requestDigest);
  if (replayed) return replayed;

  if (!existing.version || !existing.digest || existing.digest !== input.expectedDigest) {
    throw new ClientError(
      "CONFLICT",
      "Capability install digest changed; refresh before rolling back.",
    );
  }

  const revision = readRevisionHistory(existingConfig).find(
    (entry) => entry.id === input.targetRevisionId,
  );
  if (!revision) {
    throw new ClientError("NOT_FOUND", "Target rollback revision was not found.");
  }
  if (revision.source !== existing.source) {
    throw new ClientError("CONFLICT", "Target revision does not match this installation source.");
  }

  const loaded = await loadVerifiedPlugin(
    deps,
    revision.pinnedSource,
    revision.digest,
    revision.version,
    signal,
  );
  const targetParts = availableParts(loaded, revision.parts);
  if (!targetParts.length) {
    throw new ClientError("CONFLICT", "Target rollback revision has no restorable parts.");
  }
  const targetServers = targetParts.includes("connector") ? loaded.mcpServers : [];
  if (targetServers.length > 0) {
    await assertToolAllowed(deps.prisma, actor);
  }

  return withPreparedServers(
    deps,
    actor,
    "capabilities.rollback",
    targetServers,
    signal,
    async (prepared) => {
      const targetPreview = enrichedPluginPreview(loaded, prepared);
      try {
        const outcome = await deps.prisma.$transaction(
          async (tx) => {
            await lockPluginInstalls(tx, actor, existing.organizationId);
            await lockOrganizationEndpoints(tx, existing.organizationId, targetServers);
            const managedId = await assertAuthorizedToManage(tx, actor, existing);
            const install = await tx.capabilityInstall.findFirst({
              where: {
                ...personalOrManagedOrganizationItemIn(actor, managedId),
                id: existing.id,
                kind: "plugin",
              },
              include: { availableIn: AVAILABILITY_SELECT },
            });
            if (!install) {
              throw new ClientError("NOT_FOUND", "Capability install not found.");
            }

            const lockedConfig = installConfig(install, "reject");
            const lockedReplay = replayRollbackReceipt(
              install,
              lockedConfig,
              input.requestId,
              requestDigest,
            );
            if (lockedReplay) return { result: lockedReplay, changed: false };

            if (!install.version || !install.digest || install.digest !== input.expectedDigest) {
              throw new ClientError(
                "CONFLICT",
                "Capability install digest changed; refresh before rolling back.",
              );
            }

            const lockedHistory = readRevisionHistory(lockedConfig);
            const lockedTarget = lockedHistory.find((entry) => entry.id === input.targetRevisionId);
            if (!lockedTarget || lockedTarget.digest !== revision.digest) {
              throw new ClientError("NOT_FOUND", "Target rollback revision was not found.");
            }
            const lockedPreview = PluginPreviewSchema.safeParse(lockedConfig).data;
            if (!lockedPreview) {
              throw new ClientError(
                "CONFLICT",
                "The installed revision manifest cannot be verified.",
              );
            }
            const lockedParts = activePartsOf(lockedConfig, lockedPreview);

            if (targetServers.length > 0) {
              const key = spaceToolKey("capability", install.id);
              await allowConnectedTool(tx, actor, [key]);
              await assertOwnsSpacesAllowing(tx, actor.userId, [key]);
            }

            await syncPluginSkillsInPlace(
              tx,
              actor,
              install,
              loaded,
              targetParts.includes("skills"),
              "rollback",
            );
            await syncPluginServersInPlace(
              tx,
              deps,
              actor,
              install,
              loaded,
              lockedPreview.name,
              prepared,
              targetParts.includes("connector"),
              "rollback",
            );

            const rolledBackFromDigest = install.digest;
            const preRollbackSnapshot = makeRevisionSnapshot(
              { source: install.source, version: install.version, digest: install.digest },
              lockedPreview,
              lockedParts,
            );
            const revisionHistory = appendBounded(
              lockedHistory,
              preRollbackSnapshot,
              MAX_REVISION_HISTORY,
            );
            const existingReceipts = readLifecycleReceipts(lockedConfig);
            const lifecycleReceipts = input.requestId
              ? appendBounded(
                  existingReceipts,
                  {
                    requestId: input.requestId,
                    action: "rollback" as const,
                    requestDigest,
                    rolledBackFromDigest,
                    resultingDigest: loaded.digest,
                    resultingVersion: loaded.resolvedSha,
                    recordedAt: new Date().toISOString(),
                  },
                  MAX_LIFECYCLE_RECEIPTS,
                )
              : existingReceipts;

            const nextConfig = {
              ...targetPreview,
              requestedRef: loaded.source.ref ?? null,
              subdir: loaded.source.subdir ?? null,
              parts: targetParts,
              revisionHistory,
              ...(lifecycleReceipts.length > 0 ? { lifecycleReceipts } : {}),
            };

            const updated = await tx.capabilityInstall.update({
              where: { id: install.id },
              data: {
                version: loaded.resolvedSha,
                digest: loaded.digest,
                config: nextConfig as Prisma.InputJsonValue,
              },
            });

            return {
              changed: true,
              organizationId: install.organizationId,
              result: {
                install: installDto(
                  { ...updated, availableIn: install.availableIn },
                  Boolean(install.organizationId),
                ),
                rolledBackFromDigest,
              },
            };
          },
          { timeout: 60_000 },
        );

        if (outcome.changed) {
          if (outcome.organizationId) await deps.onOrganizationChange?.(outcome.organizationId);
          else await deps.onSpaceChange?.(actor.spaceId);
        }
        return outcome.result;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ClientError("CONFLICT", "A plugin skill or connector name is already in use.");
        }
        throw error;
      }
    },
  );
}
