import * as z from "zod";
import { Id } from "../ids.js";

export const TicketLinkKind = z.enum(["parent", "blocks", "related"]);

const BuiltinTicketLinkDirectionSchema = z.enum([
  "parent",
  "child",
  "blocks",
  "blockedBy",
  "related",
]);
type BuiltinTicketLinkDirection = z.infer<typeof BuiltinTicketLinkDirectionSchema>;
type CustomTicketLinkDirection = `custom:${string}:outward` | `custom:${string}:inward`;

const CUSTOM_LINK_DIRECTION_PATTERN = /^custom:([a-z][a-z0-9_]*):(outward|inward)$/;
const CustomTicketLinkDirectionSchema = z
  .string()
  .max(120)
  .regex(CUSTOM_LINK_DIRECTION_PATTERN) as z.ZodType<CustomTicketLinkDirection>;

export const TicketLinkDirection = z.union([
  BuiltinTicketLinkDirectionSchema,
  CustomTicketLinkDirectionSchema,
]);
export type TicketLinkDirection = BuiltinTicketLinkDirection | CustomTicketLinkDirection;

export function customTicketLinkDirection(
  linkKey: string,
  side: "outward" | "inward",
): CustomTicketLinkDirection {
  return `custom:${linkKey}:${side}`;
}

export function parseCustomTicketLinkDirection(
  direction: TicketLinkDirection,
): { linkKey: string; side: "outward" | "inward" } | null {
  const match = CUSTOM_LINK_DIRECTION_PATTERN.exec(direction);
  if (!match) return null;
  const linkKey = match[1];
  const side = match[2];
  if (!linkKey || (side !== "outward" && side !== "inward")) return null;
  return { linkKey, side };
}

export const ChangeTicketLink = z.object({
  ticketId: Id,
  targetId: Id,
  direction: TicketLinkDirection,
  remove: z.boolean().optional(),
});
export type ChangeTicketLink = z.infer<typeof ChangeTicketLink>;

export const TicketLinkResult = z.object({
  direction: TicketLinkDirection,
  label: z.string().max(120).optional(),
  linkTypeKey: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
  target: z.object({ id: Id, title: z.string(), ref: z.string(), archived: z.boolean() }),
});
