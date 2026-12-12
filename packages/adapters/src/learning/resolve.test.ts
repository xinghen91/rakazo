import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedLearningAsset } from "./resolve.js";
import { resolveLearningAssets, revalidateLearningAssets } from "./resolve.js";

const actor = { spaceId: "space-dispatch", userId: "user-reader", botId: "bot-planner" };
const base = {
  scope: "成品组装",
  exclusions: ["试制订单"],
  counterexamples: [{ when: "跨厂调拨", expected: "重新核对" }],
  validFrom: "2026-01-01",
  validUntil: "2099-01-01",
};
const knowledge = {
  ...base,
  kind: "knowledge",
  title: "订单齐套口径",
  body: { rule: "核算齐套时先扣除预留库存", exceptions: ["紧急备件"] },
};
const memory = {
  ...base,
  kind: "memory",
  title: "库存约定",
  body: {
    agreement: "只计算可用库存",
    audience: "计划员",
    trigger: "订单审核",
    invalidation: "仓储流程变更",
  },
};
const experience = {
  ...base,
  kind: "experience",
  title: "Dispatch holds",
  body: {
    situation: "Stock was reserved",
    action: "Check holds",
    outcome: "Avoided a short shipment",
    lesson: "Deduct holds before dispatch",
  },
};

function entry(
  key: string,
  item: { kind: string; [field: string]: unknown } = knowledge,
  mode = "subscribe",
) {
  const content = JSON.stringify(item);
  const metadata = {
    kind: item.kind,
    revisionId: `revision-${key}`,
    contentDigest: createHash("sha256").update(content).digest("hex"),
  };
  return {
    binding: {
      ...actor,
      ...metadata,
      bindingId: `binding-${key}`,
      publicationId: `publication-${key}`,
      version: 2,
      editionId: `edition-${key}`,
      mode,
      createdAt: new Date("2026-01-01Z"),
    },
    edition: { ...metadata, id: `edition-${key}`, content },
    visible: true,
  };
}

