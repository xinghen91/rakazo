import type { AdapterContext } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { HINDSIGHT_CLOUD_BASE_URL } from "./hindsight-client.js";
import { HindsightMemoryProvider } from "./hindsight-memory-provider.js";

const context: AdapterContext = {
  operationId: "job",
  traceId: "trace",
  organizationId: "org",
  spaceId: "space",
  userId: "member",
  botId: "writer",
  signal: new AbortController().signal,
};
const operationId = "f409910e-0111-4312-b705-9314839f8881";
const documentId = "guide-v1";
const receipt = { document_ids: [documentId], operation_ids: [operationId] };
const passage = { index: 0, text: "Original", media_type: "document", page: 1 };
const document = {
  document_id: documentId,
  status: "ready",
  passages: [passage],
  passage_count: 1,
};
const operation = {
  operation_id: operationId,
  operation_type: "knowledge_ingest",
  status: "pending",
  result_metadata: { document_ids: [documentId] },
};
const source = { documentId: "chat", chunkId: "chunk", sourceVersion: "v1" };
const fact = {
  id: "raw",
  type: "world",
  text: "Rule",
  document_id: source.documentId,
  chunk_id: source.chunkId,
};
const observation = {
  id: "obs",
  type: "observation",
  text: "Rule",
  source_fact_ids: [fact.id],
  proof_count: 1,
  scores: { final: 0.9 },
};
const evidence = {
  results: [observation, fact],
  source_facts: { raw: fact },
  source_facts_truncated: false,
};

function fixture(replies: (object | number)[], local = false, version = "connection") {
  const requests: { path: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    requests.push({ path, init });
    if (path === "/v1/default/knowledge-banks") return Response.json(JSON.parse(String(init.body)));
    if (/^\/v1\/default\/knowledge-banks\/[^/]+$/.test(path) && !replies.length) {
      return Response.json({ bank_id: path.split("/").at(-1) });
    }
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (!reply) throw new Error("Unexpected request");
    return typeof reply === "number"
      ? new Response("private", { status: reply })
      : Response.json(reply);
  });
  const provider = new HindsightMemoryProvider(
    {
      baseUrl: local ? "https://memory.example.test" : HINDSIGHT_CLOUD_BASE_URL,
      apiKey: "offline-only",
      fetch,
      trust: "public",
      resolveHostname: async () => [{ address: "10.0.0.2", family: 4 }],
    },
    {
      recallBanks: ["external"],
      autoRecall: true,
      recallBudget: "mid",
      retainConversations: false,
      recallFacts: false,
      skipUnrelated: false,
    },
    local,
    version,
  );
  const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
  return {
    provider,
    requests,
    doc: { ...access, scopeId: "readers", documentId },
    preview: { ...access, botId: "writer", content: "Excerpt" },
    recall: {
      ...access,
      botId: "writer",
      query: "Rule",
      limit: 5,
      scope: "isolated" as const,
      authorizedSources: [source],
    },
  };
}

