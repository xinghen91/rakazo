import { oc } from "@orpc/contract";
import { z } from "zod";
import { Id, IsoDate } from "../ids.js";

const selection = z.strictObject({
  purpose: z.literal("learning"),
  conversations: z.boolean(),
  documents: z.boolean(),
  memories: z.boolean(),
  startsAt: IsoDate.nullable(),
  retentionDays: z.int32().min(1).max(3650),
  connectionId: Id,
});
const validSelection = (value: z.infer<typeof selection>) =>
  value.conversations || value.documents || value.memories;
const preview = selection.refine(validSelection);
const enable = selection
  .extend({
    expectedRevision: z.int32().nonnegative(),
    previewKey: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(validSelection);
const policy = selection.extend({
  revision: z.int32().positive(),
  enabled: z.boolean(),
  startsAt: IsoDate,
  connectionId: Id.nullable(),
  updatedAt: IsoDate,
});
export type LearningSelection = z.infer<typeof preview>;
export type EnableLearning = z.infer<typeof enable>;
export const learningRpc = {
  learning: {
    get: oc.output(policy.nullable()),
    progress: oc.output(
      z
        .object({
          revision: z.int32().positive(),
          sources: z.array(
            z.object({
              kind: z.enum(["conversation", "document", "memory"]),
              pending: z.int().nonnegative(),
              processed: z.int().nonnegative(),
              fragments: z.int().nonnegative(),
            }),
          ),
        })
        .nullable(),
    ),
    preview: oc.input(preview).output(
      z.object({
        revision: z.int32().nonnegative(),
        previewKey: z.string(),
        effectiveFrom: IsoDate,
        conversations: z.number().int().nonnegative(),
        documents: z.number().int().nonnegative(),
        memories: z.number().int().nonnegative(),
        excluded: z.array(z.enum(["private", "generated", "external", "unsupported", "expired"])),
      }),
    ),
    enable: oc.input(enable).output(policy),
    pause: oc.input(z.strictObject({ expectedRevision: z.int32().positive() })).output(policy),
  },
};
