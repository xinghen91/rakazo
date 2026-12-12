import { oc } from "@orpc/contract";
import { z } from "zod";
import { Id, IsoDate } from "../ids.js";

// Even a valid title, topic key or revision diff can quote the source verbatim.
const kind = z.enum(["skill", "agent", "mcp", "knowledge", "experience", "memory"]);
export const LearningCompilationPreview = z.object({
  status: z.enum(["compiled", "evidence", "unchanged", "empty", "pending_extraction", "invalid"]),
  candidates: z.array(
    z.object({
      kind,
      status: z.enum(["draft", "needs_evidence", "conflict", "requirement"]),
      independentCases: z.int().positive(),
      requiresReview: z.literal(true),
    }),
  ),
  decisions: z.array(
    z.object({
      kind,
      action: z.enum(["create", "revise", "evidence", "skip"]),
      requiresReauthorization: z.boolean(),
    }),
  ),
  issues: z.array(
    z.object({
      code: z.enum([
        "pending_extraction",
        "invalid_response",
        "invalid_candidate",
        "duplicate_candidate",
        "unknown_source",
        "invalid_support",
        "unavailable_dependency",
        "unapproved_contract",
        "insufficient_evidence",
        "stale_revision",
      ]),
    }),
  ),
});

const sourceKind = z.enum(["conversation", "document", "memory"]);
const automationRevision = z.strictObject({ expectedRevision: z.int32().positive() });
const watermark = z.string().regex(/^(0|[1-9]\d*)$/);
const cursor = z.string().regex(/^[1-9]\d{0,18}\.[0-9a-f]{64}$/);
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
    automation: oc.input(automationRevision).output(
      z.strictObject({
        revision: z.int32().positive(),
        sources: z.array(
          z.strictObject({
            kind: sourceKind,
            enabled: z.boolean(),
            completed: watermark,
            captured: watermark,
            enabledAt: IsoDate.nullable(),
          }),
        ),
      }),
    ),
    // Consent covers captured history and future content sent to the authorized
    // model (possibly billable), only for space candidates requiring review.
    // A new policy requires new consent. Disabling cannot recall in-flight requests.
    configureAutomation: oc
      .input(
        automationRevision.extend({
          kind: sourceKind,
          enabled: z.boolean(),
          confirmed: z.literal(true),
        }),
      )
      .output(z.strictObject({ enabled: z.boolean() })),
    extract: oc
      .input(
        z.strictObject({
          expectedRevision: z.int32().positive(),
          kind: sourceKind,
          audience: z.enum(["space", "organization"]),
          confirmed: z.literal(true),
          cursor: cursor.optional(),
        }),
      )
      .output(
        z.strictObject({
          revision: z.int32().positive(),
          kind: sourceKind,
          nextCursor: cursor.nullable(),
          status: LearningCompilationPreview.shape.status,
          created: z.int().nonnegative(),
          unchanged: z.int().nonnegative(),
          supplemented: z.int().nonnegative(),
          restricted: z.int().nonnegative(),
        }),
      ),
    compile: oc
      .input(
        z.strictObject({
          expectedRevision: z.int32().positive(),
          kind: sourceKind,
          confirmed: z.literal(true),
          cursor: cursor.optional(),
        }),
      )
      .output(
        LearningCompilationPreview.extend({
          revision: z.int32().positive(),
          kind: sourceKind,
          nextCursor: cursor.nullable(),
        }),
      ),
    progress: oc.output(
      z
        .object({
          revision: z.int32().positive(),
          sources: z.array(
            z.object({
              kind: sourceKind,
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
