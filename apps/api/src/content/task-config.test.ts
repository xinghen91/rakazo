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
import {
  saveBoardWorkflow,
  saveCustomField,
  saveTypeFields,
  saveTypeStatuses,
} from "./task-config.js";
import {
  buildBoundWorkflowFields,
  enforceTicketFieldsInTransaction,
  isMissingRequiredFieldValue,
  validateCustomFieldDefinition,
  validateTicketFieldsForLifecycle,
} from "./task-config-fields.js";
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

describe("custom field bindings, sync and required enforcement", () => {
  const customerField = {
    id: "field-customer",
    organizationId: "org",
    key: "customer_code",
    name: "客户编号",
    description: "",
    kind: "text" as const,
    options: null,
    required: false,
    defaultValue: null,
    position: 0,
    archivedAt: null as Date | null,
  };
  const orgRequiredField = {
    id: "field-severity",
    organizationId: "org",
    key: "severity",
    name: "影响级别",
    description: "",
    kind: "select" as const,
    options: [
      { key: "p1", name: "P1" },
      { key: "p2", name: "P2" },
    ],
    required: true,
    defaultValue: null,
    position: 1,
    archivedAt: null as Date | null,
  };

  function customFieldStore() {
    const state = {
      fields: [structuredClone(customerField), structuredClone(orgRequiredField)],
      workflows: [
        {
          id: "type-0",
          spaceId: "space",
          archivedAt: null as Date | null,
          fields: [] as unknown[],
        },
      ],
      fieldBindings: [] as Array<{
        organizationId: string;
        fieldId: string;
        taskTypeId: string;
        required: boolean;
        position: number;
        showInTableByDefault: boolean;
      }>,
    };
    const ticketCount = vi.fn(async (_filter: unknown) => 0);
    const prisma = {
      space: { findUnique: async () => ({ organizationId: "org" }) },
      member: {
        findFirst: async ({ where }: { where: { userId: string } }) =>
          where.userId === "owner" ? { role: "owner" } : { role: "member" },
      },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const pending = structuredClone(state);
        const tx = {
          $queryRaw: async (strings: TemplateStringsArray) => {
            if (strings[0]?.includes("FROM ticket_workflows")) {
              return pending.workflows
                .filter((workflow) =>
                  pending.fieldBindings.some((binding) => binding.taskTypeId === workflow.id),
                )
                .map(({ id }) => ({ id }));
            }
            return [];
          },
          spaceMember: {
            findUnique: async ({ where }: { where: { spaceId_userId: { userId: string } } }) => ({
              role: where.spaceId_userId.userId,
            }),
          },
          space: { findUnique: async () => ({ organizationId: "org" }) },
          ticket: { count: ticketCount },
          customField: {
            findFirst: async ({
              where,
            }: {
              where: {
                id?: string | { not: string };
                archivedAt?: null;
                key?: { equals: string };
                name?: { equals: string };
              };
            }) =>
              pending.fields.find((row) => {
                if (where.archivedAt === null && row.archivedAt !== null) return false;
                if (typeof where.id === "string" && row.id !== where.id) return false;
                if (where.id && typeof where.id === "object" && row.id === where.id.not)
                  return false;
                if (where.key && row.key.toLowerCase() !== where.key.equals.toLowerCase())
                  return false;
                if (where.name && row.name.toLowerCase() !== where.name.equals.toLowerCase())
                  return false;
                return true;
              }) ?? null,
            findMany: async ({ where }: { where: { id: { in: string[] }; archivedAt?: null } }) =>
              pending.fields.filter(
                (row) =>
                  where.id.in.includes(row.id) &&
                  (where.archivedAt === undefined || row.archivedAt === null),
              ),
            count: async () => pending.fields.filter((row) => row.archivedAt === null).length,
            create: async ({ data }: { data: typeof customerField }) => {
              const row = {
                ...data,
                id: `field-${pending.fields.length}`,
                archivedAt: null,
                options: Array.isArray(data.options) ? data.options : null,
                defaultValue:
                  data.defaultValue &&
                  typeof data.defaultValue === "object" &&
                  !Array.isArray(data.defaultValue)
                    ? null
                    : (data.defaultValue ?? null),
              };
              pending.fields.push(row);
              return row;
            },
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: Partial<typeof customerField>;
            }) => {
              const row = pending.fields.find((item) => item.id === where.id)!;
              Object.assign(row, {
                ...data,
                options: Array.isArray(data.options) ? data.options : null,
                defaultValue:
                  data.defaultValue &&
                  typeof data.defaultValue === "object" &&
                  !Array.isArray(data.defaultValue)
                    ? null
                    : (data.defaultValue ?? null),
              });
              return row;
            },
          },
          ticketWorkflow: {
            findFirst: async ({ where }: { where: { id: string; spaceId: string } }) => {
              const found = pending.workflows.find(
                (workflow) => workflow.id === where.id && workflow.spaceId === where.spaceId,
              );
              if (!found) return null;
              return {
                ...found,
                fieldTypes: pending.fieldBindings
                  .filter((binding) => binding.taskTypeId === found.id)
                  .map((binding) => ({
                    ...binding,
                    field: pending.fields.find((item) => item.id === binding.fieldId)!,
                  })),
              };
            },
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
              pending.workflows
                .filter((workflow) => where.id.in.includes(workflow.id))
                .map((workflow) => ({
                  ...workflow,
                  fieldTypes: pending.fieldBindings
                    .filter((binding) => binding.taskTypeId === workflow.id)
                    .sort((left, right) => left.position - right.position)
                    .map((binding) => ({
                      ...binding,
                      field: pending.fields.find((item) => item.id === binding.fieldId)!,
                    })),
                })),
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: { fields: unknown[] };
            }) => {
              const found = pending.workflows.find((workflow) => workflow.id === where.id)!;
              found.fields = data.fields;
              return found;
            },
          },
          customFieldType: {
            count: async ({ where }: { where: { fieldId: string } }) =>
              pending.fieldBindings.filter((binding) => binding.fieldId === where.fieldId).length,
            deleteMany: async ({ where }: { where: { taskTypeId: string } }) => {
              pending.fieldBindings = pending.fieldBindings.filter(
                (binding) => binding.taskTypeId !== where.taskTypeId,
              );
            },
            createMany: async ({ data }: { data: typeof pending.fieldBindings }) => {
              pending.fieldBindings.push(...data);
            },
          },
        };
        const result = await work(tx);
        Object.assign(state, pending);
        return result;
      },
    } as unknown as PrismaClient;
    return { prisma, state, ticketCount };
  }

  it("enforces space-owner auth, rejects duplicates/in-use removals and syncs workflow fields in saveTypeFields", async () => {
    const { prisma, state, ticketCount } = customFieldStore();
    await expect(
      saveTypeFields(
        prisma,
        { ...actor, userId: "member" },
        {
          taskTypeId: "type-0",
          fields: [
            { fieldId: customerField.id, required: true, position: 0, showInTableByDefault: true },
          ],
        },
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    await expect(
      saveTypeFields(prisma, actor, {
        taskTypeId: "type-0",
        fields: [
          { fieldId: customerField.id, required: true, position: 0, showInTableByDefault: false },
          { fieldId: customerField.id, required: false, position: 1, showInTableByDefault: false },
        ],
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    await saveTypeFields(prisma, actor, {
      taskTypeId: "type-0",
      fields: [
        { fieldId: orgRequiredField.id, required: false, position: 0, showInTableByDefault: true },
        { fieldId: customerField.id, required: true, position: 1, showInTableByDefault: false },
      ],
    });

    // Organization-level required cannot be relaxed to false by the type binding.
    expect(state.workflows[0]?.fields).toEqual([
      {
        key: "severity",
        name: "影响级别",
        kind: "select",
        required: true,
        options: [
          { key: "p1", name: "P1" },
          { key: "p2", name: "P2" },
        ],
      },
      {
        key: "customer_code",
        name: "客户编号",
        kind: "text",
        required: true,
      },
    ]);

    // Removing a bound field with saved ticket values is blocked.
    ticketCount.mockResolvedValueOnce(2);
    await expect(
      saveTypeFields(prisma, actor, {
        taskTypeId: "type-0",
        fields: [
          { fieldId: orgRequiredField.id, required: true, position: 0, showInTableByDefault: true },
        ],
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
  });

  it("validates custom field definitions and propagates org-level edits to bound workflows", async () => {
    expect(() =>
      validateCustomFieldDefinition({
        key: "note",
        name: "备注",
        kind: "text",
        options: [{ key: "a", name: "A" }],
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));
    expect(() =>
      validateCustomFieldDefinition({
        key: "choice",
        name: "选项",
        kind: "select",
        options: [{ key: "a", name: "A" }],
        defaultValue: "missing",
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    const { prisma, state, ticketCount } = customFieldStore();
    await saveTypeFields(prisma, actor, {
      taskTypeId: "type-0",
      fields: [
        { fieldId: customerField.id, required: false, position: 0, showInTableByDefault: false },
      ],
    });
    expect(state.workflows[0]?.fields).toMatchObject([{ key: "customer_code", required: false }]);

    await saveCustomField(prisma, actor, {
      id: customerField.id,
      key: "customer_code",
      name: "客户编码",
      kind: "text",
      required: true,
    });
    expect(state.workflows[0]?.fields).toEqual([
      { key: "customer_code", name: "客户编码", kind: "text", required: true },
    ]);

    // Changing kind while tickets still hold values is refused.
    ticketCount.mockResolvedValueOnce(1);
    await expect(
      saveCustomField(prisma, actor, {
        id: customerField.id,
        key: "customer_code",
        name: "客户编码",
        kind: "number",
        required: true,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT" });
  });

  it("enforces required custom fields on create, field updates and transitions without trapping cancellations", async () => {
    const fields = buildBoundWorkflowFields(
      [
        customerField,
        orgRequiredField,
        {
          id: "field-count",
          key: "batch_size",
          name: "批次数量",
          kind: "number",
          required: true,
          options: null,
          defaultValue: null,
          archivedAt: null,
        },
        {
          id: "field-flag",
          key: "urgent_review",
          name: "是否加急",
          kind: "boolean",
          required: true,
          options: null,
          defaultValue: false,
          archivedAt: null,
        },
      ],
      [
        { fieldId: customerField.id, required: true, position: 0 },
        { fieldId: orgRequiredField.id, required: false, position: 1 },
        { fieldId: "field-count", required: true, position: 2 },
        { fieldId: "field-flag", required: true, position: 3 },
      ],
    );

    expect(isMissingRequiredFieldValue({ kind: "text" }, "   ")).toBe(true);
    expect(isMissingRequiredFieldValue({ kind: "number" }, 0)).toBe(false);
    expect(isMissingRequiredFieldValue({ kind: "boolean" }, false)).toBe(false);
    expect(isMissingRequiredFieldValue({ kind: "multiSelect" }, [])).toBe(true);

    // Create rejects missing or whitespace-only required values.
    expect(() =>
      validateTicketFieldsForLifecycle({
        action: "create",
        fields,
        patchValues: { customer_code: "   ", severity: "p1", batch_size: 0 },
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    // Create accepts valid 0, false (via default) and non-empty strings.
    const created = validateTicketFieldsForLifecycle({
      action: "create",
      fields,
      patchValues: { customer_code: "C-100", severity: "p1", batch_size: 0 },
    });
    expect(created.values).toEqual({
      customer_code: "C-100",
      severity: "p1",
      batch_size: 0,
      urgent_review: false,
    });

    // Transition enforces required fields even when patchValues is omitted.
    expect(() =>
      validateTicketFieldsForLifecycle({
        action: "transition",
        fields,
        currentValues: { severity: "p1" },
        nextCategory: "started",
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    // Canceling or marking duplicate does not trap an incomplete ticket.
    expect(
      validateTicketFieldsForLifecycle({
        action: "transition",
        fields,
        currentValues: { severity: "p1" },
        nextCategory: "canceled",
      }).missingRequired,
    ).toEqual([]);

    // Clearing a required field on update is rejected.
    expect(() =>
      validateTicketFieldsForLifecycle({
        action: "update_fields",
        fields,
        currentValues: created.values,
        patchValues: { customer_code: null },
      }),
    ).toThrow(expect.objectContaining({ kind: "BAD_REQUEST" }));

    // Transaction helper validates member references against space membership.
    const tx = {
      ticketWorkflow: {
        findFirst: async () => ({
          fields: [],
          fieldTypes: [
            {
              required: true,
              position: 0,
              field: {
                id: "field-approver",
                key: "approver",
                name: "审核人",
                kind: "member",
                required: true,
                options: null,
                defaultValue: null,
                archivedAt: null,
              },
            },
          ],
        }),
      },
      spaceMember: {
        findFirst: async ({ where }: { where: { userId: string } }) =>
          where.userId === "user-valid" ? { id: "sm-1" } : null,
      },
    };
    await expect(
      enforceTicketFieldsInTransaction(tx as never, "space", {
        workflowId: "type-0",
        action: "transition",
        currentValues: { approver: "user-outside" },
        nextCategory: "started",
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });

    await expect(
      enforceTicketFieldsInTransaction(tx as never, "space", {
        workflowId: "type-0",
        action: "transition",
        currentValues: { approver: "user-valid" },
        nextCategory: "started",
      }),
    ).resolves.toMatchObject({ values: { approver: "user-valid" } });
  });
});
