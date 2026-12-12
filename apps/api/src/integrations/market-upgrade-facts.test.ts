import { createHash } from "node:crypto";
import { parsePluginDirectory, pluginPreviewDto } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { SkillPackEvidenceLookup } from "./market-upgrade-facts.js";
import { resolveSkillPackUpgradeFacts } from "./market-upgrade-facts.js";

const actor: Actor = {
  spaceId: "alpha",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const source = "https://github.com/example/catalog#pack";
const choice = { installId: "pack-id", targetSha: "b".repeat(40) };
const scope = { spaceId: actor.spaceId, userId: actor.userId };
function snapshot(letter: string) {
  const resolvedSha = letter.repeat(40);
  const content = `private guide ${letter}`;
  const files = [
    {
      path: "skills/notes/SKILL.md",
      content: `---\nname: notes\ndescription: Take notes\n---\nprivate instructions ${letter}`,
    },
    {
      path: "skills/notes/guide.md",
      content,
      blobSha: createHash("sha1")
        .update(`blob ${Buffer.byteLength(content)}\0${content}`)
        .digest("hex"),
    },
  ];
  const plugin = parsePluginDirectory({ files, resolvedSha, fallbackName: "pack" });
  const access = {
    ...scope,
    source,
    installId: choice.installId,
    resolvedSha,
    digest: plugin.digest,
    complete: true as const,
    grants: [] as string[],
    dependencies: [`tool/${letter}`],
    policyRevision: "policy-1",
  };
  return { files, access, plugin };
}
function fixture() {
  const current = snapshot("a");
  const target = snapshot("b");
  const lookup = vi.fn<SkillPackEvidenceLookup>((key) =>
    key.resolvedSha === current.access.resolvedSha ? current : target,
  );
  const row = {
    ...scope,
    id: choice.installId,
    source,
    version: current.access.resolvedSha,
    digest: current.access.digest,
    config: {
      ...pluginPreviewDto(current.plugin),
      parts: ["skills"],
      subdir: "pack",
      requestedRef: "main",
    },
    agentSkills: structuredClone(current.plugin.skills).map((skill) => ({
      ...skill,
      id: "notes-id",
    })),
    organizationId: null as string | null,
    allSpaces: true,
    availableIn: [],
    mcpServers: [],
  };
  const tx = {
    space: {
      findFirst: vi.fn(async () => ({ id: scope.spaceId }) as { id: string } | null),
      findUnique: vi.fn(async () => ({ organizationId: "org" })),
    },
    member: { findFirst: vi.fn(async () => ({ role: "member" })) },
    capabilityInstall: { findFirst: vi.fn(async () => row as typeof row | null) },
    bot: {
      findMany: vi.fn(async () => [
        {
          id: "bot",
          instructions: "Use @notes today",
          routines: [
            { id: "scheduled", prompt: "Use skill: notes\nprivate prompt" },
            { id: "other", prompt: "@notesExtra" },
          ],
        },
      ]),
    },
    run: { findMany: vi.fn(async () => [{ id: "waiting" }, { id: "working" }]) },
  };
  const transaction = vi.fn(async (read: (txClient: typeof tx) => Promise<unknown>) => read(tx));
  const db = { $transaction: transaction } as unknown as Parameters<
    typeof resolveSkillPackUpgradeFacts
  >[0];
  const resolve = (input = choice) => resolveSkillPackUpgradeFacts(db, actor, input, lookup);
  return { current, target, row, lookup, tx, transaction, resolve };
}
describe("trusted skill pack upgrade facts", () => {
  it("rebuilds the pinned preview and scopes reference and run reads without exposing content", async () => {
    const { current, target, row, resolve, tx, transaction } = fixture();
    target.access.grants.push("tool/write");
    const before = structuredClone(row);
    const result = await resolve();
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "RepeatableRead",
    });
    expect(tx.space.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "alpha", memberships: { some: { userId: "owner" } } }),
      }),
    );
    expect(tx.capabilityInstall.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: choice.installId,
          kind: "plugin",
          OR: expect.arrayContaining([expect.objectContaining({ userId: "owner" })]),
        }),
      }),
    );
    expect(tx.bot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: scope }));
    expect(tx.run.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ...scope, status: { notIn: ["completed", "failed", "cancelled"] } },
      }),
    );
    expect(result).toMatchObject({
      installId: choice.installId,
      preview: {
        ...pluginPreviewDto(target.plugin),
        installedSource: source,
        pinnedSource: `https://github.com/example/catalog@${choice.targetSha}#pack`,
      },
      facts: {
        ...scope,
        installId: choice.installId,
        from: { resolvedSha: row.version, digest: current.plugin.digest },
        to: { resolvedSha: choice.targetSha, digest: target.plugin.digest },
        current: { grants: [], dependencies: ["tool/a"] },
        proposed: { grants: ["tool/write"], dependencies: ["tool/b"] },
        localChanges: [],
        expansionPolicy: "deny",
        references: ["bot/bot", "routine/scheduled", "shared-install/pack-id"],
        activeRuns: ["waiting", "working"],
      },
    });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(row).toEqual(before);
  });
  it("detects local body and companion edits even if the file list is unchanged", async () => {
    const { row, resolve } = fixture();
    const skill = row.agentSkills[0]!;
    const original = skill.content;
    skill.content = "edited";
    expect((await resolve()).facts.localChanges).toEqual(["notes-id"]);
    skill.content = original;
    skill.files = { "guide.md": "edited" };
    expect((await resolve()).facts.localChanges).toEqual(["notes-id"]);
    row.agentSkills = [];
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("does not accept preview, policy or dependency data from the client", async () => {
    const { resolve, transaction } = fixture();
    for (const extra of [
      { facts: {} },
      { preview: {} },
      { dependencies: [] },
      { expansionPolicy: "require-consent" },
      { targetSha: "main" },
    ]) {
      await expect(resolve({ ...choice, ...extra })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(transaction).not.toHaveBeenCalled();
  });
  it("checks membership, install visibility and organization management before any lookup", async () => {
    const { resolve, row, tx, lookup } = fixture();
    tx.space.findFirst.mockResolvedValueOnce(null);
    await expect(resolve()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(tx.capabilityInstall.findFirst).not.toHaveBeenCalled();
    tx.capabilityInstall.findFirst.mockResolvedValueOnce(null);
    await expect(resolve()).rejects.toMatchObject({ code: "NOT_FOUND" });
    row.organizationId = "org";
    await expect(resolve()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(lookup).not.toHaveBeenCalled();
  });
  it.each(["current", "target"] as const)(
    "requires complete %s dependencies even for packs without connectors",
    async (side) => {
      const state = fixture();
      Reflect.deleteProperty(state[side].access, "dependencies");
      await expect(state.resolve()).rejects.toMatchObject({ code: "CONFLICT" });
      state[side].access.dependencies = [];
      await expect(state.resolve()).resolves.toBeDefined();
      state.lookup.mockReturnValue(undefined);
      await expect(state.resolve()).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );
  it.each([
    { spaceId: "other" },
    { userId: "other" },
    { installId: "other" },
    { source: `${source}-other` },
    { policyRevision: "revoked" },
    { resolvedSha: "c".repeat(40) },
    { digest: `sha256:${"c".repeat(64)}` },
    { complete: false },
    { dependencies: [" "] },
  ])("rejects substituted evidence %j", async (patch) => {
    const { target, resolve } = fixture();
    Object.assign(target.access, patch);
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it.each(["other", "\u0003"])(
    "verifies companion bodies against the git blob",
    async (content) => {
      const { target, resolve } = fixture();
      target.files[1]!.content = content;
      await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
    },
  );
  it("accepts a verified legacy body digest without silently migrating it", async () => {
    const { row, current, resolve } = fixture();
    const legacy = current.plugin.legacyDigest!;
    expect(legacy).toMatch(/^sha256:/);
    current.access.digest = legacy;
    row.digest = legacy;
    row.config.digest = legacy;
    Reflect.deleteProperty(row.config, "builtinNames");
    Reflect.deleteProperty(row.config, "parts");
    expect((await resolve()).facts.from.digest).toBe(legacy);
    expect(row.digest).toBe(legacy);
  });
  it("rejects a stale saved manifest and a mismatched source directory", async () => {
    const { row, resolve } = fixture();
    row.config.subdir = "other";
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
    row.config.subdir = "pack";
    row.config.skills[0]!.files = [];
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("checks the saved and recomputed package digest and installed part", async () => {
    const { row, resolve, current } = fixture();
    row.version = choice.targetSha;
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
    row.version = current.access.resolvedSha;
    row.config.parts = ["connector"];
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
    row.config.parts = ["skills"];
    current.files[0]!.content += "tampered";
    await expect(resolve()).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
