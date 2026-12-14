import * as z from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";
import { MAX_TICKET_ATTACHMENTS, TicketAttachmentContent } from "./ticket-attachment.js";
import { ImportTicketConversation } from "./ticket-conversation.js";
import { TicketLinkKind } from "./ticket-link.js";
import { ImportTicketPlanRow, PlanImportKey } from "./ticket-plan.js";

export const TICKET_STATUSES = ["todo", "doing", "review", "blocked", "done", "closed"] as const;
export const TicketStatusSchema = z.enum(TICKET_STATUSES);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const TICKET_COMPLETED_STATUSES = ["done", "closed"] as const;
export const TICKET_LIST_SCOPES = ["board", "open", "archived"] as const;
const TicketListScopeSchema = z.enum(TICKET_LIST_SCOPES);
export type TicketListScope = z.infer<typeof TicketListScopeSchema>;

/** `done` is finished-but-open for review; `closed` is terminal, so both stamp completion. */
export function isTicketCompletedStatus(status: TicketStatus): boolean {
  return TICKET_COMPLETED_STATUSES.some((completed) => completed === status);
}

export const TICKET_PRIORITIES = ["lowest", "low", "normal", "high", "urgent"] as const;
export const TicketPrioritySchema = z.enum(TICKET_PRIORITIES);
export type TicketPriority = z.infer<typeof TicketPrioritySchema>;
const DEFAULT_TICKET_PRIORITY: TicketPriority = "normal";

/** Coerces legacy or unknown priority strings to a valid TicketPriority, falling back to `normal`. */
export function coerceTicketPriority(value: string | null | undefined): TicketPriority {
  if (typeof value !== "string") return DEFAULT_TICKET_PRIORITY;
  const normalized = value.trim().toLowerCase();
  if (normalized === "medium") return DEFAULT_TICKET_PRIORITY;
  const parsed = TicketPrioritySchema.safeParse(normalized);
  return parsed.success ? parsed.data : DEFAULT_TICKET_PRIORITY;
}

export const TICKET_TITLE_MAX_LENGTH = 200;
export const TICKET_DESCRIPTION_MAX_LENGTH = 20_000;
const TICKET_PREFIX_MAX_LENGTH = 12;
// Ticket numbers are stored as PostgreSQL Int values.
const TICKET_NUMBER_MAX = 2_147_483_647;
export const TICKET_COMMENT_MAX_LENGTH = 10_000;

const TicketPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(TICKET_PREFIX_MAX_LENGTH)
  .regex(
    /^[A-Za-z][A-Za-z0-9]*$/,
    "Prefix must start with a letter and contain only letters and digits",
  );

export function ticketRef(prefix: string, number: number): string {
  return `${prefix}-${number}`;
}

export function parseTicketRef(
  value: string,
  expectedPrefix?: string,
): { prefix: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*)$/.exec(value.trim());
  if (!match) return null;
  const [, rawPrefix, rawNumber] = match;
  if (!rawPrefix || !rawNumber) return null;
  const prefix = rawPrefix.toUpperCase();
  if (expectedPrefix !== undefined && prefix !== expectedPrefix.trim().toUpperCase()) return null;
  const number = Number(rawNumber);
  if (number > TICKET_NUMBER_MAX) return null;
  return { prefix, number };
}

