import type { TicketWorkflow } from "@rakazo/contracts";
import {
  SaveTicketTypeStatusesInput,
  TicketWorkflowSettings,
  taskStatusIdForStage,
  taskStatusStageKey,
  ticketStatusForTaskStatus,
} from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { saveBoardWorkflow, saveTypeStatuses } from "./task-config.js";
import { planTypeStatuses } from "./task-config-workflow.js";

const first = { id: "check-1", name: "初检", category: "started", isDefault: false };
const second = { id: "check-2", name: "复检", category: "started", isDefault: false };
const pool = [first, second];
const settings = { name: "检查", description: "", active: true, isDefault: false, fields: [] };

const actor = {
  spaceId: "space",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
type Binding = { taskTypeId: string; statusId: string; position: number; organizationId: string };
type Workflow = TicketWorkflow & { spaceId: string };

function workflowStore() {
  const state: { workflows: Workflow[]; bindings: Binding[] } = { workflows: [], bindings: [] };
  const persist = vi.fn(async () => {});
  const count = vi.fn(async (_filter: unknown) => 0);
  const prisma = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const pending = structuredClone(state);
      const result = await work({
        $queryRaw: async () => [],
        spaceMember: {
          findUnique: async ({ where }: { where: { spaceId_userId: { userId: string } } }) => ({
            role: where.spaceId_userId.userId,
          }),
        },
        space: { findUnique: async () => ({ organizationId: "org" }) },
        taskStatus: { findMany: async () => pool },
        ticket: { count },
        ticketWorkflow: {
          findFirst: async ({
            where,
          }: {
            where: { spaceId: string; id?: string; name?: string };
          }) => {
            const found = pending.workflows.find(
              (row) => row.spaceId === where.spaceId && row.id === where.id,
            );
            return (
              found && {
                ...found,
                statusTypes: pending.bindings.filter(({ taskTypeId }) => taskTypeId === found.id),
              }
            );
          },
          create: async ({ data }: { data: Workflow }) => {
            const row = { ...data, id: `type-${pending.workflows.length}` };
            pending.workflows.push(row);
            return row;
          },
          update: async ({ where, data }: { where: { id: string }; data: TicketWorkflow }) =>
            Object.assign(pending.workflows.find((row) => row.id === where.id)!, data),
          updateMany: async () => {
            for (const row of pending.workflows) row.isDefault = false;
          },
        },
        taskStatusType: {
          deleteMany: async ({ where }: { where: { taskTypeId: string } }) => {
            pending.bindings = pending.bindings.filter(
              ({ taskTypeId }) => taskTypeId !== where.taskTypeId,
            );
          },
          createMany: async ({ data }: { data: Binding[] }) => {
            await persist();
            pending.bindings.push(...data);
          },
        },
      });
      Object.assign(state, pending);
      return result;
    },
  } as unknown as PrismaClient;
  return { prisma, state, persist, count };
}

