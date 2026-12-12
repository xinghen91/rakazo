import * as z from "zod";
import { Id } from "../ids.js";
import { TicketFieldKind, TicketFieldValue, TicketSettingKey, TicketSettingName } from "./board.js";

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
const TaskStatusCategorySchema = z.enum(TASK_STATUS_CATEGORIES);
export type TaskStatusCategory = z.infer<typeof TaskStatusCategorySchema>;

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
  spaceUsage: z.array(z.object({ spaceId: Id, spaceName: z.string(), count: z.number().int().nonnegative() })),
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

export const SaveTicketTypeStatusesInput = z.object({
  taskTypeId: Id,
  statusIds: z.array(Id).max(100),
});

/** A shared custom field, plus which types bind it. */
export const CustomFieldSchema = z.object({
  id: Id,
  organizationId: Id,
  key: TicketSettingKey,
  name: TicketSettingName,
  description: z.string().max(400),
  kind: TicketFieldKind,
  options: z.array(z.object({ key: TicketSettingKey, name: TicketSettingName })).max(40).nullable(),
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
  options: z.array(z.object({ key: TicketSettingKey, name: TicketSettingName })).max(40).optional(),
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
 * A crew leader's assessment of one member's work on a ticket, as Rakazo records it:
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
 * Ask an agent or crew to look at a ticket now. As in Rakazo, this opens a fresh
 * conversation on the ticket and starts a run in it, without changing who owns
 * the ticket or who is assigned to it.
 */
export const SummonTicketInput = z.object({
  ticketId: Id,
  botId: Id.optional(),
  groupId: Id.optional(),
  message: z.string().trim().max(4_000).optional(),
}).refine((value) => Boolean(value.botId) !== Boolean(value.groupId), {
  message: "Choose an agent or a crew, not both.",
});
export type SummonTicketInput = z.infer<typeof SummonTicketInput>;

export const SummonTicketResult = z.object({
  threadId: Id,
  runId: Id,
  botId: Id,
});
export type SummonTicketResult = z.infer<typeof SummonTicketResult>;
