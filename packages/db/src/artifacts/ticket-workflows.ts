import type {
  TicketField,
  TicketFieldValues,
  TicketStage,
  TicketStatus,
  UpdateTicketInput,
} from "@rakazo/contracts";
import {
  isTicketCompletedStatus,
  TaskStatusCategorySchema,
  TicketWorkflow,
  taskStatusIdForStage,
  taskStatusStageKey,
  ticketStatusForTaskStatus,
  TicketFieldValues as Values,
} from "@rakazo/contracts";
import type { Prisma, TaskStatus, TicketWorkflow as WorkflowRow } from "../database/client.js";
import { coerceTicketStatus } from "./board.js";

// Earlier pool saves stored organization categories directly in the workflow JSON.
function readWorkflow(row: WorkflowRow, bindings?: { status: BoundStatus }[]) {
  const stages = Array.isArray(row.stages)
    ? row.stages.map((stage) => {
        if (!stage || typeof stage !== "object" || Array.isArray(stage)) return stage;
        const category = TaskStatusCategorySchema.safeParse(stage.category);
        if (!category.success) return stage;
        if (bindings) {
          if (typeof stage.key !== "string" || typeof stage.name !== "string") return stage;
          const statuses = bindings.map(({ status }) => status);
          const statusId = taskStatusIdForStage({ key: stage.key, name: stage.name }, statuses);
          if (statuses.find(({ id }) => id === statusId)?.category !== category.data) return stage;
        }
        return { ...stage, category: ticketStatusForTaskStatus(category.data) };
      })
    : row.stages;
  return TicketWorkflow.safeParse({ ...row, stages });
}

export function workflowDto(row: WorkflowRow): TicketWorkflow {
  const result = readWorkflow(row);
  if (!result.success) throw result.error;
  return result.data;
}

export async function validTicketField(
  tx: Pick<Prisma.TransactionClient, "spaceMember">,
  spaceId: string,
  field: TicketField,
  value: TicketFieldValues[string],
) {
  if (value === null) return true;
  const isOption = (key: string) => field.options?.some((option) => option.key === key) ?? false;
  switch (field.kind) {
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "select":
      return typeof value === "string" && isOption(value);
    case "multiSelect":
      return Array.isArray(value) && new Set(value).size === value.length && value.every(isOption);
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(value);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }
    case "url": {
      if (typeof value !== "string") return false;
      try {
        return ["http:", "https:"].includes(new URL(value).protocol);
      } catch {
        return false;
      }
    }
    case "member":
      return (
        typeof value === "string" &&
        Boolean(
          await tx.spaceMember.findFirst({
            where: { spaceId, userId: value },
            select: { id: true },
          }),
        )
      );
    default:
      return typeof value === "string";
  }
}

type Assignment = {
  workflowId?: string | null;
  stageKey?: string;
  fieldValues?: TicketFieldValues;
  status?: TicketStatus;
  triage?: UpdateTicketInput["triage"];
};

type BoundStatus = Pick<TaskStatus, "id" | "name" | "organizationId" | "category" | "archivedAt">;
type ResolvedStage = TicketStage & { statusId: string | null; triage: boolean };

function bindStages(
  workflow: TicketWorkflow,
  organizationId: string,
  bindings: { organizationId: string; status: BoundStatus }[],
): ResolvedStage[] | undefined {
  if (!bindings.length) {
    // Local workflows predate the pool. A stable key requires a live binding.
    if (workflow.stages.some(({ key }) => key.startsWith("status:"))) return;
    return workflow.stages.map((stage) => ({ ...stage, statusId: null, triage: false }));
  }
  const statuses = bindings.map(({ status }) => status);
  if (
    statuses.length !== workflow.stages.length ||
    bindings.some(
      (binding) =>
        binding.organizationId !== organizationId ||
        binding.status.organizationId !== organizationId ||
        binding.status.archivedAt !== null,
    )
  )
    return;
  const byId = new Map(statuses.map((status) => [status.id, status]));
  const stages: ResolvedStage[] = [];
  for (const stage of workflow.stages) {
    const id = taskStatusIdForStage(stage, statuses);
    const status = id && byId.get(id);
    if (!status) return;
    byId.delete(status.id);
    const category = TaskStatusCategorySchema.safeParse(status.category);
    if (!category.success) return;
    const historicClosed = stage.category === "closed" && category.data === "completed";
    if (
      !historicClosed &&
      ticketStatusForTaskStatus(category.data, stage.category) !== stage.category
    )
      return;
    stages.push({ ...stage, statusId: status.id, triage: category.data === "triage" });
  }
  return stages;
}

