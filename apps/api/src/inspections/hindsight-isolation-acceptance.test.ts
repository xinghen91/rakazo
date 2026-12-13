import { createHash, randomUUID } from "node:crypto";
import type { AdapterContext, SemanticMemoryConversationRequest } from "@rakazo/adapter-kit";
import type { AuthorizedMemorySource } from "@rakazo/adapters";
import { HindsightMemoryProvider } from "@rakazo/adapters";
import type {
  InspectionFact,
  InspectionObject,
  InspectionScope,
  NotificationPlan,
  OptionalExternalMemoryClient,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  createInMemoryInspectionRepository,
  createInspectionService,
} from "./inspection-service.js";
import type { CreateRemediationTicketInput } from "./remediation-service.js";
import {
  createInMemoryRemediationRepository,
  createRemediationService,
} from "./remediation-service.js";

type SimulatorFaultMode =
  | { kind: "none" }
  | { kind: "unreachable"; message: string }
  | { kind: "timeout" }
  | { kind: "http_error"; status: number };

interface SimulatedMemoryDoc {
  documentId: string;
  chunkId: string;
  factId: string;
  content: string;
  tags: string[];
}

interface SimulatedMemoryOp {
  operationId: string;
  bank: string;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
}

interface SimulatedKnowledgeDoc {
  documentId: string;
  filename?: string;
  text: string;
  contentHash: string;
  status: "pending" | "processing" | "ready" | "failed";
  passages: Array<{
    index: number;
    media_type: "text" | "document";
    text: string;
    page?: number;
  }>;
}

interface SimulatedKnowledgeOp {
  operationId: string;
  bank: string;
  documentIds: string[];
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
}

