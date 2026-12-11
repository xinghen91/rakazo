import * as z from "zod";
import { hasNoNulByte, Id, NO_NUL_MESSAGE } from "../ids.js";

export const MAX_TICKET_ATTACHMENT_BYTES = 256 * 1024;
export const MAX_TICKET_ATTACHMENTS = 12;

const base64Limit = Math.ceil(MAX_TICKET_ATTACHMENT_BYTES / 3) * 4;
const attachmentFields = {
  name: z.string().trim().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE),
  mimeType: z.string().trim().min(1).max(120).refine(hasNoNulByte, NO_NUL_MESSAGE),
};

export const TicketAttachmentContent = z.object({
  ...attachmentFields,
  contentBase64: z
    .string()
    .max(base64Limit)
    .regex(/^[A-Za-z0-9+/]*(?:={1,2})?$/),
});
export type TicketAttachmentContent = z.infer<typeof TicketAttachmentContent>;

export const TicketAttachment = z.object({
  id: Id,
  ...attachmentFields,
  size: z.number().int().nonnegative(),
});
