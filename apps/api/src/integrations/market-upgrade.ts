import { createHash } from "node:crypto";
import type { Actor, CapabilityInstall, PluginPreview } from "@rakazo/contracts";
import { Id, PluginPartSchema, PluginPreviewSchema } from "@rakazo/contracts";
import { ClientError, installedPluginParts, planMarketUpgrade } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "@rakazo/db";
import {
  AVAILABILITY_SELECT,
  LIVE_ORGANIZATION,
  managedOrganizationId,
  personalOrOrganizationItemIn,
  spaceAvailability,
} from "@rakazo/db";
import { z } from "zod";
import { installConfig } from "./plugin-installs.js";

const revision = PluginPreviewSchema.pick({ resolvedSha: true, digest: true });
const factId = Id.refine((value) => !!value.trim());
const access = z.object({ grants: factId.array(), dependencies: factId.array() });
const factsSchema = z.object({
  spaceId: Id,
  userId: Id,
  installId: Id,
  from: revision,
  to: revision,
  current: access,
  proposed: access,
  references: factId.array(),
  retainedReferences: factId.array().optional(),
  activeRuns: factId.array(),
  localChanges: factId.array(),
  policyRevision: factId,
  expansionPolicy: z.enum(["deny", "require-consent"]),
});

export type SkillPackUpgradeInput = {
  installId: string;
  /** Result of a trusted capabilities.pluginPreview, never a raw request body. */
  preview: PluginPreview;
  /** Supplementary grants and dependency IDs from the server, bound to both revisions. */
  facts: z.input<typeof factsSchema>;
};

function manifest(preview: PluginPreview) {
  return {
    name: preview.name,
    format: preview.format,
    version: preview.version,
    resolvedSha: preview.resolvedSha,
    digest: preview.digest,
    skills: preview.skills.map(({ name, files }) => ({ name, files: [...(files ?? [])].sort() })),
    // Do not expose raw endpoints, header values, OAuth URLs, config or omitted-file diagnostics.
    connectors: preview.mcpServers.map(
      ({ name, transport, staticHeaderKeys, oauthClientRequired, oauthAuthorizationServer }) => ({
        name,
        transport,
        headerKeys: [...staticHeaderKeys].sort(),
        requiresClient: !!oauthClientRequired,
        hasIssuer: !!oauthAuthorizationServer,
      }),
    ),
    skipped: preview.skipped.map(({ kind }) => kind),
    builtinNames: preview.builtinNames ?? [],
  };
}

function matches(expected: z.infer<typeof revision>, preview: PluginPreview) {
  return expected.resolvedSha === preview.resolvedSha && expected.digest === preview.digest;
}

/**
 * Compare an existing skill-bearing plugin against an already resolved preview.
 * Read only. Never fetch a repo, inspect OAuth, grant access, verify or activate.
 * Preserve active parts, ownership and placement. The caller supplies dependencies,
 * cross-space references, runtime grants and local edits from trusted server state.
 */
