import { randomUUID } from "node:crypto";
import type { SemanticMemoryConversationRequest } from "@rakazo/adapter-kit";
import { pollUntil } from "@rakazo/core";
import { expect, it } from "vitest";
import { z } from "zod";
import { deleteHindsightDocument, hindsightOperationStatus } from "./hindsight-client.js";
import type { LocalHindsight } from "./hindsight-local.test-support.js";
import { localHindsight, value } from "./hindsight-local.test-support.js";
import type {
  AuthorizedMemorySource,
  DocumentIndexRequest,
  IndexDocumentRequest,
} from "./knowledge-memory.js";

async function retain(fixture: LocalHindsight, question: string, outcome: string) {
  const { context, connection, provider, memory, chunks } = fixture;
  const { botId, signal } = context;
  const request: SemanticMemoryConversationRequest = {
    botId,
    botName: "齐套助手",
    userName: "合成计划员",
    scope: "isolated",
    threadId: randomUUID(),
    runId: randomUUID(),
    generation: 1,
    conversation: "direct",
    turns: [
      { role: "user", speaker: "合成计划员", content: question, timestamp: "2026-12-01T08:00:00Z" },
      {
        role: "assistant",
        speaker: "齐套助手",
        content: outcome,
        timestamp: "2026-12-01T08:00:01Z",
      },
    ],
  };
  const { pending } = value(await provider.retainConversation!(request, context));
  const [{ operationId }] = z
    .tuple([z.object({ bank: z.literal(memory), operationId: z.uuid() })])
    .parse(JSON.parse(pending!));
  await pollUntil(
    async () => {
      const status = value(await hindsightOperationStatus(connection, memory, operationId, signal));
      expect(["pending", "processing", "completed"]).toContain(status);
      return status === "completed";
    },
    { intervalMs: 400, timeoutMs: 30_000, signal, waitingFor: "会话处理成功" },
  );
  expect(value(await provider.retainedConversationSettled(pending!, context)).settled).toBe(true);
  const documentId = `rakazo-${request.threadId}-1-${botId}`;
  // Resolve the source from the retained document, independently of the recall response.
  const chunk = await chunks(documentId);
  expect(chunk.chunk_text).toContain(question);
  expect(chunk.chunk_text).toContain(outcome);
  return { documentId, chunkId: chunk.chunk_id, sourceVersion: request.runId };
}

async function verifyMemory(fixture: LocalHindsight) {
  const { access, provider, connection, memory, context } = fixture;
  const first = await retain(
    fixture,
    "青松仓库存一百二十件，预留八件，能承诺多少件？",
    "已扣除预留，青松仓可承诺一百一十二件。",
  );
  const second = await retain(
    fixture,
    "白桦仓有一百二十件，预留八件，质检冻结七件，能承诺多少件？",
    "扣除预留和质检冻结后，白桦仓可承诺一百零五件。",
  );
  expect(first.documentId).not.toBe(second.documentId);
  const recall = async (query: string, authorizedSources: AuthorizedMemorySource[]) => {
    const before = fixture.requestCount();
    const hits = value(
      await provider.recallWithEvidence(
        {
          ...access,
          botId: context.botId,
          scope: "isolated",
          query,
          limit: 10,
          authorizedSources,
        },
        context,
      ),
    );
    expect(fixture.requestCount() - before).toBe(1);
    return hits;
  };
  const query = "白桦仓扣除质检冻结后可承诺多少件？";
  const before = fixture.requestCount();
  expect(
    (
      await provider.recallWithEvidence(
        {
          ...access,
          authorized: false,
          botId: context.botId,
          scope: "isolated",
          query,
          limit: 10,
        },
        context,
      )
    ).ok,
  ).toBe(false);
  expect(fixture.requestCount()).toBe(before);
  const limited = await recall(query, [first]);
  expect(limited.find((hit) => hit.documentId === second.documentId)).toMatchObject({
    evidenceComplete: true,
    publicEvidence: false,
    chunkId: second.chunkId,
  });
  expect(limited.every((hit) => !hit.publicEvidence || hit.documentId === first.documentId)).toBe(
    true,
  );
  for (const [source, question] of [
    [first, "青松仓扣除预留后的可承诺数量"],
    [second, query],
  ] as const) {
    const hits = await recall(question, [first, second]);
    const hit = hits.find((entry) => entry.documentId === source.documentId);
    expect(hit).toMatchObject({
      type: "world",
      evidenceComplete: true,
      publicEvidence: true,
      sourceFactsTruncated: false,
      sources: [source],
    });
  }
  const revoked = await recall(query, []);
  expect(revoked.length).toBeGreaterThan(0);
  expect(revoked.every((hit) => !hit.publicEvidence)).toBe(true);
  value(await deleteHindsightDocument(connection, memory, second.documentId, context.signal));
  const remaining = await recall("青松仓和白桦仓的可承诺数量", [first, second]);
  expect(remaining.some((hit) => hit.documentId === first.documentId)).toBe(true);
  expect(remaining.some((hit) => hit.documentId === second.documentId)).toBe(false);
}

