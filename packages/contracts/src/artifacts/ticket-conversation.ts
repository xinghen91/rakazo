import * as z from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";
import { threadTarget } from "../threads/thread-send.js";
import { PlanImportKey } from "./ticket-plan.js";

const title = z.string().trim().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE);

const ConversationMessage = z.object({
  role: z.enum(["user", "assistant"]),
  attachmentNames: z
    .array(z.string().min(1).max(255).refine(hasNoNulByte, NO_NUL_MESSAGE))
    .max(20)
    .optional(),
  at: IsoDate,
  text: z.string().max(262_144).refine(hasNoNulByte, NO_NUL_MESSAGE),
});

export const ConversationTranscript = z
  .array(ConversationMessage)
  .min(1)
  .max(100)
  .refine(
    (messages) => JSON.stringify(messages).length <= 262_144,
    "The imported conversation exceeds the size limit.",
  );

export const ImportTicketConversation = z.object({
  sourceKey: PlanImportKey,
  title,
  messages: ConversationTranscript,
});
export type ImportTicketConversation = z.infer<typeof ImportTicketConversation>;

const TicketConversationKey = z.object({ ticketId: Id, id: Id });
export const TicketConversationArchive = z.object({
  id: Id,
  title,
  messages: ConversationTranscript,
});
export const TicketConversationSummary = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("imported"), id: Id, title }),
  z.object({ kind: z.literal("bot"), id: Id, botId: Id, title: z.string() }),
  z.object({ kind: z.literal("group"), id: Id, groupId: Id, title: z.string() }),
]);
export const LinkTicketConversation = threadTarget.safeExtend({ ticketId: Id });
export type LinkTicketConversation = z.infer<typeof LinkTicketConversation>;
export type TicketConversationSummary = z.infer<typeof TicketConversationSummary>;
export { TicketConversationKey };
