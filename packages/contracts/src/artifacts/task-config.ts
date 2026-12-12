import * as z from "zod";
import { Id } from "../ids.js";
import type { TicketStage, TicketStatus } from "./board.js";
import {
  TicketFieldKind,
  TicketFieldValue,
  TicketSettingKey,
  TicketSettingName,
  TicketWorkflowSettings,
} from "./board.js";

/** The seven status categories every board groups by. */
export const TASK_STATUS_CATEGORIES = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
] as const;
export const TaskStatusCategorySchema = z.enum(TASK_STATUS_CATEGORIES);
export type TaskStatusCategory = z.infer<typeof TaskStatusCategorySchema>;

const ticketCategories = {
  triage: "todo",
  backlog: "todo",
  unstarted: "todo",
  started: "doing",
  completed: "done",
  canceled: "closed",
  duplicate: "closed",
} as const satisfies Record<TaskStatusCategory, TicketStatus>;

export function ticketStatusForTaskStatus(
  category: TaskStatusCategory,
  previous?: TicketStatus,
): TicketStatus {
  if (category === "started" && (previous === "review" || previous === "blocked")) return previous;
  return ticketCategories[category];
}

export function taskStatusStageKey(statusId: string) {
  return `status:${statusId}`;
}

export function taskStatusIdForStage(
  stage: Pick<TicketStage, "key" | "name">,
  statuses: readonly Pick<OrgTaskStatus, "id" | "name">[],
): string | undefined {
  if (!stage.key.trim()) return undefined;
  // A missing stable ID must never attach to a new status that reused the name.
  const stable = stage.key.startsWith("status:");
  const normalized = stage.name.trim().toLowerCase();
  if (!stable && !normalized) return undefined;
  const matches = statuses.filter(({ id, name }) =>
    stable ? taskStatusStageKey(id) === stage.key : name.trim().toLowerCase() === normalized,
  );
  return matches.length === 1 ? matches[0]?.id : undefined;
}

/** Hex colors keep board columns legible on both themes. */
const StatusColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color.");

export const OrgTaskStatusSchema = z.object({
  id: Id,
  organizationId: Id,
  name: TicketSettingName,
  description: z.string().max(400),
  color: StatusColor,
  category: TaskStatusCategorySchema,
  position: z.number().int(),
  isDefault: z.boolean(),
  archivedAt: z.string().nullable(),
  /** How many ticket types in the organization offer this status. */
  typeUsageCount: z.number().int().nonnegative(),
  /** Ticket counts grouped by space, so a removal can report its blast radius. */
  spaceUsage: z.array(
    z.object({ spaceId: Id, spaceName: z.string(), count: z.number().int().nonnegative() }),
  ),
});
export type OrgTaskStatus = z.infer<typeof OrgTaskStatusSchema>;

export const SaveTaskStatusInput = z.object({
  id: Id.optional(),
  name: TicketSettingName,
  description: z.string().max(400).optional(),
  color: StatusColor.optional(),
  category: TaskStatusCategorySchema,
});
export type SaveTaskStatusInput = z.infer<typeof SaveTaskStatusInput>;

export const ReorderTaskStatusesInput = z.object({
  statusIds: z.array(Id).min(1).max(100),
});

const workflow = TicketWorkflowSettings.shape;
export const SaveTicketTypeStatusesInput = z
  .object({
    taskTypeId: Id.optional(),
    settings: z
      .object({
        name: workflow.name,
        description: workflow.description,
        active: workflow.active,
        isDefault: workflow.isDefault,
        fields: workflow.fields.optional(),
      })
      .refine(({ active, isDefault }) => active || !isDefault, "The default type must be active.")
      .optional(),
    statusIds: z.array(Id).min(1).max(30),
    defaultStatusId: Id.optional(),
  })
  .refine(({ taskTypeId, settings }) => Boolean(taskTypeId || settings), "Choose a ticket type.")
  .refine(
    ({ statusIds }) => new Set(statusIds).size === statusIds.length,
    "Choose each status once.",
  )
  .refine(
    ({ statusIds, defaultStatusId }) => !defaultStatusId || statusIds.includes(defaultStatusId),
    "Choose a default from the selected statuses.",
  );