async function index(
  fixture: LocalHindsight,
  input: IndexDocumentRequest,
  context = fixture.context,
) {
  const { provider } = fixture;
  const receipt = value(await provider.indexDocument(input, context));
  expect(receipt).toMatchObject({
    documentId: input.documentId,
    unchanged: false,
    operationId: expect.any(String),
  });
  const request: DocumentIndexRequest = {
    ...fixture.knowledge,
    documentId: receipt.documentId,
    operationId: receipt.operationId,
  };
  await pollUntil(
    async () => {
      const status = value(await provider.readIndexStatus(request, context));
      expect(["pending", "processing", "completed"]).toContain(status.operationStatus);
      expect(status.status).not.toBe("failed");
      if (!status.ready) return false;
      expect(status).toMatchObject({ status: "ready", operationStatus: "completed" });
      return true;
    },
    {
      intervalMs: 400,
      timeoutMs: 35_000,
      signal: context.signal,
      waitingFor: "文档及其处理回执均就绪",
    },
  );
  const document = value(await provider.readDocument(request, context));
  expect(document).toMatchObject({ status: "ready", documentId: input.documentId });
  const text = input.file ? new TextDecoder().decode(input.file.content) : input.text;
  expect(document!.passages.some((passage) => passage.text?.includes(text))).toBe(true);
  return request;
}

async function verifyKnowledge(fixture: LocalHindsight) {
  const { context, otherSpace, knowledge, provider, requestCount } = fixture;
  const original = {
    ...knowledge,
    documentId: randomUUID(),
    filename: "齐套制度.txt",
    text: "初版齐套制度规定，可承诺数量扣除预留库存。",
  };
  const revised = {
    ...original,
    documentId: randomUUID(),
    text: "修订版齐套制度规定，可承诺数量同时扣除预留库存和质检冻结数量。",
  };
  const attachment = {
    ...knowledge,
    documentId: randomUUID(),
    file: {
      name: "质检记录.txt",
      mimeType: "text/plain",
      content: new TextEncoder().encode("白桦仓质检记录确认，冻结七件，复检前禁止交付。"),
    },
  };
  const before = requestCount();
  expect((await provider.indexDocument({ ...original, authorized: false }, context)).ok).toBe(
    false,
  );
  expect(
    (await provider.indexDocument({ ...original, connectionIdentity: randomUUID() }, context)).ok,
  ).toBe(false);
  expect(requestCount()).toBe(before);

  const old = await index(fixture, original);
  expect(value(await provider.indexDocument(original, context))).toMatchObject({
    documentId: original.documentId,
    unchanged: true,
    operationId: undefined,
  });
  const current = await index(fixture, revised);
  const file = await index(fixture, attachment);
  expect(value(await provider.readDocument(old, context))?.passages[0]?.text).toContain(
    original.text,
  );

  const query = "白桦仓质检冻结数量如何影响可承诺数量？";
  async function search(documentId: string) {
    const hits = value(
      await provider.searchPassages(
        {
          ...knowledge,
          documentIds: [documentId],
          query,
          limit: 4,
        },
        context,
      ),
    );
    expect(hits.length).toBeGreaterThan(0);
    const document = value(await provider.readDocument({ ...knowledge, documentId }, context));
    for (const hit of hits) {
      expect(hit).toMatchObject({ documentId, publicEvidence: false });
      expect(
        document?.passages.some((p) => p.index === hit.index && p.documentId === hit.documentId),
      ).toBe(true);
    }
  }
  await search(current.documentId);
  await search(file.documentId);

  // Identical document identifiers in two real, separately scoped knowledge banks.
  expect(value(await provider.readDocument(revised, otherSpace))).toBeNull();
  const sibling = { ...revised, text: "银杏仓仅按复检单放行，待主管确认。" };
  await index(fixture, sibling, otherSpace);
  const siblingRead = value(await provider.readDocument(revised, otherSpace));
  expect(siblingRead?.passages[0]?.text).toContain(sibling.text);
  const requests = requestCount();
  expect((await provider.removeDocument({ ...current, authorized: false }, context)).ok).toBe(
    false,
  );
  expect(requestCount()).toBe(requests);

  // Drop the transport locally, never stop the shared service. Recover the same
  // version using the original receipt and a fresh instance of the saved connection.
  fixture.disconnect();
  expect((await provider.readIndexStatus(current, context)).ok).toBe(false);
  fixture.reconnect();
  const resumed = fixture.connect();
  expect(value(await resumed.readIndexStatus(current, context)).ready).toBe(true);
  expect(value(await resumed.readDocument(current, context))?.passages[0]?.text).toContain(
    revised.text,
  );
  for (const request of [old, file, current]) {
    expect(value(await resumed.removeDocument(request, context))).toMatchObject({
      documentId: request.documentId,
      indexRemoved: true,
      storageRemovalVerified: false,
    });
    expect(value(await resumed.readDocument(request, context))).toBeNull();
    // A late receipt for the completed ingestion cannot reinstate a withdrawn revision.
    const late = await resumed.readIndexStatus(request, context);
    if (late.ok) expect(late.value).toMatchObject({ status: "not_found", ready: false });
    else expect(late.error).toContain("404");
    expect(
      value(
        await resumed.searchPassages(
          {
            ...knowledge,
            documentIds: [request.documentId],
            query,
            limit: 4,
          },
          context,
        ),
      ),
    ).toEqual([]);
  }
  expect(value(await resumed.readDocument(revised, otherSpace))).toEqual(siblingRead);
}

it.skipIf(process.env.VERIFY_HINDSIGHT_LOCAL !== "1")(
  "同一条本地连接分别验证合成会话证据、知识修订、附件、空间隔离和撤回",
  async () => {
    const fixture = await localHindsight();
    try {
      await verifyMemory(fixture);
      await verifyKnowledge(fixture);
    } finally {
      await fixture.cleanup();
    }
  },
  180_000,
);