// Emulate the visible binding page and the decrypted edition delegate separately.
// PostgreSQL tests own the actual membership, publication and dependency predicates.
function fixture(...rows: ReturnType<typeof entry>[]) {
  const events: string[] = [];
  const bot = { disabledBuiltinTools: [] as string[] };
  const select = vi.fn(async (sql: TemplateStringsArray, ...parameters: unknown[]) => {
    events.push("visible");
    expect(sql.join("?")).toContain("public.learning_binding_visible(b)");
    const [spaceId, userId, botId, kinds, modes, range, limit] = parameters as [
      string,
      string,
      string,
      string[],
      string[],
      Prisma.Sql,
      number,
    ];
    const ids = range.values[0];
    const cursor = range.values[1];
    return rows
      .filter((row) => row.visible)
      .map(({ binding }) => binding)
      .filter(
        (b) =>
          b.spaceId === spaceId &&
          b.userId === userId &&
          b.botId === botId &&
          kinds.includes(b.kind) &&
          modes.includes(b.mode) &&
          (!Array.isArray(ids) || ids.includes(b.bindingId)) &&
          (typeof cursor !== "string" || b.bindingId < cursor),
      )
      .sort((a, b) => b.bindingId.localeCompare(a.bindingId))
      .slice(0, limit)
      .map((b) => ({ ...b, disabledBuiltinTools: [...bot.disabledBuiltinTools] }));
  });
  const decrypted: string[] = [];
  let afterRead = () => {};
  const editions = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
    events.push("decrypt");
    decrypted.push(...where.id.in);
    const result = rows
      .filter(({ edition }) => where.id.in.includes(edition.id))
      .map(({ edition }) => ({ ...edition }));
    afterRead();
    return result;
  });
  const tx = { $queryRaw: select, learningAssetEdition: { findMany: editions } };
  const transaction = vi.fn(async (action: (client: typeof tx) => Promise<unknown>) => action(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaClient;
  const resolve = (
    query: string,
    options: Partial<Parameters<typeof resolveLearningAssets>[1]> = {},
  ) =>
    runAsTenant(actor, () =>
      resolveLearningAssets(prisma, { ...actor, purpose: "search", query, ...options }),
    );
  const recheck = (items: readonly ResolvedLearningAsset[]) =>
    runAsTenant(actor, () => revalidateLearningAssets(prisma, actor, items));
  return {
    bot,
    prisma,
    resolve,
    recheck,
    events,
    transaction,
    decrypted,
    duringDecryption(fn: () => void) {
      afterRead = fn;
    },
  };
}

describe("fixed learning editions at run time", () => {
  it("rejects missing, bypassed and mismatched tenant identities before opening a transaction", async () => {
    const { prisma, transaction, resolve } = fixture(entry("one"));
    const read = () =>
      resolveLearningAssets(prisma, { ...actor, purpose: "search", query: "齐套" });
    await expect(read()).rejects.toBeInstanceOf(IsolationError);
    await expect(runAsSystem("synthetic resolver test", read)).rejects.toBeInstanceOf(
      IsolationError,
    );
    await expect(resolve("齐套", { userId: "other" })).rejects.toBeInstanceOf(IsolationError);
    await expect(resolve("齐套", { spaceId: "other" })).rejects.toBeInstanceOf(IsolationError);
    await expect(resolve("齐套", { botId: " " })).rejects.toBeInstanceOf(IsolationError);
    await expect(revalidateLearningAssets(prisma, actor, [])).rejects.toBeInstanceOf(
      IsolationError,
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it("never decrypts a personal bookmark, another target, an installation or an invisible edition", async () => {
    const personal = entry("personal");
    Object.assign(personal.binding, { botId: null });
    const other = entry("other");
    other.binding.botId = "another";
    const hidden = entry("hidden");
    hidden.visible = false;
    const { resolve, decrypted } = fixture(
      personal,
      other,
      hidden,
      entry("tool", { kind: "skill" }, "install"),
    );
    expect(await resolve("齐套")).toEqual([]);
    expect(decrypted).toEqual([]);
  });

  it("searches both modes, limits automatic recall to subscriptions and checks memory triggers", async () => {
    const { resolve, decrypted } = fixture(
      entry("one", knowledge, "reference"),
      entry("two", memory),
    );
    const [hit] = await resolve("库存", { purpose: "recall" });
    expect(hit).toBeUndefined();
    expect(decrypted).toEqual(["edition-two"]);
    expect((await resolve("库存")).map((item) => item.mode)).toEqual(["subscribe", "reference"]);
    const result = await resolve("请问订单审核时如何检查库存", { purpose: "recall" });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: "memory", version: 2, title: memory.title });
    for (const value of Object.values(memory.body)) expect(result[0]?.summary).toContain(value);
    expect(await resolve("库存", { kind: "knowledge" })).toHaveLength(1);
  });

  it("applies the live bot opt-out to searches, subscriptions and cached pins until re-enabled", async () => {
    const { bot, resolve, recheck, decrypted } = fixture(
      entry("one", knowledge, "reference"),
      entry("two", memory),
    );
    const recall = () => resolve("订单审核", { purpose: "recall" });
    bot.disabledBuiltinTools = ["recall_memory"];
    const hits = await resolve("库存");
    const recalled = await recall();
    expect(hits).toHaveLength(2);
    expect(recalled).toHaveLength(1);

    bot.disabledBuiltinTools.push(" search_learning_assets ");
    decrypted.length = 0;
    expect(await resolve("库存")).toEqual([]);
    expect(await recall()).toEqual([]);
    expect(await recheck(hits)).toEqual([]);
    expect(await recheck(recalled)).toEqual([]);
    expect(decrypted).toEqual([]);

    bot.disabledBuiltinTools.pop();
    expect(await resolve("库存")).toEqual(hits);
    expect(await recall()).toEqual(recalled);
    expect(await recheck(hits)).toEqual(hits);
  });

  it("drops results when search is disabled while decrypting a fresh or cached edition", async () => {
    const { bot, resolve, recheck, duringDecryption } = fixture(entry("one"));
    const hits = await resolve("齐套");
    expect(hits).toHaveLength(1);
    duringDecryption(() => {
      bot.disabledBuiltinTools = ["search_learning_assets"];
    });
    expect(await resolve("齐套")).toEqual([]);
    bot.disabledBuiltinTools = [];
    expect(await recheck(hits)).toEqual([]);
  });

  it("matches Chinese terms and whole English words without using qualifications as hits", async () => {
    const { resolve, transaction } = fixture(entry("one"), entry("two", experience));
    for (const query of ["", "  ", "？", "的", "how do we", "12345"])
      expect(await resolve(query)).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
    for (const query of ["紧急备件", "试制订单", "跨厂调拨", "成品组装", "livestock", "库存 天气"])
      expect(await resolve(query)).toEqual([]);
    const [item] = await resolve("请问齐套怎么核算？");
    expect(item?.title).toBe(knowledge.title);
    expect((await resolve("我想查一下齐套的规则"))[0]?.title).toBe(knowledge.title);
    for (const value of ["成品组装", "试制订单", "紧急备件", "跨厂调拨", "重新核对", "2099-01-01"])
      expect(item?.summary).toContain(value);
    const [english] = await resolve("ＨＯＬＤＳ before DISPATCH");
    expect(english?.kind).toBe("experience");
    for (const value of Object.values(experience.body)) expect(english?.summary).toContain(value);
  });

  it("rechecks with a fresh snapshot, dropping only revoked or replaced pins", async () => {
    const withdrawn = entry("withdrawn");
    const changed = entry("changed");
    const { resolve, duringDecryption, events, transaction } = fixture(
      withdrawn,
      changed,
      entry("live"),
    );
    duringDecryption(() => {
      withdrawn.visible = false;
      changed.binding.publicationId = "another-publication";
    });
    const result = await resolve("齐套");
    expect(result.map((item) => item.bindingId)).toEqual(["binding-live"]);
    expect(events).toEqual(["visible", "decrypt", "visible"]);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "ReadCommitted",
    });
  });

  it("reconstructs output from exact current pins even if callers change cached text", async () => {
    const row = entry("one");
    const { resolve, recheck, decrypted, duringDecryption } = fixture(row);
    const [hit] = await resolve("齐套");
    const current = hit!;
    expect(await recheck([{ ...current, title: "伪造标题", summary: "伪造内容" }])).toEqual([
      current,
    ]);
    decrypted.length = 0;
    for (const patch of [
      { bindingId: "missing" },
      { publicationId: "other" },
      { revisionId: "other" },
      { editionId: "other" },
      { version: 3 },
      { contentDigest: "0".repeat(64) },
      { mode: "reference" as const },
      { kind: "memory" as const },
    ])
      expect(await recheck([{ ...current, ...patch }])).toEqual([]);
    expect(decrypted).toEqual([]);
    duringDecryption(() => {
      row.visible = false;
    });
    expect(await recheck([current])).toEqual([]);
    expect(await recheck([current])).toEqual([]);
    expect(decrypted).toEqual(["edition-one"]);
  });

  it("discards damaged bytes, private fields, wrong editions and changed content on revalidation", async () => {
    const row = entry("one");
    const wrong = entry("wrong");
    wrong.edition.revisionId = "other";
    const wrongBody = entry("body", memory);
    wrongBody.binding.kind = wrongBody.edition.kind = "knowledge";
    const { resolve, recheck } = fixture(
      row,
      wrong,
      wrongBody,
      entry("private", { ...knowledge, sourceIds: ["hidden"] }),
      entry("unsafe", { ...knowledge, title: "齐套 user@example.invalid" }),
      entry("metadata", { ...knowledge, title: "齐套 binding-metadata" }),
      entry("actor", { ...knowledge, title: `齐套 ${actor.botId}` }),
    );
    const items = await resolve("库存");
    expect(items.map(({ bindingId }) => bindingId)).toEqual(["binding-one"]);
    row.edition.content = JSON.stringify({ ...knowledge, title: "齐套修改" });
    expect(await recheck(items)).toEqual([]);
    expect(await resolve("库存")).toEqual([]);
  });

  it("rejects unsupported filters and bounds rechecks before decrypting any data", async () => {
    const { resolve, transaction, recheck } = fixture(entry("one"));
    await expect(resolve("齐套", { limit: 0 })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(resolve("齐套", { purpose: "all" as never })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
    });
    await expect(resolve("齐套", { kind: "skill" as never })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
    });
    await expect(recheck(new Array(65))).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("keeps warnings in a bounded projection and never returns arbitrary metadata", async () => {
    const long = {
      ...knowledge,
      title: "齐套".repeat(80),
      body: { ...knowledge.body, rule: "订单".repeat(900) },
    };
    const { resolve } = fixture(entry("one", long));
    const [hit] = await resolve("齐套");
    expect(hit?.title.length).toBeLessThanOrEqual(120);
    expect(hit?.summary.length).toBeLessThanOrEqual(680);
    expect(hit?.summary).toContain("紧急备件");
    expect(hit?.summary).toContain("试制订单");
    expect(hit?.summary).not.toContain("binding-one");
    expect(Object.keys(hit!).sort()).toEqual(
      [
        "bindingId",
        "publicationId",
        "revisionId",
        "editionId",
        "version",
        "contentDigest",
        "kind",
        "mode",
        "title",
        "summary",
      ].sort(),
    );
  });

  it("bounds work, ranks across tied page boundaries and deduplicates an edition's two modes", async () => {
    const rows = Array.from({ length: 80 }, (_, i) =>
      entry(String(i).padStart(2, "0"), { ...knowledge, title: "组装流程" }),
    );
    const top = entry("32");
    rows[32] = top;
    const duplicate = entry("duplicate");
    Object.assign(duplicate.binding, top.binding, {
      bindingId: "binding-duplicate",
      mode: "reference",
    });
    const { resolve, decrypted } = fixture(...rows, duplicate);
    const results = await resolve("齐套", { limit: 200 });
    expect(results).toHaveLength(8);
    expect(results[0]?.bindingId).toBe("binding-32");
    expect(new Set(results.map((item) => item.editionId)).size).toBe(8);
    expect(decrypted).toHaveLength(64);
    expect(decrypted).not.toContain("edition-00");
    expect(await resolve("齐套", { limit: 1 })).toHaveLength(1);
  });
});
