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

  it("runs parallel ticket branches and reviews the actual executor replies before a single join", async () => {
    const { prisma } = db;
    const system = asSystem(prisma);
    const second = randomUUID();
    const computer = await system.computer.create({
      data: { ...actor, scopeKey: second, homeKey: second, kind: "fake", state: "running" },
    });
    await system.bot.create({
      data: { ...actor, id: second, name: "Scheduler", color: "green", computerId: computer.id },
    });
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
      });
      const joined = final.execution!.assignments.find((a) => a.nodeKey === "join")!;
      const proof = await system.ticketComment.findFirstOrThrow({
        where: { spaceId, ticketId: joined.ticketId, authorBotId: { not: null } },
      });
      await system.ticketComment.update({ where: { id: proof.id }, data: { body: "Edited" } });
      await expect(client().delivery({ id, version: 1 })).resolves.toMatchObject({
        status: "stale",
        sources: [],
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