interface RecordedHttpCall {
  method: string;
  path: string;
  body?: unknown;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Stateful in-memory simulator of the Hindsight 1.3.2 HTTP API.
 * Supports separate memory banks (/v1/default/banks) and knowledge banks
 * (/v1/default/knowledge-banks), async operations, idempotent operation_id
 * replay, deletion/cancellation, restart persistence, and transport faults.
 */
function createStatefulHindsightSimulator() {
  const memoryBanks = new Map<string, Map<string, SimulatedMemoryDoc>>();
  const memoryOps = new Map<string, SimulatedMemoryOp>();
  const knowledgeBanks = new Map<string, Map<string, SimulatedKnowledgeDoc>>();
  const knowledgeOps = new Map<string, SimulatedKnowledgeOp>();
  const calls: RecordedHttpCall[] = [];

  let fault: SimulatorFaultMode = { kind: "none" };
  let holdAsyncOperations = false;
  let forceTruncatedSourceFacts = false;
  let cancelRaceConflict = false;
  let memoryWriteExecutionCount = 0;
  let knowledgeWriteExecutionCount = 0;

  function settleAllOperations() {
    for (const op of memoryOps.values()) {
      if (op.status === "pending" || op.status === "processing") {
        op.status = "completed";
      }
    }
    for (const op of knowledgeOps.values()) {
      if (op.status === "pending" || op.status === "processing") {
        op.status = "completed";
        const bank = knowledgeBanks.get(op.bank);
        if (bank) {
          for (const docId of op.documentIds) {
            const doc = bank.get(docId);
            if (doc && doc.status !== "failed") {
              doc.status = "ready";
            }
          }
        }
      }
    }
  }

  const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname;
    const parsedBody =
      typeof init.body === "string" && init.body.trim().startsWith("{")
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ method, path, body: parsedBody });

    if (fault.kind === "unreachable") {
      throw new TypeError(fault.message);
    }
    if (fault.kind === "timeout") {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    }
    if (fault.kind === "http_error") {
      return new Response(JSON.stringify({ error: `HTTP ${fault.status}` }), {
        status: fault.status,
        headers: { "content-type": "application/json" },
      });
    }

    // 1. Knowledge bank creation: POST /v1/default/knowledge-banks
    if (method === "POST" && path === "/v1/default/knowledge-banks") {
      const bankId = String(parsedBody?.bank_id ?? "");
      if (!knowledgeBanks.has(bankId)) {
        knowledgeBanks.set(bankId, new Map());
      }
      return Response.json({ bank_id: bankId });
    }

    // 2. Knowledge bank routes: /v1/default/knowledge-banks/:bank/...
    const kbMatch = /^\/v1\/default\/knowledge-banks\/([^/]+)(\/.*)?$/.exec(path);
    if (kbMatch) {
      const bankId = decodeURIComponent(kbMatch[1]!);
      const suffix = kbMatch[2] ?? "";
      const docs = knowledgeBanks.get(bankId);

      if (method === "GET" && suffix === "") {
        if (!docs) return new Response("not found", { status: 404 });
        return Response.json({ bank_id: bankId });
      }

      if (method === "POST" && (suffix === "/ingest" || suffix === "/files/ingest")) {
        const bankDocs = docs ?? new Map<string, SimulatedKnowledgeDoc>();
        knowledgeBanks.set(bankId, bankDocs);

        let docId = "";
        let text = "";
        let filename: string | undefined;

        if (suffix === "/files/ingest" && init.body instanceof FormData) {
          const reqRaw = String(init.body.get("request") ?? "{}");
          const reqObj = JSON.parse(reqRaw) as { files?: Array<{ document_id?: string }> };
          docId = reqObj.files?.[0]?.document_id ?? "";
          const uploaded = init.body.get("files") as File | null;
          filename = uploaded?.name;
          text = uploaded
            ? new TextDecoder().decode(new Uint8Array(await uploaded.arrayBuffer()))
            : "";
        } else {
          const items = (parsedBody?.items as Array<Record<string, unknown>> | undefined) ?? [];
          const item = items[0] ?? {};
          docId = String(item.document_id ?? "");
          text = String(item.text ?? "");
          filename = typeof item.filename === "string" ? item.filename : undefined;
        }

        const contentHash = sha256(`${filename ?? ""}\n${text}`);
        const existing = bankDocs.get(docId);
        if (existing && existing.contentHash === contentHash && existing.status === "ready") {
          return Response.json({
            document_ids: [docId],
            operation_ids: [],
            unchanged_document_ids: [docId],
          });
        }

        knowledgeWriteExecutionCount += 1;
        const operationId = randomUUID();
        const docStatus = holdAsyncOperations ? "processing" : "ready";
        bankDocs.set(docId, {
          documentId: docId,
          filename,
          text,
          contentHash,
          status: docStatus,
          passages: [
            {
              index: 0,
              media_type: suffix === "/files/ingest" ? "document" : "text",
              text,
              page: 1,
            },
          ],
        });
        knowledgeOps.set(`${bankId}:${operationId}`, {
          operationId,
          bank: bankId,
          documentIds: [docId],
          status: holdAsyncOperations ? "pending" : "completed",
        });
        return Response.json({
          document_ids: [docId],
          operation_ids: [operationId],
          unchanged_document_ids: [],
        });
      }

      const kbOpMatch = /^\/operations\/([^/]+)$/.exec(suffix);
      if (kbOpMatch) {
        const operationId = decodeURIComponent(kbOpMatch[1]!);
        const op = knowledgeOps.get(`${bankId}:${operationId}`);
        if (method === "GET") {
          if (!op) {
            return Response.json({
              operation_id: operationId,
              operation_type: "knowledge_ingest",
              status: "not_found",
            });
          }
          return Response.json({
            operation_id: op.operationId,
            operation_type: "knowledge_ingest",
            status: op.status,
            result_metadata: { document_ids: op.documentIds },
          });
        }
        if (method === "DELETE") {
          if (!op) return new Response("not found", { status: 404 });
          if (cancelRaceConflict) {
            op.status = "completed";
            return new Response("conflict", { status: 409 });
          }
          op.status = "cancelled";
          return Response.json({ operation_id: op.operationId, success: true });
        }
      }

      const kbDocMatch = /^\/documents\/([^/]+)$/.exec(suffix);
      if (kbDocMatch) {
        const docId = decodeURIComponent(kbDocMatch[1]!);
        if (method === "GET") {
          const doc = docs?.get(docId);
          if (!doc) return new Response("not found", { status: 404 });
          return Response.json({
            document_id: doc.documentId,
            filename: doc.filename ?? null,
            status: doc.status,
            passage_count: doc.passages.length,
            passages: doc.passages,
          });
        }
        if (method === "DELETE") {
          if (!docs?.has(docId)) return new Response("not found", { status: 404 });
          docs.delete(docId);
          return Response.json({ deleted: true });
        }
      }

      if (method === "POST" && suffix === "/search") {
        const allowedIds = new Set<string>(
          Array.isArray(parsedBody?.document_ids) ? parsedBody.document_ids.map(String) : [],
        );
        const query = String(parsedBody?.query ?? "").toLowerCase();
        const results: Array<{
          document_id: string;
          index: number;
          media_type: "text" | "document";
          text: string;
          page?: number;
        }> = [];
        for (const doc of docs?.values() ?? []) {
          if (doc.status !== "ready") continue;
          if (allowedIds.size > 0 && !allowedIds.has(doc.documentId)) continue;
          for (const p of doc.passages) {
            if (!query || p.text.toLowerCase().includes(query) || query.length > 0) {
              results.push({ document_id: doc.documentId, ...p });
            }
          }
        }
        return Response.json({ results });
      }
    }

    // 3. Memory bank routes: /v1/default/banks/:bank/...
    const memMatch = /^\/v1\/default\/banks\/([^/]+)(\/.*)?$/.exec(path);
    if (memMatch) {
      const bankId = decodeURIComponent(memMatch[1]!);
      const suffix = memMatch[2] ?? "";

      if (method === "POST" && suffix === "/memories") {
        const operationId = String(parsedBody?.operation_id ?? randomUUID());
        const opKey = `${bankId}:${operationId}`;
        if (memoryOps.has(opKey)) {
          // Idempotent replay: same operation_id does not re-execute or duplicate records.
          return Response.json({ operation_id: operationId, deduplicated: true });
        }

        memoryWriteExecutionCount += 1;
        const items = (parsedBody?.items as Array<Record<string, unknown>> | undefined) ?? [];
        const bankDocs = memoryBanks.get(bankId) ?? new Map<string, SimulatedMemoryDoc>();
        memoryBanks.set(bankId, bankDocs);

        for (const item of items) {
          const content = String(item.content ?? "");
          const documentId =
            typeof item.document_id === "string" && item.document_id.trim()
              ? item.document_id
              : `mem-doc-${sha256(content).slice(0, 12)}`;
          const tags = Array.isArray(item.tags) ? item.tags.map(String) : [];
          const chunkId = `chunk-${sha256(`${documentId}:${content}`).slice(0, 12)}`;
          const factId = `fact-${sha256(`${bankId}:${documentId}`).slice(0, 12)}`;
          bankDocs.set(documentId, {
            documentId,
            chunkId,
            factId,
            content,
            tags,
          });
        }

        memoryOps.set(opKey, {
          operationId,
          bank: bankId,
          status: holdAsyncOperations ? "pending" : "completed",
        });
        return Response.json({ operation_id: operationId });
      }

      const memOpMatch = /^\/operations\/([^/]+)$/.exec(suffix);
      if (method === "GET" && memOpMatch) {
        const operationId = decodeURIComponent(memOpMatch[1]!);
        const op = memoryOps.get(`${bankId}:${operationId}`);
        if (!op) return new Response("not found", { status: 404 });
        return Response.json({ operation_id: op.operationId, status: op.status });
      }

      if (method === "POST" && suffix === "/memories/recall") {
        const bankDocs = memoryBanks.get(bankId);
        if (!bankDocs) return new Response("not found", { status: 404 });
        const results: Array<Record<string, unknown>> = [];
        const sourceFacts: Record<string, unknown> = {};
        for (const doc of bankDocs.values()) {
          const rawFact = {
            id: doc.factId,
            type: "world",
            text: doc.content,
            document_id: doc.documentId,
            chunk_id: doc.chunkId,
            scores: { final: 0.92 },
          };
          sourceFacts[doc.factId] = rawFact;
          results.push(rawFact);
        }
        return Response.json({
          results,
          source_facts: sourceFacts,
          source_facts_truncated: forceTruncatedSourceFacts,
        });
      }

      if (method === "GET" && suffix === "/documents") {
        const bankDocs = memoryBanks.get(bankId);
        if (!bankDocs) return new Response("not found", { status: 404 });
        const tagFilter = url.searchParams.get("tags");
        const matched = [...bankDocs.values()]
          .filter((doc) => !tagFilter || doc.tags.includes(tagFilter))
          .map((doc) => ({ id: doc.documentId }));
        return Response.json({ items: matched });
      }

      const memDocMatch = /^\/documents\/([^/]+)$/.exec(suffix);
      if (method === "DELETE" && memDocMatch) {
        const docId = decodeURIComponent(memDocMatch[1]!);
        const bankDocs = memoryBanks.get(bankId);
        if (!bankDocs?.has(docId)) return new Response("not found", { status: 404 });
        bankDocs.delete(docId);
        return Response.json({ deleted: true });
      }
    }

    return new Response(`Unhandled simulated route ${method} ${path}`, { status: 404 });
  };

  const createProvider = (connectionVersion = "k4-conn-v1") =>
    new HindsightMemoryProvider(
      {
        baseUrl: "http://127.0.0.1:8888",
        apiKey: "",
        trust: "private",
        fetch: fetchImpl,
      },
      {
        recallBanks: ["external-canary-bank"],
        retainConversations: true,
        autoRecall: false,
        recallBudget: "mid",
        recallFacts: true,
        skipUnrelated: false,
      },
      true,
      connectionVersion,
    );

  return {
    calls,
    memoryBanks,
    knowledgeBanks,
    createProvider,
    setFault: (next: SimulatorFaultMode) => {
      fault = next;
    },
    setHoldAsyncOperations: (hold: boolean) => {
      holdAsyncOperations = hold;
    },
    setTruncatedSourceFacts: (truncated: boolean) => {
      forceTruncatedSourceFacts = truncated;
    },
    setCancelRaceConflict: (race: boolean) => {
      cancelRaceConflict = race;
    },
    settleAllOperations,
    getMemoryWriteExecutionCount: () => memoryWriteExecutionCount,
    getKnowledgeWriteExecutionCount: () => knowledgeWriteExecutionCount,
  };
}

