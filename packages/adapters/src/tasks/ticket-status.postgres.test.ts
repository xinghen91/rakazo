import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { TicketSchema, taskStatusStageKey } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTicketChangeNotifier } from "./ticket-changes.js";
import { summonTicket } from "./ticket-summon.js";
import { createTicket, getTicket, updateTicket } from "./ticket-tools.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

const url = process.env.DATABASE_URL;
describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)(
  "workflow ticket statuses (PostgreSQL)",
  () => {
    const organizationId = randomUUID();
    const spaceId = randomUUID();
    const userId = randomUUID();
    const actor = { spaceId, userId };
    const botId = randomUUID();
    const workflowId = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const ready = randomUUID();
    const triage = randomUUID();
    const canceled = randomUUID();
    const duplicate = randomUUID();
    const key = taskStatusStageKey;
    const statuses = [
      { id: first, name: "初检", category: "started" },
      { id: second, name: "复检", category: "started" },
      { id: ready, name: "待处理", category: "unstarted" },
      { id: triage, name: "待分拣", category: "triage" },
      { id: canceled, name: "取消", category: "canceled" },
      { id: duplicate, name: "重复", category: "duplicate" },
    ];
    const stages = [
      { key: key(first), name: "初检", category: "doing" },
      { key: "old_review", name: "复检", category: "review" },
      { key: key(ready), name: "待处理", category: "todo" },
      { key: key(triage), name: "待分拣", category: "todo" },
      { key: key(canceled), name: "取消", category: "closed" },
      { key: key(duplicate), name: "重复", category: "closed" },
    ];
    let db: ReturnType<typeof createDb>;
    let fixtures: PrismaClient;
    const jobs = { enqueue: vi.fn() } as unknown as JobPublisher;
    const tools = () => ({
      prisma: db.prisma,
      onTicketChange: createTicketChangeNotifier({
        prisma: db.prisma,
        jobs,
        boardEvents: { notify: vi.fn() } as never,
      }),
    });

    beforeAll(async () => {
      db = createDb(url!);
      fixtures = asSystem(db.prisma);
      const createdAt = new Date();
      await fixtures.organization.create({
        data: { id: organizationId, name: "Inspection", slug: organizationId, createdAt },
      });
      await fixtures.space.create({
        data: { id: spaceId, organizationId, name: "Factory", isDefault: true },
      });
      await fixtures.spaceTaskSettings.create({ data: { spaceId, triageEnabled: true } });
      await fixtures.user.create({
        data: { id: userId, name: "Inspector", email: `${userId}@example.test`, labs: ["board"] },
      });
      const member = { organizationId, userId, role: "owner", createdAt };
      // Organization membership provisions the default space seat.
      await fixtures.member.create({ data: { ...member, id: randomUUID() } });
      await fixtures.bot.create({
        data: { ...actor, id: botId, name: "Inspector", color: "blue" },
      });
      await fixtures.thread.create({ data: { ...actor, botId } });
      await fixtures.taskStatus.createMany({
        data: statuses.map((status, position) => ({ ...status, organizationId, position })),
      });
      await fixtures.ticketWorkflow.create({
        data: {
          id: workflowId,
          spaceId,
          name: "质检",
          isDefault: true,
          defaultStage: key(first),
          stages,
          fields: [],
        },
      });
      await fixtures.taskStatusType.createMany({
        data: statuses.map(({ id }, position) => ({
          organizationId,
          statusId: id,
          taskTypeId: workflowId,
          position,
        })),
      });
    });

    afterAll(async () => {
      if (!db) return;
      await fixtures.organization.deleteMany({ where: { id: organizationId } });
      await fixtures.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
    });

    async function create(stageKey?: string, ownerBotId?: string) {
      const result = await createTicket(tools(), { ...actor, title: "复核", stageKey, ownerBotId });
      if ("error" in result) throw new Error(result.error);
      return result.ticket;
    }
    const stored = (id: string) => db.prisma.ticket.findUniqueOrThrow({ where: { id } });
    const runs = (id: string) =>
      db.prisma.run.findMany({
        where: { spaceId, trigger: "tickets", thread: { ticketId: id } },
        include: { task: true },
      });

    it("persists the default, a legacy key, a renamed status and a detached workflow", () =>
      runAsTenant(actor, async () => {
        const created = await create();
        const { id } = created;
        expect(TicketSchema.parse(created).statusId).toBe(first);
        expect(await stored(id)).toMatchObject({
          workflowId,
          stageKey: key(first),
          statusId: first,
          status: "doing",
        });
        await fixtures.taskStatus.update({ where: { id: first }, data: { name: "首检" } });
        const updated = await updateTicket(tools(), { ...actor, id, stageKey: key(first) });
        expect(updated).toMatchObject({ ticket: { statusId: first, stageKey: key(first) } });
        await updateTicket(tools(), { ...actor, id, stageKey: key(second) });
        expect(await stored(id)).toMatchObject({
          stageKey: "old_review",
          statusId: second,
          status: "review",
        });
        await fixtures.taskStatus.update({ where: { id: second }, data: { name: "终检" } });
        await fixtures.ticketWorkflow.update({
          where: { id: workflowId },
          data: {
            stages: stages.map((stage) =>
              stage.key === "old_review" ? { ...stage, name: "终检" } : stage,
            ),
          },
        });
        await fixtures.ticket.update({ where: { id }, data: { statusId: null } });
        await updateTicket(tools(), { ...actor, id, title: "更名后复核" });
        expect(await getTicket(tools(), { spaceId, ref: id })).toMatchObject({
          ticket: { stageKey: "old_review", statusId: second },
        });
        expect(
          await db.prisma.ticketEvent.count({ where: { ticketId: id, kind: "status_changed" } }),
        ).toBe(1);
        await updateTicket(tools(), { ...actor, id, workflowId: null });
        expect(await stored(id)).toMatchObject({
          workflowId: null,
          stageKey: null,
          statusId: null,
        });
      }));

    it.each([
      ["canceled", canceled],
      ["duplicate", duplicate],
      ["triage", triage],
    ] as const)(
      "never dispatches a bound %s ticket, including direct wake and summon",
      (_, statusId) =>
        runAsTenant(actor, async () => {
          const { id } = await create(key(statusId), botId);
          expect(await stored(id)).toMatchObject({
            statusId,
            stageKey: key(statusId),
            status: statusId === triage ? "todo" : "closed",
            triagePending: statusId === triage,
          });
          const deps = { prisma: db.prisma, jobs };
          await wakeTicketAssignee(deps, { spaceId, ticketId: id, botId });
          await expect(summonTicket(deps, { ...actor, ticketId: id, botId })).rejects.toMatchObject(
            { code: "BAD_REQUEST" },
          );
          expect(await runs(id)).toHaveLength(0);
          expect(await db.prisma.thread.count({ where: { spaceId, ticketId: id } })).toBe(0);
        }),
    );

    it("accepts once, then cancels queued work and retains the original closing time", () =>
      runAsTenant(actor, async () => {
        const { id } = await create(key(triage), botId);
        const accept = () => updateTicket(tools(), { ...actor, id, triage: "accept" });
        const results = await Promise.all([accept(), accept()]);
        expect(results.filter((result) => "ticket" in result)).toHaveLength(1);
        expect(await stored(id)).toMatchObject({
          triagePending: false,
          statusId: ready,
          stageKey: key(ready),
        });
        expect(await runs(id)).toMatchObject([{ botId, status: "queued" }]);
        await updateTicket(tools(), { ...actor, id, stageKey: key(canceled) });
        const closed = await stored(id);
        expect(closed.completedAt).toBeInstanceOf(Date);
        expect(await runs(id)).toMatchObject([
          { status: "cancelled", task: { status: "cancelled" } },
        ]);
        await updateTicket(tools(), { ...actor, id, stageKey: key(duplicate) });
        expect(await stored(id)).toMatchObject({
          statusId: duplicate,
          status: "closed",
          completedAt: closed.completedAt,
        });
        expect(await runs(id)).toHaveLength(1);
      }));

    it("rejects an unbound status and a coarse ambiguous transition without writing either reference", () =>
      runAsTenant(actor, async () => {
        const { id } = await create(key(ready));
        const outside = await fixtures.taskStatus.create({
          data: { organizationId, name: "未绑定", category: "started" },
        });
        for (const change of [
          { stageKey: key(outside.id) },
          { status: "closed" },
          { stageKey: key(canceled), status: "doing" },
        ]) {
          expect(await updateTicket(tools(), { ...actor, id, ...change })).toHaveProperty("error");
        }
        expect(await stored(id)).toMatchObject({
          statusId: ready,
          stageKey: key(ready),
          status: "todo",
        });
        expect(
          await db.prisma.ticketEvent.count({ where: { ticketId: id, kind: "status_changed" } }),
        ).toBe(0);
      }));
  },
);
