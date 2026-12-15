import { previewPluginInstall } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import type { PluginInstallDeps } from "./plugin-installs.js";
import { installSkills, setPluginParts } from "./plugin-installs.js";

const actor: Actor = {
  userId: "owner",
  spaceId: "warehouse",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const sha = "a".repeat(40);
const repo = "https://github.com/example/inventory";
const source = `${repo}@${sha}#pack`;

async function fixture(count = 2) {
  const fetcher = vi.fn(async () => ({
    resolvedSha: sha,
    files: [
      { path: "pack/.grok-plugin/plugin.json", content: JSON.stringify({ name: "inventory" }) },
      {
        path: "pack/.mcp.json",
        content: JSON.stringify({
          mcpServers: {
            stock: {
              type: "http",
              url: "https://stock.example.test/mcp",
              headers: { "X-Test": "unused-value" },
            },
          },
        }),
      },
      ...Array.from({ length: count }, (_, i) => ({
        path: `pack/skills/inventory-${i}/SKILL.md`,
        content: `---\nname: inventory-${i}\ndescription: 仓库清点\n---\n\n核对库存与预留数量。\n`,
      })),
    ],
  }));
  const preview = await previewPluginInstall({ source, fetcher });
  expect(preview.skills).toHaveLength(count);
  fetcher.mockClear();
  const input = {
    source,
    pluginDigest: preview.digest,
    name: "库存复核",
    botIds: ["picker", "checker", "picker"],
    requestId: "first-order",
  };
  const order: string[] = [];
  const db = {
    space: { findFirst: vi.fn().mockResolvedValue({ id: actor.spaceId }) },
    spaceMember: {
      findUnique: vi.fn().mockResolvedValue({ space: { pausedAt: null, deletingAt: null } }),
    },
    skillInstallReceipt: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }) => {
        order.push("receipt");
        return data;
      }),
    },
    capabilityInstall: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }) => ({ ...data, id: "local-pack", createdAt: new Date(0) })),
    },
    agentSkill: {
      findFirst: vi.fn().mockResolvedValue(null),
      createManyAndReturn: vi.fn(async ({ data }: { data: { name: string }[] }) =>
        data.map(({ name }) => ({ id: name })),
      ),
    },
    agentSkillPolicy: { createMany: vi.fn() },
    botSkillBinding: { createMany: vi.fn() },
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async (sql: TemplateStringsArray | { sql: string }) => {
      if ("sql" in sql) return [];
      if (sql.join("").includes("FROM bots")) return [{ id: "picker" }, { id: "checker" }];
      return [{ id: "member" }];
    }),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (run) => {
    const result = await run(db);
    order.push("commit");
    return result;
  });
  const deps = {
    prisma: db as unknown as PluginInstallDeps["prisma"],
    secrets: { put: vi.fn() } as unknown as PluginInstallDeps["secrets"],
    fetcher,
    assertEndpoint: vi.fn(),
    inspectOAuth: vi.fn(),
    onSkillInstall: vi.fn(async () => {
      order.push("signal");
    }),
    removeServers: vi.fn(),
  };
  const submit = (request = input) => runAsTenant(actor, () => installSkills(deps, actor, request));
  const change = (parts: ("skills" | "connector")[]) =>
    runAsTenant(actor, () => setPluginParts(deps, actor, { id: "local-pack", parts }));
  return { deps, db, input, submit, change, order };
}

it("applies the selection to every skill and signals only after commit, without preparing connectors", async () => {
  const { submit, db, deps, order } = await fixture();
  const result = await submit();
  expect(result).toMatchObject({
    source: `${repo}#pack`,
    version: sha,
    config: { parts: ["skills"] },
    availability: { allSpaces: false, spaceIds: [actor.spaceId] },
  });
  expect(JSON.stringify(result)).not.toContain("unused-value");
  const keys = ["inventory-0", "inventory-1"].map((skillId) => ({
    skillId,
    userId: actor.userId,
    spaceId: actor.spaceId,
  }));
  expect(db.agentSkillPolicy.createMany).toHaveBeenCalledWith({
    data: keys.map((key) => ({ ...key, mode: "selected", revision: 1 })),
  });
  expect(db.botSkillBinding.createMany).toHaveBeenCalledWith({
    data: keys.flatMap((key) => ["checker", "picker"].map((botId) => ({ ...key, botId }))),
  });
  expect(order).toEqual(["receipt", "commit", "signal"]);
  expect(deps.onSkillInstall).toHaveBeenCalledExactlyOnceWith(actor.spaceId);
  expect(deps.assertEndpoint).not.toHaveBeenCalled();
  expect(deps.inspectOAuth).not.toHaveBeenCalled();
  expect(deps.secrets.put).not.toHaveBeenCalled();
});

