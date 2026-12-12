import * as z from "zod";
import { hasNoNulByte, Id, NO_NUL_MESSAGE } from "../ids.js";

export const TicketPlanKind = z.enum(["project", "sprint"]);
export type TicketPlanKind = z.infer<typeof TicketPlanKind>;
export const TicketPlanState = z.enum(["planned", "active", "completed", "canceled"]);
export type TicketPlanState = z.infer<typeof TicketPlanState>;

const planFields = {
  name: z.string().trim().min(1).max(120).refine(hasNoNulByte, NO_NUL_MESSAGE),
  description: z.string().max(4_000).refine(hasNoNulByte, NO_NUL_MESSAGE).nullable(),
  state: TicketPlanState,
  startsOn: z.iso.date().nullable(),
  endsOn: z.iso.date().nullable(),
  autoRolloverIncomplete: z.boolean().optional(),
  cadenceDays: z.number().int().min(1).max(90).nullable().optional(),
};

function validDates(plan: { startsOn?: string | null; endsOn?: string | null }) {
  return !plan.startsOn || !plan.endsOn || plan.endsOn >= plan.startsOn;
}

export const SaveTicketPlanInput = z
  .object({
    id: Id.optional(),
    kind: TicketPlanKind,
    archived: z.boolean().optional(),
    ...planFields,
  })
  .refine(validDates, {
    message: "End date must be on or after the start date.",
    path: ["endsOn"],
  });
export type SaveTicketPlanInput = z.infer<typeof SaveTicketPlanInput>;

export const TicketPlan = z.object({
  id: Id,
  kind: TicketPlanKind,
  ...planFields,
  archivedAt: z.string().nullable(),
  tickets: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  /** Spaces a project gathers work from. A sprint's is always its own one. */
  spaces: z.array(z.object({ spaceId: Id, name: z.string(), tickets: z.number().int().nonnegative() })),
});
export type TicketPlan = z.infer<typeof TicketPlan>;

/** Which spaces a cross-space project gathers work from. */
export const SaveProjectSpacesInput = z.object({
  projectId: Id,
  spaceIds: z.array(Id).min(1).max(50),
});
export type SaveProjectSpacesInput = z.infer<typeof SaveProjectSpacesInput>;

export const AssignTicketPlanInput = z.object({
  id: Id,
  kind: TicketPlanKind,
  planId: Id.nullable(),
});
export type AssignTicketPlanInput = z.infer<typeof AssignTicketPlanInput>;

export const PlanImportKey = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9:_-]+$/);
export const ImportTicketPlanRow = z
  .object({
    sourceKey: PlanImportKey,
    kind: TicketPlanKind,
    ...planFields,
  })
  .refine(validDates);

/** One day of a sprint's burn-up: how much work was done by then, out of all of it. */
export const SprintBurnupPoint = z.object({
  date: z.iso.date(),
  /** Tickets completed by the end of this day, including ones finished before the sprint began. */
  completed: z.number().int().nonnegative(),
  /** Tickets in the sprint that day. It changes when work is added or removed mid-sprint. */
  total: z.number().int().nonnegative(),
});
export type SprintBurnupPoint = z.infer<typeof SprintBurnupPoint>;

export const SprintBurnup = z.object({
  sprintId: Id,
  /** Every day from the sprint's start to its end, or to today when it has no end. */
  points: z.array(SprintBurnupPoint),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  /** Days left until the end date, zero once it has passed. Null when the sprint has no end. */
  daysLeft: z.number().int().nonnegative().nullable(),
});
export type SprintBurnup = z.infer<typeof SprintBurnup>;
