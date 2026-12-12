import type { AgentRuntime, BackgroundJobPayloads, JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScriptedAgentRuntime } from "../runtime/scripted-runtime.js";
import { createLearningAutomationWorker, learningAutomationSweep } from "./automation-sweep.js";

type Payload = BackgroundJobPayloads["learning.compile"];
const payload: Payload = {
  spaceId: "space-a",
  kind: "conversation",
  policyRevision: 4,
  consentVersion: "9007199254740993",
  completed: "9007199254740994",
};
const signer = { spaceId: payload.spaceId, userId: "current-manager" };

function queue(spaceId = payload.spaceId, kind: string = payload.kind) {
  return {
    spaceId,
    organizationId: "organization",
    kind,
    policyRevision: payload.policyRevision,
    enabled: true,
    enabledByUserId: signer.userId,
    consentVersion: BigInt(payload.consentVersion),
    completed: BigInt(payload.completed),
    cursor: {
      completed: BigInt(payload.completed) + 1n,
      policy: {
        enabled: true,
        revision: payload.policyRevision,
        recipientOrgId: "organization",
        connectionId: "approved-model",
        conversations: true,
        documents: true,
        memories: true,
      },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Seek = { spaceId: string; policyRevision: number; kind: { gt: string } };
function scheduler(rows = [queue()]) {
  const capture = vi.fn(async () => []);
  const scan = vi.fn(
    async ({ where, take }: { where: { OR?: [unknown, unknown, Seek] }; take: number }) => {
      const after = where.OR?.[2];
      return rows
        .filter(
          (row) =>
            !after ||
            row.spaceId > after.spaceId ||
            (row.spaceId === after.spaceId &&
              (row.policyRevision > after.policyRevision ||
                (row.policyRevision === after.policyRevision && row.kind > after.kind.gt))),
        )
        .slice(0, take);
    },
  );
  const prisma = {
    learningPolicy: { findMany: capture },
    learningCompilationQueue: { findMany: scan },
  } as unknown as PrismaClient;
  const enqueue = vi.fn<JobPublisher["enqueue"]>(async () => {});
  const warnings = vi.spyOn(getLogger(), "warn").mockImplementation(() => {});
  const stop = new AbortController();
  const sweep = learningAutomationSweep(prisma, { enqueue } as unknown as JobPublisher);
  const tick = () => runAsSystem("scheduler", () => sweep(stop.signal));
  return { capture, scan, enqueue, warnings, stop, sweep, tick };
}

describe("learning automation scheduling", () => {
  it("captures first, preserves retry state and names only the exact consent and prefix", async () => {
    const row = queue();
    const f = scheduler([row]);
    await f.tick();
    expect(f.capture).toHaveBeenCalledBefore(f.scan);
    expect(f.enqueue).toHaveBeenCalledWith({
      name: "learning.compile",
      payload,
      replaceKey: expect.stringMatching(/^learning\.compile:[a-f0-9]{64}$/),
      keepExisting: true,
      maxAttempts: 3,
    });
    await f.tick();
    row.consentVersion++;
    await f.tick();
    row.completed--;
    await f.tick();
    row.kind = "document";
    await f.tick();
    row.policyRevision++;
    row.cursor.policy.revision++;
    await f.tick();
    row.spaceId = "space-b";
    await f.tick();
    const keys = f.enqueue.mock.calls.map(([job]) => job.replaceKey);
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(6);
    expect(JSON.stringify(f.enqueue.mock.calls)).not.toMatch(/current-manager|approved-model/);
  });

  it("bounds a serial pass and advances past failures, retired anchors and busy first pages", async () => {
    const rows = [..."abcdefg"].map((id) => queue(id));
    rows.push(queue("h"), queue("h", "document"), queue("h", "memory"), queue("i"));
    const f = scheduler(rows);
    const started = deferred();
    const release = deferred();
    f.enqueue.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      throw new Error("private provider failure");
    });
    const pass = f.tick();
    await started.promise;
    expect(f.enqueue).toHaveBeenCalledTimes(1);
    release.resolve();
    await pass;
    expect(f.enqueue).toHaveBeenCalledTimes(8);
    rows.splice(7, 1);
    await f.tick();
    const sent = f.enqueue.mock.calls.map(([job]) => job.payload);
    expect(sent.slice(8)).toEqual([
      { ...payload, spaceId: "h", kind: "document" },
      { ...payload, spaceId: "h", kind: "memory" },
      { ...payload, spaceId: "i" },
    ]);
    await f.tick();
    expect(f.enqueue.mock.calls[11]?.[0].payload).toEqual({ ...payload, spaceId: "a" });
    expect(JSON.stringify(f.warnings.mock.calls)).not.toContain("private");
  });

  it("isolates capture and queue failures, resumes and stops between enqueues", async () => {
    const f = scheduler([queue(), queue("b")]);
    f.scan.mockRejectedValueOnce(new Error("private query"));
    await f.tick();
    f.capture.mockRejectedValueOnce(new Error("private capture"));
    f.enqueue.mockImplementationOnce(async () => f.stop.abort());
    await f.tick();
    await f.tick();
    expect(f.capture).toHaveBeenCalledTimes(2);
    expect(f.enqueue).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.warnings.mock.calls)).not.toContain("private");
  });

  it("never discovers other tenants from a tenant or absent context", async () => {
    const f = scheduler();
    const call = () => f.sweep(f.stop.signal);
    await expect(call()).rejects.toThrow(IsolationError);
    await expect(runAsTenant(signer, call)).rejects.toThrow(IsolationError);
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.scan).not.toHaveBeenCalled();
  });
});

