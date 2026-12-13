import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { taskStatusStageKey } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { createDb, ensureBoard, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

// The runtime login, so row-level security applies exactly as it does in a deployment.
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("organization task config (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let actor: Actor;
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `task-config-org-${suffix}`;
  const userId = `task-config-user-${suffix}`;
  const spaceId = `task-config-space-${suffix}`;
  const otherSpaceId = `task-config-other-${suffix}`;

  const client = (target = spaceId) =>
    createRouterClient(
      createRouter({
        prisma,
        env: {},
        boardEvents: { notify: async () => {} },
      } as unknown as RouterDeps),
      {
        context: { actor: { ...actor, spaceId: target } },
      },
    );

  beforeAll(() =>
    runAsSystem("task config fixture", async () => {
      db = createDb(process.env.DATABASE_URL!);
      prisma = db.prisma;
      await prisma.user.create({
        data: {
          id: userId,
          name: "Task config",
          email: `${userId}@rakazo.test`,
          emailVerified: false,
          labs: ["board"],
        },
      });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Task config",
          slug: organizationId,
          createdAt: new Date(),
        },
      });
      const membership = { organizationId, userId, role: "owner", createdAt: new Date() };
      await prisma.member.create({
        data: { id: `task-config-member-${suffix}`, ...membership },
      });
      for (const target of [spaceId, otherSpaceId]) {
        await prisma.space.create({
          data: {
            id: target,
            organizationId,
            name: target === spaceId ? "General" : "Operations",
            isDefault: target === spaceId,
            createdByUserId: userId,
          },
        });
        await prisma.spaceMember.create({
          data: { id: `member-${target}`, spaceId: target, ...membership },
        });
      }
      await ensureBoard(prisma, spaceId);
      actor = { spaceId, userId, email: `${userId}@rakazo.test`, isDeploymentOwner: false };
    }),
  );

  afterAll(() =>
    runAsSystem("task config cleanup", async () => {
      if (!prisma) return;
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
      await db.pool.end();
    }),
  );

  it("seeds the clone link type into organizations that already had link types", async () => {
    await runAsSystem("seed old link types", () =>
      prisma.taskLinkType.createMany({
        data: [
          {
            organizationId,
            linkKey: "blocks",
            name: "阻塞",
            outwardDescription: "阻塞",
            inwardDescription: "被阻塞",
            isBuiltin: true,
            position: 0,
          },
          {
            organizationId,
            linkKey: "relates_to",
            name: "关联",
            outwardDescription: "关联",
            inwardDescription: "关联",
            isBuiltin: true,
            position: 1,
          },
        ],
      }),
    );
    const result = await client().boards.linkTypes();
    const keys = result.linkTypes.map((row) => row.linkKey);
    expect(keys).toContain("clones");
    expect(keys.filter((key) => key === "clones")).toHaveLength(1);
    expect(result.linkTypes.find((row) => row.linkKey === "clones")).toMatchObject({
      name: "克隆",
      outwardDescription: "克隆",
      inwardDescription: "被克隆",
      isBuiltin: true,
    });
    // A second read must not add it again.
    const again = await client().boards.linkTypes();
    expect(again.linkTypes.filter((row) => row.linkKey === "clones")).toHaveLength(1);
  });

  it("persists the same status identities and order across spaces after renaming and reordering", async () => {
    const boards = client().boards;
    const first = await boards.saveTaskStatus({ name: "初检", category: "started" });
    const second = await boards.saveTaskStatus({ name: "复检", category: "duplicate" });
    const settings = { name: "质检", description: "", active: true, isDefault: true };
    for (const target of [spaceId, otherSpaceId]) {
      await client(target).boards.saveTypeStatuses({
        settings,
        statusIds: [second.id, first.id],
        defaultStatusId: first.id,
      });
    }
    await boards.saveTaskStatus({ id: first.id, name: "首检", category: "started" });
    await boards.reorderTaskStatuses({ statusIds: [second.id, first.id] });
    for (const target of [spaceId, otherSpaceId]) {
      const { workflows } = await client(target).boards.workflows();
      const type = workflows.find(({ name }) => name === settings.name)!;
      expect(type.defaultStage).toBe(taskStatusStageKey(first.id));
      expect(type.stages).toEqual([
        { key: taskStatusStageKey(second.id), name: "复检", category: "closed" },
        { key: taskStatusStageKey(first.id), name: "首检", category: "doing" },
      ]);
      const bindings = await runAsTenant({ ...actor, spaceId: target }, () =>
        prisma.taskStatusType.findMany({
          where: { organizationId, taskTypeId: type.id },
          orderBy: { position: "asc" },
          select: { statusId: true, position: true },
        }),
      );
      expect(bindings).toEqual([
        { statusId: second.id, position: 0 },
        { statusId: first.id, position: 1 },
      ]);
    }
    await expect(boards.archiveTaskStatus({ id: first.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("syncs custom field requiredness into bound workflows and enforces it on ticket creation", async () => {
    const boards = client().boards;
    const status = await boards.saveTaskStatus({ name: "待处理-字段测试", category: "unstarted" });
    const field = await boards.saveCustomField({
      key: `customer_ref_${suffix.replace(/-/g, "")}`,
      name: "客户单号",
      kind: "text",
      required: false,
    });
    await boards.saveTypeStatuses({
      settings: { name: "客诉单", description: "", active: true, isDefault: false },
      statusIds: [status.id],
      defaultStatusId: status.id,
    });
    const { workflows } = await boards.workflows();
    const type = workflows.find(({ name }) => name === "客诉单")!;
    await boards.saveTypeFields({
      taskTypeId: type.id,
      fields: [{ fieldId: field.id, required: true, position: 0, showInTableByDefault: true }],
    });

    await expect(
      client().tickets.create({
        title: "缺少必填字段的客诉",
        workflowId: type.id,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const created = await client().tickets.create({
      title: "带必填字段的客诉",
      workflowId: type.id,
      fieldValues: { [field.key]: "CUST-2026-01" },
    });
    expect(created.workflowId).toBe(type.id);
  });
});
