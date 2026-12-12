import { randomBytes, randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { createTicket, mcpToolName } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { createDb, LocalKeyProvider, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import type { CoordinationPlanner } from "./planner.js";

const plan: CoordinationPlan = {
  title: "Delivery",
  summary: "Prepare a delivery schedule",
  facts: [],
  rules: [],
  deliverables: ["schedule"],
  nodes: [
    { key: "stock", title: "Stock", role: "materials", needs: [], output: "inventory" },
    { key: "load", title: "Capacity", role: "scheduler", needs: [], output: "hours" },
    {
      key: "final",
      title: "Review",
      role: "reviewer",
      needs: ["stock", "load"],
      output: "schedule",
    },
  ],
};
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!enabled)("private coordination drafts (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  const org = randomUUID(),
    spaceId = randomUUID(),
    otherSpace = randomUUID(),
    userId = randomUUID(),
    peer = randomUUID();
  const actor: Actor = {
    spaceId,
    userId,
    email: `${userId}@rakazo.test`,
    isDeploymentOwner: false,
  };
  const notify = vi.fn(async (_spaceId: string) => {});
  const enqueue = vi.fn(async (_job: unknown) => {});
  const client = (coordinationPlanner: CoordinationPlanner, caller = actor) =>
    createRouterClient(
      createRouter({
        prisma: db.prisma,
        env: {
          deploymentLabs: ["board"],
          deploymentModelConfigured: true,
          defaultProvider: "openai",
          defaultModel: "test",
        },
        jobs: { enqueue },
        boardEvents: { notify },
        coordinationPlanner,
      } as unknown as RouterDeps),
      { context: { actor: caller } },
    ).coordination;
  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!, {
      encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: "draft-test", key: randomBytes(32) }]),
    });
    await runAsSystem("coordination fixtures", async () => {
      const prisma = db.prisma;
      await prisma.organization.create({
        data: { id: org, name: "Drafts", slug: org, createdAt: new Date() },
      });
      for (const id of [spaceId, otherSpace])
        await prisma.space.create({
          data: { id, organizationId: org, name: id, isDefault: id === spaceId },
        });
      for (const id of [userId, peer]) {
        await prisma.user.create({
          data: { id, name: id, email: `${id}@rakazo.test`, emailVerified: false },
        });
        const member = { organizationId: org, userId: id, role: "owner", createdAt: new Date() };
        await prisma.member.create({ data: { ...member, id: randomUUID() } });
        await prisma.spaceMember.create({
          data: { ...member, id: randomUUID(), spaceId: otherSpace },
        });
      }
    });
  });
  afterAll(async () => {
    if (!db) return;
    await runAsSystem("coordination cleanup", async () => {
      await db.prisma.organization.deleteMany({ where: { id: org } });
      await db.prisma.user.deleteMany({ where: { id: { in: [userId, peer] } } });
    });
    await db.prisma.$disconnect();
    await db.pool.end();
  });
  it("persists a private encrypted proposal and never issues a second inference for a replay", async () => {
    const generate = vi.fn(async () => plan);
    const input = {
      requestId: randomUUID(),
      business: "Schedule cabinet delivery",
      rules: "Check stock first",
    };
    const draft = await client(generate).propose(input);
    expect(draft.decisions).toMatchObject({
      stock: { status: "ready" },
      load: { status: "ready" },
      final: { status: "waiting" },
    });
    expect(await client(generate).propose(input)).toEqual(draft);
    await expect(client(generate).propose({ ...input, rules: "Changed" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await client(generate).get({ id: draft.id })).toEqual(draft);
    const [raw] = await runAsTenant(
      actor,
      () =>
        db.prisma.$queryRaw<
          { content: string }[]
        >`SELECT content FROM coordination_drafts WHERE id=${draft.id}`,
    );
    expect(raw?.content).toBeTruthy();
    expect(raw?.content).not.toContain(input.business);
    for (const caller of [
      { ...actor, spaceId: otherSpace },
      { ...actor, userId: peer, email: `${peer}@rakazo.test` },
    ]) {
      expect(await client(generate, caller).list()).toEqual([]);
      await expect(client(generate, caller).get({ id: draft.id })).rejects.toThrow();
      expect(
        await runAsTenant(caller, () =>
          db.prisma.coordinationDraft.count({ where: { id: draft.id } }),
        ),
      ).toBe(0);
    }
  });
  it("rejects a duplicate in flight and allows a retry after a failed model response", async () => {
    const started = deferred(),
      release = deferred();
    const input = { requestId: randomUUID(), business: "Manufacturing plan" };
    const api = client(async () => {
      started.resolve();
      await release.promise;
      throw new ClientError("SERVICE_UNAVAILABLE", "model failed");
    });
    const pending = api.propose(input);
    await started.promise;
    try {
      await expect(api.propose(input)).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      release.resolve();
    }
    await expect(pending).rejects.toMatchObject({ kind: "SERVICE_UNAVAILABLE" });
    const replay = await client(async () => plan).propose(input);
    expect(replay.revision).toBe(2);
    expect((await api.list()).filter((row) => row.id === replay.id)).toHaveLength(1);
  });

  it("confirms one encrypted snapshot, issues only eligible work once and records controls", async () => {
    const api = client(async () => plan);
    const brief = { requestId: randomUUID(), business: "Internal demand assumptions" };
    const draft = await api.propose(brief);
    const id = draft.id;
    const request = {
      id,
      requestId: randomUUID(),
      revision: draft.revision,
      confirmed: true as const,
    };
    const botIds = [randomUUID(), randomUUID()];
    await runAsTenant(actor, async () => {
      for (const [position, botId] of botIds.entries())
        await db.prisma.bot.create({
          data: {
            id: botId,
            spaceId,
            userId,
            name: `Planner ${position}`,
            color: "blue",
            position,
            maxTaskConcurrency: 1,
          },
        });
    });
    for (const caller of [
      { ...actor, spaceId: otherSpace },
      { ...actor, userId: peer, email: `${peer}@rakazo.test` },
    ])
      await expect(client(async () => plan, caller).start(request)).rejects.toThrow();
    await expect(api.start({ ...request, revision: 2 })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    await expect(
      api.start({
        ...request,
        state: { nodes: { stock: { status: "accepted" } } },
      } as typeof request),
    ).rejects.toThrow();
    expect(enqueue).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([api.start(request), api.start(request)]);
    const execution = a.execution!;
    expect(execution.rootTicketId).toBeTruthy();
    expect(b.execution).toEqual(execution);
    expect(execution.assignments.map((item) => [item.nodeKey, item.botName, item.status])).toEqual([
      ["stock", "Planner 0", "queued"],
      ["load", "Planner 1", "queued"],
    ]);
    expect(a.decisions).toMatchObject({
      stock: { reason: "running" },
      final: { reason: "dependencies" },
    });
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await api.propose(brief)).execution).toEqual(execution);
    await expect(api.start({ ...request, requestId: randomUUID() })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    const other = await api.propose({ ...brief, requestId: randomUUID() });
    await expect(api.start({ ...request, id: other.id })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    expect((await api.get({ id: other.id })).execution).toBeUndefined();
    const pause = {
      id,
      action: "pause" as const,
      revision: 1,
      reason: "Internal inventory audit",
      requestId: randomUUID(),
    };
    expect((await api.control(pause)).execution).toMatchObject({ phase: "paused", revision: 2 });
    await expect(api.control({ ...pause, reason: "different" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    await expect(
      api.control({ ...pause, requestId: randomUUID(), action: "resume" }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    await expect(
      api.control({ ...pause, requestId: randomUUID(), revision: 2, action: "dispatch" }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(
      (await api.control({ ...pause, action: "resume", revision: 2, requestId: randomUUID() }))
        .execution,
    ).toMatchObject({ phase: "active", revision: 3 });
    expect((await api.control(pause)).execution?.phase).toBe("active");
    expect(enqueue).toHaveBeenCalledTimes(2);
    await runAsTenant(actor, async () => {
      const [raw] = await db.prisma.$queryRaw<
        { content: string }[]
      >`SELECT content FROM coordination_drafts WHERE id=${id}`;
      expect(raw?.content).not.toContain(pause.reason);
      const tickets = await db.prisma.ticket.findMany({ where: { spaceId } });
      expect(tickets).toHaveLength(3);
      expect(JSON.stringify(tickets)).not.toContain(brief.business);
      expect(JSON.stringify(tickets)).not.toContain(pause.reason);
      const run = await db.prisma.run.findFirstOrThrow({ where: { spaceId, botId: botIds[0] } });
      await db.prisma.run.update({
        where: { id: run.id },
        data: { status: "completed", completedAt: new Date() },
      });
    });
    expect((await api.get({ id })).decisions).toMatchObject({
      stock: { reason: "review" },
      final: { reason: "dependencies" },
    });
    const cancelled = await api.control({
      ...pause,
      requestId: randomUUID(),
      action: "cancel",
      revision: 3,
    });
    expect(cancelled.execution?.assignments.map((row) => row.status)).toEqual([
      "completed",
      "cancelled",
    ]);
    expect(cancelled.execution?.history.map((h) => h.action)).toEqual([
      "start",
      "pause",
      "resume",
      "cancel",
    ]);
    expect((await api.start(request)).execution?.phase).toBe("canceled");
    await expect(
      api.control({ ...pause, requestId: randomUUID(), action: "resume", revision: 4 }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("persists missing business inputs once and leaves paused work undispatched until resume", async () => {
    const planner: CoordinationPlanner = async () => ({
      ...plan,
      facts: [{ key: "available", type: "number", unit: "pcs", value: null, source: "depot" }],
      nodes: plan.nodes.map((node) => ({
        ...node,
        ...(node.key === "stock" ? { inputs: ["available"] } : {}),
        capabilities: ["skill:Await connection"],
      })),
    });
    const api = client(planner);
    const { id, revision } = await api.propose({
      requestId: randomUUID(),
      business: "Confirm available stock",
    });
    const start = await api.start({ id, revision, requestId: randomUUID(), confirmed: true });
    expect(start.execution).toMatchObject({ revision: 1, factVersion: 0 });
    await api.control({
      id,
      revision: 1,
      action: "pause",
      requestId: randomUUID(),
      reason: "Waiting for depot",
    });
    const before = enqueue.mock.calls.length;
    const request = {
      id,
      requestId: randomUUID(),
      revision: 2,
      planVersion: revision,
      factVersion: 0,
      changes: [{ key: "available", unit: "pcs", value: 450 }],
      reason: "Signed stock count",
    };
    await expect(
      client(planner, { ...actor, spaceId: otherSpace }).amendFacts(request),
    ).rejects.toThrow();
    await expect(
      client(planner, { ...actor, userId: peer, email: `${peer}@rakazo.test` }).amendFacts(request),
    ).rejects.toThrow();
    const [saved, replay] = await Promise.all([api.amendFacts(request), api.amendFacts(request)]);
    expect(saved.amendment).toEqual(replay.amendment);
    expect(saved.amendment).toMatchObject({
      revision: 3,
      factVersion: 1,
      changedKeys: ["available"],
      direct: ["stock"],
      affected: ["stock", "final"],
      newlyReady: ["stock"],
    });
    expect(saved.execution).toMatchObject({
      phase: "paused",
      revision: 3,
      factVersion: 1,
      assignments: [],
    });
    expect(enqueue.mock.calls).toHaveLength(before);
    await expect(api.amendFacts({ ...request, requestId: randomUUID() })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    await expect(
      api.amendFacts({ ...request, changes: [{ key: "available", unit: "pcs", value: 420 }] }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    const [raw] = await runAsTenant(
      actor,
      () =>
        db.prisma.$queryRaw<
          { content: string }[]
        >`SELECT content FROM coordination_drafts WHERE id=${id}`,
    );
    expect(raw?.content).toMatch(/^rkz1:/);
    expect(raw?.content).not.toContain(request.reason);
    const restored = await client(planner).get({ id });
    expect(restored.plan.facts).toMatchObject([{ key: "available", value: 450, unit: "pcs" }]);
    const resumed = await api.control({
      id,
      revision: 3,
      requestId: randomUUID(),
      action: "resume",
      reason: "Stock confirmed",
    });
    expect(resumed.execution).toMatchObject({ phase: "active", revision: 4, factVersion: 1 });
    expect(resumed.execution?.waiting.map((item) => item.nodeKey)).toContain("stock");
  });

  it("preserves a blocked plan and never recreates a removed root on retry", async () => {
    const api = client(async () => ({
      ...plan,
      nodes: plan.nodes.map((n) => ({ ...n, capabilities: ["skill:Not installed"] })),
    }));
    const draft = await api.propose({
      business: "Dispatch when available",
      requestId: randomUUID(),
    });
    const request = {
      id: draft.id,
      revision: 1,
      requestId: randomUUID(),
      confirmed: true as const,
    };
    const before = enqueue.mock.calls.length;
    const started = await api.start(request);
    expect(started.execution?.assignments).toHaveLength(0);
    expect(started.execution?.waiting.map((w) => w.nodeKey)).toEqual(["stock", "load"]);
    const rootId = started.execution!.rootTicketId!;
    await runAsTenant(actor, () =>
      db.prisma.ticket.update({ where: { id: rootId }, data: { triagePending: true } }),
    );
    const action = {
      id: draft.id,
      action: "dispatch" as const,
      requestId: randomUUID(),
      reason: "retry",
      revision: 1,
    };
    expect((await api.control(action)).execution?.blocked).toBe("triage");
    await runAsTenant(actor, () => db.prisma.ticket.delete({ where: { id: rootId } }));
    expect((await api.start(request)).execution).toMatchObject({
      rootTicketId: null,
      blocked: "missing",
    });
    await expect(
      api.control({ ...action, revision: 2, requestId: randomUUID() }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(enqueue).toHaveBeenCalledTimes(before);
  });

  it("derives quantitative evidence from completed work, then releases the join exactly once", async () => {
    const api = client(async () => ({
      ...plan,
      rules: [
        {
          id: "available",
          description: "At least 10",
          source: "Order",
          test: { op: "gte", args: [{ node: "stock", field: "quantity" }, 10] },
        },
      ],
      nodes: plan.nodes.map((n) =>
        n.key === "stock"
          ? { ...n, fields: [{ key: "quantity", type: "number" }], checks: ["available"] }
          : n,
      ),
    }));
    const draft = await api.propose({
      requestId: randomUUID(),
      business: "Schedule order after checks",
    });
    const id = draft.id;
    await runAsTenant(actor, async () => {
      for (let i = 0; i < 2; i++)
        await db.prisma.bot.create({
          data: {
            id: randomUUID(),
            spaceId,
            userId,
            name: "Capacity",
            color: "green",
            maxTaskConcurrency: 1,
          },
        });
    });
    const initial = {
      id,
      revision: 1,
      confirmed: true as const,
      requestId: randomUUID(),
      retryPolicy: { maxRetries: 1, minutes: 30, allowReassignment: true },
    };
    const start = await api.start(initial);
    await expect(
      api.start({ ...initial, retryPolicy: { ...initial.retryPolicy, maxRetries: 5 } }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    const [stock, load] = start.execution!.assignments;
    expect([stock?.nodeKey, load?.nodeKey]).toEqual(["stock", "load"]);
    async function complete(ticketId: string, text: string) {
      return runAsTenant(actor, async () => {
        const run = await db.prisma.run.findFirstOrThrow({
          where: { spaceId, userId, thread: { ticketId } },
        });
        const m = await db.prisma.message.create({
          data: {
            role: "bot",
            threadId: run.threadId,
            runId: run.id,
            botId: run.botId,
            seq: 1,
            blocks: [{ kind: "text", text }],
          },
        });
        await db.prisma.run.update({
          where: { id: run.id },
          data: { status: "completed", completedAt: new Date() },
        });
        return m.id;
      });
    }
    const message = await complete(stock!.ticketId, JSON.stringify({ quantity: 9 }));
    await complete(load!.ticketId, "Ready for ten");
    const first = (await api.get({ id })).execution!;
    const check = {
      id,
      nodeKey: "stock",
      revision: 1,
      requestId: randomUUID(),
      round: 1,
      version: first.assignments[0]!.evidence!.version,
      decision: "accepted" as const,
      reason: "Checked order",
    };
    await expect(api.review(check)).rejects.toMatchObject({ code: "COORDINATION_REVIEW_FAILED" });
    await runAsTenant(actor, () =>
      db.prisma.message.update({
        where: { id: message },
        data: { blocks: [{ kind: "text", text: JSON.stringify({ quantity: 10 }) }] },
      }),
    );
    await expect(api.review(check)).rejects.toMatchObject({ kind: "CONFLICT" });
    const current = (await api.get({ id })).execution!;
    const fixed = { ...check, version: current.assignments[0]!.evidence!.version };
    const one = await api.review(fixed);
    expect(one.decisions).toMatchObject({
      stock: { status: "accepted" },
      final: { reason: "dependencies" },
    });
    expect(one.execution?.assignments).toHaveLength(2);
    const confirm = {
      ...fixed,
      nodeKey: "load",
      revision: 2,
      version: current.assignments[1]!.evidence!.version,
      requestId: randomUUID(),
    };
    const before = enqueue.mock.calls.length;
    const [a, b] = await Promise.all([api.review(confirm), api.review(confirm)]);
    expect(a.execution).toEqual(b.execution);
    expect(a.execution?.assignments).toHaveLength(3);
    expect(a.execution?.assignments[2]).toMatchObject({ nodeKey: "final", status: "queued" });
    expect(enqueue.mock.calls).toHaveLength(before + 1);
    await expect(api.review({ ...confirm, decision: "rejected" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    const last = a.execution!.assignments[2]!;
    await complete(last.ticketId, "Dispatch tomorrow");
    const final = (await api.get({ id })).execution!;
    const reject = await api.review({
      ...confirm,
      nodeKey: "final",
      version: final.assignments[2]!.evidence!.version,
      requestId: randomUUID(),
      revision: 3,
      decision: "rejected",
      reason: "Missing date",
    });
    expect(reject.decisions.final?.status).toBe("rejected");
    const attempt = reject.execution!.assignments[2]!;
    const alternative = [stock!, load!].find((a) => a.botId !== attempt.botId)!;
    const redo = {
      id,
      revision: reject.execution!.revision,
      requestId: randomUUID(),
      confirmed: true as const,
      planVersion: 1,
      round: attempt.round,
      nodeKey: attempt.nodeKey,
      runId: attempt.runId!,
      action: "reassign" as const,
      cause: "rejected" as const,
      version: attempt.evidence!.version,
      botId: alternative.botId!,
      reason: "Include the shipping date",
    };
    await expect(api.rework({ ...redo, runId: stock!.runId! })).rejects.toMatchObject({
      code: "COORDINATION_REWORK_BLOCKED",
    });
    const effect = await runAsTenant(actor, () =>
      db.prisma.externalEffect.create({
        data: {
          spaceId,
          runId: attempt.runId!,
          kind: "pending_review",
          idempotencyKey: randomUUID(),
          status: "intended",
          request: {},
        },
      }),
    );
    await expect(api.rework(redo)).rejects.toMatchObject({ code: "COORDINATION_REWORK_BLOCKED" });
    await runAsTenant(actor, () => db.prisma.externalEffect.delete({ where: { id: effect.id } }));
    const [retried, replayed] = await Promise.all([api.rework(redo), api.rework(redo)]);
    const replacement = retried.execution!.assignments[2]!;
    expect(replacement).toMatchObject({ round: 2, status: "queued", botId: alternative.botId });
    expect(retried.execution!.assignments).toHaveLength(3);
    expect(retried.execution!.retryPolicy).toEqual(start.execution!.retryPolicy);
    expect(replayed.execution!.assignments[2]!.runId).toBe(replacement.runId);
    expect(replacement.runId).not.toBe(attempt.runId);
    await expect(api.rework({ ...redo, reason: "Different correction" })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    const retryTicket = await runAsTenant(actor, () =>
      db.prisma.ticket.findUniqueOrThrow({ where: { id: replacement.ticketId } }),
    );
    expect(JSON.stringify(retryTicket)).toContain(redo.reason);
    await complete(replacement.ticketId, "Friday");
    const nextRound = (await api.get({ id })).execution!;
    await expect(
      api.review({
        ...check,
        nodeKey: "final",
        round: 1,
        version: attempt.evidence!.version,
        requestId: randomUUID(),
        revision: nextRound.revision,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
    const latest = nextRound.assignments[2]!;
    const secondReject = await api.review({
      ...check,
      nodeKey: "final",
      round: 2,
      version: latest.evidence!.version,
      requestId: randomUUID(),
      revision: nextRound.revision,
      decision: "rejected",
    });
    await expect(
      api.rework({
        ...redo,
        requestId: randomUUID(),
        round: 2,
        action: "rework",
        revision: secondReject.execution!.revision,
        runId: latest.runId!,
        version: latest.evidence!.version,
      }),
    ).rejects.toMatchObject({ code: "COORDINATION_REWORK_BLOCKED" });
    await runAsTenant(actor, () => db.prisma.message.delete({ where: { id: message } }));
    const stale = await api.get({ id });
    expect(stale.execution?.assignments[0]?.review).toBe("stale");
    expect(stale.decisions.stock?.status).toBe("waiting");
  });

  it("dispatches from a committed MCP check only while the exact agent grant is live", async () => {
    const prisma = db.prisma;
    const slug = "warehouse";
    const botId = randomUUID(),
      serverId = randomUUID();
    await runAsTenant(actor, async () => {
      await prisma.bot.create({
        data: {
          id: botId,
          spaceId,
          userId,
          name: "Inventory",
          color: "blue",
          maxTaskConcurrency: 3,
        },
      });
      await prisma.mcpServer.create({
        data: {
          spaceId,
          userId,
          id: serverId,
          slug,
          name: "Inventory",
          transport: "streamable_http",
          endpoint: "https://inventory.example.test/mcp",
        },
      });
      await prisma.botMcpServer.create({
        data: {
          spaceId,
          userId,
          botId,
          serverId,
          allowAllTools: false,
          allowedTools: ["get_stock"],
        },
      });
    });
    const probe = vi.fn(async () => ({
      status: "ok",
      toolCount: 1,
      tools: [{ name: "get_stock", approvalKey: mcpToolName(slug, "get_stock"), readOnly: true }],
    }));
    const mcp = createRouterClient(
      createRouter({
        prisma,
        events: { notify: vi.fn() },
        mcp: { probe },
        mcpOAuth: {
          summaryFor: async () => ({
            status: "none",
            clientId: null,
            credential: false,
            defaultClient: false,
            hasBearerToken: false,
          }),
          inspectOAuthRequirements: async () => ({
            oauthClientRequired: false,
            authorizationServer: null,
          }),
        },
        env: { webOrigin: "https://example.test", defaultModel: "test", defaultProvider: "openai" },
      } as unknown as RouterDeps),
      { context: { actor } },
    ).mcp;
    const api = client(async () => ({
      ...plan,
      deliverables: ["inventory"],
      nodes: [{ ...plan.nodes[0]!, capabilities: ["mcp:warehouse:get_stock"] }],
    }));
    async function start() {
      const d = await api.propose({ business: "Look up stock", requestId: randomUUID() });
      return api.start({ id: d.id, confirmed: true, requestId: randomUUID(), revision: 1 });
    }
    const pending = await start();
    expect(pending.execution?.assignments).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
    const checked = await mcp.servers.test({ id: serverId });
    expect(checked.health.status).toBe("ok");
    expect(checked).not.toHaveProperty("tools");
    const released = await api.control({
      id: pending.id,
      action: "dispatch",
      requestId: randomUUID(),
      revision: 1,
      reason: "Inventory tool checked",
    });
    expect(released.execution?.assignments).toMatchObject([
      { nodeKey: "stock", botName: "Inventory" },
    ]);
    await runAsTenant(actor, () => prisma.botMcpServer.deleteMany({ where: { botId, serverId } }));
    expect((await start()).execution?.assignments).toEqual([]);
    expect(probe).toHaveBeenCalledTimes(1);
  });
  async function linkedTicket() {
    await runAsTenant(actor, () =>
      db.prisma.spaceTaskSettings.upsert({
        where: { spaceId },
        create: { spaceId, triageEnabled: true },
        update: { triageEnabled: true },
      }),
    );
    const created = await runAsTenant(actor, () =>
      createTicket(
        { prisma: db.prisma },
        {
          spaceId,
          userId,
          title: "Cabinet quote",
          description: "Do not promise delivery",
          triagePending: true,
        },
      ),
    );
    if (!created.ticket) throw new Error(created.error);
    const id = created.ticket.id;
    const source = await client(async () => plan).ticket({ id });
    expect(source).toMatchObject({ id, planId: null, triage: true, title: "Cabinet quote" });
    return { id, updatedAt: source.updatedAt };
  }

  it("keeps a proposal private and binds one existing triage ticket across competing starts", async () => {
    const ticket = await linkedTicket();
    const generate = vi.fn(async () => plan);
    const api = client(generate);
    const brief = { ticket, business: "Check chair stock", requestId: randomUUID() };
    for (const caller of [
      { ...actor, spaceId: otherSpace },
      { ...actor, userId: peer, email: `${peer}@rakazo.test` },
    ]) {
      const outsider = client(generate, caller);
      await expect(outsider.ticket({ id: ticket.id })).rejects.toThrow();
      await expect(outsider.propose(brief)).rejects.toThrow();
    }
    expect(generate).not.toHaveBeenCalled();
    const a = await api.propose(brief);
    expect(a.ticket).toMatchObject(ticket);
    expect(a.execution).toBeUndefined();
    await expect(api.propose({ ...brief, ticket: undefined })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    const b = await api.propose({ ...brief, requestId: randomUUID() });
    const count = () => runAsTenant(actor, () => db.prisma.ticket.count({ where: { spaceId } }));
    const before = await count();
    const requests = [a, b].map(({ id, revision }) => ({
      id,
      revision,
      confirmed: true as const,
      requestId: randomUUID(),
    }));
    const results = await Promise.allSettled(requests.map((request) => api.start(request)));
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.find((item) => item.status === "rejected")?.reason).toMatchObject({
      kind: "CONFLICT",
    });
    const winner = requests[results.findIndex((item) => item.status === "fulfilled")]!;
    const replay = await api.start(winner);
    expect(replay.execution).toMatchObject({
      rootTicketId: ticket.id,
      blocked: "triage",
      assignments: [],
    });
    expect(await api.ticket({ id: ticket.id })).toMatchObject({ planId: winner.id });
    expect(await count()).toBe(before);
    await expect(api.propose({ ...brief, requestId: randomUUID() })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("refuses to attach an obsolete or deleted ticket instead of silently creating another root", async () => {
    const ticket = await linkedTicket();
    const api = client(async () => plan);
    const input = { ticket, business: "Inventory", requestId: randomUUID() };
    const draft = await api.propose(input);
    const edit = client(async () => {
      await runAsTenant(actor, () =>
        db.prisma.ticket.update({
          where: { id: ticket.id },
          data: { title: "Revised", updatedAt: new Date(Date.now() + 1000) },
        }),
      );
      return plan;
    });
    await expect(edit.propose({ ...input, requestId: randomUUID() })).rejects.toMatchObject({
      kind: "CONFLICT",
    });
    const request = {
      id: draft.id,
      revision: draft.revision,
      confirmed: true as const,
      requestId: randomUUID(),
    };
    await expect(api.start(request)).rejects.toMatchObject({ kind: "CONFLICT" });
    await runAsTenant(actor, () => db.prisma.ticket.delete({ where: { id: ticket.id } }));
    await expect(api.start(request)).rejects.toThrow();
    expect((await api.get({ id: draft.id })).execution).toBeUndefined();
  });

  it("links the real child to the selected ticket without replacing its title or description", async () => {
    const { id } = await linkedTicket();
    const prisma = db.prisma;
    await runAsTenant(actor, async () => {
      await prisma.spaceTaskSettings.update({ where: { spaceId }, data: { triageEnabled: false } });
      await prisma.ticket.update({ where: { id }, data: { triagePending: false } });
      await prisma.bot.create({
        data: { userId, spaceId, name: "Materials coordinator", color: "blue" },
      });
    });
    const api = client(async () => ({
      ...plan,
      nodes: [plan.nodes[0]!],
      deliverables: ["inventory"],
    }));
    const source = await api.ticket({ id });
    const draft = await api.propose({
      ticket: { id, updatedAt: source.updatedAt },
      business: "Private draft context",
      requestId: randomUUID(),
    });
    const request = {
      id: draft.id,
      revision: 1,
      confirmed: true as const,
      requestId: randomUUID(),
    };
    const [a, b] = await Promise.all([api.start(request), api.start(request)]);
    expect(a.execution?.rootTicketId).toBe(id);
    expect(a.execution?.assignments).toHaveLength(1);
    expect(b.execution).toEqual(a.execution);
    const child = a.execution!.assignments[0]!.ticketId;
    await runAsTenant(actor, async () => {
      const root = await prisma.ticket.findUniqueOrThrow({ where: { id } });
      expect(root).toMatchObject({
        title: "Cabinet quote",
        description: "Do not promise delivery",
      });
      expect(
        await prisma.ticketLink.findMany({
          where: { kind: "parent", toTicketId: id },
          select: { fromTicketId: true },
        }),
      ).toEqual([{ fromTicketId: child }]);
    });
    await expect(api.ticket({ id: child })).rejects.toThrow();
  });
});
