import { createHash } from "node:crypto";
import { sourceFragments } from "@rakazo/adapters/learning";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { createAssetQueries } from "./asset-queries.js";

const actor = { spaceId: "workshop", userId: "manager" };
const scope = { spaceId: actor.spaceId, organizationId: "org" };
const businessAt = new Date("2026-11-01T00:00:00Z");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function change(n: number) {
  const id = `event-${n}`;
  const doc = {
    id: `doc-${n}`,
    libraryId: "library",
    updatedAt: businessAt,
    body: "合成文档正文".repeat(6500),
  };
  const parts = sourceFragments(
    scope,
    { libraryId: doc.libraryId, itemId: doc.id, updatedAt: businessAt.toISOString() },
    doc.body,
  );
  return {
    id,
    doc,
    objectId: doc.id,
    parentId: doc.libraryId,
    businessAt,
    kind: "document",
    visible: true,
    sources: parts.map(({ source, location }, index) => ({
      id: `00000000-0000-4000-8000-${String(10 * n + index).padStart(12, "0")}`,
      fragmentId: source.id,
      changeId: id,
      startOffset: location.start,
      endOffset: location.end,
      change: { kind: "document", businessAt },
    })),
  };
}
function revision(n: number, event: ReturnType<typeof change>) {
  const source = event.sources[0]!;
  const content = JSON.stringify({
    title: "流程",
    kind: "knowledge",
    scope: "测试范围",
    exclusions: [],
    body: { rule: `方法${n}`, exceptions: [] },
    counterexamples: [],
    validFrom: null,
    validUntil: null,
  });
  return {
    ...scope,
    id: `revision-${n}`,
    assetId: "asset",
    version: n,
    parentRevisionId: n === 1 ? null : `revision-${n - 1}`,
    asset: { kind: "knowledge", topicDigest: hash("topic") },
    policyRevision: 2,
    status: "draft",
    manifestVersion: 2,
    permissionDigest: hash("permission"),
    contentDigest: hash(content),
    evidenceDigest: hash(`${source.id}:support`),
    validFrom: null,
    validUntil: null,
    audience: "space",
    submittedAt: null as Date | null,
    review: null,
    edition: { id: `edition-${n}`, content },
    dependencies: [] as { dependencyId: string }[],
    evidence: [{ sourceId: source.id, role: "support", source }],
  };
}

// Only storage is simulated. The real adapter checks the grant and reconstructs
// each document from its current body, including the unreferenced second fragment.
function fixture() {
  const events = [change(1), change(2), change(3)];
  const rows = events.map((event, index) => revision(index + 1, event));
  const state = { manager: true, active: true, recipient: true };
  const policy = {
    ...scope,
    revision: 2,
    connectionId: "model",
    documents: true,
    enabled: true,
    startsAt: new Date(0),
    retentionDays: 3650,
  };
  const checked: string[][] = [];
  type Filter = typeof scope & {
    policyRevision: number;
    assetId?: string;
    asset?: { kind?: string; topicDigest?: string };
    status?: string;
  };
  function matches(row: (typeof rows)[number], where: Filter) {
    return (
      row.spaceId === where.spaceId &&
      row.organizationId === where.organizationId &&
      row.policyRevision === where.policyRevision &&
      (!where.assetId || where.assetId === row.assetId) &&
      (!where.status || where.status === row.status) &&
      (!where.asset?.kind || where.asset.kind === row.asset?.kind) &&
      (!where.asset?.topicDigest || where.asset.topicDigest === row.asset?.topicDigest)
    );
  }
  const tx = {
    space: { findUnique: async () => scope },
    member: { findFirst: async () => (state.manager ? { role: "owner" } : null) },
    learningPolicy: {
      findFirst: vi.fn(async () => (state.active ? policy : null)),
      findUnique: async () => policy,
    },
    learningAssetRevision: {
      findMany: vi.fn(
        async ({ where, take }: { where: Filter & { id?: { gt: string } }; take: number }) =>
          rows.filter((row) => matches(row, where) && row.id > (where.id?.gt ?? "")).slice(0, take),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: Filter & { id: string; submittedAt?: { not: null } } }) =>
          rows.find(
            (row) =>
              matches(row, where) &&
              row.id === where.id &&
              (!where.submittedAt || row.submittedAt !== null),
          ),
      ),
    },
    learningAssetEdition: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          rows.find((row) => row.edition.id === where.id)?.edition,
      ),
    },
    learningSource: {
      findMany: vi.fn(
        async ({ where }: { where: { changeId: string } }) =>
          events.find((event) => event.id === where.changeId)?.sources ?? [],
      ),
    },
    organizationModelConnection: {
      findFirst: async () => (state.recipient ? { id: policy.connectionId } : null),
    },
    docItem: {
      findMany: async ({ where }: { where: { OR: { id: string }[] } }) =>
        events
          .filter((e) => e.visible && where.OR.some((ref) => ref.id === e.objectId))
          .map((e) => e.doc),
    },
    $queryRaw: async (sql: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
      const query = "sql" in sql ? sql.sql : sql.join(" ");
      if (query.includes('FROM "spaces"')) return [{ id: actor.spaceId }];
      const ids = values.find(Array.isArray) ?? [];
      if (query.includes("FROM learning_sources")) {
        checked.push(ids);
        return events.flatMap((e) => e.sources).filter((source) => ids.includes(source.id));
      }
      if (query.includes("ORDER BY sequence"))
        return events.filter((event) => ids.includes(event.id));
      return [];
    },
  };
  const transaction = vi.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
  const api = createAssetQueries({ $transaction: transaction } as unknown as PrismaClient);
  const list = (input: Parameters<typeof api.candidates>[1] = {}) =>
    runAsTenant(actor, () => api.candidates(actor, input));
  const evidence = (cursor?: string) =>
    runAsTenant(actor, () => api.evidence(actor, { revisionId: "revision-1", limit: 1, cursor }));
  const compare = (baseRevisionId?: string) =>
    runAsTenant(actor, () => api.compare(actor, { revisionId: "revision-2", baseRevisionId }));
  return { api, transaction, tx, rows, events, state, policy, checked, list, evidence, compare };
}