function worker(row = queue()) {
  const stop = new AbortController();
  const lookup = vi.fn(async (): Promise<typeof row | null> => row);
  const member = {
    member: { role: "member, admin" },
    organizationModelProvider: "fixture",
    organizationModelId: "extract",
  };
  const membership = vi.fn(async (): Promise<typeof member | null> => member);
  const settings = vi.fn(
    async (): Promise<{ modelCreditsEnabled: boolean } | null> => ({ modelCreditsEnabled: true }),
  );
  const prisma = {
    learningCompilationQueue: { findFirst: lookup },
    spaceMember: { findFirst: membership },
    deploymentSettings: { findUnique: settings },
  } as unknown as PrismaClient;
  const runtime: AgentRuntime = {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { scripted: false, streaming: true, tools: false, compaction: false },
    }),
    run: vi.fn(),
    abort: vi.fn(),
  };
  const resolveModel = vi.fn();
  const deps = { prisma, runtime, mode: "pi", resolveModel, signal: stop.signal };
  const run = vi.fn<NonNullable<Parameters<typeof createLearningAutomationWorker>[1]>>(
    async () => {},
  );
  const work = createLearningAutomationWorker(deps, run);
  const perform = (job = payload) => runAsSystem("worker", () => work(job));
  return { deps, lookup, member, membership, settings, stop, run, work, perform };
}

