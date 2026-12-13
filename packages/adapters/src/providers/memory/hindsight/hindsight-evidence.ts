import { isRecord } from "@rakazo/core";
import { z } from "zod";
import type { HindsightConnectionConfig, HindsightResponse } from "./hindsight-client.js";
import {
  bankPath,
  HINDSIGHT_RECALL_TIMEOUT_MS,
  HINDSIGHT_WRITE_TIMEOUT_MS,
  hindsightRequest,
  INVALID,
  parseRecallResult,
} from "./hindsight-client.js";
import type {
  AuthorizedMemorySource,
  MemoryEvidence,
  MemoryEvidenceSource,
  MemoryPreviewFact,
} from "./knowledge-memory.js";

const previewSchema = z.object({
  facts: z.array(
    z.object({
      text: z.string().min(1),
      fact_type: z.string().min(1),
      chunk_index: z.int().nonnegative().nullish(),
    }),
  ),
});

export async function previewHindsight(
  connection: HindsightConnectionConfig,
  bank: string,
  content: string,
  signal: AbortSignal,
): Promise<HindsightResponse<MemoryPreviewFact[]>> {
  const result = await hindsightRequest(
    connection,
    `${bankPath(bank)}/memories/dry-run-extract`,
    { content },
    { signal, readJson: true, timeoutMs: HINDSIGHT_WRITE_TIMEOUT_MS },
  );
  if (!result.ok) return result;
  const parsed = previewSchema.safeParse(result.value);
  if (!parsed.success) return { ok: false, error: INVALID };
  return {
    ok: true,
    value: parsed.data.facts.map((fact) => ({
      text: fact.text,
      type: fact.fact_type,
      chunkIndex: fact.chunk_index ?? undefined,
      publicEvidence: false,
    })),
  };
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function authorizedVersions(sources: readonly AuthorizedMemorySource[]) {
  const versions = new Map<string, string | undefined>();
  for (const { documentId, chunkId, sourceVersion } of sources) {
    const key = JSON.stringify([documentId, chunkId]);
    const ambiguous = versions.has(key) && versions.get(key) !== sourceVersion;
    versions.set(key, ambiguous ? undefined : identifier(sourceVersion));
  }
  return versions;
}

function resolveSource(
  factId: string,
  fact: unknown,
  versions: ReadonlyMap<string, string | undefined>,
): MemoryEvidenceSource {
  if (
    !isRecord(fact) ||
    fact.id !== factId ||
    !identifier(fact.text) ||
    (fact.type !== "world" && fact.type !== "experience") ||
    fact.source_fact_ids != null ||
    fact.proof_count != null
  ) {
    return { factId };
  }
  const documentId = identifier(fact.document_id);
  const chunkId = identifier(fact.chunk_id);
  const sourceVersion =
    documentId && chunkId && versions.get(JSON.stringify([documentId, chunkId]));
  return { factId, documentId, chunkId, sourceVersion };
}

export async function recallHindsightEvidence(
  connection: HindsightConnectionConfig,
  bank: string,
  body: { query: string; budget: string; max_tokens: number },
  authorizedSources: readonly AuthorizedMemorySource[],
  limit: number,
  signal: AbortSignal,
): Promise<HindsightResponse<MemoryEvidence[]>> {
  const result = await hindsightRequest(
    connection,
    `${bankPath(bank)}/memories/recall`,
    {
      ...body,
      types: ["observation", "world", "experience"],
      include: { entities: null, source_facts: { max_tokens: body.max_tokens } },
    },
    { signal, readJson: true, allowNotFound: true, timeoutMs: HINDSIGHT_RECALL_TIMEOUT_MS },
  );
  if (!result.ok) return result;
  if (result.value === null) return { ok: true, value: [] };
  const response = result.value;
  if (!isRecord(response) || !Array.isArray(response.results)) return { ok: false, error: INVALID };
  const facts = isRecord(response.source_facts) ? response.source_facts : {};
  const truncated = response.source_facts_truncated;
  const versions = authorizedVersions(authorizedSources);
  const results: MemoryEvidence[] = [];
  for (const item of response.results.slice(0, limit)) {
    const memory = parseRecallResult(item);
    if (!memory?.text.trim() || !isRecord(item)) return { ok: false, error: INVALID };
    const id = identifier(item.id);
    const type = identifier(item.type);
    const proofCount = typeof item.proof_count === "number" ? item.proof_count : undefined;
    const rawIds: unknown[] = Array.isArray(item.source_fact_ids) ? item.source_fact_ids : [];
    const sourceFactIds = rawIds.filter((key): key is string => !!identifier(key));
    const observation = type === "observation";
    const sources = observation
      ? sourceFactIds.map((key) =>
          resolveSource(key, Object.hasOwn(facts, key) ? facts[key] : undefined, versions),
        )
      : id
        ? [resolveSource(id, item, versions)]
        : [];
    const evidenceComplete =
      !!id &&
      truncated === false &&
      sources.length > 0 &&
      sources.every((source) => source.documentId && source.chunkId) &&
      (!observation ||
        (proofCount === sourceFactIds.length &&
          sourceFactIds.length === rawIds.length &&
          new Set(sourceFactIds).size === proofCount &&
          !sourceFactIds.includes(id)));
    results.push({
      id,
      type,
      memory: memory.text,
      score: memory.score,
      updatedAt: memory.updatedAt,
      documentId: identifier(item.document_id),
      chunkId: identifier(item.chunk_id),
      proofCount,
      sourceFactIds,
      sourceFactsTruncated: typeof truncated === "boolean" ? truncated : undefined,
      sources,
      evidenceComplete,
      publicEvidence: evidenceComplete && sources.every((source) => !!source.sourceVersion),
    });
  }
  return { ok: true, value: results };
}