export const BoardSchema = z.object({
  id: Id,
  spaceId: Id,
  name: z.string(),
  ticketPrefix: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Board = z.infer<typeof BoardSchema>;

export const RenameBoardInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    ticketPrefix: TicketPrefixSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.ticketPrefix !== undefined, {
    message: "Provide a name or ticketPrefix",
  });
export type RenameBoardInput = z.infer<typeof RenameBoardInput>;

export const TicketCommentSchema = z.object({
  id: Id,
  ticketId: Id,
  body: z.string(),
  authorBotId: Id.nullable(),
  authorUserId: Id.nullable(),
  authorName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TicketComment = z.infer<typeof TicketCommentSchema>;

export const TicketSettingName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(hasNoNulByte, NO_NUL_MESSAGE);
export const TicketSettingKey = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9:_-]+$/)
  .refine((key) => !["__proto__", "prototype", "constructor"].includes(key));
export const TicketStage = z.object({
  key: TicketSettingKey,
  name: TicketSettingName,
  category: TicketStatusSchema,
});
export type TicketStage = z.infer<typeof TicketStage>;
export const TicketFieldKind = z.enum([
  "text",
  "number",
  "select",
  "multiSelect",
  "boolean",
  "date",
  "member",
  "url",
  "richText",
]);
export const TicketFieldValue = z.union([
  z.string().max(10_000).refine(hasNoNulByte, NO_NUL_MESSAGE),
  z.number(),
  z.boolean(),
  z.array(TicketSettingKey).max(40),
  z.null(),
]);
const TicketChoice = z.object({ key: TicketSettingKey, name: TicketSettingName });
export const TicketField = z
  .object({
    key: TicketSettingKey,
    name: TicketSettingName,
    kind: TicketFieldKind,
    required: z.boolean(),
    options: z.array(TicketChoice).max(40).optional(),
    defaultValue: TicketFieldValue.optional(),
  })
  .refine(
    ({ kind, options }) =>
      kind === "select" || kind === "multiSelect"
        ? Boolean(options?.length && new Set(options.map(({ key }) => key)).size === options.length)
        : !options?.length,
    "Select fields need distinct options.",
  );
export type TicketField = z.infer<typeof TicketField>;
export type TicketFieldValue = z.infer<typeof TicketFieldValue>;
export const TicketFieldValues = z
  .record(TicketSettingKey, TicketFieldValue)
  .refine((record) => Object.keys(record).length <= 40, "Too many ticket field values.");
export type TicketFieldValues = z.infer<typeof TicketFieldValues>;

export const TicketWorkflowSettings = z
  .object({
    name: TicketSettingName,
    description: z.string().max(400).refine(hasNoNulByte, NO_NUL_MESSAGE),
    active: z.boolean(),
    isDefault: z.boolean(),
    stages: z.array(TicketStage).min(1).max(30),
    defaultStage: TicketSettingKey,
    fields: z.array(TicketField).max(40),
  })
  .refine(
    ({ stages, defaultStage, fields, active, isDefault }) =>
      new Set(stages.map(({ key }) => key)).size === stages.length &&
      new Set(fields.map(({ key }) => key)).size === fields.length &&
      stages.some(({ key }) => key === defaultStage) &&
      (active || !isDefault),
    "Choose distinct fields and stages, with an available default.",
  );
export const SaveTicketWorkflow = z.object({ id: Id.optional(), settings: TicketWorkflowSettings });
export const TicketWorkflow = TicketWorkflowSettings.and(z.object({ id: Id }));
export type TicketWorkflow = z.infer<typeof TicketWorkflow>;
export type SaveTicketWorkflow = z.infer<typeof SaveTicketWorkflow>;
const ImportTicketWorkflow = z.object({
  sourceKey: PlanImportKey,
  settings: TicketWorkflowSettings,
});
const workflowUpdates = {
  workflowId: Id.nullish(),
  stageKey: TicketSettingKey.optional(),
  fieldValues: TicketFieldValues.optional(),
};

export const TicketSchema = z.object({
  id: Id,
  boardId: Id,
  spaceId: Id,
  number: z.number().int().positive(),
  ref: z.string(),
  sourceRef: z.string().nullable().optional(),
  projectId: Id.nullish(),
  sprintId: Id.nullish(),
  workflowId: Id.nullish(),
  stageKey: TicketSettingKey.nullish(),
  /** The bound organization status, absent on legacy tickets or local-only stages. */
  statusId: Id.nullish(),
  fieldValues: TicketFieldValues.optional(),
  title: z.string(),
  description: z.string().nullable(),
  status: TicketStatusSchema,
  priority: TicketPrioritySchema,
  estimateHours: z.number().min(0).max(10000).nullish(),
  dueDate: IsoDate.nullish(),
  labelIds: z.array(Id).max(20).optional(),
  assigneeBotId: Id.nullable(),
  assigneeGroupId: Id.nullable(),
  assigneeUserId: Id.nullish(),
  createdByBotId: Id.nullable(),
  createdByUserId: Id.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  /** Older servers omit this field and cannot archive tickets. */
  archivedAt: z.string().nullable().optional(),
  triagePending: z.boolean().optional(),
  triageSnoozedUntil: IsoDate.nullish(),
});
export type Ticket = z.infer<typeof TicketSchema>;

export function ticketInScope(ticket: Ticket, scope: TicketListScope): boolean {
  if (ticket.archivedAt) return scope === "archived";
  return scope === "board" || (scope === "open" && !isTicketCompletedStatus(ticket.status));
}

export const BOARD_TABLE_COLUMNS = ["status", "owner", "priority"] as const;
const TableColumn = z.union([
  z.enum(BOARD_TABLE_COLUMNS),
  z.templateLiteral(["field:", TicketSettingKey]),
]);
export const BoardTableColumns = z
  .array(TableColumn)
  .max(12)
  .refine((columns) => new Set(columns).size === columns.length, "Choose distinct columns.");
export type BoardTableColumn = z.infer<typeof TableColumn>;

export const ListTicketsInput = z.object({
  boardId: Id.optional(),
  scope: TicketListScopeSchema.optional(),
  status: TicketStatusSchema.optional(),
  assigneeBotId: Id.nullish(),
  assigneeGroupId: Id.nullish(),
  assignee: z.enum(["me", "unassigned"]).optional(),
  triage: z.enum(["ready", "snoozed"]).optional(),
  projectId: Id.optional(),
  sprintId: Id.optional(),
  workflowId: Id.optional(),
  stageKey: TicketSettingKey.optional(),
  field: z.object({ key: TicketSettingKey, value: TicketFieldValue }).optional(),
  columns: BoardTableColumns.optional(),
  q: z.string().trim().max(200).refine(hasNoNulByte, NO_NUL_MESSAGE).optional(),
});
export type ListTicketsInput = z.infer<typeof ListTicketsInput>;

export const MyTicketsInput = ListTicketsInput.pick({ scope: true, q: true }).extend({
  cursor: z.object({ updatedAt: IsoDate, id: Id }).optional(),
});
export type MyTicketsInput = z.infer<typeof MyTicketsInput>;

export const MyTicketsPage = z.object({
  tickets: z.array(z.object({ ticket: TicketSchema, spaceName: z.string() })),
  nextCursor: MyTicketsInput.shape.cursor.unwrap().nullable(),
});

export const BoardViewFilters = ListTicketsInput.pick({
  assignee: true,
  projectId: true,
  sprintId: true,
  q: true,
  scope: true,
  triage: true,
  workflowId: true,
  stageKey: true,
  field: true,
  columns: true,
}).extend({
  layout: z.enum(["kanban", "table"]),
  groupByField: TicketSettingKey.optional(),
});
export type BoardViewFilters = z.infer<typeof BoardViewFilters>;

export const SaveBoardViewInput = z.object({
  name: z.string().trim().min(1).max(80).refine(hasNoNulByte, NO_NUL_MESSAGE),
  filters: BoardViewFilters,
});
export const SavedBoardView = SaveBoardViewInput.extend({ id: Id });
export type SavedBoardView = z.infer<typeof SavedBoardView>;

export const ListTicketsOutput = z.object({ tickets: z.array(TicketSchema) });
export type ListTicketsOutput = z.infer<typeof ListTicketsOutput>;

export const GetTicketInput = z
  .object({
    id: Id.optional(),
    ref: z.string().trim().min(1).max(120).optional(),
  })
  .refine((value) => Boolean(value.id) !== Boolean(value.ref), {
    message: "Provide exactly one of id or ref",
  });
export type GetTicketInput = z.infer<typeof GetTicketInput>;

export const CreateTicketInput = z.object({
  boardId: Id.optional(),
  title: z.string().trim().min(1).max(TICKET_TITLE_MAX_LENGTH),
  description: z.string().max(TICKET_DESCRIPTION_MAX_LENGTH).optional(),
  status: TicketStatusSchema.optional(),
  priority: TicketPrioritySchema.default(DEFAULT_TICKET_PRIORITY),
  projectId: Id.nullish(),
  sprintId: Id.nullish(),
  estimateHours: z.number().min(0).max(10000).nullish(),
  dueDate: IsoDate.nullish(),
  labelIds: z.array(Id).max(20).optional(),
  assigneeBotId: Id.nullish(),
  assigneeGroupId: Id.nullish(),
  /** 创建工单时，核对提交人选中小队时看到的队长。 */
  expectedLeaderBotId: Id.optional(),
  assigneeUserId: Id.nullish(),
  triagePending: z.boolean().optional(),
  ...workflowUpdates,
});
export type CreateTicketInput = z.infer<typeof CreateTicketInput>;

export const UpdateTicketInput = z.object({
  id: Id,
  title: z.string().trim().min(1).max(TICKET_TITLE_MAX_LENGTH).optional(),
  description: z.string().max(TICKET_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  priority: TicketPrioritySchema.nullable().optional(),
  status: TicketStatusSchema.optional(),
  estimateHours: z.number().min(0).max(10000).nullish(),
  dueDate: IsoDate.nullish(),
  labelIds: z.array(Id).max(20).optional(),
  archived: z.boolean().optional(),
  assigneeBotId: Id.nullish(),
  assigneeGroupId: Id.nullish(),
  /** 分拣接受可省略小队，使用锁定工单上已有的小队核对。 */
  expectedLeaderBotId: Id.optional(),
  assigneeUserId: Id.nullish(),
  triage: z.enum(["send", "accept", "tomorrow", "nextWeek"]).optional(),
  ...workflowUpdates,
});
export type UpdateTicketInput = z.infer<typeof UpdateTicketInput>;

/**
 * Move a ticket to another space in the same organization. The ticket keeps its title,
 * description, status and priority, and takes a new number in the destination board.
 */
export const MoveTicketSpaceInput = z.object({
  ticketId: Id,
  targetSpaceId: Id,
});
export type MoveTicketSpaceInput = z.infer<typeof MoveTicketSpaceInput>;

const ImportTicketRow = z.object({
  sourceKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[a-zA-Z0-9:_-]+$/),
  sourceRef: z.string().trim().min(1).max(120).refine(hasNoNulByte, NO_NUL_MESSAGE),
  title: z.string().trim().min(1).max(TICKET_TITLE_MAX_LENGTH).refine(hasNoNulByte, NO_NUL_MESSAGE),
  description: z
    .string()
    .max(TICKET_DESCRIPTION_MAX_LENGTH)
    .refine(hasNoNulByte, NO_NUL_MESSAGE)
    .nullish(),
  status: TicketStatusSchema,
  priority: TicketPrioritySchema,
  createdAt: IsoDate.optional(),
  completedAt: IsoDate.nullish(),
  triagePending: z.boolean().optional(),
  triageSnoozedUntil: IsoDate.nullish(),
  projectKey: PlanImportKey.optional(),
  sprintKey: PlanImportKey.optional(),
  conversation: ImportTicketConversation.optional(),
  workflow: z
    .object({
      sourceKey: PlanImportKey,
      stageKey: TicketSettingKey,
      fieldValues: TicketFieldValues.optional(),
    })
    .optional(),
  attachments: z
    .array(TicketAttachmentContent.extend({ sourceKey: PlanImportKey }))
    .max(MAX_TICKET_ATTACHMENTS)
    .refine(
      (attachments) =>
        new Set(attachments.map(({ sourceKey }) => sourceKey)).size === attachments.length,
    )
    .optional(),
});

const ImportRows = z
  .array(ImportTicketRow)
  .max(100)
  .refine(
    (tickets) => new Set(tickets.map(({ sourceKey }) => sourceKey)).size === tickets.length,
    "Each ticket must have a unique source key",
  );

export const ImportTicketsInput = z
  .discriminatedUnion("version", [
    z.object({
      version: z.literal(1),
      tickets: ImportRows.refine((rows) => rows.length > 0 && rows.every((row) => !row.workflow)),
    }),
    z
      .object({
        version: z.literal(2),
        tickets: ImportRows,
        plans: z.array(ImportTicketPlanRow).max(100),
        workflows: z.array(ImportTicketWorkflow).max(50).optional(),
        links: z
          .array(z.object({ fromKey: PlanImportKey, toKey: PlanImportKey, kind: TicketLinkKind }))
          .max(250)
          .optional(),
      })
      .superRefine(({ tickets, plans, links, workflows }, ctx) => {
        const planKeys = new Map(plans.map((plan) => [plan.sourceKey, plan.kind]));
        const workflowKeys = new Set(workflows?.map(({ sourceKey }) => sourceKey));
        if (
          workflowKeys.size !== (workflows?.length ?? 0) ||
          tickets.some(({ workflow }) => workflow && !workflowKeys.has(workflow.sourceKey))
        ) {
          ctx.addIssue({
            code: "custom",
            message: "Supply the workflows referenced in the tickets.",
          });
        }
        if (
          tickets.length + plans.length + (links?.length ?? 0) + workflowKeys.size === 0 ||
          planKeys.size !== plans.length
        ) {
          ctx.addIssue({ code: "custom", message: "Supply records with unique source keys." });
        }
        tickets.forEach((ticket, index) => {
          if (ticket.projectKey && planKeys.get(ticket.projectKey) !== "project") {
            ctx.addIssue({
              code: "custom",
              path: ["tickets", index, "projectKey"],
              message: "Missing project.",
            });
          }
          if (ticket.sprintKey && planKeys.get(ticket.sprintKey) !== "sprint") {
            ctx.addIssue({
              code: "custom",
              path: ["tickets", index, "sprintKey"],
              message: "Missing sprint.",
            });
          }
        });
      }),
  ])
  .refine(
    ({ tickets }) =>
      tickets.reduce(
        (total, ticket) =>
          total +
          (ticket.conversation ? JSON.stringify(ticket.conversation).length : 0) +
          (ticket.workflow?.fieldValues ? JSON.stringify(ticket.workflow.fieldValues).length : 0) +
          (ticket.attachments ?? []).reduce((size, file) => size + file.contentBase64.length, 0),
        0,
      ) <=
      2 * 1024 * 1024,
    "The file contents exceed the import size limit.",
  );

export type ImportTicketsInput = z.infer<typeof ImportTicketsInput>;
export const ImportTicketsOutput = z.object({
  created: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  plansCreated: z.number().int().nonnegative().optional(),
  ticketsTyped: z.number().int().nonnegative().optional(),
  workflowsCreated: z.number().int().nonnegative().optional(),
  conversationsCreated: z.number().int().nonnegative().optional(),
  attachmentsCreated: z.number().int().nonnegative().optional(),
  linksCreated: z.number().int().nonnegative().optional(),
});

export const MoveTicketInput = z.object({
  id: Id,
  status: TicketStatusSchema,
});
export type MoveTicketInput = z.infer<typeof MoveTicketInput>;

export const CommentTicketInput = z.object({
  ticketId: Id,
  body: z.string().trim().min(1).max(TICKET_COMMENT_MAX_LENGTH),
  /** People and agents the comment names with `@`, for assignment and notifications. */
  mentions: z
    .array(
      z.union([
        Id,
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("bot"), id: Id }),
          z.object({ kind: z.literal("member"), id: Id }),
          z.object({ kind: z.literal("group"), id: Id }),
        ]),
      ]),
    )
    .max(64)
    .optional(),
});
export type CommentTicketInput = z.infer<typeof CommentTicketInput>;

export const ReconcileSpaceSprintsInput = z
  .object({
    timeZone: z.string().trim().min(1).max(80).optional(),
  })
  .optional();
export type ReconcileSpaceSprintsInput = z.infer<typeof ReconcileSpaceSprintsInput>;

export const ReconcileSpaceSprintsOutput = z.object({
  enabled: z.boolean(),
  mode: z.enum(["manual", "auto"]),
  today: z.iso.date(),
  inCooldown: z.boolean(),
  cooldownStartsOn: z.iso.date().nullable(),
  cooldownEndsOn: z.iso.date().nullable(),
  activeSprintId: Id.nullable(),
  createdSprintIds: z.array(Id),
  activatedSprintIds: z.array(Id),
  completedSprintIds: z.array(Id),
  rolledOver: z.array(
    z.object({
      ticketId: Id,
      fromSprintId: Id,
      toSprintId: Id,
    }),
  ),
  autoIncluded: z.array(
    z.object({
      ticketId: Id,
      sprintId: Id,
      reason: z.enum(["active_status", "completed_status", "due_date"]),
    }),
  ),
});
export type ReconcileSpaceSprintsOutput = z.infer<typeof ReconcileSpaceSprintsOutput>;
