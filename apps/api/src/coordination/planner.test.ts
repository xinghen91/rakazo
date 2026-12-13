import type { AgentRuntime, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import type { CoordinationPlan } from "@rakazo/core";
import {
  buildCoordinationPrompt,
  evaluateCoordinationPlan,
  MISSING_MODEL_RUN_ERROR,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { CoordinationPlannerDeps } from "./planner.js";
import { createCoordinationPlanner } from "./planner.js";

const scope = { userId: "member", spaceId: "workshop" };
const input = { business: "核算产能和物料，库存待确认。", rules: "库存 > 0 才可试制。" };
const draft: CoordinationPlan = {
  title: "试制计划",
  summary: "先核产能，确认库存后安排试制。",
  facts: [{ key: "stock", type: "number", value: null, source: "库存待确认" }],
  rules: [
    {
      id: "R1",
      description: "有库存才能试制",
      source: input.rules,
      test: { op: "gt", args: [{ fact: "stock" }, 0] },
    },
  ],
  nodes: [
    { key: "A", title: "核产能", role: "计划员", needs: [], output: "产能表" },
    { key: "B", title: "试制", role: "工艺员", guards: ["R1"], needs: [], output: "试制记录" },
  ],
  deliverables: ["产能表", "试制记录"],
};

function fixture(reply?: string, options: { scripted?: boolean; billingEnabled?: boolean } = {}) {
  const resolveModel = vi.fn<CoordinationPlannerDeps["resolveModel"]>(async ({ spaceId }) => ({
    provider: "fixture",
    id: spaceId,
  }));
  const usage = vi.fn();
  const prisma = {
    $transaction: (work: (tx: unknown) => Promise<void>) =>
      work({ usageRecord: { createMany: usage } }),
    spaceMember: { findUnique: async () => null },
  } as unknown as PrismaClient;
  const run = vi.fn<AgentRuntime["run"]>(async function* (request) {
    const event: AgentRuntimeEvent = {
      type: "usage",
      provider: request.model.provider,
      model: request.model.id,
      inputTokens: 42,
      outputTokens: 100,
    };
    await request.onUsage?.(event);
    yield { ...event, accounted: true };
    yield { type: "done", text: reply };
  });
  const runtime: AgentRuntime = {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: {
        scripted: !!options.scripted,
        streaming: true,
        compaction: true,
        tools: true,
      },
    }),
    run,
    abort: vi.fn(),
  };
  const plan = createCoordinationPlanner({
    prisma,
    resolveModel,
    runtime,
    billingEnabled: !!options.billingEnabled,
  });
  return { plan, run, usage, resolveModel };
}