function makeContext(overrides: Partial<AdapterContext> = {}): AdapterContext {
  return {
    operationId: "op-k4-1",
    traceId: "trace-k4-1",
    organizationId: "org-alpha",
    spaceId: "space-a",
    userId: "owner-1",
    botId: "bot-planner",
    signal: new AbortController().signal,
    ...overrides,
  };
}

function makeConversationRequest(
  overrides: Partial<SemanticMemoryConversationRequest> = {},
): SemanticMemoryConversationRequest {
  return {
    botId: "bot-planner",
    botName: "Delivery Planner",
    userName: "Planner Lead",
    scope: "isolated",
    threadId: "thread-alpha-1",
    runId: "run-alpha-v1",
    generation: 1,
    conversation: "direct",
    turns: [
      {
        role: "user",
        speaker: "Planner Lead",
        content: "On-hand stock 480 includes 60 frozen units.",
        timestamp: "2026-12-12T09:00:00Z",
      },
      {
        role: "assistant",
        speaker: "Delivery Planner",
        content: "Subtracting 60 frozen units yields 420 available and max 105 units.",
        timestamp: "2026-12-12T09:00:02Z",
      },
    ],
    ...overrides,
  };
}

function makeManufacturingFact(
  objectId: string,
  qty: number,
  perUnit: number,
  stock: number | null,
  capacity: number,
  version = 1,
): InspectionFact {
  return {
    organizationId: "org-alpha",
    spaceId: "space-a",
    objectId,
    ownerId: `owner-${objectId.toLowerCase()}`,
    version,
    occurredAt: "2026-12-12T08:00:00+08:00",
    evidenceRef: `erp-voucher-${objectId}-v${version}`,
    fields: { qty, perUnit, stock, capacity, unit: "units" },
  };
}

function makeRoster(ids: string[]): InspectionObject[] {
  return ids.map((objectId) => ({
    organizationId: "org-alpha",
    spaceId: "space-a",
    objectId,
    ownerId: `owner-${objectId.toLowerCase()}`,
  }));
}

function bridgeProviderToInspectionHindsight(
  provider: HindsightMemoryProvider,
): OptionalExternalMemoryClient {
  return {
    async recordInspectionContext(payload) {
      const result = await provider.save(
        {
          botId: "inspection-observer",
          scope: "shared",
          content: payload.summary,
          source: { kind: "durable" },
        },
        makeContext({
          operationId: `inspection-sync:${payload.snapshotId}`,
          organizationId: payload.organizationId,
          spaceId: payload.spaceId,
          botId: "inspection-observer",
        }),
      );
      if (!result.ok) {
        throw new Error(result.error);
      }
    },
  };
}

