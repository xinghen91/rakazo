import { describe, expect, it } from "vitest";
import { learningAssetsRpc } from "./learning-assets-rpc.js";

const { assets } = learningAssetsRpc;
const sha = "a".repeat(64);
const at = "2026-12-13T00:00:00Z";
const revisionId = "rev-2";
const digests = {
  contentDigest: sha,
  evidenceDigest: "b".repeat(64),
  permissionDigest: "c".repeat(64),
};
const common = {
  revisionId,
  expectedVersion: 2,
  expectedManifestVersion: 0,
  ...digests,
  audience: "organization",
  requestId: "request-1",
  confirmed: true,
};
const review = {
  ...common,
  decision: "approve",
  reason: "Checked the redacted edition",
  redistributionConfirmed: true,
};
const writes = {
  submit: common,
  review,
  publish: { ...common, reviewId: "review" },
  withdraw: { ...common, publicationId: "publication" },
};
const pin = {
  publicationId: "publication",
  revisionId,
  editionId: "edition",
  version: 2,
  contentDigest: sha,
};
const target = { pin, mode: "reference", botId: null };
const reference = { ...target, previewKey: "preview-token", confirmed: true, requestId: "ref-1" };
const unbind = { bindingId: "binding", confirmed: true };
const requests = {
  candidates: {
    kind: "skill",
    status: "draft",
    topicDigest: sha,
    ticketId: "task",
    projectId: "project",
    productId: "product",
    industryProfileRevisionId: "industry",
    limit: 10,
  },
  compare: { revisionId, baseRevisionId: "rev-1" },
  evidence: { revisionId, cursor: "token-1" },
  ...writes,
  catalog: { kind: "memory" },
  previewReference: target,
  reference,
  references: { limit: 10, cursor: "next-1" },
  unbind,
};
const item = {
  publicationId: "publication",
  editionId: "edition",
  revisionId,
  kind: "knowledge",
  version: 2,
  audience: "organization",
  decision: "approve",
  status: "published",
  publishedAt: at,
  withdrawnAt: null,
  validFrom: null,
  validUntil: null,
  contentDigest: sha,
  redactedEdition: "Approved rule",
};
const page = (entry: unknown) => ({ items: [entry], nextCursor: null });