describe("atomic task type saves", () => {
  const input = {
    settings: { ...settings, isDefault: true },
    statusIds: [second.id, first.id],
    defaultStatusId: second.id,
  };

  it("binds an older board save before its optional second request and rolls back failures", async () => {
    const { prisma, state, persist } = workflowStore();
    const legacy = {
      settings: {
        ...settings,
        stages: [{ key: "status_", name: second.name, category: "doing" as const }],
        defaultStage: "status_",
      },
    };
    persist.mockRejectedValueOnce(new Error("interrupted"));
    await expect(saveBoardWorkflow(prisma, actor, legacy)).rejects.toThrow("interrupted");
    expect(state.workflows).toHaveLength(0);
    const row = await saveBoardWorkflow(prisma, actor, legacy);
    expect(row.defaultStage).toBe(taskStatusStageKey(second.id));
    expect(state.bindings).toMatchObject([{ taskTypeId: row.id, statusId: second.id }]);
    await saveTypeStatuses(prisma, actor, { taskTypeId: row.id, statusIds: [second.id] });
    expect(state.bindings).toHaveLength(1);
    expect(state.workflows[0]?.defaultStage).toBe(row.defaultStage);
  });

  it("creates and edits the same type and keeps binding positions aligned with stages", async () => {
    const { prisma, state } = workflowStore();
    await saveTypeStatuses(prisma, actor, input);
    expect(state.bindings).toEqual(
      pool.map(({ id }, position) => ({
        taskTypeId: "type-0",
        statusId: id,
        position,
        organizationId: "org",
      })),
    );
    await saveTypeStatuses(prisma, actor, {
      taskTypeId: "type-0",
      settings: { ...settings, name: "验收" },
      statusIds: [second.id],
    });
    expect(state.workflows).toHaveLength(1);
    expect(state.workflows[0]).toMatchObject({
      id: "type-0",
      name: "验收",
      defaultStage: taskStatusStageKey(second.id),
      stages: [{ name: "复检", category: "doing" }],
    });
    expect(state.bindings).toMatchObject([{ statusId: second.id, position: 0 }]);
  });

  it("does not commit a partial create, default switch or edit if the binding insert fails", async () => {
    const { prisma, state, persist } = workflowStore();
    await saveTypeStatuses(prisma, actor, input);
    const initial = structuredClone(state);
    persist.mockRejectedValue(new Error("interrupted"));
    for (const taskTypeId of [undefined, "type-0"]) {
      await expect(
        saveTypeStatuses(prisma, actor, {
          taskTypeId,
          settings: { ...input.settings, name: "抽查" },
          statusIds: [first.id],
        }),
      ).rejects.toThrow("interrupted");
      expect(state).toEqual(initial);
    }
  });

  it("refuses non-owners, cross-space edits and removals used by either ticket reference", async () => {
    const { prisma, state, count } = workflowStore();
    await expect(
      saveTypeStatuses(prisma, { ...actor, userId: "member" }, input),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await saveTypeStatuses(prisma, actor, input);
    const edit = { taskTypeId: "type-0", statusIds: [second.id] };
    await expect(
      saveTypeStatuses(prisma, { ...actor, spaceId: "other" }, edit),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    count.mockResolvedValue(1);
    await expect(saveTypeStatuses(prisma, actor, edit)).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(count).toHaveBeenCalledWith({
      where: {
        spaceId: actor.spaceId,
        workflowId: "type-0",
        OR: [
          { stageKey: { in: [taskStatusStageKey(first.id)] } },
          { statusId: { in: [first.id] } },
        ],
      },
    });
    expect(state.bindings).toHaveLength(2);
  });
});

describe("organization workflow stages", () => {
  it("keeps an old Chinese alias through a rename, name reuse and a reorder", () => {
    const old = {
      stages: [{ key: "status_", name: first.name, category: "review" }],
      statusTypes: [{ statusId: first.id }],
      defaultStage: "status_",
    };
    const renamed = { ...first, name: "首检" };
    const plan = planTypeStatuses([renamed, second], [first.id], old, undefined, first);
    expect(plan.stages).toEqual([{ key: "status_", name: "首检", category: "review" }]);
    const reused = { ...second, name: first.name };
    const edited = planTypeStatuses([reused, renamed], [first.id, second.id], plan);
    expect(edited.stages.map(({ key }) => key)).toEqual([taskStatusStageKey(second.id), "status_"]);
    expect(edited.defaultStage).toBe("status_");
    expect(edited.removedKeys).toEqual([]);
  });

  it("checks tickets with legacy keys even when both organization categories map to closed", () => {
    const canceled = { ...first, category: "canceled" };
    const before = {
      stages: [{ key: "old", name: first.name, category: "closed" }],
      defaultStage: "old",
    };
    const changed = planTypeStatuses(
      [{ ...first, category: "duplicate" }],
      [first.id],
      before,
      undefined,
      canceled,
    );
    expect(changed.removedKeys).toEqual(["old"]);
    expect(changed.removedIds).toEqual([first.id]);
    const historic = planTypeStatuses(
      [{ ...first, category: "completed" }],
      [first.id],
      before,
      undefined,
      { ...first, category: "closed" },
    );
    expect(historic.stages).toEqual(before.stages);
  });

  it("uses stable distinct keys for Chinese names, in pool order, with an explicit default", () => {
    const plan = planTypeStatuses(pool, [second.id, first.id], undefined, second.id);
    expect(plan.statusIds).toEqual([first.id, second.id]);
    expect(plan.stages).toEqual([
      { key: taskStatusStageKey(first.id), name: "初检", category: "doing" },
      { key: taskStatusStageKey(second.id), name: "复检", category: "doing" },
    ]);
    expect(plan.defaultStage).toBe(plan.stages[1]?.key);
    expect(TicketWorkflowSettings.safeParse({ ...settings, ...plan }).success).toBe(true);

    const renamed = [
      { ...second, name: "终检" },
      { ...first, name: "复检" },
    ];
    const edited = planTypeStatuses(renamed, plan.statusIds, plan);
    expect(edited.stages.map(({ key }) => key)).toEqual([plan.defaultStage, plan.stages[0]?.key]);
    expect(edited.defaultStage).toBe(plan.defaultStage);
    expect(edited.removedKeys).toEqual([]);
    expect(taskStatusIdForStage(plan.stages[1]!, renamed)).toBe(second.id);
  });

  it("keeps distinct review and blocked aliases and defaults across type-specific subsets", () => {
    const before = {
      stages: [
        { key: "old_review", name: first.name, category: "review" },
        { key: "old_blocked", name: second.name, category: "blocked" },
      ],
      defaultStage: "old_review",
    };
    const reordered = planTypeStatuses([second, first], [first.id, second.id], before);
    expect(reordered.stages).toEqual([...before.stages].reverse());
    expect(reordered.defaultStage).toBe("old_review");
    const subset = planTypeStatuses(pool, [second.id], before);
    expect(subset.defaultStage).toBe("old_blocked");
    expect(subset.removedKeys).toEqual(["old_review"]);
    expect(subset.removedIds).toEqual([first.id]);
  });

  it("maps every organization category and keeps cancellation and duplication separate from done", () => {
    expect(ticketStatusForTaskStatus("triage")).toBe("todo");
    expect(ticketStatusForTaskStatus("backlog")).toBe("todo");
    expect(ticketStatusForTaskStatus("unstarted")).toBe("todo");
    expect(ticketStatusForTaskStatus("started")).toBe("doing");
    expect(ticketStatusForTaskStatus("completed")).toBe("done");
    expect(ticketStatusForTaskStatus("canceled")).toBe("closed");
    expect(ticketStatusForTaskStatus("duplicate")).toBe("closed");
    const canceled = { ...first, category: "canceled" };
    const duplicate = { ...second, category: "duplicate" };
    const plan = planTypeStatuses([canceled, duplicate], [first.id, second.id]);
    expect(plan.stages.map(({ category }) => category)).toEqual(["closed", "closed"]);
    expect(plan.stages.map((stage) => taskStatusIdForStage(stage, pool))).toEqual(plan.statusIds);
  });

  it("reads the earlier organization-category JSON without dropping in-use stage keys", () => {
    const previous = {
      stages: [{ key: "status_", name: first.name, category: "started" }],
      defaultStage: "status_",
    };
    const plan = planTypeStatuses(pool, [second.id], previous);
    expect(plan.removedKeys).toEqual(["status_"]);
    const changed = planTypeStatuses([{ ...first, category: "completed" }], [first.id], previous);
    expect(changed.removedKeys).toEqual(["status_"]);
    expect(changed.removedIds).toEqual([first.id]);
  });

  it("refuses ambiguous aliases, orphaned stable keys and malformed history", () => {
    const stage = { key: "status_", name: first.name, category: "doing" };
    expect(taskStatusIdForStage({ ...stage, key: "" }, pool)).toBeUndefined();
    expect(() =>
      planTypeStatuses(pool, [first.id], {
        stages: [stage],
        defaultStage: stage.key,
        statusTypes: pool.map(({ id }) => ({ statusId: id })),
      }),
    ).toThrow(expect.objectContaining({ kind: "CONFLICT" }));
    expect(taskStatusIdForStage(stage, [first, { ...second, name: first.name }])).toBeUndefined();
    expect(
      taskStatusIdForStage({ ...stage, key: taskStatusStageKey("gone") }, pool),
    ).toBeUndefined();
    for (const stages of [[stage, { ...stage, name: second.name }], [null], []]) {
      expect(() => planTypeStatuses(pool, [first.id], { stages, defaultStage: stage.key })).toThrow(
        expect.objectContaining({ kind: "CONFLICT" }),
      );
    }
  });

  it("rejects missing, repeated, foreign and archived selections or an unavailable default", () => {
    for (const ids of [[], [first.id, first.id], ["outside"], ["archived"]]) {
      expect(() => planTypeStatuses(pool, ids)).toThrow(
        expect.objectContaining({ kind: "BAD_REQUEST" }),
      );
    }
    expect(() => planTypeStatuses(pool, [first.id], undefined, second.id)).toThrow(
      expect.objectContaining({ kind: "BAD_REQUEST" }),
    );
  });

  it("requires a type or settings and caps selections at the workflow's stage limit", () => {
    const input = { statusIds: [first.id] };
    expect(SaveTicketTypeStatusesInput.safeParse(input).success).toBe(false);
    expect(SaveTicketTypeStatusesInput.safeParse({ ...input, settings }).success).toBe(true);
    expect(SaveTicketTypeStatusesInput.safeParse({ ...input, taskTypeId: "type" }).success).toBe(
      true,
    );
    for (const statusIds of [
      [],
      [first.id, first.id],
      Array.from({ length: 31 }, (_, index) => String(index)),
    ]) {
      expect(SaveTicketTypeStatusesInput.safeParse({ settings, statusIds }).success).toBe(false);
    }
    expect(
      SaveTicketTypeStatusesInput.safeParse({ ...input, settings, defaultStatusId: second.id })
        .success,
    ).toBe(false);
  });
});
