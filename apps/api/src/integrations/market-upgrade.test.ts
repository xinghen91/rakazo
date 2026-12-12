import type { Actor, PluginPreview } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { previewSkillPackUpgrade } from "./market-upgrade.js";

type Request = Parameters<typeof previewSkillPackUpgrade>[2];
const actor: Actor = {
  spaceId: "alpha",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const repo = "https://github.com/example/catalog";
const source = `${repo}#notes`;
function preview(letter: string): PluginPreview {
  const resolvedSha = letter.repeat(40);
  return {
    name: "Notes",
    version: "1",
    format: "agent-plugins",
    description: "Notes pack",
    author: null,
    homepage: null,
    repository: null,
    license: null,
    keywords: [],
    resolvedSha,
    digest: `sha256:${letter.repeat(64)}`,
    installedSource: source,
    pinnedSource: `${repo}@${resolvedSha}#notes`,
    skills: [{ name: "notes", description: "Take notes", files: ["guide.md"] }],
    mcpServers: [
      {
        name: "notes",
        endpoint: "https://notes.example.test/mcp",
        transport: "streamable_http",
        staticHeaderKeys: ["X-Team"],
      },
    ],
    skipped: [],
  };
}
function fixture() {
  const { installedSource, pinnedSource, ...saved } = preview("a");
  const target = preview("b");
  const row = {
    id: "pack",
    name: "Notes",
    source,
    version: saved.resolvedSha,
    digest: saved.digest,
    config: { ...saved, parts: ["skills"], extra: "private-config" },
    createdAt: new Date(0),
    organizationId: null as string | null,
    spaceId: "alpha",
    allSpaces: false,
    availableIn: [],
    agentSkills: [
      {
        name: "notes",
        id: "skill",
        policies: [
          { mode: "selected", revision: 2, bindings: [{ botId: "bot" }, { botId: "archived" }] },
        ],
      },
    ],
  };
  const input: Request = {
    installId: row.id,
    preview: target,
    facts: {
      installId: row.id,
      spaceId: actor.spaceId,
      userId: actor.userId,
      from: { resolvedSha: saved.resolvedSha, digest: saved.digest },
      to: { resolvedSha: target.resolvedSha, digest: target.digest },
      current: { grants: [], dependencies: ["lib@1"] },
      proposed: { grants: [], dependencies: ["lib@1"] },
      policyRevision: "policy-1",
      references: ["shared"],
      activeRuns: ["running"],
      localChanges: [],
      expansionPolicy: "require-consent",
    },
  };
  // Only read methods exist. Any installation write or unexpected external service is a test failure.
  const tx = {
    space: {
      findFirst: vi.fn(async () => ({ id: actor.spaceId }) as { id: string } | null),
      findUnique: vi.fn(async () => ({ organizationId: "org" })),
    },
    member: { findFirst: vi.fn(async () => ({ role: "member" })) },
    capabilityInstall: { findFirst: vi.fn(async () => row as typeof row | null) },
    bot: { findMany: vi.fn(async () => [{ id: "bot" }, { id: "second" }]) },
  };
  const transaction = vi.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
  const db = { $transaction: transaction } as unknown as Parameters<
    typeof previewSkillPackUpgrade
  >[0];
  return { row, input, tx, transaction, compare: () => previewSkillPackUpgrade(db, actor, input) };
}
describe("skill pack upgrade preview", () => {
  it("reads the scoped saved manifest and target commit without activating unselected connectors", async () => {
    const { row, input, compare, transaction, tx } = fixture();
    input.preview.skills[0]!.files!.push("example.md");
    input.preview.mcpServers[0]!.endpoint = "https://other.example.test/mcp";
    const original = structuredClone({ row, input });
    const result = await compare();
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
          kind: "plugin",
          id: "pack",
          OR: expect.arrayContaining([
            expect.objectContaining({
              userId: "owner",
              OR: expect.arrayContaining([{ spaceId: "alpha" }]),
            }),
          ]),
        }),
        select: expect.objectContaining({
          agentSkills: expect.objectContaining({
            select: expect.objectContaining({
              policies: expect.objectContaining({ where: { spaceId: "alpha", userId: "owner" } }),
            }),
          }),
        }),
      }),
    );
    expect(tx.bot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: "alpha", userId: "owner", archivedAt: null } }),
    );
    expect(result).toMatchObject({
      installed: { version: "1", digest: row.digest, resolvedSha: row.version },
      target: {
        version: "1",
        digest: input.preview.digest,
        resolvedSha: input.preview.resolvedSha,
      },
      assignments: [{ name: "notes", mode: "selected", revision: 2, botIds: ["bot"] }],
      parts: ["skills"],
      plan: {
        status: "needs-verification",
        keep: { version: row.version, activeRuns: ["running"] },
        diff: {
          expanded: false,
          connections: [],
          files: [{ skill: "notes", added: ["example.md"] }],
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/private-config|example\.test|archived/);
    expect({ row, input }).toEqual(original);
  });
  it.each([
    ["selected", []],
    ["disabled", []],
    ["inherit", ["bot", "second"]],
  ] as const)("preserves %s assignment semantics", async (mode, expected) => {
    const { row, compare } = fixture();
    row.agentSkills[0]!.policies = [{ mode, bindings: [], revision: 3 }];
    expect((await compare()).assignments[0]?.botIds).toEqual(expected);
  });
  it("requires review for additional permissions, dependencies and local edits and obeys a denial", async () => {
    const { input, compare, row } = fixture();
    row.config.parts.push("connector");
    input.preview.mcpServers[0]!.oauthAuthorizationServer = "https://issuer.example.test/";
    input.facts.proposed.grants = ["agent/write"];
    input.facts.proposed.dependencies = ["lib@1", "lib@2"];
    input.facts.localChanges = ["instructions@2"];
    expect((await compare()).plan).toMatchObject({
      status: "needs-review",
      diff: {
        expanded: true,
        connections: [{ issuer: true }],
        dependencies: { added: ["lib@2"] },
        grants: { added: ["agent/write"] },
        localChanges: ["instructions@2"],
      },
    });
    input.facts.expansionPolicy = "deny";
    const { plan } = await compare();
    expect(plan).toMatchObject({
      status: "blocked",
      reason: "expansion-denied",
      keep: { digest: row.digest, activeRuns: ["running"] },
    });
    expect(plan).not.toHaveProperty("futureRuns");
  });
  it("does not silently discard assignment policies when a skill is replaced", async () => {
    const { input, compare } = fixture();
    input.preview.skills[0]!.name = "replacement";
    input.facts.retainedReferences = [
      "shared",
      JSON.stringify(["skill-policy", actor.spaceId, actor.userId, "skill"]),
    ];
    expect((await compare()).plan).toMatchObject({
      status: "blocked",
      reason: "references-at-risk",
      diff: {
        skills: { added: ["replacement"], removed: ["notes"] },
        unresolvedReferences: [expect.stringContaining("skill-policy")],
      },
    });
  });
  it("rejects incomplete server facts before reading the installation", async () => {
    const { input, compare, transaction } = fixture();
    input.facts.proposed.dependencies = [" "];
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    input.facts.proposed.dependencies = [];
    input.facts.policyRevision = "";
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(transaction).not.toHaveBeenCalled();
  });
  it("blocks digest drift even when the preview and facts agree on the commit", async () => {
    const { input, compare, row } = fixture();
    input.preview.resolvedSha = row.version;
    input.preview.pinnedSource = `${repo}@${row.version}#notes`;
    input.facts.to.resolvedSha = row.version;
    expect((await compare()).plan).toMatchObject({ status: "blocked", reason: "digest-mismatch" });
  });
  it("blocks a different source or substituted pin and never falls back to a local name match", async () => {
    const { input, compare } = fixture();
    input.preview.pinnedSource = `${repo}@${input.preview.resolvedSha}#other`;
    expect((await compare()).plan).toMatchObject({ status: "blocked", reason: "source-mismatch" });
  });
  it("rejects missing membership, invisible installs and unmanageable shared installs before reading agent grants", async () => {
    const { tx, compare, row } = fixture();
    tx.space.findFirst.mockResolvedValueOnce(null);
    await expect(compare()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(tx.capabilityInstall.findFirst).not.toHaveBeenCalled();
    tx.capabilityInstall.findFirst.mockResolvedValueOnce(null);
    await expect(compare()).rejects.toMatchObject({ code: "NOT_FOUND" });
    row.organizationId = "org";
    await expect(compare()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(tx.bot.findMany).not.toHaveBeenCalled();
    tx.member.findFirst.mockResolvedValue({ role: "admin" });
    expect((await compare()).plan.status).toBe("needs-verification");
  });
  it("rejects stale context, mismatched stored digests, missing skills and connector-only installs", async () => {
    const { input, compare, row, transaction } = fixture();
    input.facts.spaceId = "beta";
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(transaction).not.toHaveBeenCalled();
    input.facts.spaceId = actor.spaceId;
    input.facts.to.digest = row.digest;
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    input.facts.to.digest = input.preview.digest;
    row.digest = input.preview.digest;
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    row.digest = row.config.digest;
    row.agentSkills = [];
    await expect(compare()).rejects.toMatchObject({ code: "CONFLICT" });
    row.config.parts = ["connector"];
    await expect(compare()).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
