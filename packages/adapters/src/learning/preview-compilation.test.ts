import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import type { Partition } from "./capture-fragments.js";
import { compileAuthorizedLearning } from "./compile.js";
import type { createLearningModelExecution } from "./model-execution.js";
import { authorizeLearningEvents } from "./policy.js";
import { previewLearningCompilation } from "./preview-compilation.js";
import { sourceFragments } from "./source-fragments.js";

const actor = { organizationId: "fixture-org", spaceId: "fixture-space", userId: "fixture-user" };
const original = "样本原句只应出现在获准的提取过程中";
const createdAt = new Date("2026-01-02T00:00:00Z");

function message(id: string, seq: number, text: string) {
  return {
    id,
    threadId: "fixture-thread",
    seq,
    replyToMessageId: null,
    createdAt,
    blocks: [{ kind: "text", text }],
  };
}

// Only the storage boundary and extraction are synthetic. Exercise the real link,
// policy, source capture and compiler paths without a database or a model runtime.
function fixture() {
  const partition: Partition = { kind: "conversation", revision: 2, connectionId: "fixture-model" };
  const policy = {
    ...partition,
    enabled: true,
    organizationId: actor.organizationId,
    conversations: true,
    startsAt: new Date(0),
    retentionDays: 3650,
  };
  const first = message("one", 1, original);
  const second = message("two", 2, "未引用的合成材料");
  const messages = [first, second];
  const changes = messages.map((row) => ({
    id: `change-${row.id}`,
    objectId: row.id,
    parentId: row.threadId,
    position: row.seq,
    replyToId: null,
    businessAt: row.createdAt,
  }));
  function links() {
    return messages.map(({ id, threadId, seq, replyToMessageId, blocks }) => ({
      id: `link-${id}`,
      changeId: `change-${id}`,
      fragmentId: sourceFragments(
        actor,
        { threadId, messageId: id, seq, replyToMessageId },
        blocks[0]!.text,
      )[0]!.source.id,
    }));
  }
  const state = { links: links(), manager: true, recipient: true, inTransaction: false };
  const ids = state.links.map((link) => link.id);
  const tx = {
    space: { findUnique: async () => ({ organizationId: actor.organizationId }) },
    member: { findFirst: async () => (state.manager ? { role: "owner" } : null) },
    spaceMember: {
      findFirst: async () => ({ id: "member", organizationId: actor.organizationId }),
    },
    learningPolicy: { findUnique: async () => policy },
    organizationModelConnection: {
      findFirst: async () => (state.recipient ? { id: policy.connectionId } : null),
    },
    message: { findMany: async () => messages },
    $queryRaw: async (sql: TemplateStringsArray | { sql: string }) => {
      const query = "sql" in sql ? sql.sql : sql.join(" ");
      if (query.includes('FROM "spaces"')) return [{ id: actor.spaceId }];
      if (query.includes("FROM learning_sources")) return structuredClone(state.links);
      if (query.includes("ORDER BY sequence")) return structuredClone(changes);
      return [];
    },
  };
  const prisma = {
    $transaction: async (read: (client: typeof tx) => Promise<unknown>) => {
      state.inTransaction = true;
      try {
        return await read(tx);
      } finally {
        state.inTransaction = false;
      }
    },
  } as unknown as PrismaClient;
  const extract = vi.fn(async () => ({
    candidates: [
      {
        kind: "knowledge",
        topicKey: original,
        title: original,
        scope: original,
        exclusions: [original],
        reason: original,
        sourceIds: [state.links[0]!.fragmentId],
        body: { rule: original, exceptions: [] },
      },
    ],
  }));
  const compile: ReturnType<typeof createLearningModelExecution> = (batch) =>
    compileAuthorizedLearning(prisma, {
      authorize: authorizeLearningEvents(batch, batch.events),
      loadContext: batch.loadContext,
      execute: extract,
    });
  const execute = vi.fn(compile);
  const run = () => previewLearningCompilation({ prisma, execute }, partition, ids);
  const preview = () => runAsTenant(actor, run);
  return { preview, run, compile, execute, extract, policy, state, partition, ids, second, links };
}

it("returns only review metadata even when all model-authored fields quote the original", async () => {
  const { preview, execute, extract, state, compile } = fixture();
  execute.mockImplementation(async (batch) => {
    expect(state.inTransaction).toBe(false);
    expect(JSON.stringify(batch)).not.toContain(original);
    expect(batch).not.toHaveProperty("links");
    return compile(batch);
  });
  expect(await preview()).toEqual({
    status: "compiled",
    candidates: [
      { kind: "knowledge", status: "needs_evidence", independentCases: 1, requiresReview: true },
    ],
    decisions: [{ kind: "knowledge", action: "create", requiresReauthorization: false }],
    issues: [],
  });
  expect(extract).toHaveBeenCalledOnce();
});

