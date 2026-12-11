import * as z from "zod";
import { Id } from "../ids.js";

const TICKET_EVENT_KINDS = [
  "created",
  "status_changed",
  "assignee_changed",
  "commented",
  "run_started",
  "run_failed",
  "run_completed",
  "linked",
  "unlinked",
  "moved",
  "summoned",
  "crew_evaluated",
] as const;

export const TicketEventSchema = z.object({
  id: Id,
  ticketId: Id,
  kind: z.enum(TICKET_EVENT_KINDS),
  actorType: z.enum(["user", "bot", "system"]).nullable(),
  actorId: Id.nullable(),
  actorName: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type TicketEvent = z.infer<typeof TicketEventSchema>;

const INBOX_TYPES = [
  "comment_created",
  "comment_mentioned",
  "agent_blocked",
  "automation_failed",
  "automation_cancelled",
  "status_changed",
] as const;

const InboxItemSchema = z.object({
  id: Id,
  spaceId: Id,
  type: z.enum(INBOX_TYPES),
  importance: z.enum(["info", "warning", "error"]),
  subjectType: z.string(),
  subjectId: Id.nullable(),
  title: z.string(),
  body: z.string(),
  read: z.boolean(),
  archived: z.boolean(),
  snoozedUntil: z.string().nullable(),
  createdAt: z.string(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const ListInboxInput = z.object({
  filter: z.enum(["unread", "snoozed", "cleared", "all"]).default("all"),
  cursor: z.object({ createdAt: z.string().datetime(), id: Id }).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type ListInboxInput = z.infer<typeof ListInboxInput>;

export const InboxStatsSchema = z.object({
  unread: z.number().int().nonnegative(),
  snoozed: z.number().int().nonnegative(),
  cleared: z.number().int().nonnegative(),
});

export const ListInboxOutput = z.object({
  items: z.array(InboxItemSchema),
  nextCursor: ListInboxInput.shape.cursor.unwrap().nullable(),
});