export type SaveTicketTypeStatusesInput = z.infer<typeof SaveTicketTypeStatusesInput>;

/** A shared custom field, plus which types bind it. */
export const CustomFieldSchema = z.object({
  id: Id,
  organizationId: Id,
  key: TicketSettingKey,
  name: TicketSettingName,
  description: z.string().max(400),
  kind: TicketFieldKind,
  options: z
    .array(z.object({ key: TicketSettingKey, name: TicketSettingName }))
    .max(40)
    .nullable(),
  required: z.boolean(),
  defaultValue: TicketFieldValue.optional(),
  position: z.number().int(),
  archivedAt: z.string().nullable(),
  typeUsageCount: z.number().int().nonnegative(),
});
export type CustomField = z.infer<typeof CustomFieldSchema>;

export const SaveCustomFieldInput = z.object({
  id: Id.optional(),
  key: TicketSettingKey,
  name: TicketSettingName,
  description: z.string().max(400).optional(),
  kind: TicketFieldKind,
  options: z
    .array(z.object({ key: TicketSettingKey, name: TicketSettingName }))
    .max(40)
    .optional(),
  required: z.boolean().optional(),
  defaultValue: TicketFieldValue.optional(),
});
export type SaveCustomFieldInput = z.infer<typeof SaveCustomFieldInput>;

export const SaveTicketTypeFieldsInput = z.object({
  taskTypeId: Id,
  fields: z
    .array(
      z.object({
        fieldId: Id,
        required: z.boolean(),
        position: z.number().int().nonnegative(),
        showInTableByDefault: z.boolean(),
      }),
    )
    .max(40),
});

export const OrgTaskLinkTypeSchema = z.object({
  id: Id,
  organizationId: Id,
  linkKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: TicketSettingName,
  outwardDescription: z.string().max(120),
  inwardDescription: z.string().max(120),
  isBuiltin: z.boolean(),
  position: z.number().int(),
});
export type OrgTaskLinkType = z.infer<typeof OrgTaskLinkTypeSchema>;

export const SaveTaskLinkTypeInput = z.object({
  id: Id.optional(),
  linkKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: TicketSettingName,
  outwardDescription: z.string().max(120).optional(),
  inwardDescription: z.string().max(120).optional(),
});
export type SaveTaskLinkTypeInput = z.infer<typeof SaveTaskLinkTypeInput>;

/**
 * A crew leader's assessment of one member's work on a ticket, as HiFox records it:
 * a star rating and a note, written to the ticket's timeline for the next run to read.
 */
export const SaveCrewEvaluationInput = z.object({
  ticketId: Id,
  memberBotId: Id,
  rating: z.number().int().min(1).max(5),
  note: z.string().trim().max(2_000),
});
export type SaveCrewEvaluationInput = z.infer<typeof SaveCrewEvaluationInput>;

export const CrewEvaluationSchema = z.object({
  id: Id,
  ticketId: Id,
  crewId: Id,
  memberBotId: Id,
  memberName: z.string(),
  rating: z.number().int().min(1).max(5),
  note: z.string(),
  createdAt: z.string(),
});
export type CrewEvaluation = z.infer<typeof CrewEvaluationSchema>;

/**
 * Ask an agent or crew to look at a ticket now. As in HiFox, this opens a fresh
 * conversation on the ticket and starts a run in it, without changing who owns
 * the ticket or who is assigned to it.
 */
export const SummonTicketInput = z
  .object({
    ticketId: Id,
    botId: Id.optional(),
    groupId: Id.optional(),
    expectedLeaderBotId: Id.optional(),
    message: z.string().trim().max(4_000).optional(),
  })
  .refine((value) => Boolean(value.botId) !== Boolean(value.groupId), {
    message: "Choose an agent or a crew, not both.",
  });
export type SummonTicketInput = z.infer<typeof SummonTicketInput>;

export const SummonTicketResult = z.object({
  threadId: Id,
  runId: Id,
  botId: Id,
});
export type SummonTicketResult = z.infer<typeof SummonTicketResult>;