function stageForKey(stages: ResolvedStage[], key: string) {
  const exact = stages.find((stage) => stage.key === key);
  if (exact) return exact;
  if (key.startsWith("status:"))
    return stages.find((stage) => stage.statusId && taskStatusStageKey(stage.statusId) === key);
  if (!key.startsWith("status_") || key === "status_") return;
  // A legacy name-derived alias is usable only when it identifies exactly one bound stage.
  const slug = key.slice("status_".length);
  const matches = stages.filter(
    ({ statusId, name }) =>
      statusId &&
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "") === slug,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function selectStage(
  stages: ResolvedStage[],
  defaultStage: string,
  input: Assignment,
  current?: ResolvedStage,
) {
  if (input.stageKey) return stageForKey(stages, input.stageKey);
  if (input.triage === "accept" && current?.triage && (!input.status || input.status === "todo")) {
    const ready = stages.filter((stage) => stage.category === "todo" && !stage.triage);
    return ready.length === 1 ? ready[0] : ready.find((stage) => stage.key === defaultStage);
  }
  if (!input.status) return current ?? stages.find((stage) => stage.key === defaultStage);
  if (current?.category === input.status) return current;
  const matches = stages.filter((stage) => stage.category === input.status);
  // A coarse board status alone cannot distinguish cancellation from duplication.
  if (matches.length > 1 && matches[0]?.statusId) return;
  return matches[0];
}

export async function resolveTicketWorkflow(
  tx: Prisma.TransactionClient,
  spaceId: string,
  input: Assignment,
  current?: {
    workflowId: string | null;
    stageKey: string | null;
    statusId: string | null;
    fieldValues: Prisma.JsonValue;
    status: string;
    completedAt: Date | null;
  },
) {
  const starting = !current;
  const qualifies =
    input.status !== undefined ||
    input.stageKey !== undefined ||
    input.workflowId !== undefined ||
    input.fieldValues !== undefined;
  if (!starting && !qualifies && !current?.workflowId) return { data: {} };
  const selected = input.workflowId !== undefined ? input.workflowId : current?.workflowId;
  const row = selected
    ? await tx.ticketWorkflow.findFirst({ where: { id: selected, spaceId }, select: { id: true } })
    : starting && selected !== null
      ? await tx.ticketWorkflow.findFirst({
          where: { spaceId, isDefault: true, active: true, archivedAt: null },
          select: { id: true },
        })
      : null;
  if (selected && !row) return { error: "Unknown ticket type." };
  const previous = current ? coerceTicketStatus(current.status) : "todo";
  if (!row && (input.stageKey !== undefined || input.fieldValues !== undefined)) {
    return { error: "Choose a ticket type before setting a stage or custom field." };
  }
  // A config edit cannot race a transition or introduce an invalid field after validation.
  if (row) await tx.$queryRaw`SELECT id FROM ticket_workflows WHERE id = ${row.id} FOR SHARE`;
  const latest = row
    ? await tx.ticketWorkflow.findFirst({
        where: { id: row.id, spaceId },
        include: {
          space: { select: { organizationId: true } },
          statusTypes: {
            select: {
              organizationId: true,
              status: {
                select: {
                  id: true,
                  name: true,
                  category: true,
                  organizationId: true,
                  archivedAt: true,
                },
              },
            },
          },
        },
      })
    : null;
  // Converting a bare or mismatched triage to todo would allow dispatch.
  const workflow = latest ? readWorkflow(latest, latest.statusTypes).data : null;
  if (row && !workflow) return { error: "Review the ticket type and its saved stages." };
  const changing = current?.workflowId !== (workflow?.id ?? null);
  let stage: ResolvedStage | undefined;
  if (workflow && latest) {
    if (changing && (!workflow.active || latest.archivedAt))
      return { error: "This ticket type is inactive." };
    const stages = bindStages(workflow, latest.space.organizationId, latest.statusTypes);
    if (!stages) return { error: "Review missing or ambiguous ticket type status bindings." };
    const prior =
      !changing && current?.stageKey ? stageForKey(stages, current.stageKey) : undefined;
    if (
      !changing &&
      !input.stageKey &&
      (!prior || (current?.statusId && prior.statusId !== current.statusId))
    ) {
      return { error: "Choose a stage to resolve the ticket's status." };
    }
    stage = selectStage(stages, workflow.defaultStage, input, prior);
    if (
      !stage ||
      (input.status !== undefined && input.status !== stage.category) ||
      (input.triage === "accept" && stage.triage)
    ) {
      return { error: "Choose an available stage for this ticket type." };
    }
    if (current && !qualifies && input.triage !== "accept") {
      // Repair old missing references without treating a title edit as a status transition.
      return {
        data: {
          ...(stage.statusId && !current?.statusId ? { statusId: stage.statusId } : {}),
          ...(stage.triage ? { triagePending: true } : {}),
        },
      };
    }
  }
  const status = stage?.category ?? input.status ?? previous;
  const fields = new Map(workflow?.fields.map((field) => [field.key, field]));
  const updates = Object.entries(input.fieldValues ?? {});
  const values = Values.parse(current?.fieldValues ?? {});
  if (changing) {
    for (const [key, value] of Object.entries(values)) {
      const field = fields.get(key);
      if (!field || !(await validTicketField(tx, spaceId, field, value))) delete values[key];
    }
  }
  for (const [key, value] of updates) {
    const field = fields.get(key);
    if (!field || !(await validTicketField(tx, spaceId, field, value))) {
      return { error: "A ticket field has an invalid value." };
    }
    if (value === null) delete values[key];
    else values[key] = value;
  }
  if (changing) {
    for (const [key, field] of fields) {
      if (
        !Object.hasOwn(values, key) &&
        !(input.fieldValues && Object.hasOwn(input.fieldValues, key)) &&
        field.defaultValue != null
      )
        values[key] = field.defaultValue;
    }
  }
  const transitioning =
    Boolean(current) && ((stage != null && stage.key !== current?.stageKey) || status !== previous);
  const exemptTerminal = status === "closed";
  if ((changing || updates.length || transitioning) && !exemptTerminal) {
    for (const [key, field] of fields) {
      const value = values[key];
      const blankString = typeof value === "string" && value.trim().length === 0;
      const nonFiniteNumber = typeof value === "number" && !Number.isFinite(value);
      if (
        field.required &&
        (value == null || blankString || nonFiniteNumber || (Array.isArray(value) && !value.length))
      ) {
        return { error: `Ticket field "${field.name}" is required.` };
      }
    }
  }
  if (!Values.safeParse(values).success) return { error: "Too many ticket field values." };
  return {
    data: {
      ...(workflow || current?.workflowId
        ? {
            workflowId: workflow?.id ?? null,
            stageKey: stage?.key ?? null,
            statusId: stage?.statusId ?? null,
          }
        : {}),
      ...(stage?.triage ? { triagePending: true } : {}),
      ...(changing || updates.length ? { fieldValues: values } : {}),
      ...(status !== previous || input.status !== undefined || stage
        ? {
            status,
            completedAt: isTicketCompletedStatus(status)
              ? (current?.completedAt ?? new Date())
              : null,
          }
        : {}),
    },
  };
}
