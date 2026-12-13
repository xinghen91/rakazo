import { createHash } from "node:crypto";
import type { AdapterContext } from "@rakazo/adapter-kit";
import { ARTIFACT_NAME_MAX_LENGTH, ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import { byteLength, isRecord } from "@rakazo/core";
import { z } from "zod";
import type { HindsightConnectionConfig, HindsightResponse } from "./hindsight-client.js";
import { hindsightRequest, INVALID } from "./hindsight-client.js";
import type {
  DocumentIndexReceipt,
  DocumentIndexRequest,
  DocumentIndexStatus,
  DocumentRemoval,
  IndexDocumentRequest,
  IndexOperationStatus,
  KnowledgeAccess,
  KnowledgeDocument,
  KnowledgePassage,
  PassageHit,
  SearchPassagesRequest,
} from "./knowledge-memory.js";

const ROOT = "/v1/default/knowledge-banks";
const invalid = { ok: false, error: INVALID } as const;
const invalidDocument = { ok: false, error: "Invalid knowledge document." } as const;
const documentIdSchema = z
  .string()
  .max(256)
  .regex(/^[\p{L}\p{N}_:-][\p{L}\p{N}_.:-]*$/u);
const filenameSchema = z
  .string()
  .min(1)
  .max(ARTIFACT_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}/\\]+$/u)
  .refine((name) => {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed !== "." && trimmed !== "..";
  });
const receiptSchema = z.object({
  document_ids: z.array(z.string()).length(1),
  operation_ids: z.array(z.uuid()).max(1),
  unchanged_document_ids: z.array(z.string()).max(1).default([]),
});
const operationSchema = z.object({
  operation_id: z.uuid(),
  operation_type: z.literal("knowledge_ingest").nullish(),
  status: z.enum(["pending", "processing", "completed", "failed", "cancelled", "not_found"]),
  result_metadata: z.object({ document_ids: z.array(z.string()).optional() }).nullish(),
});
const passageSchema = z.object({
  index: z.int().nonnegative(),
  media_type: z.enum(["text", "document", "image", "audio", "video"]),
  text: z.string().nullish(),
  page: z.int().positive().nullish(),
  start_ms: z.int().nonnegative().nullish(),
  end_ms: z.int().nonnegative().nullish(),
});
const documentSchema = z.object({
  document_id: z.string(),
  filename: z.string().nullish(),
  status: z.enum(["pending", "processing", "ready", "failed"]),
  passage_count: z.int().nonnegative(),
  passages: z.array(passageSchema),
});
const searchSchema = z.object({
  results: z.array(passageSchema.extend({ document_id: z.string() })),
});

function passage(documentId: string, item: z.infer<typeof passageSchema>): KnowledgePassage {
  return {
    documentId,
    index: item.index,
    mediaType: item.media_type,
    text: item.text ?? undefined,
    page: item.page ?? undefined,
    startMs: item.start_ms ?? undefined,
    endMs: item.end_ms ?? undefined,
  };
}

function ingestBody(request: IndexDocumentRequest): FormData | object | undefined {
  const document_id = request.documentId;
  if (request.file) {
    const { name, content, mimeType } = request.file;
    if (
      request.text !== undefined ||
      !filenameSchema.safeParse(name).success ||
      !(content instanceof Uint8Array) ||
      !content.byteLength ||
      content.byteLength > ATTACHMENT_MAX_BYTES
    ) {
      return;
    }
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(content)], { type: mimeType }), name);
    form.append("request", JSON.stringify({ files: [{ document_id }] }));
    return form;
  }
  const { text, filename } = request;
  if (
    typeof text !== "string" ||
    !text.trim() ||
    byteLength(text) > ATTACHMENT_MAX_BYTES ||
    (filename !== undefined && !filenameSchema.safeParse(filename).success)
  ) {
    return;
  }
  return { items: [{ document_id, text, filename }], async: true };
}

interface IndexOperation {
  status: IndexOperationStatus;
  singleDocument: boolean;
}

function running(operation?: IndexOperation): boolean {
  return operation?.status === "pending" || operation?.status === "processing";
}

export class HindsightKnowledgeBank {
  private readonly bank: string;
  private readonly path: string;

  constructor(
    private readonly connection: HindsightConnectionConfig,
    private readonly signal: AbortSignal,
    { spaceId, organizationId }: AdapterContext,
    { scopeId, connectionIdentity }: KnowledgeAccess & { scopeId: string },
  ) {
    const scope = JSON.stringify([connectionIdentity, organizationId, spaceId, scopeId]);
    this.bank = `rakazo-kb-${createHash("sha256").update(scope).digest("hex")}`;
    this.path = `${ROOT}/${this.bank}`;
  }

  private request(path: string, method: "GET" | "POST" | "DELETE" = "GET", body?: unknown) {
    return hindsightRequest(this.connection, path, body, {
      method,
      signal: this.signal,
      readJson: true,
      reportStatus: true,
    });
  }