it("requires the exact tenant, active membership, manager and live recipient for every route", async () => {
  const { api, transaction, list, evidence, compare, state, tx } = fixture();
  await expect(api.candidates(actor, {})).rejects.toBeInstanceOf(IsolationError);
  await expect(
    runAsTenant({ ...actor, userId: "other" }, () =>
      api.compare(actor, { revisionId: "revision-2" }),
    ),
  ).rejects.toBeInstanceOf(IsolationError);
  await expect(
    runAsTenant({ ...actor, spaceId: "other" }, () =>
      api.evidence(actor, { revisionId: "revision-1" }),
    ),
  ).rejects.toBeInstanceOf(IsolationError);
  expect(transaction).not.toHaveBeenCalled();
  for (const gate of ["manager", "active", "recipient"] as const) {
    state[gate] = false;
    for (const read of [list, evidence, compare])
      await expect(read()).rejects.toBeInstanceOf(IsolationError);
    state[gate] = true;
  }
  expect(tx.learningPolicy.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        ...scope,
        enabled: true,
        recipientOrgId: "org",
        space: expect.objectContaining({
          memberships: { some: { userId: "manager", member: { user: { deactivatedAt: null } } } },
        }),
      }),
    }),
  );
});

it("authorizes complete changes and returns only the cited locator, with no source or sibling text", async () => {
  const { events, checked, evidence, tx } = fixture();
  const sources = events[0]!.sources;
  expect(sources).toHaveLength(2);
  expect(await evidence()).toEqual({
    items: [
      {
        revisionId: "revision-1",
        sourceId: sources[0]!.id,
        role: "support",
        kind: "document",
        businessAt: businessAt.toISOString(),
        startOffset: 0,
        endOffset: 32000,
      },
    ],
    nextCursor: null,
  });
  expect(checked).toEqual([sources.map((link) => link.id)]);
  expect(tx.learningAssetEdition.findFirst).not.toHaveBeenCalled();
  sources.pop();
  await expect(evidence()).rejects.toBeInstanceOf(IsolationError);
});

