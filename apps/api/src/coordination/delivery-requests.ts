import { ClientError } from "@rakazo/core";
import { z } from "zod";

export const reopening = z.object({
  requestId: z.string().uuid(),
  revision: z.number().int().positive(),
  at: z.string().datetime(),
  reviewerId: z.string().min(1),
  reason: z.string().min(1),
});

export function assertNotDeliveryRequest(content: string, requestId: string) {
  const parsed = JSON.parse(content);
  if (
    parsed.deliveries?.some(
      (item: { requestId: string; reopened?: { requestId: string } }) =>
        item.requestId === requestId || item.reopened?.requestId === requestId,
    )
  )
    throw new ClientError("CONFLICT", "This request already belongs to a delivery.");
}
