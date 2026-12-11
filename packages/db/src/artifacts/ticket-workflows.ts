import type { TicketField, TicketFieldValues, TicketStatus } from "@rakazo/contracts";
import { isTicketCompletedStatus, TicketFieldValues as Values, TicketWorkflow } from "@rakazo/contracts";
import type { Prisma, TicketWorkflow as WorkflowRow } from "../database/client.js";
import { coerceTicketStatus } from "./board.js";

export function workflowDto(row: WorkflowRow): TicketWorkflow {
  return TicketWorkflow.parse(row);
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
    case "number": return typeof value === "number";
    case "boolean": return typeof value === "boolean";
    case "select": return typeof value === "string" && isOption(value);
    case "multiSelect":
      return Array.isArray(value) && new Set(value).size === value.length && value.every(isOption);
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(value);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }
    case "url": {
      if (typeof value !== "string") return false;
      try { return ["http:", "https:"].includes(new URL(value).protocol); }
      catch { return false; }
    }
    case "member":
      return typeof value === "string" && Boolean(await tx.spaceMember.findFirst({
        where: { spaceId, userId: value },
        select: { id: true },
      }));
    default: return typeof value === "string";
  }
}

type Assignment = {
  workflowId?: string | null;
  stageKey?: string;
  fieldValues?: TicketFieldValues;
  status?: TicketStatus;
};

export async function resolveTicketWorkflow(
  tx: Prisma.TransactionClient,
  spaceId: string,
  input: Assignment,
  current?: {
    workflowId: string | null;
    stageKey: string | null;
    fieldValues: Prisma.JsonValue;
    status: string;
    completedAt: Date | null;
  },
) {
  const starting = !current;
  const qualifies = input.status !== undefined || input.stageKey !== undefined ||
    input.workflowId !== undefined || input.fieldValues !== undefined;
  if (!starting && !qualifies) return { data: {} };
  const selected = input.workflowId !== undefined ? input.workflowId : current?.workflowId;
  const row = selected
    ? await tx.ticketWorkflow.findFirst({ where: { id: selected, spaceId } })
    : starting && selected !== null
      ? await tx.ticketWorkflow.findFirst({ where: { spaceId, isDefault: true, active: true } })
      : null;
  if (selected && !row) return { error: "Unknown ticket type." };
  const previous = current ? coerceTicketStatus(current.status) : "todo";
  if (!row && (input.stageKey !== undefined || input.fieldValues !== undefined)) {
    return { error: "Choose a ticket type before setting a stage or custom field." };
  }
  // A config edit cannot race a transition or introduce an invalid field after validation.
  if (row) await tx.$queryRaw`SELECT id FROM ticket_workflows WHERE id = ${row.id} FOR SHARE`;
  const latest = row ? await tx.ticketWorkflow.findFirst({ where: { id: row.id, spaceId } }) : null;
  const workflow = latest ? workflowDto(latest) : null;
  if (row && !workflow) return { error: "Unknown ticket type." };
  const changing = current?.workflowId !== (workflow?.id ?? null);
  if (workflow && changing && !workflow.active) return { error: "This ticket type is inactive." };
  const stage = workflow ? (
    input.stageKey ? workflow.stages.find(({key}) => key === input.stageKey)
    : input.status !== undefined
      ? workflow.stages.find(({ key, category }) => key === current?.stageKey && category === input.status)
        ?? workflow.stages.find(({ category }) => category === input.status)
    : changing
      ? workflow.stages.find(({ key }) => key === workflow.defaultStage)
      : workflow.stages.find(({ key }) => key === current?.stageKey)
  ) : undefined;
  if (workflow && (!stage || (input.status !== undefined && input.status !== stage.category))) {
    return { error: "This stage is unavailable for the ticket type." };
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
      if (!Object.hasOwn(values, key) && !(input.fieldValues && Object.hasOwn(input.fieldValues, key)) &&
        field.defaultValue != null) values[key] = field.defaultValue;
    }
  }
  if (changing || updates.length) {
    for (const [key, field] of fields) {
      const value = values[key];
      if (field.required && (value == null || value === "" || (Array.isArray(value) && !value.length))) {
        return { error: `Ticket field "${field.name}" is required.` };
      }
    }
  }
  if (!Values.safeParse(values).success) return { error: "Too many ticket field values." };
  return {
    data: {
      ...(workflow || current?.workflowId ? { workflowId: workflow?.id ?? null, stageKey: stage?.key ?? null } : {}),
      ...(changing || updates.length ? { fieldValues: values } : {}),
      ...(status !== previous || input.status !== undefined || stage ? {
        status,
        completedAt: isTicketCompletedStatus(status) ? (current?.completedAt ?? new Date()) : null,
      } : {}),
    },
  };
}
