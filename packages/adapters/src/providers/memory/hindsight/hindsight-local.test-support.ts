import { createHash, randomUUID } from "node:crypto";
import type { AdapterContext } from "@rakazo/adapter-kit";
import { cancelResponseBody, deadlineSignal, isRecord, readResponseWithin } from "@rakazo/core";
import { Agent } from "undici";
import { z } from "zod";
import type { HindsightConnectionConfig } from "./hindsight-client.js";
import { bankPath, hindsightRequest } from "./hindsight-client.js";
import { HindsightMemoryProvider } from "./hindsight-memory-provider.js";

// The API does not expose embedding or reranking destinations. The second switch
// attests that the operator has blocked egress for BOTH the local API and its worker.
// Use a disposable unauthenticated instance, cached local models and LLM provider none.
function origin() {
  if (process.env.VERIFY_HINDSIGHT_LOCAL !== "1" || process.env.HINDSIGHT_TEST_NO_EGRESS !== "1")
    throw new Error("Requires an explicitly isolated Hindsight API and worker.");
  const port = process.env.HINDSIGHT_TEST_PORT ?? "8888";
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw new Error("Invalid local test port.");
  return new URL(`http://127.0.0.1:${port}`).origin;
}

export function value<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const kbRoot = "/v1/default/knowledge-banks";

