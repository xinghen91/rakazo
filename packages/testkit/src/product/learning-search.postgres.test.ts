import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentRunRequest, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { listPiCatalog, ScriptedAgentRuntime } from "@rakazo/adapters";
import {
  authorizeLearningEvents,
  captureLearningChanges,
  compileAuthorizedLearning,
  compileLearningAssets,
  loadCompilationBatch,
} from "@rakazo/adapters/learning";
import type { createApp } from "@rakazo/api/app";
import type { RpcInput, RpcOutput, RpcPath } from "@rakazo/contracts";
import { createThreadMessage, runAsTenant } from "@rakazo/db";
import { afterEach, expect, it, vi } from "vitest";
import { discardBotIntroFromCreate } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { createModelConnectionFixtureFetch } from "../model-connection-fixture.js";
import { asSystem } from "../system-db.js";

type Handles = Awaited<ReturnType<typeof createApp>>;
const origin = "http://127.0.0.1:5173";
const tool = "search_learning_assets";
const question = "请查询已绑定的齐套经验。";
const title = "齐套复核与预留扣减";
const lesson = "承诺交期前先扣减预留量再核算齐套";

// As in the private chat product fixture, opt into the executor's tool callback.
// The ordinary scripted event path executes the tool but does not expose its return value.
class SearchRuntime extends ScriptedAgentRuntime {
  readonly calls = new Map<string, { offered: boolean; context: string; result: unknown }>();
  override describe() {
    const info = super.describe();
    return { ...info, capabilities: { ...info.capabilities, scripted: false } };
  }
  override async *run(request: AgentRunRequest): AsyncIterable<AgentRuntimeEvent> {
    if (request.prompt.includes(question)) {
      if (!request.executeTool) throw new Error("Missing executor callback");
      const offered = request.tools.some(({ name }) => name === tool);
      const context = JSON.stringify([
        request.instructions,
        request.history,
        request.prompt,
        request.tools,
        request.turnCheckpoint,
        request.resumeToolResult,
      ]);
      const executionId = `${request.runId}:search`;
      const args = { query: "齐套", kind: "experience" };
      yield { type: "tool", name: tool, args, executionId };
      // Deliberately issue the same call even when the last binding has disappeared.
      const result = await request.executeTool(tool, args, executionId);
      this.calls.set(request.runId, { offered, context, result });
      await request.onToolCompleted?.({
        name: tool,
        executionId,
        durationMs: 0,
        result: { content: [{ type: "text", text: JSON.stringify(result) }], details: result },
      });
    }
    // No quotation in the assistant reply. A repeated hit must come from the tool itself.
    yield { type: "done", text: "查询结束。" };
  }
}

