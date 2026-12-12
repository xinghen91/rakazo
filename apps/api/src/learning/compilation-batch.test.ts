import type { Partition } from "@rakazo/adapters/learning";
import { sourceFragments } from "@rakazo/adapters/learning";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { loadCompilationBatch } from "./compilation-batch.js";

const scope = { spaceId: "workshop", organizationId: "fixture-org" };
const actor = { spaceId: scope.spaceId, userId: "manager" };
const partition: Partition = { kind: "document", revision: 2, connectionId: "fixture-recipient" };
const businessAt = new Date("2026-11-01T00:00:00Z");
const original = "合成制度正文";
const longBody = original.repeat(7000);

function documentChange(sequence: bigint, body = original) {
  const id = `change-${sequence}`;
  const document = { id: `doc-${sequence}`, libraryId: "library", updatedAt: businessAt, body };
  const refs = sourceFragments(
    scope,
    {
      libraryId: document.libraryId,
      itemId: document.id,
      updatedAt: businessAt.toISOString(),
    },
    body,
  );
  return {
    ...scope,
    policyRevision: partition.revision,
    kind: partition.kind,
    id,
    sequence,
    objectId: document.id,
    parentId: document.libraryId,
    businessAt,
    processedAt: businessAt as Date | null,
    invalidatedAt: null as Date | null,
    expiresAt: new Date("2099-01-01T00:00:00Z"),
    document,
    sources: refs.map(({ source, location }) => ({
      id: `link-${sequence}-${location.start}`,
      changeId: id,
      fragmentId: source.id,
      startOffset: location.start,
    })),
  };
}

type Query = {
  where: typeof scope & {
    policyRevision: number;
    kind: string;
    sequence: { gt: bigint };
    invalidatedAt: null;
    processedAt: { not: null };
    expiresAt: { gt: Date };
    sources: { some: object };
  };
  orderBy: { sequence: string };
  take: number;
  select: { sources: { orderBy: { startOffset?: string }[]; take?: number } };
};

// In-memory metadata and encrypted-delegate stand-ins. Link authorization, fragment
// reconstruction and version checks run through the production adapter.
function fixture(rows = [documentChange(1n)]) {
  const state = { manager: true, active: true, recipient: true, visible: true };
  const policy = {
    ...scope,
    ...partition,
    documents: true,
    enabled: true,
    startsAt: new Date(0),
    retentionDays: 3650,
  };
  const findMany = vi.fn(async ({ where, orderBy, take, select }: Query) =>
    rows
      .filter(
        (row) =>
          row.spaceId === where.spaceId &&
          row.organizationId === where.organizationId &&
          row.policyRevision === where.policyRevision &&
          row.kind === where.kind &&
          row.sequence > where.sequence.gt &&
          row.processedAt !== where.processedAt.not &&
          row.invalidatedAt === where.invalidatedAt &&
          row.expiresAt > where.expiresAt.gt &&
          (!where.sources.some || row.sources.length),
      )
      .sort((a, b) => Number(a.sequence - b.sequence) * (orderBy.sequence === "asc" ? 1 : -1))
      .slice(0, take)
      .map(({ id, sequence, sources }) => ({
        id,
        sequence,
        sources: sources
          .toSorted(
            (a, b) =>
              (a.startOffset - b.startOffset) *
              (select.sources.orderBy[0]?.startOffset === "asc" ? 1 : -1),
          )
          .slice(0, select.sources.take),
      })),
  );
  const tx = {
    space: { findUnique: async () => scope },
    member: { findFirst: async () => (state.manager ? { role: "owner" } : null) },
    learningPolicy: {
      findFirst: async ({ where }: { where: Partition & { documents?: boolean } }) =>
        state.active &&
        policy.enabled &&
        policy.revision === where.revision &&
        policy.connectionId === where.connectionId &&
        (!where.documents || policy.documents)
          ? policy
          : null,
      findUnique: async () => policy,
    },
    learningChange: { findMany },
    organizationModelConnection: {
      findFirst: async () => (state.recipient ? { id: policy.connectionId } : null),
    },
    docItem: {
      findMany: async ({ where }: { where: { OR: { id: string }[] } }) =>
        rows
          .filter((row) => state.visible && where.OR.some(({ id }) => row.objectId === id))
          .map((row) => row.document),
    },
    $queryRaw: async (sql: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
      const query = "sql" in sql ? sql.sql : sql.join(" ");
      if (query.includes('FROM "spaces"')) return [{ id: scope.spaceId }];
      const ids = new Set(values.find(Array.isArray));
      if (query.includes("FROM learning_sources"))
        return rows.flatMap((row) => row.sources).filter((link) => ids.has(link.id));
      if (query.includes("ORDER BY sequence")) return rows.filter((row) => ids.has(row.id));
      return [];
    },
  };
  const transaction = vi.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaClient;
  const load = (options?: Parameters<typeof loadCompilationBatch>[2], expected = partition) =>
    runAsTenant(actor, () => loadCompilationBatch(prisma, expected, options));
  return { load, state, policy, findMany, transaction, prisma };
}

