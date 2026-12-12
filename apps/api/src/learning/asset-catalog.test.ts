import { createHash } from "node:crypto";
import { appContract } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { learningAssetCatalog } from "./asset-catalog.js";

const actor = { spaceId: "destination", userId: "reader" };
const publishedAt = new Date("2026-12-11T08:37:00.123Z");

function entry(key: string, kind = "knowledge", audience = "organization") {
  const content = JSON.stringify({ kind, title: `齐套规则 ${key}` });
  const shared = {
    revisionId: `revision-${key}`,
    kind,
    contentDigest: createHash("sha256").update(content).digest("hex"),
  };
  const edition = { ...shared, id: `edition-${key}`, content, spaceId: "source" };
  const metadata = {
    ...shared,
    publicationId: `publication-${key}`,
    editionId: edition.id,
    version: 2,
    audience,
    publishedAt,
    validFrom: new Date("2026-12-01T00:00:00Z"),
    validUntil: null,
  };
  return { metadata, edition };
}

// The manager's preview policy exposes more editions than the public function does.
function fixture() {
  const first = entry("c");
  const second = entry("b", "skill", "space");
  const third = entry("a");
  const draft = entry("draft");
  const visible = [first.metadata, second.metadata, third.metadata];
  const editions = [draft.edition, third.edition, second.edition, first.edition];
  const events: string[] = [];
  const query = vi.fn(async (sql: TemplateStringsArray, ...parameters: unknown[]) => {
    events.push("catalog");
    const [spaceId, userId, kind, , time, , key, take] = parameters;
    if (!sql.join("?").includes("FROM public.learning_catalog()")) throw new Error("Bad query");
    if (spaceId !== actor.spaceId || userId !== actor.userId) return [];
    return visible
      .filter((row) => !kind || row.kind === kind)
      .filter((row) => {
        if (typeof time !== "string") return true;
        const date = row.publishedAt.toISOString();
        return date < time || (date === time && row.publicationId < String(key));
      })
      .slice(0, Number(take))
      .map((row) => ({ ...row, reviewId: "private-review", evidenceDigest: "private-source" }));
  });
  const findMany = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
    events.push("editions");
    return editions.filter((edition) => where.id.in.includes(edition.id));
  });
  const tx = { $queryRaw: query, learningAssetEdition: { findMany } };
  const transaction = vi.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
  const catalog = learningAssetCatalog({ $transaction: transaction } as unknown as PrismaClient);
  const list = (input: Parameters<typeof catalog>[1] = {}) =>
    runAsTenant(actor, () => catalog(actor, input));
  return { catalog, list, query, findMany, transaction, events, first, visible, editions };
}

describe("learning asset catalog", () => {
  it("uses only approved publication metadata, with explicit content selection and a fresh check", async () => {
    const { list, events, first, findMany, transaction } = fixture();
    const result = await list();
    expect(appContract.assets.catalog["~orpc"].outputSchema!.parse(result)).toEqual(result);
    const { items, nextCursor } = result;
    expect(events).toEqual(["catalog", "editions", "catalog"]);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "ReadCommitted",
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ["edition-c", "edition-b", "edition-a"] } },
      select: { id: true, revisionId: true, kind: true, contentDigest: true, content: true },
    });
    expect(items.map((row) => row.editionId)).toEqual(["edition-c", "edition-b", "edition-a"]);
    expect(items[0]).toStrictEqual({
      ...first.metadata,
      publishedAt: publishedAt.toISOString(),
      validFrom: first.metadata.validFrom.toISOString(),
      decision: "approve",
      status: "published",
      withdrawnAt: null,
      redactedEdition: first.edition.content,
    });
    expect(nextCursor).toBeNull();
  });

  it("never decrypts a preview when a manager has no published results", async () => {
    const { list, visible, findMany } = fixture();
    visible.length = 0;
    await expect(list()).resolves.toEqual({ items: [], nextCursor: null });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("filters before paging and continues across tied timestamps after withdrawal", async () => {
    const { list, visible, findMany, catalog } = fixture();
    const first = await list({ kind: "knowledge", limit: 1 });
    expect(first.items.map((item) => item.editionId)).toEqual(["edition-c"]);
    expect(findMany.mock.calls[0]?.[0].where.id.in).toEqual(["edition-c"]);
    const cursor = first.nextCursor!;
    expect(cursor).toMatch(/^[A-Za-z0-9._-]{1,512}$/);
    visible.shift();
    const last = await list({ kind: "knowledge", cursor, limit: 1 });
    expect(last.items.map((item) => item.editionId)).toEqual(["edition-a"]);
    expect(last.nextCursor).toBeNull();
    await expect(list({ cursor, kind: "skill" })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await expect(list({ cursor: `${cursor}x`, kind: "knowledge" })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
    });
    const other = { ...actor, userId: "other" };
    await expect(
      runAsTenant(other, () => catalog(other, { kind: "knowledge", cursor })),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  });

  it("rejects mismatched tenants, system access and unsupported filters before reading", async () => {
    const { catalog, list, transaction } = fixture();
    await expect(catalog(actor, {})).rejects.toBeInstanceOf(IsolationError);
    await expect(runAsSystem("catalog test", () => catalog(actor, {}))).rejects.toBeInstanceOf(
      IsolationError,
    );
    for (const other of [
      { ...actor, userId: "other" },
      { ...actor, spaceId: "other" },
    ])
      await expect(runAsTenant(other, () => catalog(actor, {}))).rejects.toBeInstanceOf(
        IsolationError,
      );
    for (const request of [
      { limit: 0 },
      { limit: 101 },
      { cursor: "invalid" },
      { status: "draft" },
    ])
      await expect(list(request)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(["withdrawal", "audience change"])(
    "fails closed after %s during decryption",
    async (change) => {
      const { list, visible, findMany, editions } = fixture();
      findMany.mockImplementationOnce(async () => {
        if (change === "withdrawal") visible.shift();
        else visible[0]!.audience = "space";
        return editions;
      });
      await expect(list()).rejects.toBeInstanceOf(IsolationError);
    },
  );

  it.each(["content", "contentDigest", "kind", "revisionId", "missing"] as const)(
    "rejects the entire page on an edition mismatch (%s)",
    async (field) => {
      const { list, first, editions } = fixture();
      if (field === "missing") editions.pop();
      else first.edition[field] = "unexpected";
      await expect(list()).rejects.toBeInstanceOf(IsolationError);
    },
  );

  it("hides private data in database and decryption errors", async () => {
    const { list, query, findMany } = fixture();
    const error = new Error("private source and key");
    query.mockRejectedValueOnce(error);
    findMany.mockRejectedValueOnce(error);
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(list()).rejects.toMatchObject({
        kind: "SERVICE_UNAVAILABLE",
        message: "Learning catalog unavailable.",
      });
  });
});
