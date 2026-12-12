import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { createAdapterContext } from "@rakazo/adapter-kit";
import {
  createArtifactStore,
  createBackgroundJobHandlers,
  createJobReconciler,
  createRunExecutor,
  createTicket,
  EncryptedSecretStore,
  FakeSandboxProvider,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  LocalAgentHomeStore,
  RunJobPublisher,
  RunStarter,
  RunWorkerHost,
  ScriptedAgentRuntime,
} from "@rakazo/adapters";
import { withAbort } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createBoardEvents,
  createDb,
  createOrganizationWithDefaultSpace,
  createThreadEvents,
  runAsSystem,
  runAsTenant,
  setSpacePaused,
} from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import type { CoordinationDispatch } from "./dispatch.js";
import { dispatchCoordinationNode, dispatchInTransaction } from "./dispatch.js";

const url = process.env.DATABASE_URL;
const postgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

postgres("coordination dispatch recovery after commit (PostgreSQL)", () => {
  const userId = randomUUID();
  const spaceId = randomUUID();
  const botId = randomUUID();
  const second = randomUUID();
  const actor = { userId, spaceId };
  let db: ReturnType<typeof createDb>;
  let dataDir: string;

  beforeAll(async () => {
    db = createDb(url!);
    dataDir = await mkdtemp(join(tmpdir(), "coordination-recovery-"));
    const system = asSystem(db.prisma);
    await system.user.create({
      data: { id: userId, name: "Recovery", email: `${userId}@example.test`, labs: ["board"] },
    });
    await createOrganizationWithDefaultSpace(system, {
      userId,
      orgId: spaceId,
      name: "Recovery",
      slug: spaceId,
    });
    const computer = await system.computer.create({
      data: { ...actor, scopeKey: botId, homeKey: botId, kind: "fake", state: "running" },
    });
    await system.bot.create({
      data: { ...actor, id: botId, name: "Planner", color: "blue", computerId: computer.id },
    });
    const scheduler = await system.computer.create({
      data: { ...actor, scopeKey: second, homeKey: second, kind: "fake", state: "running" },
    });
    await system.bot.create({
      data: { ...actor, id: second, name: "Scheduler", color: "green", computerId: scheduler.id },
    });
  });

  afterAll(async () => {
    if (db) {
      const system = asSystem(db.prisma);
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  // End the writer's lifetime exactly where launch would next call wakeRun. The
  // replacement has a separate pool and shares no jobs, listeners or promises.
  async function commitWithoutWake() {
    const writer = createDb(url!);
    const jobs = new InMemoryJobQueue();
    const enqueue = vi.spyOn(jobs, "enqueue");
    const boardEvents = createBoardEvents();
    const { prisma } = writer;
    try {
      return await runAsTenant(actor, async () => {
        const root = await createTicket({ prisma }, { ...actor, title: "Root" });
        if (!root.ticket) throw new Error(root.error);
        const input: CoordinationDispatch = {
          rootTicketId: root.ticket.id,
          confirmed: true,
          planVersion: 1,
          round: 1,
          botId,
          nodeKey: "stock",
          idempotencyKey: randomUUID(),
          plan: {
            title: "Order",
            summary: "Check stock",
            facts: [],
            rules: [],
            nodes: [
              {
                key: "stock",
                title: "Stock",
                role: "Planner",
                needs: [],
                output: "Inventory",
                fields: [{ key: "quantity", type: "number", unit: "items" }],
              },
            ],
            deliverables: ["Inventory"],
          },
        };
        const receipt = await prisma.$transaction((tx) =>
          dispatchInTransaction(tx, { prisma, jobs, boardEvents }, actor, input),
        );
        expect(receipt.created).toBe(true);
        expect(enqueue).not.toHaveBeenCalled();
        return { receipt, input };
      });
    } finally {
      await jobs.close();
      await prisma.$disconnect();
      await writer.pool.end();
    }
  }

  it.each(["worker", "memory", "paused"] as const)(
    "handles a committed ticket run without a producer wake (%s)",
    async (mode) => {
      const { input, receipt } = await commitWithoutWake();
      const { ticketId, runId, taskId, threadId } = receipt;
      const { prisma } = db;
      const system = asSystem(prisma);
      const readRun = () =>
        system.run.findUniqueOrThrow({
          where: { id: runId },
          include: { task: true, thread: true, attempts: true },
        });
      expect(await readRun()).toMatchObject({
        ...actor,
        botId,
        trigger: "tickets",
        status: "queued",
        wakeAt: null,
        leaseFence: 0,
        attempts: [],
        task: { id: taskId, status: "queued" },
        thread: { id: threadId, ticketId },
      });
      const realtime = new InMemoryRealtimeFanout();
      const queue = new InMemoryJobQueue();
      const starter = new RunStarter(realtime);
      const jobs = mode === "memory" ? queue : new RunJobPublisher(prisma, queue, starter);
      const runtime = new ScriptedAgentRuntime();
      const turns = vi.spyOn(runtime, "run");
      const deps = {
        prisma,
        jobs,
        runtime,
        dataDir,
        events: createThreadEvents(prisma, realtime),
        sandbox: new FakeSandboxProvider(),
        home: new LocalAgentHomeStore(dataDir),
        artifacts: createArtifactStore(dataDir, prisma, {}),
        memory: new MarkdownMemoryStore(prisma),
        memoryProviders: { resolve: async () => null },
        secretStore: new EncryptedSecretStore(randomUUID()),
        secrets: [],
      };
      const executor = createRunExecutor(deps);
      const handlers = createBackgroundJobHandlers({ ...deps, executor, workerId: randomUUID() });
      const replay = () =>
        runAsTenant(actor, () =>
          dispatchCoordinationNode(
            { prisma, jobs, boardEvents: createBoardEvents() },
            actor,
            input,
          ),
        );
      const enqueue = vi.spyOn(jobs, "enqueue");
      try {
        // Replaying a lost response must not supply the missing wake for this test.
        expect(await replay()).toEqual({ ...receipt, created: false });
        expect(enqueue).not.toHaveBeenCalled();
        if (mode === "memory") {
          const reconciler = createJobReconciler({ prisma, jobs });
          await queue.start(handlers);
          try {
            await runAsSystem("recover committed dispatch", () => reconciler.reconcileOnce());
            await queue.awaitIdle();
            expect(queue.failureCounts()).toEqual([]);
          } finally {
            await reconciler.stop();
          }
        } else {
          const host = new RunWorkerHost(prisma, realtime, starter);
          const delivered = deferred();
          const resume = handlers["run.continue"];
          handlers["run.continue"] = async (payload, execution) => {
            if (payload.runId !== runId) return;
            const resumed = resume(payload, execution);
            delivered.resolve(resumed);
            await resumed;
          };
          try {
            if (mode === "paused") await setSpacePaused(system, spaceId, true);
            await host.start(handlers);
            await withAbort(delivered.promise, AbortSignal.timeout(10_000));
          } finally {
            await host.stop();
            if (mode === "paused") await setSpacePaused(system, spaceId, false);
          }
        }
      } finally {
        await jobs.close();
        await realtime.close();
      }
      if (mode === "paused") {
        expect(await readRun()).toMatchObject({ status: "cancelled", attempts: [], leaseFence: 0 });
        expect(turns).not.toHaveBeenCalled();
        return;
      }
      expect(await readRun()).toMatchObject({
        status: "completed",
        error: null,
        leaseFence: 1,
        task: { id: taskId, status: "completed" },
        attempts: [{ fence: 1, status: "completed" }],
      });
      expect(turns).toHaveBeenCalledTimes(1);
      const history = await system.ticketEvent.findMany({
        where: { ticketId, spaceId, kind: { in: ["run_started", "run_completed"] } },
        orderBy: { kind: "asc" },
        select: { kind: true, metadata: true },
      });
      expect(history).toEqual([
        { kind: "run_completed", metadata: { runId } },
        { kind: "run_started", metadata: { runId } },
      ]);
      expect(await system.run.count({ where: { threadId } })).toBe(1);
    },
  );

  async function parallelBranches(prisma = db.prisma) {
    const system = asSystem(prisma);
    const realtime = new InMemoryRealtimeFanout();
    const jobs = new InMemoryJobQueue();
    const runtime = new ScriptedAgentRuntime();
    const original = runtime.run.bind(runtime);
    const turns = vi.spyOn(runtime, "run").mockImplementation(async function* (request, context) {
      const run = await system.run.findUniqueOrThrow({
        where: { id: request.runId },
        select: { botId: true, thread: { select: { ticketId: true } } },
      });
      const id = run.thread.ticketId!;
      yield* original(
        {
          ...request,
          script: [
            { toolCalls: [{ name: "ticket_get", args: { id } }] },
            {
              toolCalls: [
                {
                  name: "ticket_comment",
                  args: {
                    id,
                    body: JSON.stringify({ quantity: run.botId === second ? 112 : 130 }),
                  },
                },
              ],
            },
            { assistant: "Background narrative", complete: true },
          ],
        },
        context,
      );
    });
    const changes: string[] = [];
    await realtime.subscribe(`space-changes:${spaceId}`, (kind) => changes.push(kind));
    const deps = {
      prisma,
      jobs,
      runtime,
      dataDir,
      events: createThreadEvents(prisma, realtime),
      sandbox: new FakeSandboxProvider(),
      home: new LocalAgentHomeStore(dataDir),
      artifacts: createArtifactStore(dataDir, prisma, {}),
      memory: new MarkdownMemoryStore(prisma),
      memoryProviders: { resolve: async () => null },
      secretStore: new EncryptedSecretStore(randomUUID()),
      secrets: [],
    };
    const handlers = createBackgroundJobHandlers({
      ...deps,
      executor: createRunExecutor(deps),
      workerId: randomUUID(),
    });
    const plan = {
      title: "Dispatch",
      summary: "Schedule a delivery",
      facts: [],
      rules: [],
      nodes: [
        {
          key: "stock",
          title: "Stock",
          role: "Planner",
          needs: [],
          output: "Inventory",
          fields: [{ key: "quantity", type: "number", unit: "items" }],
        },
        {
          key: "load",
          title: "Load",
          role: "Scheduler",
          needs: [],
          output: "Capacity",
          fields: [{ key: "quantity", type: "number", unit: "items" }],
        },
        {
          key: "join",
          title: "Schedule",
          role: "Lead",
          needs: ["stock", "load"],
          output: "Schedule",
        },
      ],
      deliverables: ["Schedule"],
    };
    const client = () =>
      createRouterClient(
        createRouter({
          prisma,
          jobs,
          boardEvents: createBoardEvents(realtime),
          artifacts: deps.artifacts,
          coordinationPlanner: async () => plan,
          env: {
            deploymentLabs: ["board"],
            deploymentModelConfigured: true,
            defaultModel: "test",
            defaultProvider: "openai",
          },
        } as unknown as RouterDeps),
        {
          context: {
            actor: { ...actor, email: `${userId}@example.test`, isDeploymentOwner: false },
          },
        },
      ).coordination;
    return { system, deps, jobs, realtime, handlers, turns, changes, client };
  }

  async function commitJoinWithoutWake() {
    const writer = createDb(url!);
    const { client, jobs, realtime, handlers, turns } = await parallelBranches(writer.prisma);
    try {
      await jobs.start(handlers);
      const { id, revision } = await client().propose({
        requestId: randomUUID(),
        business: "Schedule the order",
      });
      await client().start({ id, revision, requestId: randomUUID(), confirmed: true });
      await jobs.awaitIdle();
      const initial = (await client().get({ id })).execution!;
      expect(initial.assignments.map((a) => a.nodeKey).sort()).toEqual(["load", "stock"]);
      const reviews = initial.assignments.map((item) => ({
        id,
        revision: initial.revision,
        requestId: randomUUID(),
        nodeKey: item.nodeKey,
        round: item.round,
        version: item.evidence!.version,
        decision: "accepted" as const,
        reason: "Verified the executor output",
      }));
      // Independent reviewers read the same revision. Either can win the draft lock.
      const results = await Promise.allSettled(reviews.map((request) => client().review(request)));
      expect(results.filter((r) => r.status === "rejected")).toMatchObject([
        { reason: { code: "COORDINATION_CHANGED" } },
      ]);
      const partial = await client().get({ id });
      expect(partial.execution!.revision).toBe(initial.revision + 1);
      expect(partial.execution!.assignments).toHaveLength(2);
      expect(partial.decisions.join?.reason).toBe("dependencies");
      const loser = reviews[results.findIndex((r) => r.status === "rejected")]!;
      const remaining = partial.execution!.assignments.find((a) => a.nodeKey === loser.nodeKey)!;
      expect(remaining.review).toBeUndefined();
      expect(remaining.evidence!.version).toBe(loser.version);
      const retry = { ...loser, revision: partial.execution!.revision, requestId: randomUUID() };

      // Drop the post-commit handoff. No timer or queued job may survive the writer.
      const lost: string[] = [];
      const enqueue = jobs.enqueue.bind(jobs);
      vi.spyOn(jobs, "enqueue").mockImplementation(async (job) => {
        if (job.name === "run.continue") lost.push(job.payload.runId);
        else await enqueue(job);
      });
      await Promise.all([client().review(retry), client().review(retry)]);
      const committed = (await client().get({ id })).execution!;
      expect(committed.revision).toBe(initial.revision + 2);
      expect(committed.assignments).toHaveLength(3);
      expect(committed.assignments.filter((a) => a.review === "accepted")).toHaveLength(2);
      const join = committed.assignments.find((a) => a.nodeKey === "join")!;
      expect(join).toMatchObject({ round: 1, status: "queued" });
      expect(lost).toEqual([join.runId]);
      expect(turns).toHaveBeenCalledTimes(2);
      return { retry, committed, join, branches: initial.assignments };
    } finally {
      await jobs.close();
      await realtime.close();
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  }

  it("recovers one join across concurrent reviews, a lost wake and competing restart scans", async () => {
    const { retry, committed, join, branches } = await commitJoinWithoutWake();
    const { client, system, deps, jobs, realtime, handlers, turns } = await parallelBranches();
    const runId = join.runId!;
    const workers = [new RunStarter(realtime), new RunStarter(realtime)].map((starter) => ({
      host: new RunWorkerHost(db.prisma, realtime, starter),
      delivered: deferred(),
    }));
    const ready = deferred();
    const release = deferred();
    let arrivals = 0;
    try {
      await jobs.start(handlers);
      const enqueue = vi.spyOn(jobs, "enqueue");
      expect((await client().review(retry)).execution).toEqual(committed);
      expect(enqueue).not.toHaveBeenCalled();
      expect(await system.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        ...actor,
        status: "queued",
        wakeAt: null,
        leaseFence: 0,
      });

      // Both startup scans must discover this run before either executor can claim it.
      for (const { host, delivered } of workers) {
        const workerHandlers = createBackgroundJobHandlers({
          ...deps,
          workerId: randomUUID(),
          executor: createRunExecutor(deps),
        });
        const resume = workerHandlers["run.continue"];
        workerHandlers["run.continue"] = async (payload, execution) => {
          if (payload.runId !== runId) return;
          if (++arrivals === workers.length) ready.resolve();
          await release.promise;
          const resumed = resume(payload, execution);
          delivered.resolve(resumed);
          await resumed;
        };
        await host.start(workerHandlers);
      }
      const timeout = AbortSignal.timeout(10_000);
      await withAbort(ready.promise, timeout);
      release.resolve();
      await withAbort(Promise.all(workers.map((w) => w.delivered.promise)), timeout);
      const final = (await client().review(retry)).execution!;
      await jobs.awaitIdle();
      expect(jobs.failureCounts()).toEqual([]);
      expect(final.revision).toBe(committed.revision);
      expect(final.assignments.find((a) => a.nodeKey === "join")).toMatchObject({
        ticketId: join.ticketId,
        runId,
        round: 1,
        status: "completed",
      });
      expect(turns.mock.calls.map(([request]) => request.runId)).toEqual([runId]);
      const parents = await system.ticketLink.findMany({
        where: { kind: "parent", toTicketId: committed.rootTicketId! },
      });
      expect(parents.map((edge) => edge.fromTicketId).sort()).toEqual(
        committed.assignments.map((a) => a.ticketId).sort(),
      );
      const edges = await system.ticketLink.findMany({
        where: { kind: "blocks", toTicketId: join.ticketId },
      });
      expect(edges.map((edge) => edge.fromTicketId).sort()).toEqual(
        branches.map((a) => a.ticketId).sort(),
      );
      const runs = await system.run.findMany({
        where: { ...actor, thread: { ticketId: join.ticketId } },
        include: { attempts: true },
      });
      expect(runs).toMatchObject([
        { id: runId, leaseFence: 1, attempts: [{ fence: 1, status: "completed" }] },
      ]);
    } finally {
      release.resolve();
      await Promise.all(workers.map(({ host }) => host.stop()));
      await jobs.close();
      await realtime.close();
    }
  });

  it("runs parallel ticket branches and reviews the actual executor replies before a single join", async () => {
    const { system, deps, jobs, realtime, handlers, turns, changes, client } =
      await parallelBranches();
    try {
      await jobs.start(handlers);
      const { id, revision } = await client().propose({
        requestId: randomUUID(),
        business: "Schedule the order",
      });
      const command = {
        id,
        revision,
        requestId: randomUUID(),
        confirmed: true as const,
        retryPolicy: { maxRetries: 1, minutes: 30, allowReassignment: true },
      };
      const [start, retry] = await Promise.all([client().start(command), client().start(command)]);
      expect(start.execution!.rootTicketId).toBe(retry.execution!.rootTicketId);
      await jobs.awaitIdle();
      const read = async () => client().get({ id });
      const pending = await read();
      expect(pending.execution!.assignments.map((a) => a.status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(new Set(pending.execution!.assignments.map((a) => a.botName)).size).toBe(2);
      expect(pending.decisions.join?.reason).toBe("dependencies");
      expect(turns).toHaveBeenCalledTimes(2);
      expect(changes).toContain("board");
      expect(changes).toContain("runs");
      const review = async (nodeKey: string, decision: "accepted" | "rejected" = "accepted") => {
        const snapshot = (await read()).execution!;
        const item = snapshot.assignments.find((a) => a.nodeKey === nodeKey)!;
        expect([112, 130]).toContain(JSON.parse(item.evidence!.text).quantity);
        const request = {
          id,
          nodeKey,
          revision: snapshot.revision,
          requestId: randomUUID(),
          round: item.round,
          decision,
          version: item.evidence!.version,
          reason: "Verified the executor output",
        };
        await Promise.all([client().review(request), client().review(request)]);
        await jobs.awaitIdle();
      };
      const stock = pending.execution!.assignments.find((a) => a.nodeKey === "stock")!;
      const source = await system.run.findFirstOrThrow({
        where: { ...actor, thread: { ticketId: stock.ticketId }, status: "completed" },
      });
      const context = createAdapterContext(actor, source.botId, randomUUID());
      const name = "inventory.csv";
      const bytes = Buffer.from("item,count\nA,10");
      const mimeType = "text/csv";
      const stored = await deps.artifacts.put({ name, mimeType, bytes }, context);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const file = await system.artifact.create({
        data: {
          ...actor,
          botId: source.botId,
          runId: source.id,
          name,
          mimeType,
          size: bytes.length,
          storageKey: stored.id,
          hash,
        },
      });
      const currentStock = async () =>
        (await read()).execution!.assignments.find((a) => a.nodeKey === "stock")!;
      const result = await currentStock();
      expect(result.evidence?.files).toMatchObject([
        { artifactId: file.id, fileVersion: 1, name, sha256: hash },
      ]);
      expect(result.evidence?.version).not.toBe(stock.evidence!.version);
      expect(JSON.stringify(result)).not.toContain(stored.id);
      await expect(
        client().review({
          id,
          nodeKey: "stock",
          revision: pending.execution!.revision,
          requestId: randomUUID(),
          round: stock.round,
          decision: "accepted",
          version: stock.evidence!.version,
          reason: "Old text-only result",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await review("stock");
      expect(turns).toHaveBeenCalledTimes(2);
      await review("load");
      expect(turns).toHaveBeenCalledTimes(3);
      await expect(client().delivery({ id })).resolves.toMatchObject({
        status: "blocked",
        versions: [],
      });
      await review("join", "rejected");
      const rejected = (await read()).execution!;
      const prior = rejected.assignments.find((a) => a.nodeKey === "join")!;
      const nextBot = prior.botId === second ? botId : second;
      const retryCommand = {
        id,
        revision: rejected.revision,
        planVersion: revision,
        requestId: randomUUID(),
        nodeKey: "join",
        round: prior.round,
        runId: prior.runId!,
        version: prior.evidence!.version,
        confirmed: true as const,
        action: "reassign" as const,
        botId: nextBot,
        reason: "Review the two calculations independently",
        cause: "rejected" as const,
      };
      await Promise.all([client().rework(retryCommand), client().rework(retryCommand)]);
      await jobs.awaitIdle();
      const rerun = (await read()).execution!.assignments.find((a) => a.nodeKey === "join")!;
      expect(rerun).toMatchObject({ round: 2, status: "completed", botId: nextBot });
      expect(rerun.runId).not.toBe(prior.runId);
      expect(rerun.evidence!.version).not.toBe(prior.evidence!.version);
      await review("join");
      const final = await read();
      expect(Object.values(final.decisions).map((d) => d.status)).toEqual([
        "accepted",
        "accepted",
        "accepted",
      ]);
      expect(final.execution!.assignments).toHaveLength(3);
      expect(turns).toHaveBeenCalledTimes(4);
      expect(jobs.failureCounts()).toEqual([]);
      const preview = await client().delivery({ id });
      expect(preview).toMatchObject({
        status: "needs_confirmation",
        version: 1,
        versions: [],
        conflicts: [{ key: "field:quantity" }],
      });
      const difference = preview.conflicts[0]!;
      expect(difference.alternatives.map((a) => a.value).sort()).toEqual([112, 130]);
      const selected = difference.alternatives.find((a) => a.value === 112)!;
      const confirmation = {
        id,
        revision: preview.revision,
        requestId: randomUUID(),
        reason: "Checked all outputs",
        choices: [{ key: difference.key, nodeKey: selected.nodeKey, ref: selected.ref }],
        digest: preview.digest!,
      };
      await expect(
        client().confirmDelivery({ ...confirmation, digest: "0".repeat(64) }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        client().confirmDelivery({ ...confirmation, choices: [] }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        client().confirmDelivery({
          ...confirmation,
          choices: [{ key: difference.key, nodeKey: selected.nodeKey, ref: "comment:unverified" }],
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const confirmed = await Promise.all([
        client().confirmDelivery(confirmation),
        client().confirmDelivery(confirmation),
      ]);
      for (const result of confirmed) {
        expect(result).toMatchObject({
          status: "delivered",
          version: 1,
          versions: [1],
          revision: preview.revision + 1,
          decision: { reviewerId: userId, choices: confirmation.choices },
          conflicts: preview.conflicts,
        });
        expect(result.sources).toHaveLength(3);
        expect(result.merged).toContainEqual(
          expect.objectContaining({
            key: "field:quantity",
            value: 112,
            unit: "items",
            nodeKey: selected.nodeKey,
          }),
        );
        expect(JSON.stringify(result)).not.toContain(stored.id);
      }
      await expect(
        client().confirmDelivery({ ...confirmation, reason: "changed" }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(client().delivery({ id, version: 1 })).resolves.toMatchObject({
        status: "delivered",
        versions: [1],
        conflicts: preview.conflicts,
      });
      const reopen = {
        id,
        requestId: randomUUID(),
        revision: preview.revision + 1,
        version: 1,
        reason: "Recheck the inventory constraint",
      };
      const denied = { code: "CONFLICT" };
      for (const patch of [
        { version: 2 },
        { revision: preview.revision },
        { requestId: confirmation.requestId },
      ]) {
        await expect(client().reopenDelivery({ ...reopen, ...patch })).rejects.toMatchObject(
          denied,
        );
      }
      const [next, duplicate] = await Promise.all([
        client().reopenDelivery(reopen),
        client().reopenDelivery(reopen),
      ]);
      expect(next).toEqual(duplicate);
      expect(next).toMatchObject({
        status: "needs_confirmation",
        version: 2,
        versions: [1],
        revision: reopen.revision + 1,
        conflicts: preview.conflicts,
        merged: [],
        reopened: { reason: reopen.reason, reviewerId: userId },
      });
      expect(next.decision).toBeUndefined();
      expect(next.digest).not.toBe(preview.digest);
      expect(await client().delivery({ id })).toEqual(next);
      await expect(client().reopenDelivery({ ...reopen, reason: "Changed" })).rejects.toMatchObject(
        denied,
      );
      await expect(
        client().control({
          id,
          revision: next.revision,
          requestId: reopen.requestId,
          action: "pause",
          reason: "reused",
        }),
      ).rejects.toMatchObject(denied);
      const secondConfirmation = {
        ...confirmation,
        requestId: randomUUID(),
        revision: next.revision,
        digest: next.digest!,
        reason: "Verified again",
      };
      await expect(
        client().confirmDelivery({ ...secondConfirmation, digest: preview.digest! }),
      ).rejects.toMatchObject(denied);
      await expect(
        client().confirmDelivery({ ...secondConfirmation, choices: [] }),
      ).rejects.toMatchObject(denied);
      const revised = await client().confirmDelivery(secondConfirmation);
      expect(revised).toMatchObject({
        status: "delivered",
        version: 2,
        versions: [1, 2],
        reason: secondConfirmation.reason,
        reopened: { reason: reopen.reason, reviewerId: userId },
      });
      expect(await client().delivery({ id, version: 2 })).toMatchObject({
        status: "delivered",
        version: 2,
        reopened: revised.reopened,
        decision: revised.decision,
      });
      await expect(client().delivery({ id, version: 1 })).resolves.toMatchObject({
        status: "delivered",
        version: 1,
        reason: confirmation.reason,
        conflicts: preview.conflicts,
      });
      await expect(client().reopenDelivery(reopen)).rejects.toMatchObject(denied);
      expect(turns).toHaveBeenCalledTimes(4);
      const joined = final.execution!.assignments.find((a) => a.nodeKey === "join")!;
      const proof = await system.ticketComment.findFirstOrThrow({
        where: { spaceId, ticketId: joined.ticketId, authorBotId: { not: null } },
      });
      await system.ticketComment.update({ where: { id: proof.id }, data: { body: "Edited" } });
      await expect(
        client().reopenDelivery({
          ...reopen,
          version: 2,
          revision: revised.revision,
          requestId: randomUUID(),
        }),
      ).rejects.toMatchObject(denied);
      await expect(client().delivery({ id, version: 1 })).resolves.toMatchObject({
        status: "stale",
        sources: [],
        conflicts: [],
        merged: [],
      });
      const latestJoin = async () =>
        (await read()).execution!.assignments.find((a) => a.nodeKey === "join")!;
      expect((await latestJoin()).review).toBe("stale");
      expect((await latestJoin()).evidence).toBeUndefined();
      await system.ticketComment.delete({ where: { id: proof.id } });
      expect((await latestJoin()).review).toBe("stale");
      expect((await latestJoin()).evidence).toBeUndefined();
      await deps.artifacts.remove(stored.id, context);
      const broken = await currentStock();
      expect(broken).toMatchObject({ review: "stale", filesInvalid: true });
      expect(broken.evidence).toBeUndefined();
    } finally {
      await jobs.close();
      await realtime.close();
    }
  });
});