export async function localHindsight() {
  const baseUrl = origin();
  const dispatcher = new Agent({ connectTimeout: 3000 });
  const signal = deadlineSignal(150_000);
  const context = {
    operationId: randomUUID(),
    traceId: randomUUID(),
    organizationId: randomUUID(),
    spaceId: randomUUID(),
    userId: randomUUID(),
    botId: randomUUID(),
    signal,
  } satisfies AdapterContext;
  const otherSpace = { ...context, spaceId: randomUUID() };
  const memory = `rakazo-${sha(context.spaceId)}-${sha(context.botId)}`;
  const memoryPath = bankPath(memory);
  const owned = new Set<string>();
  let requests = 0;
  let disconnected = false;

  // Never inherit proxy dispatch, redirects, authentication or a caller-supplied host.
  async function direct(path: string, init: RequestInit) {
    const url = new URL(path, baseUrl);
    if (url.origin !== baseUrl || url.username || url.password || !init.signal)
      throw new Error("Refused unexpected Hindsight endpoint.");
    const options: RequestInit & { dispatcher: Agent } = {
      ...init,
      dispatcher,
      redirect: "error",
      credentials: "omit",
    };
    return fetch(url, options);
  }

  const connection: HindsightConnectionConfig = {
    baseUrl,
    apiKey: "",
    trust: "private",
    fetch: async (input, init = {}) => {
      requests++;
      if (disconnected) throw new Error("Disconnected test transport.");
      const url = new URL(String(input));
      const path = url.pathname;
      const method = init.method;
      const create = method === "POST" && path === kbRoot;
      const allowed = create
        ? owned.has(
            `${kbRoot}/${z.object({ bank_id: z.string() }).parse(JSON.parse(String(init.body))).bank_id}`,
          )
        : [...owned].some((root) => {
            if (path === root) return method === "GET";
            if (!path.startsWith(`${root}/`)) return false;
            const suffix = path.slice(root.length);
            if (method === "POST")
              return root === memoryPath
                ? ["/memories", "/memories/recall"].includes(suffix)
                : ["/ingest", "/files/ingest", "/search"].includes(suffix);
            return (
              (method === "GET" || method === "DELETE") &&
              /^\/(documents|operations)\/[^/]+(?:\/chunks)?$/.test(suffix)
            );
          });
      if (
        !allowed ||
        url.origin !== baseUrl ||
        url.search ||
        url.hash ||
        url.username ||
        url.password ||
        new Headers(init.headers).has("authorization")
      )
        throw new Error("Request outside the temporary Hindsight banks.");
      return direct(path, init);
    },
  };
  const version = randomUUID();
  const connect = () =>
    new HindsightMemoryProvider(
      connection,
      {
        // This unowned canary must never be queried by the evidence path.
        recallBanks: [`unused-${version}`],
        retainConversations: true,
        autoRecall: false,
        recallBudget: "mid",
        recallFacts: true,
        skipUnrelated: false,
      },
      true,
      version,
    );
  const provider = connect();
  const access = { authorized: true, connectionIdentity: provider.connectionIdentity! };
  const knowledge = { ...access, scopeId: randomUUID() };
  const knowledgePath = (spaceId: string) => {
    const scope = [access.connectionIdentity, context.organizationId, spaceId, knowledge.scopeId];
    return `${kbRoot}/rakazo-kb-${sha(JSON.stringify(scope))}`;
  };

  async function json(path: string, method = "GET", body?: object) {
    const bounded = deadlineSignal(15_000, signal);
    const response = await direct(path, {
      method,
      signal: bounded,
      ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      cancelResponseBody(response);
      throw new Error(`Local Hindsight setup failed (HTTP ${response.status}).`);
    }
    const bytes = await readResponseWithin(response, {
      signal: bounded,
      maxBytes: 128_000,
      tooLargeMessage: "Oversized setup response.",
    });
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(data)) throw new Error("Invalid Hindsight setup response.");
    return data;
  }

  async function assertMissing(root: string, bounded: AbortSignal) {
    const probe = await direct(root === memoryPath ? `${root}/config` : root, { signal: bounded });
    cancelResponseBody(probe);
    if (probe.status !== 404) throw new Error("Could not verify temporary bank absence.");
  }

  async function create(root: string) {
    await assertMissing(root, deadlineSignal(15_000, signal));
    const id = root.split("/").at(-1)!;
    const created =
      root === memoryPath
        ? await json(root, "PUT", {
            name: "合成会话验收",
            retain_extraction_mode: "chunks",
            enable_observations: false,
          })
        : await json(kbRoot, "POST", { bank_id: id });
    if (created.bank_id !== id) throw new Error("Unexpected temporary bank identity.");
    owned.add(root);
  }

  async function cleanup() {
    try {
      const results = await Promise.allSettled(
        [...owned].map(async (path) => {
          const bounded = deadlineSignal(12_000);
          const response = await direct(path, { method: "DELETE", signal: bounded });
          cancelResponseBody(response);
          if (!response.ok && response.status !== 404) throw new Error("Bank deletion failed.");
          await assertMissing(path, bounded);
        }),
      );
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Could not clean all temporary Hindsight banks.");
    } finally {
      await dispatcher.destroy();
    }
  }

  try {
    const info = await json("/v1/version");
    if (info.api_version !== "1.3.2") throw new Error("This fixture targets Hindsight API 1.3.2.");
    if (
      !isRecord(info.features) ||
      info.features.knowledge_banks !== true ||
      info.features.observations !== false ||
      info.features.store_document_text !== true
    )
      throw new Error("Requires knowledge banks, stored document text and observations disabled.");
    await create(memoryPath);
    // Hindsight's bank config projects public behavioral settings only.
    const { config } = await json(`${memoryPath}/config`);
    if (
      !isRecord(config) ||
      config.retain_extraction_mode !== "chunks" ||
      config.enable_observations !== false
    )
      throw new Error("Requires chunks-only retention with observations disabled.");
    await create(knowledgePath(context.spaceId));
    await create(knowledgePath(otherSpace.spaceId));
  } catch (error) {
    await cleanup();
    throw error;
  }

  async function chunks(documentId: string) {
    const result = await hindsightRequest(
      connection,
      `${memoryPath}/documents/${encodeURIComponent(documentId)}/chunks`,
      undefined,
      { method: "GET", signal, timeoutMs: 10_000, readJson: true },
    );
    return z
      .object({
        total: z.literal(1),
        items: z
          .array(
            z.object({
              bank_id: z.literal(memory),
              document_id: z.literal(documentId),
              chunk_id: z.string().min(1),
              chunk_text: z.string().min(1),
            }),
          )
          .length(1),
      })
      .parse(value(result)).items[0]!;
  }

  return {
    context,
    otherSpace,
    connection,
    provider,
    connect,
    access,
    knowledge,
    memory,
    chunks,
    cleanup,
    requestCount: () => requests,
    disconnect: () => {
      disconnected = true;
    },
    reconnect: () => {
      disconnected = false;
    },
  };
}

export type LocalHindsight = Awaited<ReturnType<typeof localHindsight>>;
