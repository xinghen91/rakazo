import { oc } from "@orpc/contract";
import { z } from "zod";
import { hasNoNulByte, Id, IsoDate, RunStatus } from "../ids.js";

const business = z.string().trim().min(1).max(24000).refine(hasNoNulByte);
const rules = z.string().trim().max(24000).refine(hasNoNulByte);
const ticketVersion = z.strictObject({ id: Id, updatedAt: IsoDate });
const ticketSource = ticketVersion.extend({ ref: z.string() });
export const ProposeCoordination = z.strictObject({
  requestId: z.string().uuid(),
  ticket: ticketVersion.optional(),
  business,
  rules: rules.optional(),
});
export type ProposeCoordination = z.infer<typeof ProposeCoordination>;

const command = z.strictObject({
  id: Id,
  requestId: z.string().uuid(),
  revision: z.number().int().positive(),
});
const retryLimits = z.strictObject({
  maxRetries: z.number().int().min(0).max(100),
  allowReassignment: z.boolean(),
});
export const StartCoordination = command.extend({
  confirmed: z.literal(true),
  retryPolicy: retryLimits.extend({ minutes: z.number().int().min(1).max(525600) }).optional(),
});
export const ReworkCoordination = command.extend({
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
  planVersion: z.number().int().positive(),
  nodeKey: Id,
  round: z.number().int().positive(),
  runId: Id,
  cause: z.enum(["rejected", "failed", "stale"]),
  version: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  action: z.enum(["rework", "reassign"]),
  botId: Id,
  confirmed: z.literal(true),
});
export type ReworkCoordination = z.infer<typeof ReworkCoordination>;
export type StartCoordination = z.infer<typeof StartCoordination>;
export const ControlCoordination = command.extend({
  action: z.enum(["pause", "resume", "cancel", "dispatch"]),
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
});
export type ControlCoordination = z.infer<typeof ControlCoordination>;
const factVersion = z.number().int().nonnegative();
const factChange = z.strictObject({
  key: Id,
  value: z.union([z.number(), z.boolean(), z.string().refine(hasNoNulByte)]),
  unit: Id.optional(),
});
const AmendCoordinationFacts = command.extend({
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
  planVersion: z.number().int().positive(),
  factVersion,
  changes: z.array(factChange).min(1).max(256),
});
const amendment = z.object({
  revision: command.shape.revision,
  planVersion: AmendCoordinationFacts.shape.planVersion,
  factVersion,
  changedKeys: z.array(Id),
  direct: z.array(Id),
  affected: z.array(Id),
  newlyReady: z.array(Id),
});
export const ReviewCoordination = command.extend({
  nodeKey: Id,
  round: z.number().int().positive(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(["accepted", "rejected"]),
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
});
export type ReviewCoordination = z.infer<typeof ReviewCoordination>;
const execution = z.object({
  rootTicketId: Id.nullable(),
  retryPolicy: retryLimits.extend({ deadline: IsoDate }).optional(),
  ref: z.string().nullable(),
  phase: z.enum(["active", "paused", "canceled"]),
  revision: z.number().int().positive(),
  factVersion: factVersion.optional(),
  blocked: z.enum(["missing", "triage", "closed", "workflow"]).nullable(),
  assignments: z.array(
    z.object({
      nodeKey: z.string(),
      round: z.number().int().positive(),
      ticketId: Id,
      botId: Id.optional(),
      runId: Id.optional(),
      ref: z.string(),
      botName: z.string().nullable(),
      status: RunStatus.nullable(),
      filesInvalid: z.boolean().optional(),
      evidence: z
        .object({
          version: z.string(),
          text: z.string(),
          files: z
            .array(
              z.object({
                artifactId: Id,
                botId: Id,
                name: z.string(),
                fileVersion: z.number().int().positive(),
                size: z.number().int().positive(),
                sha256: z.string().regex(/^[a-f0-9]{64}$/),
              }),
            )
            .optional(),
        })
        .optional(),
      review: z.enum(["accepted", "rejected", "stale"]).optional(),
    }),
  ),
  waiting: z.array(
    z.object({ nodeKey: z.string(), reason: z.string(), missing: z.array(z.string()) }),
  ),
  history: z.array(
    z.object({
      action: z.enum(["start", "pause", "resume", "cancel", "dispatch", "review"]),
      nodeKey: Id.optional(),
      reason: z.string(),
      at: IsoDate,
    }),
  ),
});

const issue = z.object({
  code: z.string(),
  path: z.string(),
  message: z.string(),
  ruleId: z.string().optional(),
});
const summary = z.object({
  id: Id,
  revision: z.number().int().positive(),
  updatedAt: IsoDate,
  title: z.string(),
});
const draft = summary.extend({
  ticket: ticketSource.optional(),
  execution: execution.optional(),
  business,
  rules: rules.optional(),
  plan: z.looseObject({
    title: z.string(),
    summary: z.string(),
    facts: z.array(
      z.looseObject({
        key: z.string(),
        source: z.string(),
        type: z.enum(["number", "string", "boolean"]),
        unit: z.string().optional(),
        question: z.string().optional(),
        value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
      }),
    ),
    rules: z.array(z.looseObject({ id: z.string(), description: z.string(), source: z.string() })),
    nodes: z.array(
      z.looseObject({
        key: z.string(),
        title: z.string(),
        role: z.string(),
        output: z.string(),
        needs: z.array(z.string()),
        capabilities: z.array(z.string()).optional(),
      }),
    ),
    deliverables: z.array(z.string()),
    assumptions: z.array(z.string()).optional(),
    questions: z.array(z.string()).optional(),
  }),
  decisions: z.record(
    z.string(),
    z.object({
      status: z.enum(["ready", "skipped", "waiting", "rejected", "accepted"]),
      reason: z.string(),
      dependencies: z.array(z.string()).optional(),
      missing: z.array(z.string()).optional(),
      ruleId: z.string().optional(),
      issues: z.array(issue).optional(),
    }),
  ),
});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const choice = z.strictObject({ key: Id, nodeKey: Id, ref: Id });
const value = z.object({
  nodeKey: Id,
  value: z.union([z.string(), z.boolean(), z.number()]),
  unit: z.string().nullable(),
});
const confirmation = command.extend({
  digest: hash,
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
  choices: z.array(choice).max(1024),
});
const delivery = z.object({
  decision: z.object({ at: IsoDate, reviewerId: Id, choices: z.array(choice) }).optional(),
  reopened: z.object({ at: IsoDate, reviewerId: Id, reason: z.string() }).optional(),
  revision: z.number().int().positive(),
  version: z.number().int().positive(),
  versions: z.array(z.number().int().positive()),
  status: z.enum(["blocked", "needs_confirmation", "delivered", "stale"]),
  digest: hash.optional(),
  reason: z.string().optional(),
  deliverables: z.array(z.string()),
  sources: z.array(
    z.object({
      nodeKey: Id,
      output: z.string(),
      round: z.number().int().positive(),
      text: z.string(),
    }),
  ),
  conflicts: z.array(z.object({ key: Id, alternatives: z.array(value.extend({ ref: Id })) })),
  merged: z.array(value.extend({ key: Id })),
});

export const coordinationRpc = {
  coordination: {
    delivery: oc
      .input(z.strictObject({ id: Id, version: z.number().int().positive().optional() }))
      .output(delivery),
    confirmDelivery: oc.input(confirmation).output(delivery),
    reopenDelivery: oc
      .input(
        command.extend({
          version: z.number().int().positive(),
          reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
        }),
      )
      .output(delivery),
    amendFacts: oc.input(AmendCoordinationFacts).output(draft.extend({ amendment })),
    rework: oc.input(ReworkCoordination).output(draft),
    review: oc.input(ReviewCoordination).output(draft),
    start: oc.input(StartCoordination).output(draft),
    control: oc.input(ControlCoordination).output(draft),
    propose: oc.input(ProposeCoordination).output(draft),
    ticket: oc.input(z.strictObject({ id: Id })).output(
      ticketSource.extend({
        title: z.string(),
        description: z.string().nullable(),
        planId: Id.nullable(),
        triage: z.boolean(),
      }),
    ),
    get: oc.input(z.strictObject({ id: Id })).output(draft),
    list: oc.output(z.array(summary)),
    validate: oc.input(z.strictObject({ plan: z.string().max(1048576) })).output(z.array(issue)),
  },
};
