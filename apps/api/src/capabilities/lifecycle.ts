import type { Actor, PluginPart, PluginPreview, RpcInput, RpcOutput } from "@rakazo/contracts";
import { PluginPreviewSchema, spaceToolKey } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  AVAILABILITY_SELECT,
  allowConnectedTool,
  assertOwnsSpacesAllowing,
  assertToolAllowed,
  isUniqueViolation,
  personalOrManagedOrganizationItemIn,
  personalOrOrganizationItemIn,
} from "@rakazo/db";
import { installConfig, lockPluginInstalls } from "../integrations/plugin-installs.js";
import type { CapabilityLifecycleDeps, CapabilityRevisionRecord } from "./lifecycle-sync.js";
import {
  activePartsOf,
  appendBounded,
  assertAuthorizedToManage,
  availableParts,
  canonicalSource,
  enrichedPluginPreview,
  installDto,
  loadVerifiedPlugin,
  lockOrganizationEndpoints,
  MAX_LIFECYCLE_RECEIPTS,
  MAX_REVISION_HISTORY,
  makeRevisionSnapshot,
  readLifecycleReceipts,
  readRevisionHistory,
  replayRollbackReceipt,
  replayUpgradeReceipt,
  sameParts,
  sha256Hex,
  syncPluginServersInPlace,
  syncPluginSkillsInPlace,
  withPreparedServers,
} from "./lifecycle-sync.js";

export type { CapabilityLifecycleDeps, CapabilityRevisionRecord };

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
