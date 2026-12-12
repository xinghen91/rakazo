import { randomUUID } from "node:crypto";
import {
  createTicket,
  createTicketChangeNotifier,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  RunJobPublisher,
  RunStarter,
  updateTicket,
} from "@rakazo/adapters";
import type { CoordinationPlan } from "@rakazo/core";
import { asSystem, createDb, IsolationError, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CoordinationDispatch } from "./dispatch.js";
import { dispatchCoordinationNode } from "./dispatch.js";

const plan: CoordinationPlan = {
  title: "Order",
  summary: "Private brief",
  facts: [],
  rules: [],
  nodes: [
    { key: "stock", title: "Check stock", role: "Planner", needs: [], output: "Inventory" },
    { key: "load", title: "Check capacity", role: "Scheduler", needs: [], output: "Capacity" },
    {
      key: "join",
      title: "Review",
      role: "Reviewer",
      needs: ["stock", "load"],
      output: "Schedule",
    },
  ],
  deliverables: ["Schedule"],
};

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "coordination dispatch (PostgreSQL)",
  () => {
    let db: ReturnType<typeof createDb>;
    let jobs: RunJobPublisher;
    const realtime = new InMemoryRealtimeFanout();
    const starter = new RunStarter(realtime);
    const notify = vi.fn(async (_spaceId: string) => {});
    const wakes: string[] = [];
    const organizationId = randomUUID();
    const spaceId = randomUUID();
    const otherSpace = randomUUID();
    const userId = randomUUID();
    const peer = randomUUID();
    const botId = randomUUID();
    const second = randomUUID();
    const foreign = randomUUID();
    const elsewhere = randomUUID();
    const actor = { userId, spaceId };
    const dispatch = (input: CoordinationDispatch) =>
      dispatchCoordinationNode({ prisma: db.prisma, jobs, boardEvents: { notify } }, actor, input);

    beforeAll(async () => {
      db = createDb(url!);
      jobs = new RunJobPublisher(db.prisma, new InMemoryJobQueue(), starter);
      await realtime.subscribe("runs:ready", (id) => wakes.push(id));
      const fixtures = asSystem(db.prisma);
      const createdAt = new Date();
      await fixtures.organization.create({
        data: { id: organizationId, name: "Dispatch", slug: organizationId, createdAt },
      });
      for (const id of [spaceId, otherSpace]) {
        await fixtures.space.create({ data: { id, name: id, organizationId } });
      }
      for (const id of [userId, peer]) {
        await fixtures.user.create({
          data: { id, name: id, email: `${id}@example.test`, labs: ["board"] },
        });
        await fixtures.member.create({
          data: { id: randomUUID(), organizationId, userId: id, role: "member", createdAt },
        });
        await fixtures.spaceMember.create({
          data: { id: randomUUID(), organizationId, userId: id, spaceId, createdAt },
        });
      }
      for (const id of [botId, second, foreign, elsewhere]) {
        await fixtures.bot.create({
          data: {
            id,
            spaceId: id === elsewhere ? otherSpace : spaceId,
            userId: id === foreign ? peer : userId,
            name: id,
            color: "blue",
          },
        });
      }
    });
    afterAll(async () => {
      if (!db) return;
      await starter.stop();
      await jobs.close();
      await realtime.close();
      const fixtures = asSystem(db.prisma);
      await fixtures.organization.deleteMany({ where: { id: organizationId } });
      await fixtures.user.deleteMany({ where: { id: { in: [userId, peer] } } });
      await db.prisma.$disconnect();
      await db.pool.end();
    });

    async function request(): Promise<CoordinationDispatch> {
      const result = await createTicket({ prisma: db.prisma }, { ...actor, title: "Root" });
      if (!result.ticket) throw new Error(result.error);
      return {
        rootTicketId: result.ticket.id,
        botId,
        confirmed: true,
        plan,
        planVersion: 1,
        round: 1,
        nodeKey: "stock",
        idempotencyKey: randomUUID(),
      };
    }

    it("propagates board validation errors without allocating a ticket or waking a run", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const before = wakes.length;
        const nodes = [...plan.nodes];
        nodes[0] = { ...nodes[0]!, title: "x".repeat(201) };
        await expect(dispatch({ ...input, plan: { ...plan, nodes } })).rejects.toMatchObject({
          kind: "BAD_REQUEST",
          message: expect.stringContaining("title"),
        });
        expect(wakes).toHaveLength(before);
        expect((await dispatch(input)).created).toBe(true);
      }));

    it("dispatches two branches, joins only accepted predecessors and replays after completion", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const before = wakes.length;
        const [a, b, replay] = await Promise.all([
          dispatch(input),
          dispatch({ ...input, nodeKey: "load", botId: second, idempotencyKey: randomUUID() }),
          dispatch(input),
        ]);
        expect([a.created, replay.created].sort()).toEqual([false, true]);
        expect({ ...a, created: replay.created }).toEqual(replay);
        expect(wakes.slice(before).sort()).toEqual([a.runId, b.runId].sort());
        const { prisma } = db;
        const run = await prisma.run.findUniqueOrThrow({
          where: { id: a.runId },
          include: { task: true, thread: { include: { ticketConversations: true } } },
        });
        expect(run).toMatchObject({
          ...actor,
          botId,
          status: "queued",
          trigger: "tickets",
          wakeAt: expect.any(Date),
          task: { id: a.taskId, threadId: a.threadId, prompt: expect.stringContaining(a.ref) },
          thread: {
            helperBotId: botId,
            ticketId: a.ticketId,
            ticketConversations: [{ ticketId: a.ticketId }],
          },
        });
        const child = await prisma.ticket.findUniqueOrThrow({ where: { id: a.ticketId } });
        expect(child).toMatchObject({ createdByUserId: userId, assigneeBotId: botId, spaceId });
        expect(child.description).not.toContain(plan.summary);
        const join = { ...input, nodeKey: "join", idempotencyKey: randomUUID() };
        await prisma.run.update({ where: { id: a.runId }, data: { status: "completed" } });
        const notifyAgain = createTicketChangeNotifier({ prisma, jobs, boardEvents: { notify } });
        await notifyAgain({
          spaceId,
          boardId: child.boardId,
          ticketId: child.id,
          assigneeBotId: botId,
          wakeAssignee: true,
        });
        expect(wakes.slice(before)).toHaveLength(2);
        await expect(dispatch(input)).resolves.toMatchObject({ created: false, runId: a.runId });
        await expect(dispatch(join)).rejects.toMatchObject({ code: "COORDINATION_NOT_READY" });
        const accepted = { status: "accepted" } as const;
        await expect(
          dispatch({
            ...join,
            state: { nodes: { stock: accepted, load: { status: "completed" } } },
          }),
        ).rejects.toMatchObject({ code: "COORDINATION_NOT_READY" });
        const ready = { ...join, state: { nodes: { stock: accepted, load: accepted } } };
        await expect(dispatch(ready)).rejects.toMatchObject({ kind: "CONFLICT" });
        await prisma.run.update({ where: { id: b.runId }, data: { status: "completed" } });
        await prisma.ticket.update({
          where: { id: b.ticketId },
          data: { triageSnoozedUntil: new Date(Date.now() + 60_000) },
        });
        await expect(dispatch(ready)).rejects.toMatchObject({ kind: "CONFLICT" });
        await prisma.ticket.update({
          where: { id: b.ticketId },
          data: { triageSnoozedUntil: null },
        });
        const [c, d] = await Promise.all([dispatch(ready), dispatch(ready)]);
        expect(c.runId).toBe(d.runId);
        expect(wakes.slice(before)).toHaveLength(3);
        expect(wakes.at(-1)).toBe(c.runId);
        expect(
          await prisma.ticketLink.count({
            where: { kind: "parent", toTicketId: input.rootTicketId },
          }),
        ).toBe(3);
        const edges = await prisma.ticketLink.findMany({
          where: { kind: "blocks", toTicketId: c.ticketId },
        });
        expect(edges.map((e) => e.fromTicketId).sort()).toEqual([a.ticketId, b.ticketId].sort());
        await expect(dispatch({ ...input, botId: second })).rejects.toMatchObject({
          kind: "CONFLICT",
        });
        await expect(dispatch({ ...input, idempotencyKey: randomUUID() })).rejects.toMatchObject({
          kind: "CONFLICT",
        });
        await updateTicket({ prisma }, { ...actor, id: c.ticketId, ownerBotId: second });
        expect((await prisma.run.findUniqueOrThrow({ where: { id: c.runId } })).status).toBe(
          "cancelled",
        );
      }));

    it("leaves the counter, tickets and runs unchanged if a predecessor has no ticket", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const before = wakes.length;
        const { prisma } = db;
        const board = await prisma.board.findUniqueOrThrow({ where: { spaceId } });
        const runs = await prisma.run.count({ where: { spaceId } });
        await expect(
          dispatch({
            ...input,
            nodeKey: "join",
            state: { nodes: { stock: { status: "accepted" }, load: { status: "accepted" } } },
          }),
        ).rejects.toMatchObject({ kind: "CONFLICT" });
        expect(await prisma.run.count({ where: { spaceId } })).toBe(runs);
        expect(await prisma.board.findUnique({ where: { spaceId } })).toMatchObject({
          nextNumber: board.nextNumber,
        });
        expect(await prisma.ticketLink.count({ where: { toTicketId: input.rootTicketId } })).toBe(
          0,
        );
        expect(wakes).toHaveLength(before);
      }));

    it("only dispatches selected, approved work and rejects stale plan callbacks", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const guarded: CoordinationPlan = {
          ...plan,
          facts: [{ key: "required", type: "boolean", value: null, source: "Order" }],
          rules: [
            { id: "R", description: "Check stock", source: "Order", test: { fact: "required" } },
          ],
          nodes: [
            { ...plan.nodes[0]!, condition: "R" },
            { ...plan.nodes[1]!, approval: "manager" },
            plan.nodes[2]!,
          ],
        };
        const branch = { ...input, plan: guarded };
        await expect(dispatch(branch)).rejects.toMatchObject({
          details: { reason: "unknown_condition" },
        });
        const state = { facts: { required: false } };
        await expect(dispatch({ ...branch, state })).rejects.toMatchObject({
          details: { reason: "condition_false" },
        });
        const load = { ...branch, state, nodeKey: "load" };
        await expect(dispatch(load)).rejects.toMatchObject({ details: { reason: "approval" } });
        const accepted = { status: "accepted", approval: "approved" } as const;
        const called = await dispatch({
          ...load,
          state: { ...state, nodes: { load: { ...accepted, status: "ready" } } },
        });
        await db.prisma.run.update({ where: { id: called.runId }, data: { status: "cancelled" } });
        const join = {
          ...branch,
          nodeKey: "join",
          idempotencyKey: randomUUID(),
          state: { ...state, nodes: { load: accepted } },
        };
        await expect(dispatch(join)).rejects.toMatchObject({ kind: "CONFLICT" });
        const next = await dispatch({ ...input, planVersion: 2, idempotencyKey: randomUUID() });
        expect(next.created).toBe(true);
        await expect(
          dispatch({
            ...branch,
            state: { facts: { required: true } },
            idempotencyKey: randomUUID(),
          }),
        ).rejects.toMatchObject({ kind: "CONFLICT" });
      }));

    it("binds a join to the current accepted round and never launches two live rounds", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const retry = { ...input, round: 2, idempotencyKey: randomUUID() };
        const original = await dispatch(input);
        await expect(dispatch(retry)).rejects.toMatchObject({ kind: "CONFLICT" });
        await db.prisma.run.update({ where: { id: original.runId }, data: { status: "failed" } });
        const current = await dispatch(retry);
        const load = await dispatch({ ...input, nodeKey: "load", idempotencyKey: randomUUID() });
        await db.prisma.run.updateMany({
          where: { id: { in: [current.runId, load.runId] } },
          data: { status: "completed" },
        });
        const accepted = { status: "accepted" } as const;
        const join = {
          ...input,
          nodeKey: "join",
          idempotencyKey: randomUUID(),
          state: { nodes: { load: accepted, stock: accepted } },
        };
        await expect(
          dispatch({ ...join, predecessorRunIds: { stock: original.runId } }),
        ).rejects.toMatchObject({ kind: "CONFLICT" });
        const joined = await dispatch({ ...join, predecessorRunIds: { stock: current.runId } });
        const edges = await db.prisma.ticketLink.findMany({
          where: { kind: "blocks", toTicketId: joined.ticketId },
        });
        expect(edges.map((edge) => edge.fromTicketId).sort()).toEqual(
          [current.ticketId, load.ticketId].sort(),
        );
      }));

    it("rechecks ownership, space, membership, board access and triage at dispatch", () =>
      runAsTenant(actor, async () => {
        const input = await request();
        const before = wakes.length;
        const fixtures = asSystem(db.prisma);
        for (const id of [foreign, elsewhere])
          await expect(dispatch({ ...input, botId: id })).rejects.toBeInstanceOf(IsolationError);
        await expect(
          runAsTenant({ ...actor, userId: peer }, () => dispatch(input)),
        ).rejects.toBeInstanceOf(IsolationError);
        const peerRoot = await runAsTenant({ spaceId, userId: peer }, () =>
          createTicket({ prisma: db.prisma }, { spaceId, userId: peer, title: "Peer" }),
        );
        if (!peerRoot.ticket) throw new Error(peerRoot.error);
        await expect(
          dispatch({ ...input, rootTicketId: peerRoot.ticket.id }),
        ).rejects.toBeInstanceOf(IsolationError);
        const board = await fixtures.board.create({ data: { spaceId: otherSpace } });
        const other = await fixtures.ticket.create({
          data: { spaceId: otherSpace, boardId: board.id, number: 1, title: "Other" },
        });
        await expect(dispatch({ ...input, rootTicketId: other.id })).rejects.toBeInstanceOf(
          IsolationError,
        );
        const nonMember = { userId, spaceId: otherSpace };
        await expect(
          runAsTenant(nonMember, () =>
            dispatchCoordinationNode(
              { prisma: db.prisma, jobs, boardEvents: { notify } },
              nonMember,
              { ...input, rootTicketId: other.id, botId: elsewhere },
            ),
          ),
        ).rejects.toBeInstanceOf(IsolationError);
        try {
          for (const tool of ["ticket_get", "ticket_comment"]) {
            await fixtures.bot.update({
              where: { id: second },
              data: { disabledBuiltinTools: [tool] },
            });
            await expect(dispatch({ ...input, botId: second })).rejects.toMatchObject({
              kind: "FORBIDDEN",
            });
          }
        } finally {
          await fixtures.bot.update({ where: { id: second }, data: { disabledBuiltinTools: [] } });
        }
        await fixtures.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
        try {
          await expect(dispatch(input)).rejects.toMatchObject({ code: "SPACE_PAUSED" });
        } finally {
          await fixtures.space.update({ where: { id: spaceId }, data: { pausedAt: null } });
        }
        await fixtures.ticket.update({
          where: { id: input.rootTicketId },
          data: { triagePending: true },
        });
        await expect(dispatch(input)).rejects.toMatchObject({ kind: "CONFLICT" });
        await fixtures.ticket.update({
          where: { id: input.rootTicketId },
          data: { triagePending: false },
        });
        await fixtures.user.update({ where: { id: userId }, data: { labs: [] } });
        try {
          await expect(dispatch(input)).rejects.toBeInstanceOf(IsolationError);
        } finally {
          await fixtures.user.update({ where: { id: userId }, data: { labs: ["board"] } });
        }
        expect(wakes).toHaveLength(before);
      }));
  },
);