it("pages by whole changes, preserving offsets and bigint precision across gaps and revocation", async () => {
  const start = 9007199254740993n;
  const first = documentChange(start, longBody);
  first.sources.reverse();
  const next = documentChange(start + 2n);
  const { load } = fixture([next, first]);
  const page = await load({ limit: 1 });
  expect(page).toEqual({
    linkIds: [`link-${start}-0`, `link-${start}-32000`],
    fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    nextCursor: expect.any(String),
  });
  expect(await load({ limit: 1 })).toEqual(page);
  first.invalidatedAt = businessAt;
  const last = await load({ limit: 1, cursor: page.nextCursor });
  expect(last.linkIds).toEqual([next.sources[0]!.id]);
  expect(last.nextCursor).toBeNull();
  expect(last.fingerprint).not.toBe(page.fingerprint);
});

it("selects only live processed changes with fragments in this space, grant and kind", async () => {
  const rows = [
    { ...documentChange(1n), spaceId: "foreign" },
    { ...documentChange(2n), organizationId: "foreign" },
    { ...documentChange(3n), policyRevision: 1 },
    { ...documentChange(4n), kind: "memory" as const },
    { ...documentChange(5n), processedAt: null },
    { ...documentChange(6n), invalidatedAt: businessAt },
    { ...documentChange(7n), expiresAt: new Date(0) },
    documentChange(8n, ""),
    documentChange(9n),
  ];
  const { load } = fixture(rows);
  expect(await load({ limit: 1 })).toMatchObject({ linkIds: ["link-9-0"], nextCursor: null });
});

it("deduplicates replayed content without including ledger ids or the next page in the fingerprint", async () => {
  const row = documentChange(1n);
  const before = await fixture([row, documentChange(2n)]).load({ limit: 1 });
  row.id = "replayed-change";
  row.sources[0]!.changeId = row.id;
  row.sources[0]!.id = "replayed-link";
  const replay = await fixture([row]).load();
  expect(replay.linkIds).toEqual(["replayed-link"]);
  expect(replay.fingerprint).toBe(before.fingerprint);
  const edited = await fixture([documentChange(1n, "修订后的制度")]).load();
  expect(edited.fingerprint).not.toBe(before.fingerprint);
  const revised = documentChange(1n);
  revised.policyRevision++;
  const { load, policy } = fixture([revised]);
  policy.revision++;
  expect((await load({}, { ...partition, revision: policy.revision })).fingerprint).not.toBe(
    before.fingerprint,
  );
});