  async index(request: IndexDocumentRequest): Promise<HindsightResponse<DocumentIndexReceipt>> {
    const { documentId } = request;
    if (!documentIdSchema.safeParse(documentId).success) return invalidDocument;
    const body = ingestBody(request);
    if (!body) return invalidDocument;
    const created = await this.request(ROOT, "POST", { bank_id: this.bank });
    if (!created.ok) return created;
    if (!isRecord(created.value) || created.value.bank_id !== this.bank) return invalid;
    const route = body instanceof FormData ? "/files/ingest" : "/ingest";
    const result = await this.request(this.path + route, "POST", body);
    if (!result.ok) return result;
    const parsed = receiptSchema.safeParse(result.value);
    if (!parsed.success || parsed.data.document_ids[0] !== documentId) return invalid;
    const [operationId] = parsed.data.operation_ids;
    const [unchangedId] = parsed.data.unchanged_document_ids;
    if (operationId ? unchangedId !== undefined : unchangedId !== documentId) return invalid;
    return { ok: true, value: { documentId, operationId, unchanged: !operationId } };
  }

  async read(documentId: string): Promise<HindsightResponse<KnowledgeDocument | null>> {
    if (!documentIdSchema.safeParse(documentId).success) return invalidDocument;
    const result = await this.request(`${this.path}/documents/${encodeURIComponent(documentId)}`);
    if (!result.ok) {
      if (result.status !== 404) return result;
      const bank = await this.request(this.path);
      if (!bank.ok) return bank;
      return isRecord(bank.value) && bank.value.bank_id === this.bank
        ? { ok: true, value: null }
        : invalid;
    }
    const parsed = documentSchema.safeParse(result.value);
    if (!parsed.success || parsed.data.document_id !== documentId) return invalid;
    const { status, filename, passages, passage_count } = parsed.data;
    if (
      status === "ready" &&
      (passage_count !== passages.length ||
        new Set(passages.map((item) => item.index)).size !== passage_count)
    ) {
      return invalid;
    }
    return {
      ok: true,
      value: {
        documentId,
        status,
        filename: filename ?? undefined,
        passages: status === "ready" ? passages.map((item) => passage(documentId, item)) : [],
      },
    };
  }

  private async operation({
    documentId,
    operationId,
  }: DocumentIndexRequest): Promise<HindsightResponse<IndexOperation | undefined>> {
    if (!documentIdSchema.safeParse(documentId).success) return invalidDocument;
    if (operationId === undefined) return { ok: true, value: undefined };
    if (!z.uuid().safeParse(operationId).success) return invalidDocument;
    const result = await this.request(`${this.path}/operations/${operationId}`);
    if (!result.ok) return result;
    const parsed = operationSchema.safeParse(result.value);
    if (!parsed.success || parsed.data.operation_id !== operationId) return invalid;
    const ids = parsed.data.result_metadata?.document_ids;
    if (ids && !ids.includes(documentId)) return invalid;
    const singleDocument = ids?.length === 1 && parsed.data.operation_type === "knowledge_ingest";
    return { ok: true, value: { status: parsed.data.status, singleDocument } };
  }

  async status(request: DocumentIndexRequest): Promise<HindsightResponse<DocumentIndexStatus>> {
    const operation = await this.operation(request);
    if (!operation.ok) return operation;
    const document = await this.read(request.documentId);
    if (!document.ok) return document;
    const status = document.value?.status ?? "not_found";
    const operationStatus = operation.value?.status;
    return {
      ok: true,
      value: {
        documentId: request.documentId,
        status,
        operationStatus,
        ready:
          status === "ready" &&
          !!document.value?.passages.length &&
          (operationStatus === undefined || operationStatus === "completed"),
      },
    };
  }

  async search(
    { documentIds, query, limit }: SearchPassagesRequest,
    budget: string,
    maxTokens: number,
  ): Promise<HindsightResponse<PassageHit[]>> {
    if (
      !Array.isArray(documentIds) ||
      !documentIds.every((id) => documentIdSchema.safeParse(id).success)
    ) {
      return invalidDocument;
    }
    const allowed = new Set(documentIds);
    if (!allowed.size || !query) return { ok: true, value: [] };
    const result = await this.request(`${this.path}/search`, "POST", {
      query,
      document_ids: [...allowed],
      budget,
      max_tokens: maxTokens,
    });
    if (!result.ok) return result;
    const parsed = searchSchema.safeParse(result.value);
    if (!parsed.success) return invalid;
    const hits = parsed.data.results.filter((item) => allowed.has(item.document_id));
    return {
      ok: true,
      value: hits.slice(0, limit).map((item) => ({
        ...passage(item.document_id, item),
        publicEvidence: false,
      })),
    };
  }

  async remove(request: DocumentIndexRequest): Promise<HindsightResponse<DocumentRemoval>> {
    const { documentId, operationId } = request;
    let operation = await this.operation(request);
    if (!operation.ok) return operation;
    if (operation.value?.singleDocument && running(operation.value)) {
      const cancel = await this.request(`${this.path}/operations/${operationId}`, "DELETE");
      if (!cancel.ok && cancel.status !== 409) return cancel;
      if (
        cancel.ok &&
        (!isRecord(cancel.value) ||
          cancel.value.operation_id !== operationId ||
          cancel.value.success !== true)
      ) {
        return invalid;
      }
      operation = await this.operation(request);
      if (!operation.ok) return operation;
    }
    const deleted = await this.request(
      `${this.path}/documents/${encodeURIComponent(documentId)}`,
      "DELETE",
    );
    if (!deleted.ok && deleted.status !== 404) return deleted;
    if (deleted.ok && (!isRecord(deleted.value) || deleted.value.deleted !== true)) return invalid;
    const document = await this.read(documentId);
    if (!document.ok) return document;
    return {
      ok: true,
      value: {
        documentId,
        operationStatus: operation.value?.status,
        indexRemoved: document.value === null && !running(operation.value),
        storageRemovalVerified: false,
      },
    };
  }
}