describe("knowledge documents on a saved memory connection", () => {
  it("keeps retries stable, separates spaces and scopes and reconciles unchanged revisions", async () => {
    const unchanged = { ...receipt, operation_ids: [], unchanged_document_ids: [documentId] };
    const { provider, requests, doc } = fixture([receipt, unchanged, receipt, receipt, receipt]);
    const request = { ...doc, text: "Approved text" };
    expect(await provider.indexDocument(request, context)).toEqual({
      ok: true,
      value: { documentId, operationId, unchanged: false },
    });
    expect(await provider.indexDocument(request, context)).toMatchObject({
      value: { documentId, unchanged: true },
    });
    await provider.indexDocument(request, { ...context, spaceId: "elsewhere" });
    await provider.indexDocument({ ...request, scopeId: "other readers" }, context);
    await provider.indexDocument(request, { ...context, organizationId: "elsewhere" });
    const writes = requests.filter(({ path }) => path.endsWith("/ingest"));
    expect(writes[0]?.path).toMatch(
      /^\/v1\/default\/knowledge-banks\/rakazo-kb-[a-f0-9]+\/ingest$/,
    );
    expect(writes[1]?.path).toBe(writes[0]?.path);
    expect(new Set(writes.map(({ path }) => path)).size).toBe(4);
    expect(JSON.parse(String(writes[0]?.init.body))).toEqual({
      async: true,
      items: [{ document_id: documentId, text: request.text }],
    });
    expect(requests.every(({ path }) => !path.includes("/memories"))).toBe(true);
  });

  it("uploads exact bytes and per-file options without forcing a JSON content type", async () => {
    const { provider, requests, doc } = fixture([receipt]);
    const file = {
      name: "guide.pdf",
      content: new Uint8Array([0, 1, 255]),
      mimeType: "application/pdf",
    };
    expect(await provider.indexDocument({ ...doc, file }, context)).toMatchObject({
      value: { operationId },
    });
    const { init, path } = requests[1]!;
    expect(path).toMatch(/\/files\/ingest$/);
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer offline-only");
    expect(new Headers(init.headers).has("content-type")).toBe(false);
    const form = init.body as FormData;
    expect(JSON.parse(String(form.get("request")))).toEqual({
      files: [{ document_id: documentId }],
    });
    const upload = form.get("files") as File;
    expect(upload.name).toBe(file.name);
    expect(new Uint8Array(await upload.arrayBuffer())).toEqual(file.content);
  });

  it("blocks missing grants, stale connections, invalid ids and unsafe endpoint changes before sending", async () => {
    const { provider, requests, doc } = fixture([]);
    for (const patch of [
      { authorized: false },
      { connectionIdentity: "old" },
      { documentId: ".." },
      { scopeId: "" },
    ]) {
      expect((await provider.removeDocument({ ...doc, ...patch }, context)).ok).toBe(false);
    }
    expect((await provider.removeDocument({ ...doc, operationId: "../other" }, context)).ok).toBe(
      false,
    );
    expect((await provider.readDocument(doc, { ...context, signal: AbortSignal.abort() })).ok).toBe(
      false,
    );
    expect(requests).toHaveLength(0);
    const blocked = fixture([], true);
    expect(
      (await blocked.provider.indexDocument({ ...blocked.doc, text: "Private" }, context)).ok,
    ).toBe(false);
    expect(blocked.requests).toHaveLength(0);
  });

  it("refuses a mismatched receipt, contradictory unchanged result or partial passage list", async () => {
    const { provider, doc } = fixture([
      { ...receipt, document_ids: ["other"] },
      { ...receipt, unchanged_document_ids: [documentId] },
      { ...document, passage_count: 2 },
      { ...document, document_id: "other" },
    ]);
    for (const text of ["One", "Two"]) {
      expect((await provider.indexDocument({ ...doc, text }, context)).ok).toBe(false);
    }
    expect((await provider.readIndexStatus(doc, context)).ok).toBe(false);
    expect((await provider.readDocument(doc, context)).ok).toBe(false);
  });

  it("rejects unsafe filenames, oversized document ids and invalid search limits before sending", async () => {
    const { provider, requests, doc } = fixture([]);
    for (const filename of [".", "..", "   ", "bad\0name.txt"]) {
      expect(
        (await provider.indexDocument({ ...doc, text: "Approved", filename }, context)).ok,
      ).toBe(false);
    }
    expect(
      (
        await provider.indexDocument(
          { ...doc, documentId: "a".repeat(257), text: "Approved" },
          context,
        )
      ).ok,
    ).toBe(false);
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      expect(
        (
          await provider.searchPassages(
            { ...doc, documentIds: [documentId], query: "Original", limit },
            context,
          )
        ).ok,
      ).toBe(false);
    }
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["pending", "ready", false],
    ["failed", "ready", false],
    ["cancelled", "ready", false],
    ["not_found", "ready", false],
    ["completed", "processing", false],
    ["completed", "failed", false],
    ["completed", "ready", true],
  ] as const)(
    "checks the document when the task is %s and the document is %s",
    async (operationStatus, status, ready) => {
      const { provider, doc, requests } = fixture([
        { ...operation, status: operationStatus },
        { ...document, status },
      ]);
      expect(await provider.readIndexStatus({ ...doc, operationId }, context)).toEqual({
        ok: true,
        value: { documentId, status, operationStatus, ready },
      });
      expect(requests[0]?.path).toContain(`/operations/${operationId}`);
      expect(requests[1]?.path).toContain(`/documents/${documentId}`);
    },
  );

  it("never treats joined context as an original passage or returns hits outside the grant", async () => {
    const hit = {
      ...passage,
      document_id: documentId,
      text: "Adjacent. Original",
      start_ms: 0,
      end_ms: 300,
    };
    const { provider, requests, doc } = fixture([
      { results: [{ ...hit, document_id: "old" }, hit] },
      document,
    ]);
    const search = { ...doc, query: "Original", limit: 1, documentIds: [documentId] };
    expect(await provider.searchPassages({ ...search, documentIds: [] }, context)).toEqual({
      ok: true,
      value: [],
    });
    expect(requests).toHaveLength(0);
    expect(await provider.searchPassages(search, context)).toMatchObject({
      value: [
        {
          documentId,
          index: 0,
          text: hit.text,
          publicEvidence: false,
          page: 1,
          startMs: 0,
          endMs: 300,
        },
      ],
    });
    expect(JSON.parse(String(requests[0]?.init.body)).document_ids).toEqual([documentId]);
    expect(await provider.readDocument(doc, context)).toMatchObject({
      value: { passages: [{ text: "Original", index: 0, documentId }] },
    });
  });

  it("cancels a single document operation, checks absence, and leaves storage cleanup unverified", async () => {
    const { provider, requests, doc } = fixture([
      operation,
      { operation_id: operationId, success: true },
      { ...operation, status: "cancelled" },
      { deleted: true },
      404,
    ]);
    expect(await provider.removeDocument({ ...doc, operationId }, context)).toMatchObject({
      ok: true,
      value: { operationStatus: "cancelled", indexRemoved: true, storageRemovalVerified: false },
    });
    expect(
      requests
        .filter(({ init }) => init.method === "DELETE")
        .map(({ path }) => path.split("/").at(-1)),
    ).toEqual([operationId, documentId]);
  });

  it("does not cancel a shared job and keeps a late result pending cleanup", async () => {
    const { provider, requests, doc } = fixture([
      { ...operation, result_metadata: { document_ids: [documentId, "sibling"] } },
      { deleted: true },
      document,
    ]);
    expect(await provider.removeDocument({ ...doc, operationId }, context)).toMatchObject({
      value: { indexRemoved: false },
    });
    expect(requests.filter(({ init }) => init.method === "DELETE")).toHaveLength(1);
    expect(requests[1]?.path).toContain(`/documents/${documentId}`);
  });

  it("reconciles removal when cancelling an in-flight job races with completion (409)", async () => {
    const { provider, requests, doc } = fixture([
      operation,
      409,
      { ...operation, status: "completed" },
      { deleted: true },
      404,
    ]);
    expect(await provider.removeDocument({ ...doc, operationId }, context)).toEqual({
      ok: true,
      value: {
        documentId,
        operationStatus: "completed",
        indexRemoved: true,
        storageRemovalVerified: false,
      },
    });
    expect(
      requests
        .filter(({ init }) => init.method === "DELETE")
        .map(({ path }) => path.split("/").at(-1)),
    ).toEqual([operationId, documentId]);
  });

  it("serves both memory and knowledge on one connection without touching external recall banks", async () => {
    const { provider, requests, doc, recall } = fixture([
      receipt,
      { ...operation, status: "completed" },
      document,
      evidence,
    ]);
    expect(await provider.indexDocument({ ...doc, text: "Approved" }, context)).toMatchObject({
      ok: true,
      value: { documentId, operationId, unchanged: false },
    });
    expect(await provider.readIndexStatus({ ...doc, operationId }, context)).toMatchObject({
      ok: true,
      value: { ready: true },
    });
    expect(await provider.recallWithEvidence(recall, context)).toMatchObject({
      ok: true,
      value: [
        { id: "obs", publicEvidence: true },
        { id: "raw", publicEvidence: true },
      ],
    });
    expect(requests.some(({ path }) => path.startsWith("/v1/default/knowledge-banks/"))).toBe(true);
    expect(requests.some(({ path }) => path.startsWith("/v1/default/banks/rakazo-"))).toBe(true);
    expect(requests.every(({ path }) => !path.includes("/banks/external"))).toBe(true);
  });

  it("distinguishes a disabled knowledge API from a missing document and can reconcile after reconnect", async () => {
    const { provider, doc } = fixture([404, 404, 404, new Error("offline"), document]);
    expect((await provider.removeDocument(doc, context)).ok).toBe(false);
    expect((await provider.readDocument(doc, context)).ok).toBe(false);
    expect(await provider.readIndexStatus(doc, context)).toMatchObject({ value: { ready: true } });
  });
});