describe("learning assets contract", () => {
  it.each(Object.keys(requests) as (keyof typeof requests)[])(
    "%s accepts only operation fields from the caller",
    (name) => {
      const schema = assets[name]["~orpc"].inputSchema!;
      const input = requests[name];
      expect(schema.parse(input)).toEqual(input);
      for (const key of [
        "spaceId",
        "organizationId",
        "userId",
        "reviewerUserId",
        "publisherUserId",
        "role",
        "sourceId",
        "rawText",
        "content",
        "apiKey",
        "secretId",
        "credentials",
        "sourceUrl",
        "scope",
      ]) {
        expect(schema.safeParse({ ...input, [key]: "injected" }).success).toBe(false);
      }
    },
  );
  it("requires an explicit personal or agent target and the full frozen pin for both modes", () => {
    for (const [name, input] of [
      ["previewReference", target],
      ["reference", reference],
    ] as const) {
      const schema = assets[name]["~orpc"].inputSchema!;
      for (const mode of ["reference", "subscribe"]) {
        for (const botId of [null, "agent-1"]) {
          const request = { ...input, mode, botId };
          expect(schema.parse(request)).toEqual(request);
        }
      }
      for (const field of Object.keys(pin)) {
        const incomplete = { ...pin };
        Reflect.deleteProperty(incomplete, field);
        expect(schema.safeParse({ ...input, pin: incomplete }).success, field).toBe(false);
      }
      for (const patch of [
        { version: 0 },
        { version: 1.5 },
        { contentDigest: sha.toUpperCase() },
        { editionId: " " },
        { userId: "owner" },
        { content: "unreviewed" },
        { apiKey: "injected" },
      ]) {
        expect(schema.safeParse({ ...input, pin: { ...pin, ...patch } }).success).toBe(false);
      }
      for (const patch of [
        { botId: undefined },
        { botId: "" },
        { mode: "install" },
        { autoUpdate: true },
        { kind: "agent" },
        { title: "client title" },
        { redactedEdition: "injected" },
        { installId: "install" },
      ]) {
        expect(schema.safeParse({ ...input, ...patch }).success).toBe(false);
      }
    }
  });

  it("separates preview, confirmation and idempotent unbinding", () => {
    expect(assets.previewReference["~orpc"].inputSchema!.safeParse(reference).success).toBe(false);
    const bind = assets.reference["~orpc"].inputSchema!;
    for (const patch of [
      { previewKey: undefined },
      { previewKey: " " },
      { requestId: undefined },
      { requestId: "x".repeat(129) },
      { confirmed: false },
      { confirmed: undefined },
    ]) {
      expect(bind.safeParse({ ...reference, ...patch }).success).toBe(false);
    }
    const { inputSchema, outputSchema } = assets.unbind["~orpc"];
    for (const patch of [{ confirmed: false }, { bindingId: "" }, { pin }]) {
      expect(inputSchema!.safeParse({ ...unbind, ...patch }).success).toBe(false);
    }
    expect(outputSchema!.parse({ removed: true })).toEqual({ removed: true });
    expect(outputSchema!.safeParse({ removed: false }).success).toBe(false);
    expect(outputSchema!.safeParse({ removed: true, existed: false }).success).toBe(false);
  });

  it("limits previews and paginated receipts to fixed knowledge, experience and memory editions", () => {
    const preview = assets.previewReference["~orpc"].outputSchema!;
    const receipt = assets.reference["~orpc"].outputSchema!;
    const list = assets.references["~orpc"];
    const details = { ...target, mode: "subscribe", botId: "agent-1", title: "Stock checks" };
    const proposed = {
      ...details,
      previewKey: reference.previewKey,
      expiresAt: at,
      dependencyCount: 0,
    };
    const saved = { ...details, bindingId: unbind.bindingId, createdAt: at };
    for (const kind of ["knowledge", "experience", "memory"]) {
      expect(preview.parse({ ...proposed, kind })).toEqual({ ...proposed, kind });
      const item = { ...saved, kind };
      expect(receipt.parse(item)).toEqual(item);
      expect(list.outputSchema!.parse(page(item))).toEqual(page(item));
    }
    for (const kind of ["agent", "skill", "mcp"]) {
      expect(preview.safeParse({ ...proposed, kind }).success).toBe(false);
      expect(receipt.safeParse({ ...saved, kind }).success).toBe(false);
      expect(list.outputSchema!.safeParse(page({ ...saved, kind })).success).toBe(false);
    }
    for (const patch of [
      { dependencyCount: -1 },
      { expiresAt: "tomorrow" },
      { secret: "hidden" },
    ]) {
      expect(preview.safeParse({ ...proposed, kind: "memory", ...patch }).success).toBe(false);
    }
    for (const patch of [{ previewKey: "hidden" }, { content: "private" }, { autoUpdate: true }]) {
      const leaked = { ...saved, kind: "experience", ...patch };
      expect(receipt.safeParse(leaked).success).toBe(false);
      expect(list.outputSchema!.safeParse(page(leaked)).success).toBe(false);
    }
    expect(list.inputSchema!.parse({})).toEqual({});
    expect(list.inputSchema!.parse({ botId: "agent-1" })).toEqual({ botId: "agent-1" });
    for (const input of [{ limit: 101 }, { limit: 0 }, { cursor: "" }, { botId: null }]) {
      expect(list.inputSchema!.safeParse(input).success).toBe(false);
    }
  });
  it.each(Object.keys(writes) as (keyof typeof writes)[])(
    "%s binds one explicit human action to an exact revision",
    (name) => {
      const schema = assets[name]["~orpc"].inputSchema!;
      const input = writes[name];
      for (const field of Object.keys(input)) {
        const missing = { ...input };
        Reflect.deleteProperty(missing, field);
        expect(schema.safeParse(missing).success, field).toBe(false);
      }
      for (const patch of [
        { confirmed: false },
        { confirmed: "true" },
        { requestId: " " },
        { requestId: "x".repeat(129) },
        { revisionId: "" },
        { expectedVersion: 0 },
        { expectedManifestVersion: -1 },
        { contentDigest: sha.toUpperCase() },
        { evidenceDigest: "abc" },
        { permissionDigest: `sha256:${sha}` },
        { audience: "public" },
      ]) {
        expect(schema.safeParse({ ...input, ...patch }).success).toBe(false);
      }
    },
  );
  it("keeps redistribution, review and publication separate", () => {
    const schema = assets.review["~orpc"].inputSchema!;
    expect(schema.safeParse({ ...review, redistributionConfirmed: false }).success).toBe(false);
    expect(schema.safeParse({ ...review, reason: "  " }).success).toBe(false);
    expect(
      schema.safeParse({ ...review, audience: "space", redistributionConfirmed: false }).success,
    ).toBe(true);
    for (const decision of ["reject", "request_evidence"]) {
      expect(
        schema.safeParse({ ...review, decision, redistributionConfirmed: false }).success,
      ).toBe(true);
      expect(schema.safeParse({ ...review, decision }).success).toBe(false);
    }
    expect(schema.safeParse({ ...review, publish: true }).success).toBe(false);
    expect(assets.publish["~orpc"].inputSchema!.safeParse(writes.withdraw).success).toBe(false);
    expect(assets.submit["~orpc"].inputSchema!.safeParse(review).success).toBe(false);
  });
  it("limits management pagination and returns evidence locators without excerpts", () => {
    const list = assets.candidates["~orpc"].inputSchema!;
    for (const kind of ["skill", "agent", "mcp", "experience", "memory", "knowledge"])
      expect(list.safeParse({ kind }).success).toBe(true);
    for (const input of [
      { limit: 101 },
      { limit: 0 },
      { cursor: "https://example.test" },
      { topicDigest: "topic" },
      { status: "approved" },
    ])
      expect(list.safeParse(input).success).toBe(false);
    expect(
      assets.compare["~orpc"].inputSchema!.safeParse({ revisionId, baseRevisionId: revisionId })
        .success,
    ).toBe(false);
    const schema = assets.evidence["~orpc"].outputSchema!;
    const evidence = {
      revisionId,
      sourceId: "12345678-1234-4234-9234-123456789abc",
      role: "counterexample",
      kind: "document",
      businessAt: at,
      startOffset: 2,
      endOffset: 4,
    };
    expect(schema.parse(page(evidence))).toEqual(page(evidence));
    for (const patch of [
      { startOffset: 4 },
      { rawText: "private" },
      { lineageKey: "private" },
      { role: "unknown" },
    ])
      expect(schema.safeParse(page({ ...evidence, ...patch })).success).toBe(false);
  });
  it("rejects candidate filters and any non-public or unreviewed catalog projection", () => {
    const { inputSchema, outputSchema } = assets.catalog["~orpc"];
    for (const patch of [
      { status: "draft" },
      { revisionId },
      { includeWithdrawn: true },
      { audience: "organization" },
    ])
      expect(inputSchema!.safeParse(patch).success).toBe(false);
    expect(outputSchema!.parse(page(item))).toEqual(page(item));
    for (const patch of [
      { status: "draft" },
      { status: "approved" },
      { decision: "reject" },
      { decision: undefined },
      { publishedAt: null },
      { withdrawnAt: at },
      { validFrom: at, validUntil: at },
      { editionId: undefined },
      { content: "unreviewed" },
      { topicDigest: sha },
      { evidenceDigest: sha },
      { sourceId: "hidden" },
      { reason: "private note" },
    ]) {
      expect(outputSchema!.safeParse(page({ ...item, ...patch })).success).toBe(false);
    }
    expect(outputSchema!.safeParse({ ...page(item), total: 12 }).success).toBe(false);
  });
  it("keeps managed candidate and comparison metadata separate from catalog items", () => {
    const candidate = {
      assetId: "asset",
      revisionId,
      parentRevisionId: "rev-1",
      kind: "knowledge",
      status: "draft",
      topicDigest: sha,
      version: 2,
      manifestVersion: 3,
      policyRevision: 1,
      ...digests,
      audience: "space",
      validFrom: null,
      validUntil: null,
      dependencyIds: ["dependency"],
      submittedAt: at,
      reviewId: "review",
      decision: "reject",
      publicationId: null,
      withdrawnAt: null,
    };
    const schema = assets.candidates["~orpc"].outputSchema!;
    expect(schema.parse(page(candidate))).toEqual(page(candidate));
    expect(
      assets.compare["~orpc"].outputSchema!.safeParse({
        candidate,
        baseRevisionId: "rev-1",
        redactedEdition: "Rule",
        changes: ["evidence", "permissions"],
        applicability: "Orders",
        affectedBindings: 1,
      }).success,
    ).toBe(true);
    for (const patch of [
      { publicationId: "publication" },
      { submittedAt: null },
      { reviewId: null },
      { withdrawnAt: at },
      { parentRevisionId: null },
      { status: "requirement", decision: "approve" },
    ]) {
      expect(schema.safeParse(page({ ...candidate, ...patch })).success).toBe(false);
    }
    expect(assets.catalog["~orpc"].outputSchema!.safeParse(page(candidate)).success).toBe(false);
  });
  it("does not conflate approval, publication and withdrawal receipts", () => {
    const receipt = { revisionId, version: 2, manifestVersion: 1 };
    const approval = { ...receipt, reviewId: "review", decision: "approve", decidedAt: at };
    const publication = {
      ...receipt,
      reviewId: "review",
      publicationId: "publication",
      audience: "space",
      publishedAt: at,
    };
    expect(
      assets.submit["~orpc"].outputSchema!.safeParse({ ...receipt, submittedAt: at }).success,
    ).toBe(true);
    expect(assets.review["~orpc"].outputSchema!.safeParse(approval).success).toBe(true);
    expect(assets.publish["~orpc"].outputSchema!.safeParse(approval).success).toBe(false);
    expect(assets.publish["~orpc"].outputSchema!.safeParse(publication).success).toBe(true);
    const withdraw = assets.withdraw["~orpc"].outputSchema!;
    expect(withdraw.safeParse(publication).success).toBe(false);
    expect(
      withdraw.safeParse({ ...publication, withdrawnAt: at, affectedBindings: 2 }).success,
    ).toBe(true);
    expect(
      withdraw.safeParse({
        ...publication,
        withdrawnAt: "2025-01-01T00:00:00Z",
        affectedBindings: 0,
      }).success,
    ).toBe(false);
  });
});
