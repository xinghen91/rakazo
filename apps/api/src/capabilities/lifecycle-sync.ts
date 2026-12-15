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
  RpcOutput,
} from "@rakazo/contracts";
import { Id, PluginPartSchema, PluginPreviewSchema } from "@rakazo/contracts";
import { ClientError, installedPluginParts } from "@rakazo/core";
import {
  assertNameFreeWhereAvailable,
  lockOwner,
  managedOrganizationId,
  NameTakenError,
  OrganizationAdminRequiredError,
  Prisma,
  runAsSystemInTransaction,
  spaceAvailability,
} from "@rakazo/db";
import * as z from "zod";
import { assertNotInOrganization } from "../integrations/mcp-servers.js";
import type {
  PluginInstallDeps,
  PluginInstallOAuthInspection,
} from "../integrations/plugin-installs.js";
import { installConfig, rethrowUnlessPluginSourceFailed } from "../integrations/plugin-installs.js";

export const MAX_REVISION_HISTORY = 20;
export const MAX_LIFECYCLE_RECEIPTS = 20;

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
  removeServers: (
    tx: Prisma.TransactionClient,
    servers: { id: string; secretId: string | null; organizationId: string | null }[],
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

export function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function canonicalSource(source: string) {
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

export function availableParts(plugin: LoadedPlugin, wanted: readonly PluginPart[]): PluginPart[] {
  return wanted.filter((part) =>
    part === "connector" ? plugin.mcpServers.length > 0 : plugin.skills.length > 0,
  );
}

export function activePartsOf(
  config: Record<string, unknown>,
  preview: PluginPreview,
): PluginPart[] {
  const legacy = config.parts === undefined;
  return installedPluginParts(config).filter(
    (part) =>
      !legacy || (part === "skills" ? preview.skills.length > 0 : preview.mcpServers.length > 0),
  );
}

export function sameParts(left: readonly PluginPart[], right: readonly PluginPart[]): boolean {
  return left.length === right.length && left.every((part) => right.includes(part));
}

export function readRevisionHistory(config: Record<string, unknown>): CapabilityRevisionRecord[] {
  if (!Array.isArray(config.revisionHistory)) return [];
  const parsed = z.array(RevisionRecordSchema).safeParse(config.revisionHistory);
  return parsed.success ? parsed.data : [];
}

export function readLifecycleReceipts(
  config: Record<string, unknown>,
): CapabilityLifecycleReceipt[] {
  if (!Array.isArray(config.lifecycleReceipts)) return [];
  const parsed = z.array(LifecycleReceiptSchema).safeParse(config.lifecycleReceipts);
  return parsed.success ? parsed.data : [];
}

export function appendBounded<T>(items: readonly T[], next: T, limit: number): T[] {
  const combined = [...items, next];
  return combined.length > limit ? combined.slice(combined.length - limit) : combined;
}

export function enrichedPluginPreview(
  plugin: LoadedPlugin,
  prepared: PreparedServer[],
): PluginPreview {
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

export function installDto(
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

export async function loadVerifiedPlugin(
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

export function withPreparedServers<T>(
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

export function lockOrganizationEndpoints(
  tx: Prisma.TransactionClient,
  organizationId: string | null | undefined,
  servers: unknown[],
) {
  return organizationId && servers.length
    ? lockOwner(tx, organizationId, "mcp-endpoints")
    : undefined;
}

export async function assertAuthorizedToManage(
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

export async function syncPluginSkillsInPlace(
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

export async function syncPluginServersInPlace(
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

    const removed = existingServers.filter((server) => !matchedIds.has(server.id));
    if (removed.length) await deps.removeServers(tx, removed);
  });
}

export function replayUpgradeReceipt(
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

export function replayRollbackReceipt(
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

export function makeRevisionSnapshot(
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