it("checks the lookahead separately at the adapter's 100-change ceiling", async () => {
  const { load } = fixture(Array.from({ length: 101 }, (_, i) => documentChange(BigInt(i + 1))));
  const page = await load();
  expect(page.linkIds).toHaveLength(100);
  expect((await load({ cursor: page.nextCursor })).linkIds).toEqual(["link-101-0"]);
});

it.each(["partial", "replaced", "invisible", "lookahead"] as const)(
  "rejects %s evidence instead of issuing a cursor",
  async (problem) => {
    const first = documentChange(1n, longBody);
    const second = documentChange(2n);
    const { load, state } = fixture([first, second]);
    if (problem === "partial") first.sources.pop();
    if (problem === "replaced") first.document.body = "修订后的制度";
    if (problem === "invisible") state.visible = false;
    if (problem === "lookahead") second.document.body = "已变更";
    await expect(load({ limit: 1 })).rejects.toThrow(IsolationError);
  },
);

it("distinguishes an authorized empty page from missing scope or revoked rights", async () => {
  const { load, state, policy, findMany } = fixture([]);
  expect(await load()).toEqual({ linkIds: [], fingerprint: null, nextCursor: null });
  state.recipient = false;
  await expect(load()).rejects.toThrow(IsolationError);
  state.recipient = true;
  findMany.mockClear();
  policy.enabled = false;
  await expect(load()).rejects.toThrow(IsolationError);
  policy.enabled = true;
  policy.documents = false;
  await expect(load()).rejects.toThrow(IsolationError);
  policy.documents = true;
  state.active = false;
  await expect(load()).rejects.toThrow(IsolationError);
  state.active = true;
  state.manager = false;
  await expect(load()).rejects.toThrow(IsolationError);
  expect(findMany).not.toHaveBeenCalled();
});

it("rejects unsafe selectors, injected SQL and bypass contexts before storage", async () => {
  const { prisma, load, transaction } = fixture();
  const read = () => loadCompilationBatch(prisma, partition);
  await expect(read()).rejects.toThrow(IsolationError);
  await expect(runAsSystem("test denial of system context", read)).rejects.toThrow(IsolationError);
  for (const options of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: "1; SELECT 1" }])
    await expect(load(options)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  for (const expected of [
    { ...partition, kind: "other" },
    { ...partition, spaceId: "foreign" },
    { ...partition, sql: "SELECT 1" },
  ])
    await expect(load({}, expected as Partition)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  expect(transaction).not.toHaveBeenCalled();
});

it("refuses a transaction that switches out of the caller's tenant even for an empty scan", async () => {
  const { prisma, findMany } = fixture([]);
  await expect(
    runAsTenant(actor, () => loadCompilationBatch(asSystem(prisma), partition)),
  ).rejects.toThrow(IsolationError);
  expect(findMany).not.toHaveBeenCalled();
});

it("never forwards source text or storage diagnostics on a failed read", async () => {
  const { load, findMany } = fixture();
  findMany.mockRejectedValueOnce(new Error(original));
  await expect(load()).rejects.toMatchObject({
    code: "LEARNING_UNAVAILABLE",
    message: expect.not.stringContaining(original),
  });
});

it("does not reuse a cursor for another tenant, user, policy or source kind", async () => {
  const { prisma, load, policy, findMany } = fixture([documentChange(1n), documentChange(2n)]);
  const { nextCursor: cursor } = await load({ limit: 1 });
  findMany.mockClear();
  for (const other of [
    { ...actor, spaceId: "other" },
    { ...actor, userId: "other" },
  ])
    await expect(
      runAsTenant(other, () => loadCompilationBatch(prisma, partition, { cursor })),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  await expect(load({ cursor }, { ...partition, kind: "memory" })).rejects.toMatchObject({
    kind: "BAD_REQUEST",
  });
  policy.revision++;
  await expect(load({ cursor }, { ...partition, revision: policy.revision })).rejects.toMatchObject(
    { kind: "BAD_REQUEST" },
  );
  expect(findMany).not.toHaveBeenCalled();
});
