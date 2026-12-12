import { createHash } from "node:crypto";
import { parsePluginDirectory, pluginPreviewDto } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { previewSkillPackUpgrade } from "./market-upgrade.js";
import type { SkillPackEvidenceLookup } from "./market-upgrade-facts.js";
import { resolveSkillPackUpgradeFacts } from "./market-upgrade-facts.js";

const actor: Actor = {
  spaceId: "workspace",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const repo = "https://github.com/example/catalog";
const subdir = "packs/notes";
const source = `${repo}#${subdir}`;
const installId = "notes-install";
const identity = { source, installId, spaceId: actor.spaceId, userId: actor.userId };
const previousSha = "a".repeat(40);
const targetSha = "b".repeat(40);
const policyRef = JSON.stringify(["skill-policy", actor.spaceId, actor.userId, "skill-id"]);

function snapshot(resolvedSha: string, version: string) {
  const guide = `Private guide ${version}`;
  const blobSha = createHash("sha1")
    .update(`blob ${Buffer.byteLength(guide)}\0${guide}`)
    .digest("hex");
  const files = [
    {
      path: "plugin.json",
      content: JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        name: "notes-pack",
        version,
        description: "Notes",
      }),
    },
    {
      path: "skills/notes/SKILL.md",
      content: `---\nname: notes\ndescription: Take notes\n---\nPrivate body ${version}`,
    },
    { path: "skills/notes/guide.md", content: guide, blobSha },
  ];
  const plugin = parsePluginDirectory({ resolvedSha, files });
  const access = {
    ...identity,
    resolvedSha,
    digest: plugin.digest,
    complete: true as const,
    dependencies: ["base@1"],
    grants: ["notes/read"],
    policyRevision: "revision-1",
  };
  return { files, plugin, access };
}

function fixture() {
  const old = snapshot(previousSha, "1.0.0");
  const next = snapshot(targetSha, "2.0.0");
  const lookup = vi.fn<SkillPackEvidenceLookup>(({ resolvedSha }) => {
    if (resolvedSha === previousSha) return old;
    if (resolvedSha === targetSha) return next;
    return undefined;
  });
  // The persisted preview omits the computed source and pin.
  const policy = {
    mode: "selected",
    revision: 3,
    bindings: [{ botId: "A" }, { botId: "archived" }],
  };
  const row = {
    id: installId,
    kind: "plugin",
    name: "My notes",
    source,
    version: previousSha,
    digest: old.plugin.digest,
    config: {
      ...pluginPreviewDto(old.plugin),
      requestedRef: "main",
      subdir,
      parts: ["skills"],
    },
    createdAt: new Date(0),
    organizationId: null,
    spaceId: actor.spaceId,
    userId: actor.userId,
    allSpaces: true,
    availableIn: [],
    mcpServers: [],
    agentSkills: structuredClone(old.plugin.skills).map((skill) => ({
      ...skill,
      id: "skill-id",
      source: "plugin",
      installId,
      policies: [policy],
    })),
  };
  const tx = {
    space: { findFirst: vi.fn(async () => ({ id: actor.spaceId })) },
    capabilityInstall: { findFirst: vi.fn(async () => structuredClone(row)) },
    bot: {
      findMany: vi.fn(async ({ where }: { where: { archivedAt?: null } }) =>
        where.archivedAt === null
          ? [{ id: "A" }, { id: "B" }]
          : [
              {
                id: "A",
                instructions: "Use @notes",
                routines: [{ id: "daily", prompt: "Use skill: notes\nTake notes" }],
              },
              { id: "B", instructions: "", routines: [] },
              { id: "archived", instructions: "", routines: [] },
            ],
      ),
    },
    run: { findMany: vi.fn(async () => [{ id: "running" }]) },
  };
  const transaction = vi.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
  const db = { $transaction: transaction } as unknown as Parameters<
    typeof resolveSkillPackUpgradeFacts
  >[0];
  const resolve = () => resolveSkillPackUpgradeFacts(db, actor, { installId, targetSha }, lookup);
  const preview = (input: Awaited<ReturnType<typeof resolve>>) =>
    previewSkillPackUpgrade(db, actor, input);
  const compare = async () => preview(await resolve());
  return { old, next, row, policy, tx, lookup, resolve, preview, compare };
}