export async function previewSkillPackUpgrade(
  prisma: Pick<PrismaClient, "$transaction">,
  actor: Actor,
  input: SkillPackUpgradeInput,
) {
  const candidate = PluginPreviewSchema.safeParse(input.preview).data;
  if (!candidate || !Id.safeParse(input.installId).success)
    throw new ClientError("BAD_REQUEST", "Choose an installation and a valid plugin preview.");
  const { installId } = input;
  const facts = factsSchema.safeParse(input.facts).data;
  if (
    !facts ||
    facts.spaceId !== actor.spaceId ||
    facts.userId !== actor.userId ||
    facts.installId !== installId ||
    !matches(facts.to, candidate)
  ) {
    throw new ClientError("CONFLICT", "Refresh the upgrade context for this installation.");
  }
  return prisma.$transaction(
    async (tx) => {
      const space = await tx.space.findFirst({
        where: {
          id: actor.spaceId,
          pausedAt: null,
          deletingAt: null,
          organization: LIVE_ORGANIZATION,
          memberships: { some: { userId: actor.userId } },
        },
        select: { id: true },
      });
      if (!space) throw new ClientError("FORBIDDEN", "This space is unavailable to you.");
      const visibility = personalOrOrganizationItemIn(actor);
      const row = await tx.capabilityInstall.findFirst({
        where: { id: installId, kind: "plugin", ...visibility },
        select: {
          id: true,
          name: true,
          source: true,
          version: true,
          digest: true,
          config: true,
          organizationId: true,
          createdAt: true,
          spaceId: true,
          allSpaces: true,
          availableIn: AVAILABILITY_SELECT,
          agentSkills: {
            where: { source: "plugin", ...visibility },
            select: {
              id: true,
              name: true,
              policies: {
                where: { spaceId: actor.spaceId, userId: actor.userId },
                select: { mode: true, revision: true, bindings: { select: { botId: true } } },
              },
            },
            orderBy: { id: "asc" },
          },
        },
      });
      if (!row) throw new ClientError("NOT_FOUND", "Skill pack not found in this space.");
      if (row.organizationId && row.organizationId !== (await managedOrganizationId(tx, actor)))
        throw new ClientError(
          "FORBIDDEN",
          "Only organization admins can review a shared installation for upgrade.",
        );
      const config = installConfig(row);
      const previous = PluginPreviewSchema.safeParse(config).data;
      if (
        !previous ||
        !matches(facts.from, previous) ||
        row.version !== previous.resolvedSha ||
        row.digest !== previous.digest
      )
        throw new ClientError("CONFLICT", "The installed revision changed or cannot be verified.");
      if (config.parts !== undefined && !PluginPartSchema.array().safeParse(config.parts).success)
        throw new ClientError("CONFLICT", "The installed parts cannot be verified.");
      const parts = installedPluginParts(config).filter(
        (part) =>
          config.parts !== undefined ||
          (part === "skills" ? previous.skills.length : previous.mcpServers.length) > 0,
      );
      if (!parts.includes("skills") || !previous.skills.length)
        throw new ClientError("BAD_REQUEST", "Choose a plugin with installed skills.");
      const install: CapabilityInstall = {
        id: row.id,
        kind: "plugin",
        name: row.name,
        source: row.source,
        version: row.version,
        digest: row.digest,
        config,
        createdAt: row.createdAt.toISOString(),
        secretConfigured: false,
        ...(row.organizationId
          ? { organization: true, manageable: true }
          : { availability: spaceAvailability(row) }),
      };
      // Match the execution identity and active bots used by the skill assignment service.
      const bots = await tx.bot.findMany({
        where: { spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      const targetNames = new Set(candidate.skills.map((skill) => skill.name));
      const savedNames = new Set(previous.skills.map((skill) => skill.name));
      const actualNames = new Set(row.agentSkills.map((skill) => skill.name));
      if (
        actualNames.size !== savedNames.size ||
        actualNames.size !== row.agentSkills.length ||
        [...savedNames].some((name) => !actualNames.has(name))
      )
        throw new ClientError(
          "CONFLICT",
          "The installed skills no longer match the saved manifest.",
        );
      const currentGrants = [...facts.current.grants];
      const proposedGrants = [...facts.proposed.grants];
      const references = [...facts.references];
      const retained = facts.retainedReferences && new Set(facts.retainedReferences);
      const assignments = row.agentSkills.map((skill) => {
        const [policy] = skill.policies;
        const mode = policy?.mode ?? "inherit";
        if (skill.policies.length > 1 || !["inherit", "disabled", "selected"].includes(mode))
          throw new ClientError("CONFLICT", "Refresh the skill assignments.");
        const selected = new Set(policy?.bindings.map((binding) => binding.botId));
        const botIds = bots
          .filter((bot) => mode === "inherit" || (mode === "selected" && selected.has(bot.id)))
          .map((bot) => bot.id);
        for (const botId of botIds) {
          const grant = JSON.stringify(["skill", actor.spaceId, actor.userId, skill.id, botId]);
          currentGrants.push(grant);
          if (targetNames.has(skill.name)) proposedGrants.push(grant);
        }
        if (policy) {
          const reference = JSON.stringify(["skill-policy", actor.spaceId, actor.userId, skill.id]);
          references.push(reference);
          if (targetNames.has(skill.name)) retained?.add(reference);
          else retained?.delete(reference);
        }
        return { name: skill.name, mode, revision: policy?.revision ?? 0, botIds };
      });
      const policyRevision = createHash("sha256")
        .update(stableJsonValue([actor.spaceId, actor.userId, facts.policyRevision, assignments]))
        .digest("hex");
      const plan = planMarketUpgrade({
        action: "upgrade",
        install,
        candidate,
        parts,
        scope: install.organization
          ? { organization: true }
          : { organization: false, availability: install.availability! },
        current: { grants: currentGrants, dependencies: facts.current.dependencies },
        proposed: { grants: proposedGrants, dependencies: facts.proposed.dependencies },
        policyRevision,
        expansionPolicy: facts.expansionPolicy,
        activeRuns: facts.activeRuns,
        references,
        retainedReferences: retained && [...retained],
        localChanges: facts.localChanges,
      });
      return {
        installId,
        parts,
        installed: manifest(previous),
        target: manifest(candidate),
        assignments,
        plan,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