it("does not run outside a tenant or with incomplete, duplicate or stale selections", async () => {
  const { run, preview, ids, execute, partition } = fixture();
  await expect(run()).rejects.toThrow(IsolationError);
  const last = ids.pop()!;
  await expect(preview()).rejects.toThrow(IsolationError);
  ids.push(ids[0]!);
  await expect(preview()).rejects.toThrow(IsolationError);
  ids[1] = last;
  partition.revision++;
  await expect(preview()).rejects.toThrow(IsolationError);
  expect(execute).not.toHaveBeenCalled();
});

it("keeps unavailable extraction pending without exposing the failure or falling back", async () => {
  const { preview, extract, execute } = fixture();
  extract.mockRejectedValueOnce(new Error(original));
  await expect(preview()).resolves.toEqual({
    status: "pending_extraction",
    candidates: [],
    decisions: [],
    issues: [{ code: "pending_extraction" }],
  });
  expect(extract).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledOnce();
});

it("rejects loss of visibility during execution even if the final check succeeds", async () => {
  const { preview, execute } = fixture();
  execute.mockResolvedValueOnce({
    status: "no_sources",
    candidates: [],
    decisions: [],
    issues: [],
  });
  await expect(preview()).rejects.toThrow(IsolationError);
});

it.each(["paused", "selection disabled", "lost management", "lost recipient", "edited"] as const)(
  "rejects %s before handing events to execution",
  async (change) => {
    const { preview, execute, state, policy, second } = fixture();
    if (change === "paused") policy.enabled = false;
    if (change === "selection disabled") policy.conversations = false;
    if (change === "lost management") state.manager = false;
    if (change === "lost recipient") state.recipient = false;
    if (change === "edited") second.blocks[0]!.text = "替换的文本";
    await expect(preview()).rejects.toThrow(IsolationError);
    expect(execute).not.toHaveBeenCalled();
  },
);

it("pins the selected versions inside execution before extraction even for stable message IDs", async () => {
  const { preview, execute, compile, second, state, links, extract } = fixture();
  execute.mockImplementation(async (batch) => {
    second.blocks[0]!.text = "在首次检查后编辑";
    state.links = links();
    return compile(batch);
  });
  await expect(preview()).rejects.toThrow(IsolationError);
  expect(extract).not.toHaveBeenCalled();
});

it.each([
  "pause",
  "revocation",
  "revision",
  "recipient",
  "uncited fragment",
  "removed link",
] as const)("discards a completed preview after a late %s", async (change) => {
  const { preview, execute, compile, state, policy, second, links, extract } = fixture();
  execute.mockImplementation(async (batch) => {
    const result = await compile(batch);
    if (change === "pause") policy.enabled = false;
    if (change === "revocation") state.manager = false;
    if (change === "revision") policy.revision++;
    if (change === "recipient") state.recipient = false;
    if (change === "removed link") state.links.pop();
    if (change === "uncited fragment") {
      second.blocks[0]!.text = "未引用的材料也已更改";
      state.links = links();
    }
    return result;
  });
  await expect(preview()).rejects.toThrow(IsolationError);
  expect(extract).toHaveBeenCalledOnce();
});

it("never accepts evidence outside the approved set, including counterexamples", async () => {
  const { preview, execute, compile } = fixture();
  execute.mockImplementation(async (batch) => {
    const result = await compile(batch);
    result.candidates[0]!.counterexamples.push({
      when: original,
      expected: original,
      sourceIds: ["foreign"],
    });
    return result;
  });
  await expect(preview()).rejects.toThrow(IsolationError);
});

it("does not expose raw failure details or retry a failed dependency", async () => {
  const { preview, execute } = fixture();
  execute.mockRejectedValueOnce(new ClientError("FORBIDDEN", original));
  await expect(preview()).rejects.toMatchObject({
    name: "IsolationError",
    message: expect.not.stringContaining(original),
  });
  execute.mockRejectedValueOnce(new Error(original));
  await expect(preview()).rejects.toMatchObject({
    code: "LEARNING_UNAVAILABLE",
    message: expect.not.stringContaining(original),
  });
  expect(execute).toHaveBeenCalledTimes(2);
});
