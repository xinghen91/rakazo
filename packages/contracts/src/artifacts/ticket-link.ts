import * as z from "zod";
import { Id } from "../ids.js";

export const TicketLinkKind = z.enum(["parent", "blocks", "related"]);
export const TicketLinkDirection = z.enum(["parent", "child", "blocks", "blockedBy", "related"]);
export type TicketLinkDirection = z.infer<typeof TicketLinkDirection>;

export const ChangeTicketLink = z.object({
  ticketId: Id,
  targetId: Id,
  direction: TicketLinkDirection,
  remove: z.boolean().optional(),
});
export type ChangeTicketLink = z.infer<typeof ChangeTicketLink>;

export const TicketLinkResult = z.object({
  direction: TicketLinkDirection,
  target: z.object({ id: Id, title: z.string(), ref: z.string(), archived: z.boolean() }),
});
