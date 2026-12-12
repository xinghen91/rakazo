import type {
  SaveTicketWorkflow,
  TicketStage as Stage,
  TaskStatusCategory,
  TicketStatus,
} from "@rakazo/contracts";
import {
  TaskStatusCategorySchema,
  TicketStage,
  TicketStatusSchema,
  taskStatusIdForStage,
  taskStatusStageKey,
  ticketStatusForTaskStatus,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import * as z from "zod";

const legacyCategories: Record<TicketStatus, TaskStatusCategory> = {
  todo: "unstarted",
  doing: "started",
  review: "started",
  blocked: "started",
  done: "completed",
  closed: "completed",
};

export function organizationStatusCategory(value: string): TaskStatusCategory {
  const legacy = TicketStatusSchema.safeParse(value);
  if (legacy.success) return legacyCategories[legacy.data];
  const category = TaskStatusCategorySchema.safeParse(value);
  if (!category.success) throw new ClientError("CONFLICT", "Review the unknown status category.");
  return category.data;
}

const storedStages = z
  .array(
    TicketStage.extend({
      category: TicketStatusSchema.or(
        TaskStatusCategorySchema.transform((category) => ticketStatusForTaskStatus(category)),
      ),
    }),
  )
  .min(1)
  .max(30);

type StatusRow = { id: string; name: string; category: string; isDefault: boolean };
type PreviousType = {
  stages: unknown;
  defaultStage: string;
  statusTypes?: { statusId: string }[];
};

/** The older board sends stage objects, then repeats the binding as a second request. */
export function workflowStatusSelection(
  pool: readonly StatusRow[],
  settings: SaveTicketWorkflow["settings"],
) {
  const statusIds = settings.stages.map((stage) => {
    const statusId = taskStatusIdForStage(stage, pool);
    if (!statusId) {
      throw new ClientError("CONFLICT", "Review missing or ambiguous organization statuses.");
    }
    return statusId;
  });
  const index = settings.stages.findIndex(({ key }) => key === settings.defaultStage);
  return { statusIds, defaultStatusId: statusIds[index] };
}

export function planTypeStatuses(
  pool: readonly StatusRow[],
  statusIds: readonly string[],
  before?: PreviousType,
  defaultStatusId?: string,
  previousStatus?: StatusRow,
) {
  const selected = pool.filter(({ id }) => statusIds.includes(id));
  if (!selected.length || selected.length > 30 || selected.length !== statusIds.length) {
    throw new ClientError("BAD_REQUEST", "Choose 1 to 30 distinct active organization statuses.");
  }
  if (defaultStatusId && !statusIds.includes(defaultStatusId)) {
    throw new ClientError("BAD_REQUEST", "Choose a default from the selected statuses.");
  }

  const oldStages = new Map<string, Stage>();
  if (before) {
    const bound = new Set(before.statusTypes?.map(({ statusId }) => statusId));
    const candidates = pool
      .filter(({ id }) => !bound.size || bound.has(id))
      .map((status) => (status.id === previousStatus?.id ? previousStatus : status));
    const parsed = storedStages.safeParse(before.stages);
    if (!parsed.success || !parsed.data.some(({ key }) => key === before.defaultStage)) {
      throw new ClientError(
        "CONFLICT",
        "Review the saved stages and their default before editing.",
      );
    }
    if (bound.size && bound.size !== parsed.data.length) {
      throw new ClientError("CONFLICT", "Review the statuses missing from this ticket type.");
    }
    const keys = new Set<string>();
    for (const stage of parsed.data) {
      const statusId = taskStatusIdForStage(stage, candidates);
      if (!statusId || keys.has(stage.key) || oldStages.has(statusId)) {
        throw new ClientError("CONFLICT", "Resolve missing or ambiguous stage bindings first.");
      }
      oldStages.set(statusId, stage);
      keys.add(stage.key);
    }
  }

  const categoryChanged =
    previousStatus &&
    selected.some(
      (status) =>
        status.id === previousStatus.id &&
        organizationStatusCategory(status.category) !==
          organizationStatusCategory(previousStatus.category),
    );
  const stages = selected.map((status) => {
    const previous = oldStages.get(status.id);
    const category = organizationStatusCategory(status.category);
    const changed = categoryChanged && previousStatus?.id === status.id;
    return {
      key: previous?.key ?? taskStatusStageKey(status.id),
      name: status.name,
      category:
        !changed && previous?.category === "closed" && category === "completed"
          ? ("closed" as const)
          : ticketStatusForTaskStatus(category, previous?.category),
    };
  });
  const preferred = selected.findIndex(({ id, isDefault }) =>
    defaultStatusId ? id === defaultStatusId : isDefault,
  );
  const kept = !defaultStatusId && stages.find(({ key }) => key === before?.defaultStage);
  const defaultStage = (kept || stages[preferred] || stages[0]!).key;
  const removedKeys: string[] = [];
  const removedIds: string[] = [];
  for (const [statusId, stage] of oldStages) {
    // Triage and backlog both read as todo. Older tickets may carry only the key.
    if (
      (categoryChanged && statusId === previousStatus?.id) ||
      !stages.some(({ key, category }) => key === stage.key && category === stage.category)
    ) {
      removedKeys.push(stage.key);
      removedIds.push(statusId);
    }
  }
  return { stages, defaultStage, statusIds: selected.map(({ id }) => id), removedKeys, removedIds };
}
