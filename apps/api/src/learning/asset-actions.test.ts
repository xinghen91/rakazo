import { createHash } from "node:crypto";
import { buildLearningEdition, sourceFragments } from "@rakazo/adapters/learning";
import type { LearningCandidate } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { asSystem, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { learningAssetActions } from "./asset-actions.js";

const scope = { organizationId: "fixture-org", spaceId: "fixture-space" };
const author = { spaceId: scope.spaceId, userId: "fixture-author" };
const reviewer = { ...author, userId: "fixture-reviewer" };
const businessAt = new Date("2026-11-03T00:00:00Z");
const explanation = "核对成品与适用范围";
const sourceText = "内部合成记录，仅用于核验。";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
type Publication = Prisma.LearningPublicationGetPayload<object>;
type Review = Prisma.LearningAssetReviewGetPayload<object> & { publication: Publication | null };

function fixture(audience: "organization" | "space" = "space") {
  const doc = {
    id: "fixture-doc",
    libraryId: "fixture-library",
    body: `${sourceText.padEnd(32000, "字")}另一个段落`,
    updatedAt: businessAt,
  };
  const change = {
    id: "fixture-change",
    kind: "document",
    objectId: doc.id,
    parentId: doc.libraryId,
    businessAt,
  };
  const links = sourceFragments(
    scope,
    { libraryId: doc.libraryId, itemId: doc.id, updatedAt: businessAt.toISOString() },
    doc.body,
  ).map(({ source }, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    changeId: change.id,
    fragmentId: source.id,
    change,
  }));
  const cited = links[0]!;
  const candidate: LearningCandidate = {
    kind: "knowledge",
    title: "核对齐套",
    topicKey: "private.inventory",
    scope: "生产计划",
    exclusions: ["个人订单"],
    sourceIds: [cited.fragmentId],
    conflictIds: [],
    dependencyIds: [],
    counterexamples: [{ when: "已扣冻结量", expected: "不再扣减", sourceIds: [cited.fragmentId] }],
    reason: sourceText,
    baseRevisionId: null,
    validFrom: null,
    validUntil: null,
    requiresReview: true,
    status: "draft",
    independentCases: 1,
    contract: null,
    body: { exceptions: ["无单耗时补问"], rule: "核对有效库存" },
  };
  const content = buildLearningEdition(candidate);
  const contentDigest = sha(content);
  const evidenceDigest = sha(`${cited.id}:counterexample,${cited.id}:support`);
  const row = {
    ...scope,
    id: "fixture-revision",
    assetId: "fixture-asset",
    asset: { kind: candidate.kind, version: 1, ownerUserId: author.userId },
    parentRevisionId: null,
    authorUserId: author.userId,
    version: 1,
    manifestVersion: 3,
    policyRevision: 2,
    content: JSON.stringify(candidate),
    status: candidate.status,
    contentDigest,
    evidenceDigest,
    permissionDigest: sha("permission"),
    audience,
    validFrom: null as Date | null,
    validUntil: null as Date | null,
    submittedAt: null as Date | null,
    review: null as Review | null,
    edition: { kind: candidate.kind, content, contentDigest },
    dependencies: [] as { dependencyId: string }[],
    evidence: ["support", "counterexample"].map((role) => ({
      role,
      sourceId: cited.id,
      source: cited,
    })),
  };
  const state = {
    active: true,
    manager: true,
    visible: true,
    recipient: true,
    enabled: true,
    policyRevision: 2,
  };
  const policy = {
    ...scope,
    revision: 2,
    connectionId: "fixture-model",
    enabled: true,
    documents: true,
    startsAt: new Date(0),
    retentionDays: 3650,
  };
  const checked: string[][] = [];
  const privateReads: string[] = [];
  const revisions = new Map([[row.id, row]]);
  const tx = {
    space: { findUnique: async () => scope },
    member: { findFirst: async () => (state.manager ? { role: "admin" } : null) },
    learningPolicy: {
      findFirst: async () => (state.enabled ? policy : null),
      findUnique: async () => ({
        ...policy,
        enabled: state.enabled,
        revision: state.policyRevision,
      }),
    },
    organizationModelConnection: {
      findFirst: async () => (state.recipient ? { id: policy.connectionId } : null),
    },
    docItem: { findMany: async () => [doc] },
    learningAssetRevision: {
      findFirst: async ({
        where,
        select,
      }: {
        where: typeof scope & { id: string };
        select?: Prisma.LearningAssetRevisionSelect;
      }) => {
        const stored = revisions.get(where.id);
        if (
          !stored ||
          !state.visible ||
          where.spaceId !== scope.spaceId ||
          where.organizationId !== scope.organizationId
        )
          return null;
        // Mirror the encrypted delegates. Including a relation alone never exposes hidden fields.
        const review = typeof select?.review === "object" ? select.review.select : undefined;
        const edition = typeof select?.edition === "object" ? select.edition.select : undefined;
        if (select?.content) privateReads.push("revision.content");
        if (edition?.content) privateReads.push("edition.content");
        if (review?.reason && stored.review) privateReads.push("review.reason");
        return {
          ...stored,
          content: select?.content ? stored.content : undefined,
          edition: {
            ...stored.edition,
            content: edition?.content ? stored.edition.content : undefined,
          },
          review: stored.review && {
            ...stored.review,
            reason: review?.reason ? stored.review.reason : undefined,
          },
        };
      },
      update: vi.fn(async () => {
        row.submittedAt = new Date();
        return row;
      }),
    },
    learningSource: {
      findMany: async ({ where }: { where: { changeId: { in: string[] } } }) =>
        links.filter((link) => where.changeId.in.includes(link.changeId)),
    },
    learningAssetReview: {
      create: vi.fn(
        async ({ data }: { data: Omit<Review, "id" | "decidedAt" | "publication"> }) => {
          row.review = { ...data, id: "review", decidedAt: new Date(), publication: null };
          return row.review;
        },
      ),
    },
    learningPublication: {
      findFirst: async ({
        where,
      }: {
        where: Pick<Publication, "spaceId" | "organizationId" | "id" | "revisionId" | "audience">;
      }) => {
        const pub = row.review?.publication;
        return pub &&
          Object.entries(where).every(([key, value]) => pub[key as keyof Publication] === value)
          ? pub
          : null;
      },
      create: vi.fn(
        async ({
          data,
        }: {
          data: Omit<
            Publication,
            "id" | "publishedAt" | "withdrawnAt" | "withdrawnByUserId" | "withdrawRequestId"
          >;
        }) => {
          const publication = {
            ...data,
            id: "publication",
            publishedAt: new Date(),
            withdrawnAt: null,
            withdrawnByUserId: null,
            withdrawRequestId: null,
          };
          row.review!.publication = publication;
          return publication;
        },
      ),
      update: vi.fn(async ({ data }: { data: Partial<Publication> }) =>
        Object.assign(row.review!.publication!, data),
      ),
    },
    $queryRaw: async (sql: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
      const query = "sql" in sql ? sql.sql : sql.join(" ");
      if (query.includes("learning_binding_count")) return [{ total: 3 }];
      if (query.includes('FROM "spaces"')) return [{ id: scope.spaceId }];
      if (query.includes("SELECT sm.id")) return state.active ? [{ id: "membership" }] : [];
      if (query.includes("FROM learning_sources")) {
        const ids = values.find(Array.isArray) ?? [];
        checked.push(ids);
        return links.filter((link) => ids.includes(link.id));
      }
      if (query.includes("ORDER BY sequence")) return [change];
      return [];
    },
  };
  const transaction = vi.fn(async (read: (txClient: typeof tx) => Promise<unknown>) => read(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaClient;
  const actions = learningAssetActions(prisma);
  const input = {
    revisionId: row.id,
    expectedVersion: 1,
    expectedManifestVersion: 3,
    contentDigest,
    evidenceDigest,
    permissionDigest: row.permissionDigest,
    audience,
    requestId: "submit",
    confirmed: true as const,
  };
  const decision = {
    ...input,
    decision: "approve" as const,
    reason: explanation,
    requestId: "decide",
    redistributionConfirmed: audience === "organization",
  };
  const release = { ...input, reviewId: "review", requestId: "publish" };
  const removal = { ...input, publicationId: "publication", requestId: "withdraw" };
  const submit = () => runAsTenant(author, () => actions.submit(author, input));
  const review = () => runAsTenant(reviewer, () => actions.review(reviewer, decision));
  const publish = () => runAsTenant(reviewer, () => actions.publish(reviewer, release));
  const withdraw = () => runAsTenant(author, () => actions.withdraw(author, removal));
  return {
    row,
    doc,
    links,
    candidate,
    state,
    checked,
    privateReads,
    tx,
    revisions,
    transaction,
    prisma,
    actions,
    input,
    decision,
    release,
    removal,
    submit,
    review,
    publish,
    withdraw,
  };
}

it("projects a deterministic standalone edition without provenance, private notes or implementation references", () => {
  const { candidate } = fixture();
  expect(buildLearningEdition(candidate)).toBe(
    JSON.stringify({
      title: "核对齐套",
      kind: "knowledge",
      scope: "生产计划",
      exclusions: ["个人订单"],
      body: { rule: "核对有效库存", exceptions: ["无单耗时补问"] },
      counterexamples: [{ when: "已扣冻结量", expected: "不再扣减" }],
      validFrom: null,
      validUntil: null,
    }),
  );
  const mcp = {
    ...candidate,
    kind: "mcp" as const,
    body: { intent: "读取库存", contractId: "internal-contract", extra: sourceText },
  };
  expect(JSON.parse(buildLearningEdition(mcp)).body).toEqual({ intent: "读取库存" });
});

it.each([
  "邮箱 example@example.invalid",
  "口令：虚构样本",
  "https://example.invalid",
  "private.inventory",
])("rejects private edition text %s without echoing it", (unsafe) => {
  const { candidate } = fixture();
  expect(() => buildLearningEdition({ ...candidate, title: unsafe })).toThrow(
    expect.objectContaining({
      code: "UNSAFE_LEARNING_EDITION",
      message: expect.not.stringContaining(unsafe),
    }),
  );
});

it("verifies the complete occurrence for a single citation, then explicitly submits, approves, publishes and withdraws once", async () => {
  const f = fixture("organization");
  const s = await f.submit();
  expect(await f.submit()).toEqual(s);
  expect(f.row.review).toBeNull();
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
  const r = await f.review();
  expect(await f.review()).toEqual(r);
  expect(f.row.review?.publication).toBeNull();
  const p = await f.publish();
  expect(await f.publish()).toEqual(p);
  expect(f.checked.length).toBeGreaterThan(3);
  for (const ids of f.checked) expect(ids).toEqual(f.links.map((link) => link.id));
  const w = await f.withdraw();
  expect(await f.withdraw()).toEqual(w);
  expect(w).toMatchObject({
    publicationId: p.publicationId,
    reviewId: r.reviewId,
    affectedBindings: 3,
  });
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(f.tx.learningAssetRevision.update).toHaveBeenCalledOnce();
  expect(f.tx.learningAssetReview.create).toHaveBeenCalledOnce();
  expect(f.tx.learningPublication.create).toHaveBeenCalledOnce();
  expect(f.tx.learningPublication.update).toHaveBeenCalledOnce();
  for (const value of [sourceText, explanation, f.links[0]!.id, f.candidate.title])
    expect(JSON.stringify([s, r, p, w])).not.toContain(value);
});

it("only decrypts a decision reason to compare an explicit review replay", async () => {
  const f = fixture();
  await f.submit();
  expect(f.privateReads).toEqual(["revision.content", "edition.content"]);
  await f.review();
  f.privateReads.length = 0;
  await f.review();
  expect(f.privateReads).toEqual(["revision.content", "edition.content", "review.reason"]);
  f.privateReads.length = 0;
  await f.publish();
  expect(f.privateReads).toEqual(["revision.content", "edition.content"]);
  f.privateReads.length = 0;
  await f.withdraw();
  expect(f.privateReads).toEqual([]);
});

it("requires a bound human manager, rejecting system, actor substitutions, foreign ids and automatic confirmation", async () => {
  const f = fixture();
  await expect(f.actions.submit(author, f.input)).rejects.toThrow(IsolationError);
  await expect(
    runAsSystem("reject automated submission", () => f.actions.submit(author, f.input)),
  ).rejects.toThrow(IsolationError);
  for (const actor of [reviewer, { ...author, spaceId: "other" }])
    await expect(runAsTenant(actor, () => f.actions.submit(author, f.input))).rejects.toThrow(
      IsolationError,
    );
  for (const extra of [
    { confirmed: false },
    { actor: author },
    { userId: author.userId },
    { automatic: true },
  ])
    await expect(
      runAsTenant(author, () =>
        f.actions.submit(author, { ...f.input, ...extra } as typeof f.input),
      ),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  expect(f.transaction).not.toHaveBeenCalled();
  await expect(
    runAsTenant(author, () => learningAssetActions(asSystem(f.prisma)).submit(author, f.input)),
  ).rejects.toThrow(IsolationError);
  await expect(
    runAsTenant(author, () => f.actions.submit(author, { ...f.input, revisionId: "foreign" })),
  ).rejects.toThrow(IsolationError);
  await expect(runAsTenant(reviewer, () => f.actions.submit(reviewer, f.input))).rejects.toThrow(
    IsolationError,
  );
  f.state.manager = false;
  await expect(f.submit()).rejects.toThrow(IsolationError);
  f.state.manager = true;
  f.state.active = false;
  await expect(f.submit()).rejects.toThrow(IsolationError);
  expect(f.tx.learningAssetRevision.update).not.toHaveBeenCalled();
});

it("requires an independent decision and explicit source-side redistribution for organization publication", async () => {
  const f = fixture("organization");
  await expect(f.review()).rejects.toMatchObject({ kind: "CONFLICT" });
  await f.submit();
  await expect(runAsTenant(author, () => f.actions.review(author, f.decision))).rejects.toThrow(
    IsolationError,
  );
  await expect(
    runAsTenant(reviewer, () =>
      f.actions.review(reviewer, { ...f.decision, redistributionConfirmed: false }),
    ),
  ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
  expect(f.tx.learningAssetReview.create).not.toHaveBeenCalled();
  await f.review();
  f.row.review!.redistributionConfirmed = false;
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(f.tx.learningPublication.create).not.toHaveBeenCalled();
});

it.each(["request_evidence", "reject"] as const)(
  "cannot publish or override a %s decision",
  async (decision) => {
    const f = fixture();
    await f.submit();
    await runAsTenant(reviewer, () => f.actions.review(reviewer, { ...f.decision, decision }));
    await expect(f.review()).rejects.toMatchObject({ kind: "CONFLICT" });
    await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(f.tx.learningAssetReview.create).toHaveBeenCalledOnce();
  },
);

it.each([
  "hidden",
  "removed",
  "role",
  "expired",
  "policy",
  "recipient",
  "uncited edit",
  "partial",
  "edition",
  "dependency",
  "new head",
  "manifest",
  "permission",
  "lost reviewer",
] as const)("blocks release after %s", async (change) => {
  const f = fixture();
  await f.submit();
  await f.review();
  if (change === "hidden") f.state.visible = false;
  if (change === "removed") f.row.evidence.pop();
  if (change === "role") f.row.evidence[0]!.role = "conflict";
  if (change === "expired") f.row.validUntil = new Date(0);
  if (change === "policy") f.state.policyRevision++;
  if (change === "recipient") f.state.recipient = false;
  if (change === "uncited edit") f.doc.body += "新的片段";
  if (change === "partial") f.links.pop();
  if (change === "edition") f.row.edition.content = sourceText;
  if (change === "dependency") f.row.dependencies.push({ dependencyId: "other" });
  if (change === "new head") f.row.asset.version++;
  if (change === "manifest") f.row.manifestVersion++;
  if (change === "permission") f.row.review!.permissionDigest = sha("changed");
  if (change === "lost reviewer") f.state.manager = false;
  await expect(f.publish()).rejects.toThrow();
  expect(f.tx.learningPublication.create).not.toHaveBeenCalled();
});

it("allows a scoped manager to withdraw even after RLS hid the evidence, never to republish it", async () => {
  const f = fixture();
  await f.submit();
  await f.review();
  await f.publish();
  f.state.enabled = false;
  f.state.visible = false;
  await expect(f.publish()).rejects.toThrow(IsolationError);
  await expect(
    runAsTenant(author, () => f.actions.withdraw(author, { ...f.removal, publicationId: "other" })),
  ).rejects.toThrow(IsolationError);
  expect((await f.withdraw()).withdrawnAt).toBeTruthy();
  f.removal.requestId = "another";
  await expect(f.withdraw()).rejects.toMatchObject({ kind: "CONFLICT" });
});

it("rejects changed preconditions and incompatible replays without overwriting an existing decision", async () => {
  const f = fixture();
  await f.submit();
  for (const patch of [
    { expectedVersion: 2 },
    { expectedManifestVersion: 4 },
    { audience: "organization" as const },
    { evidenceDigest: sha("other") },
    { contentDigest: sha("other") },
    { permissionDigest: sha("other") },
  ]) {
    await expect(
      runAsTenant(author, () => f.actions.submit(author, { ...f.input, ...patch })),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
  }
  await f.review();
  f.decision.reason = "不同的意见";
  await expect(f.review()).rejects.toMatchObject({ kind: "CONFLICT" });
  f.release.reviewId = "another";
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
  f.release.reviewId = "review";
  await f.publish();
  f.release.requestId = "other";
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
});

it("sanitizes a storage failure without leaking a source or decision", async () => {
  const f = fixture();
  f.tx.learningAssetReview.create.mockRejectedValueOnce(new Error(sourceText));
  await f.submit();
  await expect(f.review()).rejects.toMatchObject({
    kind: "SERVICE_UNAVAILABLE",
    message: expect.not.stringContaining(sourceText),
  });
});

it.each([true, false])(
  "compares a concurrently committed decision in a fresh transaction (same request: %s)",
  async (same) => {
    const f = fixture();
    await f.submit();
    f.tx.learningAssetReview.create.mockImplementationOnce(async ({ data }) => {
      f.row.review = {
        ...data,
        id: "winner",
        reason: same ? data.reason : "另一项决定",
        decidedAt: new Date(),
        publication: null,
      };
      throw Object.assign(new Error("concurrent review"), { code: "P2002" });
    });
    if (same) await expect(f.review()).resolves.toMatchObject({ reviewId: "winner" });
    else await expect(f.review()).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(f.tx.learningAssetReview.create).toHaveBeenCalledOnce();
    expect(f.transaction).toHaveBeenCalledTimes(3);
  },
);

it("reads hidden revision content on pinned dependencies and blocks a late withdrawal", async () => {
  const f = fixture("organization");
  const dep = fixture("organization");
  await dep.submit();
  await dep.review();
  await dep.publish();
  const dependencyId = "dependency-revision";
  const required = { ...dep.row, id: dependencyId, assetId: "dependency-asset" };
  required.review!.revisionId = dependencyId;
  required.review!.publication!.revisionId = dependencyId;
  f.revisions.set(dependencyId, required);
  f.row.dependencies = [{ dependencyId }];
  f.row.content = JSON.stringify({ ...f.candidate, dependencyIds: [dependencyId] });
  f.input.expectedManifestVersion =
    f.decision.expectedManifestVersion =
    f.release.expectedManifestVersion =
      ++f.row.manifestVersion;
  await f.submit();
  await f.review();
  required.review!.publication!.withdrawnAt = new Date();
  await expect(f.publish()).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(f.tx.learningPublication.create).not.toHaveBeenCalled();
});

it.each(["needs_evidence", "conflict", "requirement"] as const)(
  "does not turn a %s candidate into an approval",
  async (status) => {
    const f = fixture();
    f.row.status = status;
    f.row.content = JSON.stringify({ ...f.candidate, status });
    await f.submit();
    await expect(f.review()).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(f.tx.learningAssetReview.create).not.toHaveBeenCalled();
  },
);

it("does not re-use approval after a corrupt private payload", async () => {
  const f = fixture();
  await f.submit();
  await f.review();
  f.row.content = sourceText;
  await expect(f.publish()).rejects.toMatchObject({
    kind: "CONFLICT",
    message: expect.not.stringContaining(sourceText),
  });
  expect(f.tx.learningPublication.create).not.toHaveBeenCalled();
});
