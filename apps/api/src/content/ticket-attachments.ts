import type { TicketAttachmentContent } from "@rakazo/contracts";
import { MAX_TICKET_ATTACHMENT_BYTES, MAX_TICKET_ATTACHMENTS } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";

const metadata = { id: true, name: true, mimeType: true, size: true } as const;

export async function addTicketAttachments(
  tx: Prisma.TransactionClient,
  spaceId: string,
  ticketId: string,
  files: Array<TicketAttachmentContent & { sourceKey?: string }>,
) {
  const [ticket] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM tickets WHERE id = ${ticketId} AND "spaceId" = ${spaceId} FOR UPDATE
  `;
  if (!ticket) throw new ClientError("NOT_FOUND", "Ticket not found in this space.");
  const existing = await tx.ticketAttachment.findMany({
    where: { spaceId, ticketId },
    select: { sourceKey: true },
  });
  const known = new Set(existing.map(({ sourceKey }) => sourceKey));
  const pending = files.filter(({ sourceKey }) => !sourceKey || !known.has(sourceKey));
  if (existing.length + pending.length > MAX_TICKET_ATTACHMENTS) {
    throw new ClientError("BAD_REQUEST", "This ticket has reached its attachment limit.");
  }
  if (!pending.length) return [];
  return tx.ticketAttachment.createManyAndReturn({
    data: pending.map(({ contentBase64, ...file }) => {
      const content = Buffer.from(contentBase64, "base64");
      if (
        content.byteLength > MAX_TICKET_ATTACHMENT_BYTES ||
        content.toString("base64") !== contentBase64
      ) {
        throw new ClientError("BAD_REQUEST", "Attachment is too large or has invalid file data.");
      }
      return {
        ...file,
        spaceId,
        ticketId,
        content: Uint8Array.from(content),
        size: content.byteLength,
      };
    }),
    select: metadata,
  });
}

export function listTicketAttachments(prisma: PrismaClient, spaceId: string, ticketId: string) {
  return prisma.ticketAttachment.findMany({
    where: { spaceId, ticketId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: metadata,
  });
}

export async function getTicketAttachment(
  prisma: PrismaClient,
  spaceId: string,
  ticketId: string,
  id: string,
) {
  const row = await prisma.ticketAttachment.findFirst({
    where: { id, spaceId, ticketId },
    select: { name: true, mimeType: true, content: true },
  });
  if (!row) throw new ClientError("NOT_FOUND", "Attachment not found.");
  const { content, ...details } = row;
  return { ...details, contentBase64: Buffer.from(content).toString("base64") };
}