describe("learning compilation job", () => {
  it("rebinds the signer, passes an exact bigint lease position and leaves model resolution to execution", async () => {
    const f = worker();
    const actors: unknown[] = [];
    f.run.mockImplementation(async () => {
      actors.push(currentDbContext());
    });
    await f.perform();
    expect(actors).toEqual([{ kind: "tenant", ...signer }]);
    expect(f.membership).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          ...signer,
          organizationId: "organization",
          organizationModelConnectionId: "approved-model",
          member: { user: { deactivatedAt: null } },
        }),
      }),
    );
    expect(f.settings).toHaveBeenCalledOnce();
    expect(f.run).toHaveBeenCalledWith(
      { prisma: f.deps.prisma, execute: expect.any(Function) },
      { kind: "conversation", revision: 4, connectionId: "approved-model" },
      expect.any(AbortSignal),
      { completed: 9007199254740994n, consentVersion: 9007199254740993n },
    );
    expect(f.deps.resolveModel).not.toHaveBeenCalled();
    expect(f.deps.runtime.run).not.toHaveBeenCalled();
  });

  it("uses the deployment credit gate and the API resolver for the signer without a fallback", async () => {
    vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", "fixture");
    vi.stubEnv("OTEL_CAPTURE_CONTENT", "false");
    const f = worker();
    const row = queue();
    const { organizationId } = row;
    const policy = {
      ...row.cursor.policy,
      organizationId,
      documents: false,
      memories: false,
      startsAt: new Date(0),
      retentionDays: 30,
    };
    const member = {
      ...f.member,
      id: "membership",
      organizationId,
      organizationModelConnectionId: policy.connectionId,
    };
    const tx = {
      $queryRaw: async () => [],
      spaceMember: { findFirst: async () => member, findUnique: async () => member },
      spacePolicy: { findUnique: async () => null },
      learningPolicy: { findUnique: async () => policy },
      organizationModelConnection: {
        findFirst: async () => ({
          id: policy.connectionId,
          provider: "fixture",
          modelId: "extract",
          createdAt: new Date(0),
        }),
      },
      message: {
        findMany: async () => [
          {
            id: "example",
            threadId: "thread",
            seq: 1,
            replyToMessageId: null,
            blocks: [{ kind: "text", text: "Check stock before confirming delivery." }],
          },
        ],
      },
    };
    const credits = vi.fn(async () => null);
    Object.assign(f.deps.prisma.spaceMember, { findUnique: credits });
    Object.assign(f.deps.prisma, {
      $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    });
    f.deps.resolveModel.mockRejectedValue(new Error("unavailable"));
    f.run.mockImplementation(({ execute }, partition, signal) =>
      execute(
        {
          ...partition,
          actor: { ...signer, organizationId },
          events: [{ kind: "conversation", messageId: "example" }],
        },
        signal,
      ),
    );
    await f.perform();
    expect(credits).toHaveBeenCalledOnce();
    expect(f.deps.resolveModel).not.toHaveBeenCalled();
    f.settings.mockResolvedValueOnce({ modelCreditsEnabled: false });
    await f.perform();
    expect(f.deps.resolveModel).toHaveBeenCalledExactlyOnceWith(signer);
    expect(f.deps.runtime.run).not.toHaveBeenCalled();
  });

  it("does not accept job-provided identity, malformed positions, or a non-system dispatcher", async () => {
    const f = worker();
    await f.work(payload);
    await runAsTenant(signer, () => f.work(payload));
    const injected = { ...payload, userId: "other" };
    await f.perform(injected);
    for (const completed of ["", "-1", "01", "9223372036854775808"])
      await f.perform({ ...payload, completed });
    expect(f.lookup).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it("ignores jobs overtaken by a new grant, prefix, space, revision or source", async () => {
    const f = worker();
    for (const change of [
      { spaceId: "other" },
      { policyRevision: 5 },
      { kind: "memory" as const },
      { consentVersion: "9007199254740992" },
      { completed: "9007199254740995" },
    ])
      await f.perform({ ...payload, ...change });
    f.lookup.mockResolvedValueOnce(null);
    await f.perform();
    expect(f.membership).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it("neither schedules nor executes disabled, stale, unsigned or drained partitions", async () => {
    const rows = Array.from({ length: 8 }, () => queue());
    rows[0]!.enabled = false;
    rows[1]!.enabledByUserId = " ";
    rows[2]!.cursor.policy.enabled = false;
    rows[3]!.cursor.policy.revision++;
    rows[4]!.cursor.policy.conversations = false;
    rows[5]!.cursor.policy.recipientOrgId = "other";
    rows[6]!.cursor.policy.connectionId = "";
    rows[7]!.cursor.completed--;
    const f = scheduler(rows);
    await f.tick();
    expect(f.enqueue).not.toHaveBeenCalled();
    for (const row of rows) {
      const w = worker(row);
      await w.perform();
      expect(w.run).not.toHaveBeenCalled();
    }
  });

  it("does not substitute a manager, a model or a billing default", async () => {
    const f = worker();
    f.membership.mockResolvedValueOnce(null);
    await f.perform();
    f.membership.mockResolvedValueOnce({ ...f.member, member: { role: "member" } });
    await f.perform();
    f.membership.mockResolvedValueOnce({ ...f.member, organizationModelId: "" });
    await f.perform();
    f.settings.mockResolvedValueOnce(null);
    await f.perform();
    expect(f.run).not.toHaveBeenCalled();
    const api = createLearningAutomationWorker({ ...f.deps, billingEnabled: false }, f.run);
    await runAsSystem("api", () => api(payload));
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.settings).toHaveBeenCalledOnce();
  });

  it("stays offline for unknown modes and scripted runtime overrides", async () => {
    const f = worker();
    for (const override of [
      { mode: "scripted" },
      { mode: "unknown" },
      { runtime: new ScriptedAgentRuntime() },
    ]) {
      const handler = createLearningAutomationWorker({ ...f.deps, ...override }, f.run);
      await runAsSystem("worker", () => handler(payload));
    }
    expect(f.lookup).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });

  it("drops authorization failures and gives only a sanitized failure to retries", async () => {
    const f = worker();
    f.run.mockRejectedValueOnce(new IsolationError("private source"));
    await f.perform();
    f.run.mockRejectedValueOnce(new ClientError("FORBIDDEN", "private user"));
    await f.perform();
    for (const stage of [f.run, f.lookup, f.settings, f.membership]) {
      stage.mockRejectedValueOnce(new Error("private details"));
      await expect(f.perform()).rejects.toThrow(/^Learning compilation failed\.$/);
    }
  });

  it("signals in-flight work on shutdown and never starts a second attempt", async () => {
    const f = worker();
    const started = deferred();
    f.run.mockImplementation(async (_deps, _partition, signal) => {
      started.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      signal.throwIfAborted();
    });
    const pass = f.perform();
    await started.promise;
    f.stop.abort(new Error("private shutdown"));
    await expect(pass).rejects.toThrow(/^Learning compilation failed\.$/);
    await expect(f.perform()).rejects.toThrow(/^Learning compilation failed\.$/);
    expect(f.run).toHaveBeenCalledOnce();
  });
});