describe("memory provenance and dry runs", () => {
  it("extracts only approved content in the bot bank without retaining or consulting external banks", async () => {
    const { provider, requests, preview } = fixture([
      { facts: [{ text: "Candidate", fact_type: "world", chunk_index: 0 }] },
      403,
    ]);
    expect((await provider.extractPreview({ ...preview, authorized: false }, context)).ok).toBe(
      false,
    );
    expect((await provider.extractPreview({ ...preview, botId: "other" }, context)).ok).toBe(false);
    expect(requests).toHaveLength(0);
    expect(await provider.extractPreview(preview, context)).toMatchObject({
      value: [{ text: "Candidate", type: "world", chunkIndex: 0, publicEvidence: false }],
    });
    expect(requests[0]?.path).toMatch(/\/banks\/rakazo-\w+-\w+\/memories\/dry-run-extract$/);
    expect(JSON.parse(String(requests[0]?.init.body))).toEqual({ content: preview.content });
    expect(await provider.extractPreview(preview, context)).toEqual({
      ok: false,
      accountRefused: true,
      error: "Hindsight request failed: 403",
    });
    expect(requests).toHaveLength(2);
  });

  it("preserves distinct same-text facts, uses one approved bank, and maps every source to a version", async () => {
    const { provider, requests, recall } = fixture([evidence, evidence]);
    expect(await provider.recallWithEvidence(recall, context)).toMatchObject({
      value: [
        {
          id: "obs",
          sourceFactIds: ["raw"],
          sources: [{ factId: "raw", ...source }],
          evidenceComplete: true,
          publicEvidence: true,
        },
        { id: "raw", documentId: "chat", chunkId: "chunk", publicEvidence: true },
      ],
    });
    await provider.recallWithEvidence({ ...recall, scope: "shared" }, context);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.path).toMatch(/\/banks\/rakazo-\w+-\w+\/memories\/recall$/);
    expect(requests[1]?.path).toMatch(/\/banks\/rakazo-\w+\/memories\/recall$/);
    expect(
      JSON.parse(String(requests[0]?.init.body)).include.source_facts.max_tokens,
    ).toBeGreaterThan(0);
  });

  it.each([
    { source_facts_truncated: true },
    { source_facts_truncated: null },
    { source_facts: {} },
    { source_facts: { raw: { ...fact, id: "wrong" } } },
    { source_facts: { raw: { ...fact, chunk_id: null } } },
    { results: [{ ...observation, proof_count: 2 }] },
    { results: [{ ...observation, proof_count: 2, source_fact_ids: ["raw", "raw"] }] },
    { results: [{ ...observation, proof_count: 0, source_fact_ids: [] }] },
    { source_facts: { raw: { ...observation, id: "raw" } } },
    { results: [{ ...observation, source_fact_ids: ["toString"] }], source_facts: {} },
  ])("rejects incomplete evidence %#", async (patch) => {
    const { provider, recall } = fixture([{ ...evidence, ...patch }]);
    expect(await provider.recallWithEvidence({ ...recall, limit: 1 }, context)).toMatchObject({
      value: [{ evidenceComplete: false, publicEvidence: false }],
    });
  });

  it("treats an uninitialized memory bank as empty and recovers evidence recall after disconnect", async () => {
    const { provider, recall } = fixture([404, new Error("offline"), evidence]);
    expect(await provider.recallWithEvidence(recall, context)).toEqual({ ok: true, value: [] });
    expect((await provider.recallWithEvidence(recall, context)).ok).toBe(false);
    expect(await provider.recallWithEvidence(recall, context)).toMatchObject({
      ok: true,
      value: [{ id: "obs", evidenceComplete: true, publicEvidence: true }, { id: "raw" }],
    });
  });

  it("requires unambiguous grants for every chat supporting a shared observation", async () => {
    const crossChat = {
      ...evidence,
      results: [{ ...observation, proof_count: 2, source_fact_ids: ["raw", "other"] }],
      source_facts: { raw: fact, other: { ...fact, id: "other", document_id: "second" } },
    };
    const { provider, recall } = fixture([crossChat, crossChat, crossChat]);
    const second = { ...source, documentId: "second" };
    for (const authorizedSources of [
      [source],
      [source, second, { ...second, sourceVersion: "changed" }],
      [source, second],
    ]) {
      expect(
        await provider.recallWithEvidence({ ...recall, authorizedSources }, context),
      ).toMatchObject({
        value: [{ evidenceComplete: true, publicEvidence: authorizedSources.length === 2 }],
      });
    }
  });
});