it("reuses a winning receipt under lock and on offline retry, never regranting or renotifying", async () => {
  const { submit, input, db, deps } = await fixture();
  const first = await submit();
  const receipt = db.skillInstallReceipt.create.mock.calls[0]![0].data;
  const installation = await db.capabilityInstall.create.mock.results[0]!.value;
  db.skillInstallReceipt.findUnique.mockResolvedValueOnce(null).mockResolvedValue(receipt);
  db.capabilityInstall.findFirst.mockResolvedValue(installation);
  expect(await submit({ ...input, botIds: ["checker", "picker"] })).toEqual(first);
  deps.fetcher.mockClear();
  expect(await submit()).toEqual(first);
  for (const patch of [{ name: "另一名称" }, { botIds: [] }, { source: `${repo}@${sha}#other` }])
    await expect(submit({ ...input, ...patch })).rejects.toMatchObject({ code: "CONFLICT" });
  db.capabilityInstall.findFirst.mockResolvedValue(null);
  await expect(submit()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(deps.fetcher).not.toHaveBeenCalled();
  expect(db.botSkillBinding.createMany).toHaveBeenCalledTimes(1);
  expect(db.skillInstallReceipt.create).toHaveBeenCalledTimes(1);
  expect(deps.onSkillInstall).toHaveBeenCalledTimes(1);
});

it("rejects changes to assigned parts before fetching and still allows whole-pack removal", async () => {
  const { db, deps, change, input } = await fixture();
  db.capabilityInstall.findFirst.mockResolvedValue({
    ...actor,
    id: "local-pack",
    version: sha,
    digest: input.pluginDigest,
    source: repo,
    allSpaces: false,
    config: { parts: ["skills"] },
  });
  db.skillInstallReceipt.findUnique.mockResolvedValue({ requestId: input.requestId });
  await expect(change(["skills", "connector"])).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(change(["skills"])).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(await change([])).toBeNull();
  expect(deps.fetcher).not.toHaveBeenCalled();
  expect(db.$transaction).not.toHaveBeenCalled();
});

it("refuses a different tenant, moving ref, changed digest and oversized selection before writes", async () => {
  const { db, input, submit, deps } = await fixture(11);
  await expect(
    runAsTenant({ ...actor, spaceId: "other" }, () => installSkills(deps, actor, input)),
  ).rejects.toBeInstanceOf(IsolationError);
  await expect(submit({ ...input, source: `${repo}@main#pack` })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  expect(deps.fetcher).not.toHaveBeenCalled();
  await expect(
    submit({ ...input, pluginDigest: `sha256:${"0".repeat(64)}` }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  const botIds = Array.from({ length: 1000 }, (_, i) => `agent-${i}`);
  await expect(submit({ ...input, botIds })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(db.$transaction).not.toHaveBeenCalled();
  expect(deps.onSkillInstall).not.toHaveBeenCalled();
});

it("propagates failure of the final receipt write without a success signal", async () => {
  const { submit, db, deps, input } = await fixture();
  db.skillInstallReceipt.create.mockRejectedValue(new Error("receipt failed"));
  await expect(submit({ ...input, botIds: [] })).rejects.toThrow("receipt failed");
  expect(db.agentSkillPolicy.createMany).toHaveBeenCalledTimes(1);
  expect(db.botSkillBinding.createMany).not.toHaveBeenCalled();
  expect(deps.onSkillInstall).not.toHaveBeenCalled();
});
