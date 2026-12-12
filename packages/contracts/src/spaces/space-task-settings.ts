import * as z from "zod";

/** Units a ticket estimate can be entered in, largest first as Rakazo lists them. */
export const SPACE_ESTIMATE_UNITS = ["week", "day", "hour", "minute"] as const;
export const SpaceEstimateUnitSchema = z.enum(SPACE_ESTIMATE_UNITS);
export type SpaceEstimateUnit = z.infer<typeof SpaceEstimateUnitSchema>;

/** Manual sprints are created by hand; auto ones repeat on a fixed cadence. */
export const SPACE_SPRINT_MODES = ["manual", "auto"] as const;
export const SpaceSprintModeSchema = z.enum(SPACE_SPRINT_MODES);
export type SpaceSprintMode = z.infer<typeof SpaceSprintModeSchema>;

export const SpaceTaskSettingsSchema = z.object({
  /** A short 2-7 character key shown in ticket references. Null keeps the board's prefix. */
  identifier: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,7}$/, "Use 2 to 7 letters or digits.")
    .nullable(),
  purpose: z.string().trim().max(200),
  isPublic: z.boolean(),
  triageEnabled: z.boolean(),
  triageOwnerUserId: z.string().nullable().default(null),
  allowMultipleAssignees: z.boolean(),
  estimateUnit: SpaceEstimateUnitSchema,
  sprintEnabled: z.boolean(),
  sprintMode: SpaceSprintModeSchema,
  sprintLengthDays: z.number().int().min(1).max(90),
  sprintCooldownDays: z.number().int().min(0).max(90),
  sprintAutoCreate: z.number().int().min(0).max(10),
  sprintStartWeekday: z.number().int().min(0).max(6),
  sprintAutoIncludeActive: z.boolean().default(true),
  sprintAutoIncludeCompleted: z.boolean().default(false),
  sprintAutoMatchDueDate: z.boolean().default(false),
  /** True when this member owns the Space and may change these settings. */
  canManage: z.boolean(),
});
export type SpaceTaskSettings = z.infer<typeof SpaceTaskSettingsSchema>;

export const SaveSpaceTaskSettingsSchema = SpaceTaskSettingsSchema.omit({ canManage: true });
export type SaveSpaceTaskSettings = z.infer<typeof SaveSpaceTaskSettingsSchema>;

export const DEFAULT_SPACE_TASK_SETTINGS: SaveSpaceTaskSettings = {
  identifier: null,
  purpose: "",
  isPublic: true,
  triageEnabled: false,
  triageOwnerUserId: null,
  allowMultipleAssignees: false,
  estimateUnit: "hour",
  sprintEnabled: false,
  sprintMode: "manual",
  sprintLengthDays: 14,
  sprintCooldownDays: 14,
  sprintAutoCreate: 2,
  sprintStartWeekday: 1,
  sprintAutoIncludeActive: true,
  sprintAutoIncludeCompleted: false,
  sprintAutoMatchDueDate: false,
};
