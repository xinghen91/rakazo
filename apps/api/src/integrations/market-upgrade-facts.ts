import { createHash } from "node:crypto";
import type { PluginRepoFile } from "@rakazo/adapters";
import { parsePluginDirectory, parsePluginSource, pluginPreviewDto } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { Id, PluginPartSchema, PluginPreviewSchema } from "@rakazo/contracts";
import { ClientError, extractForcedSkillName, extractRoutineSkillMentions } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "@rakazo/db";
import {
  AVAILABILITY_SELECT,
  LIVE_ORGANIZATION,
  managedOrganizationId,
  personalOrOrganizationItemIn,
} from "@rakazo/db";
import { z } from "zod";
import type { SkillPackUpgradeInput } from "./market-upgrade.js";
import { installConfig } from "./plugin-installs.js";

const request = z.strictObject({ installId: Id, targetSha: PluginPreviewSchema.shape.resolvedSha });
const key = z.object({
  spaceId: Id,
  userId: Id,
  installId: Id,
  source: Id,
  resolvedSha: PluginPreviewSchema.shape.resolvedSha,
});
const identifier = Id.refine((value) => !!value.trim());
const proof = key.extend({
  digest: PluginPreviewSchema.shape.digest,
  complete: z.literal(true),
  dependencies: identifier.array(),
  grants: identifier.array(),
  policyRevision: identifier,
});

/** Server-only, synchronous lookup of fully loaded, verified packages and their
 * resolved dependencies and supplementary grants. Never use a preview-only load:
 * it can contain placeholders instead of companion file bodies. */
export type SkillPackEvidenceLookup = (
  revision: Readonly<z.infer<typeof key>>,
) => { files: PluginRepoFile[]; access: z.infer<typeof proof> } | undefined;

function conflict(message: string): never {
  throw new ClientError("CONFLICT", message);
}

function sourceRef(source: string) {
  try {
    return parsePluginSource(source);
  } catch {
    return conflict("Invalid installed skill pack source.");
  }
}

// Paths are relative to the selected package, as in previewPluginInstall.
// A digest based on blob IDs alone cannot verify the supplied file bodies.
function parseSnapshot(files: PluginRepoFile[], revision: z.infer<typeof key>) {
  try {
    for (const file of files) {
      if (file.content.length === 1 && file.content.charCodeAt(0) <= 3)
        return conflict("Incomplete skill pack files.");
      if (file.blobSha !== undefined) {
        const actual = createHash("sha1")
          .update(`blob ${Buffer.byteLength(file.content)}\0`)
          .update(file.content)
          .digest("hex");
        if (actual !== file.blobSha) return conflict("Invalid companion file.");
      }
    }
    const { gitUrl, subdir } = parsePluginSource(revision.source);
    const fallbackName = (subdir ?? gitUrl).split("/").at(-1);
    return parsePluginDirectory({ files, resolvedSha: revision.resolvedSha, fallbackName });
  } catch {
    return conflict("The offline package files could not be verified.");
  }
}

function loadRevision(lookup: SkillPackEvidenceLookup, revision: z.infer<typeof key>) {
  const record = lookup(Object.freeze(revision));
  const access = proof.safeParse(record?.access).data;
  if (!record || !access || stableJsonValue(key.parse(access)) !== stableJsonValue(revision))
    return conflict("Verified dependencies and permissions are unavailable for this revision.");
  const plugin = parseSnapshot(record.files, revision);
  const preview = PluginPreviewSchema.safeParse(pluginPreviewDto(plugin)).data;
  if (
    !preview ||
    preview.resolvedSha !== revision.resolvedSha ||
    (preview.digest !== access.digest && plugin.legacyDigest !== access.digest)
  )
    return conflict("The package revision does not match its dependency evidence.");
  if (
    !preview.skills.length ||
    preview.skipped.length ||
    preview.mcpServers.length ||
    preview.builtinNames?.length
  )
    return conflict("Only complete skill-only packages can be verified here.");
  const names = new Set(preview.skills.map((skill) => skill.name.trim().toLowerCase()));
  if (names.has("") || names.size !== preview.skills.length)
    return conflict("Ambiguous skill names.");
  return { preview: { ...preview, digest: access.digest }, skills: plugin.skills, access };
}