it("filters before pagination and rechecks the lookahead after document edits", async () => {
  const { list, events, checked } = fixture();
  events[0]!.visible = false;
  const page = await list({ limit: 1, kind: "knowledge" });
  expect(page.items.map((item) => item.revisionId)).toEqual(["revision-2"]);
  expect(page.nextCursor).toBeTruthy();
  expect(checked).toHaveLength(3);
  const cursor = page.nextCursor!;
  expect((await list({ cursor, kind: "knowledge" })).items.map((item) => item.revisionId)).toEqual([
    "revision-3",
  ]);
  await expect(list({ cursor, kind: "skill" })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  events[2]!.doc.body += "更新";
  expect(await list({ limit: 1, kind: "knowledge" })).toMatchObject({ nextCursor: null });
  expect(await list({ cursor, kind: "knowledge" })).toEqual({ items: [], nextCursor: null });
});

it("filters supplements independently without changing the signed digest or exposing a hidden next page", async () => {
  const { rows, events, evidence } = fixture();
  const source = events[1]!.sources[0]!;
  rows[0]!.evidence.push({ sourceId: source.id, role: "supplement", source });
  const first = await evidence();
  expect(first.nextCursor).toBeTruthy();
  expect(await evidence(first.nextCursor!)).toMatchObject({
    items: [{ role: "supplement", sourceId: source.id }],
    nextCursor: null,
  });
  events[1]!.visible = false;
  expect((await evidence()).nextCursor).toBeNull();
  expect(await evidence(first.nextCursor!)).toEqual({ items: [], nextCursor: null });
});

it("compares the authorized parent before reading a digest-checked redacted edition", async () => {
  const { rows, events, compare, tx } = fixture();
  const row = rows[1]!;
  row.audience = "organization";
  row.permissionDigest = hash("changed");
  expect(await compare()).toMatchObject({
    candidate: { revisionId: row.id },
    baseRevisionId: "revision-1",
    changes: ["content", "evidence", "permissions", "audience"],
    redactedEdition: row.edition.content,
    applicability: "测试范围",
  });
  row.edition.content = "tampered";
  await expect(compare()).rejects.toBeInstanceOf(IsolationError);
  tx.learningAssetEdition.findFirst.mockClear();
  events[0]!.visible = false;
  await expect(compare("revision-1")).rejects.toBeInstanceOf(IsolationError);
  rows[2]!.assetId = "other";
  await expect(compare("revision-3")).rejects.toBeInstanceOf(IsolationError);
  expect(tx.learningAssetEdition.findFirst).not.toHaveBeenCalled();
});

it("hides incomplete manifests, stale policies and foreign assets before projection", async () => {
  const { rows, evidence, list, tx } = fixture();
  rows[0]!.evidenceDigest = hash("hidden link");
  rows[1]!.manifestVersion++;
  rows[2]!.organizationId = "other";
  expect(await list()).toEqual({ items: [], nextCursor: null });
  await expect(evidence()).rejects.toBeInstanceOf(IsolationError);
  expect(tx.learningSource.findMany).not.toHaveBeenCalled();
  rows[2]!.organizationId = scope.organizationId;
  rows[2]!.policyRevision = 1;
  expect((await list()).items).toHaveLength(0);
  rows[2]!.policyRevision = 2;
  expect((await list({ ticketId: "unlinked" })).items).toHaveLength(0);
  expect((await list({ status: "draft", topicDigest: hash("topic") })).items).toHaveLength(1);
});

it("checks the sources of pinned dependencies and fails closed on hidden or circular links", async () => {
  const { events, rows, compare, list } = fixture();
  const [, target, dependency] = rows;
  dependency!.assetId = "another-asset";
  dependency!.submittedAt = businessAt;
  dependency!.parentRevisionId = null;
  dependency!.version = 1;
  target!.dependencies.push({ dependencyId: dependency!.id });
  target!.manifestVersion++;
  expect((await compare()).changes).toContain("dependencies");
  events[2]!.visible = false;
  await expect(compare()).rejects.toBeInstanceOf(IsolationError);
  expect((await list()).items.map((item) => item.revisionId)).toEqual(["revision-1"]);
  events[2]!.visible = true;
  target!.submittedAt = businessAt;
  dependency!.dependencies.push({ dependencyId: target!.id });
  dependency!.manifestVersion++;
  await expect(compare()).rejects.toBeInstanceOf(IsolationError);
});

it("refuses client-supplied scope and never counts inaccessible rows in a page or cursor", async () => {
  const { api, events, list, transaction } = fixture();
  const spoof = { kind: "knowledge" as const, spaceId: "another" };
  await expect(runAsTenant(actor, () => api.candidates(actor, spoof))).rejects.toMatchObject({
    kind: "BAD_REQUEST",
  });
  expect(transaction).not.toHaveBeenCalled();
  for (const event of events) event.visible = false;
  expect(await list({ limit: 1 })).toEqual({ items: [], nextCursor: null });
});

it.each(["revoked", "rls", "digest"] as const)(
  "returns only the current edition for a %s default parent",
  async (reason) => {
    const { rows, events, compare, tx } = fixture();
    const parent = rows[0]!;
    const current = rows[1]!;
    if (reason === "revoked") events[0]!.visible = false;
    if (reason === "rls") parent.policyRevision--;
    if (reason === "digest") parent.evidenceDigest = hash("expired");
    const result = await compare();
    expect(result).toMatchObject({
      candidate: { revisionId: current.id, version: 2, parentRevisionId: parent.id },
      baseRevisionId: null,
      changes: [],
      redactedEdition: current.edition.content,
    });
    expect(JSON.stringify(result)).not.toContain(parent.contentDigest);
    expect(result.redactedEdition).not.toContain("方法1");
    expect(tx.learningAssetEdition.findFirst).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: expect.objectContaining({ revisionId: current.id, id: current.edition.id }),
      }),
    );
    await expect(compare(parent.id)).rejects.toBeInstanceOf(IsolationError);
    events[1]!.visible = false;
    await expect(compare()).rejects.toBeInstanceOf(IsolationError);
    expect(tx.learningAssetEdition.findFirst).toHaveBeenCalledTimes(1);
  },
);

it("propagates a storage failure while loading the default parent", async () => {
  const { compare, tx, rows } = fixture();
  tx.learningAssetRevision.findFirst
    .mockResolvedValueOnce(rows[1])
    .mockRejectedValueOnce(new Error("storage offline"));
  await expect(compare()).rejects.toMatchObject({ kind: "SERVICE_UNAVAILABLE" });
  expect(tx.learningAssetEdition.findFirst).not.toHaveBeenCalled();
});