describe("skill pack facts → upgrade preview", () => {
  it("pins the server package, compares both digests and preserves the selected assignment and old runs", async () => {
    const { row, next, old, resolve, preview, lookup, tx } = fixture();
    next.access.dependencies.push("index@2");
    const before = structuredClone(row);
    const input = await resolve();
    expect(lookup.mock.calls).toEqual([
      [{ ...identity, resolvedSha: previousSha }],
      [{ ...identity, resolvedSha: targetSha }],
    ]);
    expect(input.preview).toMatchObject({
      installedSource: source,
      pinnedSource: `${repo}@${targetSha}#${subdir}`,
    });
    const result = await preview(input);
    const from = { version: "1.0.0", resolvedSha: previousSha, digest: old.plugin.digest };
    const to = { version: "2.0.0", resolvedSha: targetSha, digest: next.plugin.digest };
    expect(from.digest).not.toBe(to.digest);
    expect(result).toMatchObject({
      installId,
      parts: ["skills"],
      installed: from,
      target: to,
      assignments: [{ name: "notes", mode: "selected", revision: 3, botIds: ["A"] }],
      plan: {
        status: "needs-review",
        keep: {
          version: previousSha,
          digest: from.digest,
          activeRuns: ["running"],
          references: expect.arrayContaining([
            policyRef,
            "bot/A",
            "routine/daily",
            "shared-install/notes-install",
          ]),
        },
        diff: {
          from,
          to,
          dependencies: { added: ["index@2"], removed: [] },
          grants: { added: [], removed: [] },
          expanded: false,
          localChanges: [],
        },
      },
    });
    expect(result.plan).not.toHaveProperty("futureRuns");
    expect(JSON.stringify(result)).not.toContain("Private");
    expect(tx.capabilityInstall.findFirst).toHaveBeenCalledTimes(2);
    expect(row).toEqual(before);
  });
  it("accepts legacy body digests and infers the installed part without rewriting the saved config", async () => {
    const { old, next, row, compare } = fixture();
    const digest = old.plugin.legacyDigest!;
    expect(digest).toMatch(/^sha256:/);
    expect(digest).not.toBe(old.plugin.digest);
    old.access.digest = digest;
    row.digest = digest;
    row.config.digest = digest;
    Reflect.deleteProperty(row.config, "parts");
    Reflect.deleteProperty(row.config, "builtinNames");
    const original = structuredClone(row);
    expect(await compare()).toMatchObject({
      parts: ["skills"],
      installed: { digest },
      target: { digest: next.plugin.digest },
      plan: {
        status: "needs-verification",
        keep: { digest },
        diff: { from: { digest }, to: { digest: next.plugin.digest }, localChanges: [] },
      },
    });
    expect(row).toEqual(original);
  });
  it("denies additional access even with a complete target and preserves local edits", async () => {
    const { compare, row, next } = fixture();
    row.agentSkills[0]!.content = "Local override";
    next.access.grants = ["notes/write"];
    next.access.dependencies.push("index@2");
    const { plan } = await compare();
    expect(plan).toMatchObject({
      status: "blocked",
      reason: "expansion-denied",
      keep: { digest: row.digest, version: previousSha, preserveLocalChanges: true },
      diff: {
        expanded: true,
        grants: { added: ["notes/write"], removed: ["notes/read"] },
        dependencies: { added: ["index@2"] },
        localChanges: ["skill-id"],
      },
    });
    expect(plan).not.toHaveProperty("futureRuns");
    expect(row.agentSkills[0]?.content).toBe("Local override");
  });
  it("blocks dependency replacement when existing references cannot be proved safe", async () => {
    const { compare, next } = fixture();
    next.access.dependencies = ["base@2"];
    expect((await compare()).plan).toMatchObject({
      status: "blocked",
      reason: "references-at-risk",
      diff: {
        dependencies: { added: ["base@2"], removed: ["base@1"] },
        unresolvedReferences: expect.arrayContaining([policyRef, "routine/daily"]),
      },
    });
  });
  it("re-reads a revoked selection between resolution and preview without restoring access", async () => {
    const { resolve, preview, policy, next } = fixture();
    next.access.grants = [];
    const input = await resolve();
    policy.bindings = [];
    policy.revision++;
    expect(await preview(input)).toMatchObject({
      assignments: [{ mode: "selected", revision: 4, botIds: [] }],
      plan: {
        status: "needs-review",
        diff: { grants: { added: [], removed: ["notes/read"] }, expanded: false },
      },
    });
  });
  it("rejects an installation replaced between the two transactions", async () => {
    const { resolve, preview, row, next } = fixture();
    const input = await resolve();
    row.version = targetSha;
    row.digest = next.plugin.digest;
    Object.assign(row.config, pluginPreviewDto(next.plugin));
    await expect(preview(input)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("does not preview substituted offline files under the requested SHA", async () => {
    const { compare, next, tx } = fixture();
    next.files[1]!.content += " changed";
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tx.capabilityInstall.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.bot.findMany).not.toHaveBeenCalled();
  });
});