describe("coordination planner", () => {
  it("resolves each actor's space independently and keeps missing facts local to their branch", async () => {
    const { plan, run, usage, resolveModel } = fixture(JSON.stringify(draft));
    const other = { ...scope, spaceId: "second" };
    const untrusted = { ...input, spaceId: other.spaceId, botId: "other", model: "other" };
    const result = await plan(scope, untrusted);
    expect(evaluateCoordinationPlan(result)).toMatchObject({ ready: ["A"], waiting: ["B"] });
    await plan(other, { business: input.business });
    expect(resolveModel.mock.calls).toEqual([[scope], [other]]);
    const [request, context] = run.mock.calls[0]!;
    const prompt = buildCoordinationPrompt(input);
    expect(request).toMatchObject({
      instructions: prompt.system,
      prompt: prompt.user,
      tools: [],
      history: [],
      model: { id: scope.spaceId },
    });
    expect(context).toMatchObject(scope);
    expect(run.mock.calls[1]![0].model.id).toBe(other.spaceId);
    expect(run.mock.calls[1]![0].threadId).not.toBe(request.threadId);
    expect(usage).toHaveBeenCalledTimes(2);
    expect(usage.mock.calls[0]![0].data).toMatchObject([{ ...scope, operationId: request.runId }]);
  });

  it("preserves validation details at the offending edges of the model's draft", async () => {
    const nodes = draft.nodes.map((node) =>
      node.key === "A" ? { ...node, needs: ["missing", "A"] } : node,
    );
    const { plan } = fixture(JSON.stringify({ ...draft, nodes }));
    await expect(plan(scope, input)).rejects.toMatchObject({
      code: "INVALID_COORDINATION_PLAN",
      details: {
        issues: [
          { code: "unknown_node", path: "nodes[0].needs[0]" },
          { code: "dependency_cycle", path: "nodes[0].needs[1]" },
        ],
      },
    });
  });

  it("rejects unparseable replies and never treats partial stream text as a plan", async () => {
    const { plan, run } = fixture("not JSON");
    await expect(plan(scope, input)).rejects.toMatchObject({ code: "INVALID_COORDINATION_PLAN" });
    run.mockImplementationOnce(async function* () {
      yield { type: "text", text: JSON.stringify(draft) };
    });
    await expect(plan(scope, input)).rejects.toMatchObject({ code: "COORDINATION_MODEL_EMPTY" });
  });

  it("refuses missing, invalid or scripted models before sending business data", async () => {
    const { plan, resolveModel, run } = fixture();
    resolveModel.mockRejectedValueOnce(new Error(MISSING_MODEL_RUN_ERROR));
    resolveModel.mockResolvedValueOnce({ provider: "fixture", id: " " });
    resolveModel.mockResolvedValueOnce({ provider: "scripted", id: "scripted" });
    for (let i = 0; i < 3; i++) {
      await expect(plan(scope, input)).rejects.toMatchObject({
        code: "COORDINATION_MODEL_REQUIRED",
      });
    }
    expect(run).not.toHaveBeenCalled();
    const offline = fixture(undefined, { scripted: true });
    await expect(offline.plan(scope, input)).rejects.toMatchObject({
      code: "COORDINATION_MODEL_REQUIRED",
    });
    expect(offline.resolveModel).not.toHaveBeenCalled();
  });

  it("does not resolve a model without billing access, a brief or a live request", async () => {
    const { plan, resolveModel } = fixture(undefined, { billingEnabled: true });
    await expect(plan(scope, input)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(plan(scope, { business: " " })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    const signal = AbortSignal.abort();
    await expect(plan(scope, input, signal)).rejects.toBe(signal.reason);
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it("discards a late completion after cancellation while accounting for the call", async () => {
    const { plan, run, usage } = fixture();
    const controller = new AbortController();
    run.mockImplementationOnce(async function* (request) {
      yield {
        type: "usage",
        provider: request.model.provider,
        model: request.model.id,
        inputTokens: 15,
        outputTokens: 75,
      };
      controller.abort();
      yield { type: "done", text: JSON.stringify(draft) };
    });
    await expect(plan(scope, input, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(run.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(usage).toHaveBeenCalledOnce();
  });

  it("keeps provider diagnostics and connection values out of public results", async () => {
    const marker = "fixture-private-value";
    const { plan, run, resolveModel } = fixture(JSON.stringify({ ...draft, summary: marker }));
    run.mockImplementationOnce(() => {
      throw new Error(marker);
    });
    await expect(plan(scope, input)).rejects.toMatchObject({
      code: "COORDINATION_MODEL_UNAVAILABLE",
      message: expect.not.stringContaining(marker),
    });
    resolveModel.mockResolvedValueOnce({ provider: "fixture", id: "text", apiKey: marker });
    await expect(plan(scope, input)).rejects.toMatchObject({
      kind: "UNPROCESSABLE_CONTENT",
      message: expect.not.stringContaining(marker),
    });
  });

  it("allows slow reasoning models past 60 seconds and times out at the 240s budget", async () => {
    const controller = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
    const { plan, run } = fixture();
    run.mockImplementationOnce(async function* (_request, context) {
      expect(context?.signal?.aborted).toBe(false);
      yield { type: "done", text: JSON.stringify(draft) };
    });
    try {
      await expect(plan(scope, input)).resolves.toEqual(draft);
      expect(timeoutSpy).toHaveBeenCalledWith(240_000);
    } finally {
      timeoutSpy.mockRestore();
    }

    const timeoutController = new AbortController();
    const abortSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeoutController.signal);
    run.mockImplementationOnce(async function* (_request, context) {
      await new Promise((_resolve, reject) => {
        context?.signal?.addEventListener("abort", () => reject(context.signal?.reason), {
          once: true,
        });
        timeoutController.abort(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        );
      });
    });
    try {
      await expect(plan(scope, input)).rejects.toMatchObject({
        code: "COORDINATION_MODEL_UNAVAILABLE",
        message: "The planning model timed out. Try again.",
      });
    } finally {
      abortSpy.mockRestore();
    }
  });
});