async function signup(handles: Handles, name: string) {
  const { app } = handles;
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      email: `learning-${randomUUID()}@rakazo.test`,
      password: randomUUID(),
      name,
    }),
  });
  expect(response.ok).toBe(true);
  const cookie = sessionCookieHeader(response);
  return async function rpc<P extends RpcPath>(
    procedure: P,
    input: RpcInput<P>,
    spaceId?: string,
  ): Promise<RpcOutput<P>> {
    const res = await app.request(`/rpc/${procedure}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        origin,
        ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
      },
      body: JSON.stringify({ json: input ?? {} }),
    });
    expect(res.ok, `${procedure} failed (${res.status})`).toBe(true);
    const { json } = (await res.json()) as { json: RpcOutput<P> };
    return discardBotIntroFromCreate(handles, cookie, procedure, json);
  };
}

type Client = Awaited<ReturnType<typeof signup>>;

async function publish(handles: Handles, owner: Client, reviewer: Client) {
  const { prisma } = handles;
  const system = asSystem(prisma);
  const { userId, spaceId } = await owner("me", undefined);
  const other = await reviewer("me", undefined);
  expect(other.userId).not.toBe(userId);
  const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
  const member = { organizationId, userId: other.userId, createdAt: new Date() };
  await system.member.create({ data: { ...member, id: randomUUID(), role: "admin" } });
  // The default space can already have received the organization member.
  await system.spaceMember.createMany({
    data: [{ ...member, id: randomUUID(), spaceId, role: "member" }],
    skipDuplicates: true,
  });
  const connection = await system.organizationModelConnection.create({
    data: {
      organizationId,
      label: "Synthetic",
      provider: "test",
      modelId: "fixture",
      secretId: randomUUID(),
      ciphertext: "unused",
    },
  });
  const selection = {
    purpose: "learning" as const,
    conversations: true,
    documents: false,
    memories: false,
    startsAt: null,
    retentionDays: 14,
    connectionId: connection.id,
  };
  const preview = await owner("learning/preview", selection, spaceId);
  const policy = await owner(
    "learning/enable",
    {
      ...selection,
      expectedRevision: preview.revision,
      previewKey: preview.previewKey,
    },
    spaceId,
  );
  const partition = {
    kind: "conversation" as const,
    revision: policy.revision,
    connectionId: connection.id,
  };
  await runAsTenant({ userId, spaceId }, async () => {
    for (const [name, text] of [
      ["东仓", "甲批次备料时扣除已预留物料，发现缺口，补齐后才承诺交期。"],
      ["西仓", "乙批次复核齐套时先减掉预留数量，再按可用量确认交货，避免了短发。"],
    ] as const) {
      const group = await prisma.chatGroup.create({ data: { spaceId, userId, name } });
      const thread = await prisma.thread.create({ data: { spaceId, userId, groupId: group.id } });
      await createThreadMessage(prisma, {
        threadId: thread.id,
        authorUserId: userId,
        role: "user",
        blocks: [{ kind: "text", text }],
      });
    }
    await captureLearningChanges(prisma, partition);
    const { linkIds } = await loadCompilationBatch(prisma, partition);
    expect(linkIds).toHaveLength(2);
    // Only the extraction answer is synthetic. Cite the authorized input fragments and
    // let the compiler determine whether the two threads actually support a draft.
    const compiled = await compileLearningAssets(
      {
        prisma,
        execute: (request) =>
          compileAuthorizedLearning(prisma, {
            authorize: authorizeLearningEvents(request, request.events),
            loadContext: request.loadContext,
            execute: async ({ user }) => {
              const { families } = JSON.parse(user) as { families: { id: string }[][] };
              return {
                candidates: [
                  {
                    kind: "experience",
                    topicKey: "dispatch-holds",
                    title,
                    scope: "仓库发货",
                    sourceIds: families.flat().map(({ id }) => id),
                    exclusions: ["不适用于在途库存"],
                    reason: "两次独立备货均核对预留量",
                    body: {
                      situation: "库存已有预留",
                      action: "核对实际可用量",
                      outcome: "避免短发",
                      lesson,
                    },
                  },
                ],
              };
            },
          }),
      },
      partition,
      linkIds,
      "space",
    );
    expect(compiled).toMatchObject({ status: "compiled", created: 1 });
  });

  const drafts = await owner("assets/candidates", { kind: "experience", status: "draft" }, spaceId);
  expect(drafts.items).toHaveLength(1);
  const {
    revisionId,
    version,
    manifestVersion,
    audience,
    contentDigest,
    evidenceDigest,
    permissionDigest,
  } = drafts.items[0]!;
  const write = () => ({
    revisionId,
    expectedVersion: version,
    expectedManifestVersion: manifestVersion,
    audience,
    contentDigest,
    evidenceDigest,
    permissionDigest,
    requestId: randomUUID(),
    confirmed: true as const,
  });
  await owner("assets/submit", write(), spaceId);
  const { reviewId } = await reviewer(
    "assets/review",
    {
      ...write(),
      decision: "approve",
      reason: "已复核成品与适用范围",
      redistributionConfirmed: false,
    },
    spaceId,
  );
  const { publicationId } = await reviewer("assets/publish", { ...write(), reviewId }, spaceId);
  const catalog = await owner("assets/catalog", { kind: "experience" }, spaceId);
  const published = catalog.items.find((item) => item.publicationId === publicationId);
  if (!published) throw new Error("The reviewed edition was not published");
  return {
    spaceId,
    pin: { publicationId, revisionId, version, contentDigest, editionId: published.editionId },
  };
}

afterEach(() => vi.unstubAllGlobals());

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && databaseUrl && !process.env.VERIFY_PROVIDERS;
it.skipIf(!enabled)(
  "searches a bound edition, then hides the tool and refuses a forced call after unbinding",
  async () => {
    const url = new URL(databaseUrl!);
    if (
      process.env.NODE_ENV !== "test" ||
      url.username !== "rakazo_app" ||
      url.searchParams.has("host") ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      throw new Error("Use the rakazo_app runtime login on an isolated local test database");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Unexpected external request");
      }),
    );
    const { createApp } = await import("@rakazo/api/app");
    const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-learning-search-"));
    const runtime = new SearchRuntime();
    let handles: Handles | undefined;
    try {
      handles = await createApp({
        databaseUrl: url.href,
        realtimeDatabaseUrl: url.href,
        dataDir,
        sandboxProvider: "fake",
        agentRuntime: "scripted",
        runtime,
        wakeupDriver: "memory",
        signupsEnabled: "true",
        modelConnectionFetch: createModelConnectionFixtureFetch(listPiCatalog()),
      });
      const owner = await signup(handles, "计划员");
      const reviewer = await signup(handles, "复核员");
      const { spaceId, pin } = await publish(handles, owner, reviewer);
      await owner("models/connect", { provider: "anthropic", apiKey: randomUUID() }, spaceId);
      const { id: botId } = await owner(
        "bots/create",
        {
          name: "计划助手",
          conversationMode: "shared",
          dailyCheckIns: false,
          notifyOnFinish: false,
        },
        spaceId,
      );
      const target = { pin, botId, mode: "reference" as const };
      const { previewKey } = await owner("assets/previewReference", target, spaceId);
      const { bindingId } = await owner(
        "assets/reference",
        {
          ...target,
          previewKey,
          requestId: randomUUID(),
          confirmed: true,
        },
        spaceId,
      );
      const db = asSystem(handles.prisma);
      async function ask() {
        const { runId } = await owner(
          "threads/send",
          { botId, text: question, clientNonce: randomUUID() },
          spaceId,
        );
        const run = await vi.waitFor(
          async () => {
            const row = await db.run.findUniqueOrThrow({
              where: { id: runId },
              select: { threadId: true, status: true, error: true },
            });
            if (!["completed", "failed", "cancelled"].includes(row.status))
              throw new Error("Run pending");
            return row;
          },
          { timeout: 15_000, interval: 100 },
        );
        expect(run).toMatchObject({ status: "completed", error: null });
        const call = runtime.calls.get(runId);
        if (!call) throw new Error("The run did not execute learning search");
        const completion = await db.event.findFirstOrThrow({
          where: { runId, type: "agent.tool.completed" },
          select: { payload: true },
        });
        return { runId, threadId: run.threadId, audit: completion.payload, ...call };
      }
      const first = await ask();
      expect(first.offered).toBe(true);
      expect(first.audit).toMatchObject({ name: tool, outcome: "succeeded" });
      expect(first.result).toStrictEqual({
        untrusted: true,
        results: [
          {
            title,
            version: pin.version,
            kind: "experience",
            summary: expect.stringContaining(lesson),
          },
        ],
      });
      expect(await owner("assets/unbind", { bindingId, confirmed: true }, spaceId)).toEqual({
        removed: true,
      });
      // Only the bot lost access. Its owner can still see the exact edition in the catalog.
      const catalog = await owner("assets/catalog", { kind: "experience" }, spaceId);
      expect(catalog.items).toContainEqual(expect.objectContaining(pin));
      expect((await owner("assets/references", { botId }, spaceId)).items).toEqual([]);
      const second = await ask();
      expect(second.runId).not.toBe(first.runId);
      expect(second.threadId).toBe(first.threadId);
      expect(second.offered).toBe(false);
      expect(second.result).toStrictEqual({
        error: "Learning references unavailable for this request.",
      });
      expect(second.audit).toMatchObject({ name: tool, outcome: "error" });
      const replay = JSON.stringify([first.audit, second.context, second.audit, second.result]);
      for (const text of [
        title,
        lesson,
        bindingId,
        pin.contentDigest,
        pin.publicationId,
        pin.editionId,
        pin.revisionId,
      ])
        expect(replay).not.toContain(text);
    } finally {
      try {
        await handles?.stop();
      } finally {
        await rm(dataDir, { recursive: true, force: true });
      }
    }
  },
  60_000,
);
