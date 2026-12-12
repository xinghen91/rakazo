import type { AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LearningModelBatch, LearningModelDeps } from "./model-execution.js";
import { createLearningModelExecution } from "./model-execution.js";

const actor = { spaceId: "workshop", userId: "reader", organizationId: "factory" };
const message = "交期评审时应先查可用库存，不能只看产能。";
const apiKey = "fictional-model-key";
const header = "fictional-header-value";

function proposal(prompt: string) {
  const source = JSON.parse(prompt).families[0][0];
  return JSON.stringify({
    candidates: [
      {
        kind: "mcp",
        topicKey: "stock.lookup",
        title: "查询可用库存",
        scope: "交期评审",
        exclusions: ["不得调整库存"],
        reason: "需要核对实际可用量",
        sourceIds: [source.id],
        body: { intent: "按物料查询库存", contractId: null },
      },
    ],
  });
}

// Only the database and model boundaries are synthetic. No fetch or secret store is used.
function fixture() {
  vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", "fixture");
  vi.stubEnv("OTEL_CAPTURE_CONTENT", "false");
  const batch: LearningModelBatch = {
    actor: { ...actor },
    revision: 3,
    connectionId: "approved",
    events: [{ kind: "conversation", messageId: "fixture-message" }],
  };
  const policy = {
    enabled: true,
    organizationId: actor.organizationId,
    revision: 3,
    connectionId: "approved",
    conversations: true,
    startsAt: new Date(0),
    retentionDays: 30,
  };
  const connection = {
    id: "approved",
    provider: "fixture",
    modelId: "extract",
    createdAt: new Date(0),
  };
  const member = {
    id: "membership",
    organizationId: actor.organizationId,
    organizationModelConnectionId: connection.id,
    organizationModelProvider: connection.provider,
    organizationModelId: connection.modelId,
  };
  const rows = [
    {
      id: "fixture-message",
      threadId: "fixture-thread",
      seq: 1,
      blocks: [{ kind: "text", text: message }],
      replyToMessageId: null,
    },
  ];
  const usage = vi.fn();
  const tx = {
    $queryRaw: async () => [],
    learningPolicy: { findUnique: async () => policy },
    organizationModelConnection: { findFirst: async () => ({ ...connection }) },
    spacePolicy: { findUnique: async () => null },
    spaceMember: { findFirst: async () => member, findUnique: async () => member },
    message: { findMany: async () => rows },
    usageRecord: { createMany: usage },
  };
  const billingMember = vi.fn<() => unknown>(() => null);
  const prisma = {
    $transaction: (read: (client: typeof tx) => Promise<unknown>) => read(tx),
    spaceMember: { findUnique: billingMember },
  } as unknown as PrismaClient;
  const model: AgentRunRequest["model"] = {
    provider: "fixture",
    id: "extract",
    connectionId: "organization:approved",
    billing: "organization",
    apiKey,
    headers: { "x-fixture": header },
  };
  const resolveModel = vi.fn<LearningModelDeps["resolveModel"]>(async () => model);
  const run = vi.fn<AgentRuntime["run"]>(async function* (request) {
    const event: AgentRuntimeEvent = {
      type: "usage",
      provider: model.provider,
      model: model.id,
      billing: "organization",
      inputTokens: 20,
      outputTokens: 12,
    };
    await request.onUsage?.(event);
    yield { ...event, accounted: true };
    yield { type: "text", text: "ignored stream fragment" };
    yield { type: "done", text: proposal(request.prompt) };
  });
  const runtime: AgentRuntime = {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { scripted: false, streaming: true, tools: false, compaction: false },
    }),
    run,
    abort: vi.fn(),
  };
  const deps = { prisma, resolveModel, runtime, billingEnabled: false };
  const compile = (signal?: AbortSignal) =>
    runAsTenant(actor, () => createLearningModelExecution(deps)(batch, signal));
  return {
    batch,
    compile,
    policy,
    connection,
    member,
    rows,
    model,
    resolveModel,
    run,
    usage,
    deps,
    billingMember,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("learning model execution", () => {
  it("runs only the authorized fragments without tools, fallback, history or a durable thread", async () => {
    const { compile, run, resolveModel, usage } = fixture();
    const result = await compile();
    expect(result).toMatchObject({
      status: "compiled",
      candidates: [{ kind: "mcp", status: "requirement", requiresReview: true }],
    });
    expect(resolveModel).toHaveBeenCalledWith({ spaceId: actor.spaceId, userId: actor.userId });
    expect(run).toHaveBeenCalledOnce();
    const [request, context] = run.mock.calls[0]!;
    expect(request).toMatchObject({
      tools: [],
      history: [],
      fallbackModels: [],
      runId: expect.stringMatching(/^learning:/),
      model: { connectionId: "organization:approved", billing: "organization" },
    });
    expect(context).toMatchObject({
      spaceId: actor.spaceId,
      userId: actor.userId,
      operationId: request.runId,
    });
    expect(request.prompt).toContain(message);
    expect(request.prompt).not.toContain("fixture-thread");
    expect(request.onTranscript).toBeUndefined();
    expect(usage).toHaveBeenCalledOnce();
    expect(usage.mock.calls[0]![0].data[0]).toMatchObject({
      spaceId: actor.spaceId,
      userId: actor.userId,
      operationId: request.runId,
      billing: "organization",
    });
    for (const value of [message, apiKey, header]) {
      expect(JSON.stringify([usage.mock.calls, result])).not.toContain(value);
    }
  });

  it.each(["userId", "spaceId", "organizationId"] as const)(
    "rejects a foreign %s before resolution",
    async (field) => {
      const { batch, compile, resolveModel } = fixture();
      batch.actor = { ...actor, [field]: "other" };
      await expect(compile()).rejects.toBeInstanceOf(IsolationError);
      expect(resolveModel).not.toHaveBeenCalled();
    },
  );

  it("does not resolve any credential for an empty batch or a different main connection", async () => {
    const { member, rows, compile, resolveModel } = fixture();
    member.organizationModelConnectionId = "other";
    expect((await compile()).status).toBe("pending_extraction");
    rows.length = 0;
    expect((await compile()).status).toBe("no_sources");
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it.each([
    { billing: "deployment" },
    { connectionId: "organization:other" },
    { provider: "other" },
    { id: "other" },
    { apiKey: "" },
  ])("does not send to a substituted model %j", async (change) => {
    const { compile, model, run } = fixture();
    Object.assign(model, change);
    expect((await compile()).status).toBe("pending_extraction");
    expect(run).not.toHaveBeenCalled();
  });

  it("denies the runtime's scripted model alias even when it matches the saved organization model", async () => {
    const { compile, model, member, connection, resolveModel, run } = fixture();
    model.id = member.organizationModelId = connection.modelId = "scripted";
    expect((await compile()).status).toBe("pending_extraction");
    expect(resolveModel).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["policy", "selection", "model", "member", "source", "dependencies"] as const)(
    "checks %s again after credential resolution and before dispatch",
    async (field) => {
      const { compile, batch, resolveModel, policy, member, rows, model, run, connection } =
        fixture();
      const dependencyIds = ["approved-revision"];
      batch.loadContext = async () => ({ dependencyIds });
      resolveModel.mockImplementation(async () => {
        if (field === "policy") policy.enabled = false;
        if (field === "selection") member.organizationModelConnectionId = "other";
        if (field === "model") connection.modelId = "changed";
        if (field === "member") member.id = "rejoined";
        if (field === "source") rows[0]!.blocks[0]!.text = "已更正";
        if (field === "dependencies") dependencyIds.length = 0;
        return model;
      });
      await expect(compile()).rejects.toBeInstanceOf(IsolationError);
      expect(resolveModel).toHaveBeenCalledOnce();
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("discards a valid reply when the recipient is replaced while the model runs", async () => {
    const { compile, connection, run } = fixture();
    run.mockImplementation(async function* (request) {
      connection.createdAt = new Date(1);
      yield { type: "done", text: proposal(request.prompt) };
    });
    await expect(compile()).rejects.toBeInstanceOf(IsolationError);
  });

  it("disables model dispatch for content tracing or denied billing access", async () => {
    const { compile, deps, resolveModel } = fixture();
    vi.stubEnv("OTEL_CAPTURE_CONTENT", "true");
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://fixture.invalid");
    expect((await compile()).status).toBe("pending_extraction");
    vi.stubEnv("OTEL_CAPTURE_CONTENT", "false");
    deps.billingEnabled = true;
    expect((await compile()).status).toBe("pending_extraction");
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it("checks billing access again after resolution", async () => {
    const { compile, deps, billingMember, resolveModel, run } = fixture();
    deps.billingEnabled = true;
    billingMember.mockReturnValueOnce({
      member: {
        role: "member",
        organization: { billing: { status: "active" }, modelCredits: null },
      },
    });
    expect((await compile()).status).toBe("pending_extraction");
    expect(resolveModel).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not start a request after cancellation during resolution", async () => {
    const { compile, model, run, resolveModel } = fixture();
    const controller = new AbortController();
    resolveModel.mockImplementation(async () => {
      controller.abort();
      return model;
    });
    expect((await compile(controller.signal)).status).toBe("pending_extraction");
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['{"candidates":[]}', "empty"],
    ["not JSON", "invalid"],
    ['{"candidates":[],"text":"extra"}', "invalid"],
    ["", "pending_extraction"],
  ])("keeps the compiler response semantics for %j", async (text, status) => {
    const { compile, run } = fixture();
    run.mockImplementation(async function* () {
      yield { type: "done", text };
    });
    expect((await compile()).status).toBe(status);
  });

  it.each([apiKey, header])(
    "discards escaped connection material in structured replies",
    async (secret) => {
      const { compile, run } = fixture();
      run.mockImplementation(async function* (request) {
        const text = proposal(request.prompt).replace(
          "查询可用库存",
          secret.replace("f", "\\u0066"),
        );
        yield { type: "done", text };
      });
      expect(await compile()).toMatchObject({ status: "pending_extraction", candidates: [] });
    },
  );

  it("does not write a protected header echoed in usage metadata", async () => {
    const { compile, run, usage } = fixture();
    run.mockImplementation(async function* () {
      yield {
        type: "usage",
        provider: "fixture",
        model: "extract",
        inputTokens: 10,
        outputTokens: 1,
        providerRequestId: header,
      };
      yield { type: "done", text: '{"candidates":[]}' };
    });
    expect((await compile()).status).toBe("pending_extraction");
    expect(usage).not.toHaveBeenCalled();
  });

  it("never returns a provider exception or partial output and counts unaccounted usage", async () => {
    const { compile, run, usage } = fixture();
    run.mockImplementation(async function* (request) {
      yield {
        type: "usage",
        provider: "fixture",
        model: "extract",
        inputTokens: 10,
        outputTokens: 1,
      };
      yield { type: "text", text: proposal(request.prompt) };
      throw new Error([message, apiKey, header].join(" "));
    });
    const result = await compile();
    expect(result.status).toBe("pending_extraction");
    expect(usage).toHaveBeenCalledOnce();
    for (const value of [message, apiKey, header])
      expect(JSON.stringify(result)).not.toContain(value);
  });
});