describe("K4 Hindsight single-service isolation acceptance suite", () => {
  it("(a) separates memory bank and knowledge bank APIs and strictly isolates by organization, space, and visibility scope", async () => {
    const sim = createStatefulHindsightSimulator();
    const provider = sim.createProvider("k4-iso-v1");
    const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };

    const ctxOrgASpaceA = makeContext({ organizationId: "org-alpha", spaceId: "space-a" });
    const ctxOrgASpaceB = makeContext({ organizationId: "org-alpha", spaceId: "space-b" });
    const ctxOrgBSpaceA = makeContext({ organizationId: "org-beta", spaceId: "space-a" });

    // Write same documentId into 3 isolated knowledge boundaries (space, visibility scope, org).
    const indexA = await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-managers",
        documentId: "policy-delivery-v1",
        text: "Alpha Space A manager-only delivery commitment rule.",
      },
      ctxOrgASpaceA,
    );
    expect(indexA.ok).toBe(true);

    const indexSpaceB = await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-managers",
        documentId: "policy-delivery-v1",
        text: "Alpha Space B completely separate rule.",
      },
      ctxOrgASpaceB,
    );
    expect(indexSpaceB.ok).toBe(true);

    const indexOrgB = await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-managers",
        documentId: "policy-delivery-v1",
        text: "Beta Org rule.",
      },
      ctxOrgBSpaceA,
    );
    expect(indexOrgB.ok).toBe(true);

    // Different visibility scope inside the same org + space cannot read manager-only document.
    const otherScopeRead = await provider.readDocument(
      { ...access, scopeId: "scope-general-members", documentId: "policy-delivery-v1" },
      ctxOrgASpaceA,
    );
    expect(otherScopeRead.ok).toBe(false);

    // Reading the same documentId across Space A, Space B, and Org B returns strictly isolated content.
    const readA = await provider.readDocument(
      { ...access, scopeId: "scope-managers", documentId: "policy-delivery-v1" },
      ctxOrgASpaceA,
    );
    const readB = await provider.readDocument(
      { ...access, scopeId: "scope-managers", documentId: "policy-delivery-v1" },
      ctxOrgASpaceB,
    );
    const readOrgB = await provider.readDocument(
      { ...access, scopeId: "scope-managers", documentId: "policy-delivery-v1" },
      ctxOrgBSpaceA,
    );
    expect(readA.ok && readA.value?.passages[0]?.text).toContain("Alpha Space A");
    expect(readB.ok && readB.value?.passages[0]?.text).toContain("Alpha Space B");
    expect(readOrgB.ok && readOrgB.value?.passages[0]?.text).toContain("Beta Org");
    expect(sim.knowledgeBanks.size).toBe(3);

    // Retain conversation in memory bank for Space A only; Space B recall sees nothing.
    const retained = await provider.retainConversation!(makeConversationRequest(), ctxOrgASpaceA);
    expect(retained.ok).toBe(true);

    const recallSpaceB = await provider.recallWithEvidence(
      {
        ...access,
        botId: "bot-planner",
        scope: "isolated",
        query: "frozen units",
        limit: 5,
        authorizedSources: [],
      },
      ctxOrgASpaceB,
    );
    expect(recallSpaceB).toEqual({ ok: true, value: [] });

    // Verify strict API path separation and zero queries to external recallBanks.
    const kbCalls = sim.calls.filter((c) => c.path.startsWith("/v1/default/knowledge-banks/"));
    const memCalls = sim.calls.filter((c) => c.path.startsWith("/v1/default/banks/rakazo-"));
    expect(kbCalls.length).toBeGreaterThan(0);
    expect(memCalls.length).toBeGreaterThan(0);
    expect(sim.calls.every((c) => !c.path.includes("external-canary-bank"))).toBe(true);
  });

  it("(b) verifies source provenance traceability (evidenceRef / documentId / chunkId / sourceVersion) across memory, knowledge, and inspection", async () => {
    const sim = createStatefulHindsightSimulator();
    const provider = sim.createProvider("k4-prov-v1");
    const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
    const ctx = makeContext();

    const req1 = makeConversationRequest({ threadId: "thread-1", runId: "run-v1" });
    const req2 = makeConversationRequest({
      threadId: "thread-2",
      runId: "run-v2",
      turns: [
        {
          role: "user",
          speaker: "QA Lead",
          content: "Warehouse B has 200 units with 20 reserved.",
          timestamp: "2026-12-12T10:00:00Z",
        },
      ],
    });
    expect((await provider.retainConversation!(req1, ctx)).ok).toBe(true);
    expect((await provider.retainConversation!(req2, ctx)).ok).toBe(true);

    const docId1 = `rakazo-${req1.threadId}-${req1.generation}-${req1.botId}`;
    const docId2 = `rakazo-${req2.threadId}-${req2.generation}-${req2.botId}`;
    const ownBankId = [...sim.memoryBanks.keys()][0]!;
    const storedDoc1 = sim.memoryBanks.get(ownBankId)!.get(docId1)!;
    const storedDoc2 = sim.memoryBanks.get(ownBankId)!.get(docId2)!;

    const authorizedSources: AuthorizedMemorySource[] = [
      { documentId: docId1, chunkId: storedDoc1.chunkId, sourceVersion: req1.runId },
    ];

    // Only doc1 is authorized; doc2 is complete but NOT publicEvidence.
    const partialRecall = await provider.recallWithEvidence(
      {
        ...access,
        botId: ctx.botId!,
        scope: "isolated",
        query: "stock",
        limit: 10,
        authorizedSources,
      },
      ctx,
    );
    expect(partialRecall.ok).toBe(true);
    if (!partialRecall.ok) throw new Error(partialRecall.error);
    const hit1 = partialRecall.value.find((h) => h.documentId === docId1);
    const hit2 = partialRecall.value.find((h) => h.documentId === docId2);
    expect(hit1).toMatchObject({
      evidenceComplete: true,
      publicEvidence: true,
      sources: [{ documentId: docId1, chunkId: storedDoc1.chunkId, sourceVersion: "run-v1" }],
    });
    expect(hit2).toMatchObject({
      evidenceComplete: true,
      publicEvidence: false,
      sources: [{ documentId: docId2, chunkId: storedDoc2.chunkId, sourceVersion: undefined }],
    });

    // Truncated source facts must never be marked evidenceComplete or publicEvidence.
    sim.setTruncatedSourceFacts(true);
    const truncatedRecall = await provider.recallWithEvidence(
      {
        ...access,
        botId: ctx.botId!,
        scope: "isolated",
        query: "stock",
        limit: 10,
        authorizedSources: [
          ...authorizedSources,
          { documentId: docId2, chunkId: storedDoc2.chunkId, sourceVersion: req2.runId },
        ],
      },
      ctx,
    );
    expect(truncatedRecall.ok).toBe(true);
    if (truncatedRecall.ok) {
      expect(truncatedRecall.value.every((h) => !h.evidenceComplete && !h.publicEvidence)).toBe(
        true,
      );
    }
    sim.setTruncatedSourceFacts(false);

    // Knowledge search passages stay publicEvidence: false and trace back to exact document revisions.
    await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-rules",
        documentId: "rule-v1",
        text: "Revision 1: subtract reserved inventory only.",
      },
      ctx,
    );
    await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-rules",
        documentId: "rule-v2",
        text: "Revision 2: subtract reserved and frozen inventory.",
      },
      ctx,
    );
    const searchHits = await provider.searchPassages(
      {
        ...access,
        scopeId: "scope-rules",
        documentIds: ["rule-v2"],
        query: "frozen",
        limit: 5,
      },
      ctx,
    );
    expect(searchHits.ok).toBe(true);
    if (searchHits.ok) {
      expect(searchHits.value).toHaveLength(1);
      expect(searchHits.value[0]).toMatchObject({
        documentId: "rule-v2",
        index: 0,
        publicEvidence: false,
      });
    }
    const originalV1 = await provider.readDocument(
      { ...access, scopeId: "scope-rules", documentId: "rule-v1" },
      ctx,
    );
    expect(originalV1.ok && originalV1.value?.passages[0]?.text).toContain("Revision 1");
  });

  it("(c) tracks async write receipts and guarantees idempotent retries for both memory and knowledge banks", async () => {
    const sim = createStatefulHindsightSimulator();
    sim.setHoldAsyncOperations(true);
    const provider = sim.createProvider("k4-async-v1");
    const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
    const ctx = makeContext();

    // 1. Memory async retain + idempotent retry with identical runId reuses same operationId.
    const turnRequest = makeConversationRequest({ runId: "run-idempotent-1" });
    const firstRetain = await provider.retainConversation!(turnRequest, ctx);
    expect(firstRetain.ok).toBe(true);
    if (!firstRetain.ok) throw new Error(firstRetain.error);
    const firstPending = firstRetain.value.pending!;

    // Operation still pending -> settled must be false.
    expect(await provider.retainedConversationSettled(firstPending, ctx)).toEqual({
      ok: true,
      value: { settled: false },
    });

    // Replaying the exact same runId sends the exact same operation_id and does NOT double-write.
    const retryRetain = await provider.retainConversation!(turnRequest, ctx);
    expect(retryRetain.ok).toBe(true);
    if (retryRetain.ok) {
      expect(retryRetain.value.pending).toBe(firstPending);
    }
    expect(sim.getMemoryWriteExecutionCount()).toBe(1);

    // 2. Knowledge async text & file ingest + status polling + unchanged revision dedup.
    const docRequest = {
      ...access,
      scopeId: "scope-ops",
      documentId: "sop-v1",
      text: "Check stock and capacity before promising delivery.",
    };
    const firstIndex = await provider.indexDocument(docRequest, ctx);
    expect(firstIndex.ok).toBe(true);
    if (!firstIndex.ok) throw new Error(firstIndex.error);
    expect(firstIndex.value.unchanged).toBe(false);
    expect(firstIndex.value.operationId).toBeTruthy();

    const pendingStatus = await provider.readIndexStatus(
      { ...docRequest, operationId: firstIndex.value.operationId },
      ctx,
    );
    expect(pendingStatus).toEqual({
      ok: true,
      value: {
        documentId: "sop-v1",
        status: "processing",
        operationStatus: "pending",
        ready: false,
      },
    });

    // Binary attachment ingest hits /files/ingest with async receipt.
    const fileIndex = await provider.indexDocument(
      {
        ...access,
        scopeId: "scope-ops",
        documentId: "qc-attachment-v1",
        file: {
          name: "qc-report.txt",
          mimeType: "text/plain",
          content: new TextEncoder().encode("QC frozen 7 units pending re-inspection."),
        },
      },
      ctx,
    );
    expect(fileIndex.ok && fileIndex.value.operationId).toBeTruthy();

    // Settle all async background tasks -> both memory and knowledge become settled / ready.
    sim.settleAllOperations();
    expect(await provider.retainedConversationSettled(firstPending, ctx)).toEqual({
      ok: true,
      value: { settled: true },
    });
    const readyStatus = await provider.readIndexStatus(
      { ...docRequest, operationId: firstIndex.value.operationId },
      ctx,
    );
    expect(readyStatus).toEqual({
      ok: true,
      value: {
        documentId: "sop-v1",
        status: "ready",
        operationStatus: "completed",
        ready: true,
      },
    });

    // Re-indexing unchanged document reconciles idempotently without starting a new job.
    const unchangedIndex = await provider.indexDocument(docRequest, ctx);
    expect(unchangedIndex).toEqual({
      ok: true,
      value: { documentId: "sop-v1", operationId: undefined, unchanged: true },
    });
    expect(sim.getKnowledgeWriteExecutionCount()).toBe(2);
  });

  it("(d) enforces authorization revocation, deletion non-recall, and historical isolation", async () => {
    const sim = createStatefulHindsightSimulator();
    const provider = sim.createProvider("k4-revoke-v1");
    const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
    const ctxSpaceA = makeContext({ spaceId: "space-a" });
    const ctxSpaceB = makeContext({ spaceId: "space-b" });

    // 1. Unauthorized requests are blocked locally with 0 network calls.
    const beforeCalls = sim.calls.length;
    expect(
      (
        await provider.indexDocument(
          {
            ...access,
            authorized: false,
            scopeId: "scope-1",
            documentId: "doc-1",
            text: "Blocked",
          },
          ctxSpaceA,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await provider.recallWithEvidence(
          {
            ...access,
            connectionIdentity: "stale-connection-id",
            botId: ctxSpaceA.botId!,
            scope: "isolated",
            query: "anything",
            limit: 5,
          },
          ctxSpaceA,
        )
      ).ok,
    ).toBe(false);
    expect(sim.calls.length).toBe(beforeCalls);

    // 2. Retain 2 conversations in Space A; purge thread-1 and verify only thread-2 remains recallable.
    const reqKeep = makeConversationRequest({ threadId: "thread-keep", runId: "run-keep" });
    const reqPurge = makeConversationRequest({ threadId: "thread-purge", runId: "run-purge" });
    expect((await provider.retainConversation!(reqKeep, ctxSpaceA)).ok).toBe(true);
    expect((await provider.retainConversation!(reqPurge, ctxSpaceA)).ok).toBe(true);

    const purgeResult = await provider.purgeHistory(
      { botId: ctxSpaceA.botId!, threadId: "thread-purge", generations: [1] },
      ctxSpaceA,
    );
    expect(purgeResult.ok).toBe(true);

    const afterPurgeRecall = await provider.recallWithEvidence(
      {
        ...access,
        botId: ctxSpaceA.botId!,
        scope: "isolated",
        query: "frozen",
        limit: 10,
      },
      ctxSpaceA,
    );
    expect(afterPurgeRecall.ok).toBe(true);
    if (afterPurgeRecall.ok) {
      expect(afterPurgeRecall.value.some((h) => h.documentId?.includes("thread-purge"))).toBe(
        false,
      );
      expect(afterPurgeRecall.value.some((h) => h.documentId?.includes("thread-keep"))).toBe(true);
    }

    // 3. Index same documentId in Space A (with in-flight op) and Space B; delete Space A doc.
    sim.setHoldAsyncOperations(true);
    const docA = {
      ...access,
      scopeId: "scope-1",
      documentId: "shared-doc-id",
      text: "Space A doc",
    };
    const docB = {
      ...access,
      scopeId: "scope-1",
      documentId: "shared-doc-id",
      text: "Space B doc",
    };
    const receiptA = await provider.indexDocument(docA, ctxSpaceA);
    expect(receiptA.ok).toBe(true);
    sim.setHoldAsyncOperations(false);
    expect((await provider.indexDocument(docB, ctxSpaceB)).ok).toBe(true);

    // Cancel race with 409 still deletes index cleanly and marks storageRemovalVerified: false.
    sim.setCancelRaceConflict(true);
    const removedA = await provider.removeDocument(
      { ...docA, operationId: receiptA.ok ? receiptA.value.operationId : undefined },
      ctxSpaceA,
    );
    expect(removedA).toEqual({
      ok: true,
      value: {
        documentId: "shared-doc-id",
        operationStatus: "completed",
        indexRemoved: true,
        storageRemovalVerified: false,
      },
    });
    expect(await provider.readDocument(docA, ctxSpaceA)).toEqual({ ok: true, value: null });
    expect(
      await provider.searchPassages(
        { ...docA, documentIds: ["shared-doc-id"], query: "Space A", limit: 5 },
        ctxSpaceA,
      ),
    ).toEqual({ ok: true, value: [] });
    // Late receipt check cannot reinstate deleted document.
    expect(
      await provider.readIndexStatus(
        { ...docA, operationId: receiptA.ok ? receiptA.value.operationId : undefined },
        ctxSpaceA,
      ),
    ).toMatchObject({ ok: true, value: { status: "not_found", ready: false } });

    // Space B document remains completely unaffected.
    const readB = await provider.readDocument(docB, ctxSpaceB);
    expect(readB.ok && readB.value?.passages[0]?.text).toBe("Space B doc");
  });

  it("(e) recovers cleanly across service restarts without losing receipts or duplicating inspection tickets", async () => {
    const sim = createStatefulHindsightSimulator();
    sim.setHoldAsyncOperations(true);

    // Process instance #1
    const providerBeforeRestart = sim.createProvider("k4-restart-v1");
    const access = {
      authorized: true,
      connectionIdentity: providerBeforeRestart.connectionIdentity!,
    };
    const ctx = makeContext();

    const docReq = {
      ...access,
      scopeId: "scope-restart",
      documentId: "restart-guide-v1",
      text: "Post-restart persisted delivery rule.",
    };
    const indexReceipt = await providerBeforeRestart.indexDocument(docReq, ctx);
    expect(indexReceipt.ok).toBe(true);
    if (!indexReceipt.ok) throw new Error(indexReceipt.error);
    const pendingDocOp = indexReceipt.value.operationId!;

    const memReceipt = await providerBeforeRestart.retainConversation!(
      makeConversationRequest({ threadId: "thread-restart", runId: "run-restart-1" }),
      ctx,
    );
    expect(memReceipt.ok).toBe(true);
    if (!memReceipt.ok) throw new Error(memReceipt.error);
    const pendingMem = memReceipt.value.pending!;

    // Persisted repositories shared across API process restart
    const inspectionRepo = createInMemoryInspectionRepository();
    const remediationRepo = createInMemoryRemediationRepository();
    const createdTickets: CreateRemediationTicketInput[] = [];

    const buildRemediationService = (provider: HindsightMemoryProvider) => {
      const inspectionService = createInspectionService({
        repository: inspectionRepo,
        now: () => "2026-12-12T12:00:00+08:00",
      });
      return createRemediationService({
        repository: remediationRepo,
        inspectionService,
        createTicket: async (input) => {
          createdTickets.push(input);
          return { ticketId: `TKT-${createdTickets.length}` };
        },
        externalMemory: bridgeProviderToInspectionHindsight(provider),
        now: () => "2026-12-12T12:00:00+08:00",
      });
    };

    const serviceBeforeRestart = buildRemediationService(providerBeforeRestart);
    await serviceBeforeRestart.registerBusinessSource({
      id: "src-mfg-restart",
      organizationId: "org-alpha",
      spaceIds: ["space-a"],
      source: "manufacturing",
      name: "ERP Production Source",
      connectorKind: "erp_ledger",
      credentialRef: "vault:org-alpha:erp-ro-v1",
      timeZone: "Asia/Shanghai",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "owner-1",
    });

    const scope: InspectionScope = {
      organizationId: "org-alpha",
      spaceIds: ["space-a"],
      revision: 1,
      canDrill: true,
    };
    const policy = {
      slaMinutes: 120,
      escalationStepMinutes: 60,
      fallbackOwnerId: "ops-fallback",
      escalationOwnerId: "director-1",
      recurrenceThreshold: 2,
    };
    const facts = [
      makeManufacturingFact("ORD-1", 120, 4, 450, 130),
      makeManufacturingFact("ORD-2", 80, 2, 160, 80),
    ];
    const roster = makeRoster(["ORD-1", "ORD-2"]);

    const firstPass = await serviceBeforeRestart.triggerInspection({
      sourceId: "src-mfg-restart",
      scope,
      trigger: "calendar",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: facts,
      roster,
      policy,
    });
    expect(firstPass.memorySync).toEqual({ status: "synced" });
    expect(createdTickets.length).toBeGreaterThan(0);
    const initialTicketCount = createdTickets.length;

    // Background tasks finish while Rakazo process restarts.
    sim.settleAllOperations();

    // Process instance #2 (fresh provider & fresh service instances against persisted stores)
    const providerAfterRestart = sim.createProvider("k4-restart-v1");
    expect(providerAfterRestart.connectionIdentity).toBe(access.connectionIdentity);

    expect(
      await providerAfterRestart.readIndexStatus({ ...docReq, operationId: pendingDocOp }, ctx),
    ).toMatchObject({
      ok: true,
      value: { status: "ready", operationStatus: "completed", ready: true },
    });
    expect(await providerAfterRestart.readDocument(docReq, ctx)).toMatchObject({
      ok: true,
      value: { documentId: "restart-guide-v1", passages: [{ text: docReq.text }] },
    });
    expect(await providerAfterRestart.retainedConversationSettled(pendingMem, ctx)).toEqual({
      ok: true,
      value: { settled: true },
    });

    const serviceAfterRestart = buildRemediationService(providerAfterRestart);
    const secondPass = await serviceAfterRestart.triggerInspection({
      sourceId: "src-mfg-restart",
      scope,
      trigger: "event",
      asOf: "2026-12-12T12:05:00+08:00",
      rawFacts: facts,
      roster,
      policy,
    });
    expect(secondPass.memorySync).toEqual({ status: "synced" });
    // Same unresolved finding does NOT create duplicate remediation tickets after restart.
    expect(createdTickets.length).toBe(initialTicketCount);
    expect(secondPass.createdCases).toHaveLength(0);
    expect(
      await serviceAfterRestart.getHistoricalSnapshot({
        snapshotId: firstPass.snapshotId,
        scope,
      }),
    ).toMatchObject({ id: firstPass.snapshotId });
  });

  it("(f) degrades gracefully when Hindsight is unreachable, times out, or returns HTTP errors without interrupting confirmed business inspections", async () => {
    const sim = createStatefulHindsightSimulator();
    const provider = sim.createProvider("k4-degrade-v1");
    const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
    const ctx = makeContext();

    const inspectionRepo = createInMemoryInspectionRepository();
    const inspectionService = createInspectionService({
      repository: inspectionRepo,
      now: () => "2026-12-12T12:00:00+08:00",
    });
    const remediationRepo = createInMemoryRemediationRepository();
    const createdTickets: CreateRemediationTicketInput[] = [];
    const notifications: NotificationPlan[] = [];

    const service = createRemediationService({
      repository: remediationRepo,
      inspectionService,
      createTicket: async (input) => {
        createdTickets.push(input);
        return { ticketId: `TKT-${createdTickets.length}` };
      },
      notify: async (notification) => {
        notifications.push(notification);
      },
      externalMemory: bridgeProviderToInspectionHindsight(provider),
      now: () => "2026-12-12T12:00:00+08:00",
    });

    await service.registerBusinessSource({
      id: "src-mfg-degrade",
      organizationId: "org-alpha",
      spaceIds: ["space-a"],
      source: "manufacturing",
      name: "Confirmed ERP Ledger",
      connectorKind: "erp_ledger",
      credentialRef: "vault:org-alpha:erp-ro-v2",
      timeZone: "Asia/Shanghai",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "owner-1",
    });

    const scope: InspectionScope = {
      organizationId: "org-alpha",
      spaceIds: ["space-a"],
      revision: 1,
      canDrill: true,
    };
    const policy = {
      slaMinutes: 120,
      escalationStepMinutes: 60,
      fallbackOwnerId: "ops-fallback",
      escalationOwnerId: "director-1",
      recurrenceThreshold: 2,
    };
    const constrainedFacts = [
      makeManufacturingFact("ORD-A", 120, 4, 450, 130, 1),
      makeManufacturingFact("ORD-B", 80, 2, 160, 80, 1),
      makeManufacturingFact("ORD-C", 50, 4, 220, 45, 1),
      makeManufacturingFact("ORD-D", 50, 4, 200, 60, 1),
    ];
    const roster = makeRoster(["ORD-A", "ORD-B", "ORD-C", "ORD-D"]);

    // 1. Unreachable (ECONNREFUSED) -> primary inspection succeeds, Hindsight explicitly degraded.
    sim.setFault({ kind: "unreachable", message: "connect ECONNREFUSED 127.0.0.1:8888" });
    const offlineDoc = await provider.readDocument(
      { ...access, scopeId: "scope-1", documentId: "doc-offline" },
      ctx,
    );
    expect(offlineDoc.ok).toBe(false);

    const unreachableInspection = await service.triggerInspection({
      sourceId: "src-mfg-degrade",
      scope,
      trigger: "calendar",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: constrainedFacts,
      roster,
      policy,
    });
    expect(unreachableInspection.snapshot.connected).toBe(true);
    expect(unreachableInspection.findings.length).toBeGreaterThan(0);
    expect(unreachableInspection.createdCases.length).toBeGreaterThan(0);
    expect(notifications.length).toBeGreaterThan(0);
    expect(unreachableInspection.memorySync.status).toBe("degraded");
    expect(unreachableInspection.memorySync.reason).toContain("unreachable");

    // Drill-down on confirmed business metrics works completely offline from Hindsight.
    const firstMetric = unreachableInspection.snapshot.cards[0]!;
    const drilled = await inspectionService.drillSnapshotMetric({
      snapshotId: unreachableInspection.snapshotId,
      metricKey: firstMetric.key,
      scope,
    });
    expect(drilled.rows.length).toBeGreaterThan(0);

    // 2. Timeout -> inspection still succeeds and reports degraded status.
    sim.setFault({ kind: "timeout" });
    const timeoutInspection = await service.triggerInspection({
      sourceId: "src-mfg-degrade",
      scope,
      trigger: "event",
      asOf: "2026-12-12T12:10:00+08:00",
      rawFacts: constrainedFacts,
      roster,
      policy,
    });
    expect(timeoutInspection.snapshot.revision).toBe(2);
    expect(timeoutInspection.memorySync.status).toBe("degraded");
    expect(timeoutInspection.memorySync.reason).toContain("timed out");

    // 3. HTTP 503 error -> submit remediation & verify/close case still succeed with degraded status.
    sim.setFault({ kind: "http_error", status: 503 });
    const targetCase = unreachableInspection.createdCases[0]!;
    await service.submitRemediation({
      caseId: targetCase.id,
      scope,
      submittedBy: targetCase.ownerId,
      summary: "Replenished footpad stock and expanded line capacity.",
      evidenceRefs: ["erp-receipt-replenish-001"],
    });
    const resolvedFacts = [
      makeManufacturingFact("ORD-A", 120, 4, 520, 140, 2),
      makeManufacturingFact("ORD-B", 80, 2, 200, 100, 2),
      makeManufacturingFact("ORD-C", 50, 4, 220, 60, 2),
      makeManufacturingFact("ORD-D", 50, 4, 220, 60, 2),
    ];
    const closedOffline = await service.verifyAndCloseCase({
      caseId: targetCase.id,
      scope,
      verifiedBy: "qa-independent-reviewer",
      requireIndependentReviewer: true,
      recompute: {
        sourceId: "src-mfg-degrade",
        asOf: "2026-12-12T12:20:00+08:00",
        rawFacts: resolvedFacts,
        roster,
      },
    });
    expect(closedOffline.closedCase.status).toBe("closed");
    expect(closedOffline.resolvedFinding.status).toBe("resolved");
    expect(closedOffline.memorySync.status).toBe("degraded");
    expect(closedOffline.memorySync.reason).toContain("503");

    // 4. HTTP 401 unauthorized -> provider flags accountRefused and degrades cleanly.
    sim.setFault({ kind: "http_error", status: 401 });
    const authFailedRecall = await provider.recallWithEvidence(
      { ...access, botId: ctx.botId!, scope: "isolated", query: "stock", limit: 5 },
      ctx,
    );
    expect(authFailedRecall).toMatchObject({ ok: false, accountRefused: true });

    // 5. Recovery -> once Hindsight returns, sync transitions back to "synced".
    sim.setFault({ kind: "none" });
    const recoveredPass = await service.triggerInspection({
      sourceId: "src-mfg-degrade",
      scope,
      trigger: "calendar",
      asOf: "2026-12-12T12:30:00+08:00",
      rawFacts: resolvedFacts,
      roster,
      policy,
    });
    expect(recoveredPass.memorySync).toEqual({ status: "synced" });
  });
});
