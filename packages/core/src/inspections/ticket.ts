import type { InspectionFact } from "./types.js";

type TicketTime = string | Date;

export interface InspectionTicket {
  id: string;
  spaceId: string;
  projectId?: string | null;
  assigneeUserId?: string | null;
  createdAt: TicketTime;
  updatedAt: TicketTime;
  dueDate?: TicketTime | null;
  sourceKey?: string | null;
}

export interface TicketInspectionContext {
  organizationId: string;
  parentId: string | null;
  acceptedAt?: TicketTime | null;
  version?: number;
  importedAt?: TicketTime;
  evidenceRef?: string;
  cancelled?: boolean;
  withdrawn?: boolean;
  fromInspection?: boolean;
  exampleOnly?: boolean;
}

function iso(value: TicketTime): string {
  return typeof value === "string" ? value : value.toISOString();
}

export function ticketInspectionFact(
  ticket: InspectionTicket,
  extra: TicketInspectionContext,
): InspectionFact {
  return {
    organizationId: extra.organizationId,
    spaceId: ticket.spaceId,
    objectId: ticket.id,
    projectId: ticket.projectId,
    ownerId: ticket.assigneeUserId,
    version: extra.version ?? Date.parse(iso(ticket.updatedAt)),
    occurredAt: iso(ticket.createdAt),
    importedAt: iso(extra.importedAt ?? ticket.updatedAt),
    evidenceRef: extra.evidenceRef ?? ticket.id,
    withdrawn: extra.withdrawn,
    cancelled: extra.cancelled,
    exampleOnly: extra.exampleOnly,
    fromInspection: extra.fromInspection || ticket.sourceKey?.startsWith("inspection:"),
    fields: {
      parentId: extra.parentId,
      dueDate: ticket.dueDate == null ? null : iso(ticket.dueDate),
      acceptedAt: extra.acceptedAt == null ? extra.acceptedAt : iso(extra.acceptedAt),
    },
  };
}