function fingerprint(value: unknown) {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

function mentions(text: string, names: string[]) {
  const forced = extractForcedSkillName(text);
  return (
    (forced && names.some((name) => name.toLowerCase() === forced.name.toLowerCase())) ||
    extractRoutineSkillMentions(text, names).length > 0
  );
}

/** Construct the entire preview input from server state. The request can select
 * a commit, never supply the manifest, dependency graph or policy decision. */
export async function resolveSkillPackUpgradeFacts(
  prisma: Pick<PrismaClient, "$transaction">,
  actor: Actor,
  input: z.input<typeof request>,
  lookup: SkillPackEvidenceLookup = () => undefined,
): Promise<SkillPackUpgradeInput> {
  const choice = request.safeParse(input).data;
  if (!choice)
    throw new ClientError("BAD_REQUEST", "Choose an installation and a full target commit.");
  const { installId, targetSha } = choice;
  const { spaceId, userId } = actor;
  const scope = { spaceId, userId };
  return prisma.$transaction(
    async (tx) => {
      const member = await tx.space.findFirst({
        where: {
          id: spaceId,
          pausedAt: null,
          deletingAt: null,
          organization: LIVE_ORGANIZATION,
          memberships: { some: { userId } },
        },
        select: { id: true },
      });
      if (!member) throw new ClientError("FORBIDDEN", "This space is unavailable to you.");
      const visibility = personalOrOrganizationItemIn(scope);
      const row = await tx.capabilityInstall.findFirst({
        where: { id: installId, kind: "plugin", ...visibility },
        select: {
          id: true,
          source: true,
          version: true,
          digest: true,
          config: true,
          organizationId: true,
          spaceId: true,
          allSpaces: true,
          availableIn: AVAILABILITY_SELECT,
          mcpServers: { take: 1, select: { id: true } },
          agentSkills: {
            where: { source: "plugin", ...visibility },
            orderBy: { id: "asc" },
            select: { id: true, name: true, description: true, content: true, files: true },
          },
        },
      });
      if (!row) throw new ClientError("NOT_FOUND", "Skill pack not found in this space.");
      if (row.organizationId && row.organizationId !== (await managedOrganizationId(tx, scope)))
        throw new ClientError(
          "FORBIDDEN",
          "Only organization admins can review a shared installation.",
        );
      const config = installConfig(row);
      const saved = PluginPreviewSchema.safeParse(config).data;
      const parts = PluginPartSchema.array().optional().safeParse(config.parts);
      if (
        !saved ||
        row.version !== saved.resolvedSha ||
        row.digest !== saved.digest ||
        !parts.success ||
        (parts.data && (parts.data.length !== 1 || parts.data[0] !== "skills")) ||
        row.mcpServers.length ||
        saved.mcpServers.length
      )
        return conflict("The installed skill pack revision or parts cannot be verified.");
      const { gitUrl, subdir, ref } = sourceRef(row.source);
      const suffix = subdir ? `#${subdir}` : "";
      const pin = (sha: string) => `${gitUrl}@${sha}${suffix}`;
      if (
        ref ||
        row.source !== gitUrl + suffix ||
        (config.subdir !== undefined && config.subdir !== (subdir ?? null)) ||
        (saved.installedSource !== undefined && saved.installedSource !== row.source) ||
        (saved.pinnedSource !== undefined && saved.pinnedSource !== pin(saved.resolvedSha))
      )
        return conflict("The installed source does not match its recorded pin.");
      const identity = { ...scope, installId, source: row.source };
      const current = loadRevision(lookup, { ...identity, resolvedSha: saved.resolvedSha });
      const { installedSource, pinnedSource, ...manifest } = saved;
      // Older saved previews omitted an empty built-in list.
      manifest.builtinNames ??= [];
      if (stableJsonValue(manifest) !== stableJsonValue(current.preview))
        return conflict("The installed manifest does not match its verified package.");
      const target =
        targetSha === saved.resolvedSha
          ? current
          : loadRevision(lookup, { ...identity, resolvedSha: targetSha });
      if (current.access.policyRevision !== target.access.policyRevision)
        return conflict("The permission policy changed during comparison.");
      const originals = new Map(current.skills.map((skill) => [skill.name, skill]));
      const localChanges: string[] = [];
      for (const skill of row.agentSkills) {
        const original = originals.get(skill.name);
        if (!original) return conflict("The installed skills no longer match the package.");
        originals.delete(skill.name);
        if (
          skill.description !== original.description ||
          skill.content !== original.content ||
          stableJsonValue(skill.files ?? {}) !== stableJsonValue(original.files ?? {})
        )
          localChanges.push(skill.id);
      }
      if (originals.size) return conflict("An installed skill is missing.");
      const names = current.skills.map((skill) => skill.name);
      const bots = await tx.bot.findMany({
        where: scope,
        select: {
          id: true,
          instructions: true,
          routines: { where: scope, select: { id: true, prompt: true } },
        },
      });
      const references: string[] = [];
      for (const bot of bots) {
        if (mentions(bot.instructions, names)) references.push(`bot/${bot.id}`);
        for (const routine of bot.routines)
          if (mentions(routine.prompt, names)) references.push(`routine/${routine.id}`);
      }
      // RLS only proves this actor's references here. Block destructive changes
      // in wider placements until all affected scopes can be checked.
      if (
        row.organizationId ||
        row.allSpaces ||
        row.spaceId !== spaceId ||
        row.availableIn.some((item) => item.spaceId !== spaceId)
      )
        references.push(`shared-install/${installId}`);
      // Runs have no install FK. Conservatively protect every unfinished run here.
      const runs = await tx.run.findMany({
        where: { ...scope, status: { notIn: ["completed", "failed", "cancelled"] } },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      const access = ({ dependencies, grants }: z.infer<typeof proof>) => ({
        dependencies,
        grants,
      });
      return {
        installId,
        preview: { ...target.preview, installedSource: row.source, pinnedSource: pin(targetSha) },
        facts: {
          ...scope,
          installId,
          from: { resolvedSha: saved.resolvedSha, digest: saved.digest },
          to: { resolvedSha: targetSha, digest: target.preview.digest },
          current: access(current.access),
          proposed: access(target.access),
          references: references.sort(),
          activeRuns: runs.map((run) => run.id),
          localChanges,
          policyRevision: fingerprint([
            identity,
            current.access.policyRevision,
            row.organizationId,
            row.spaceId,
            row.allSpaces,
            row.availableIn.map((item) => item.spaceId).sort(),
          ]),
          expansionPolicy: "deny" as const,
        },
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
