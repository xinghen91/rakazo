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
const resourceLimitCount = z.number().int().min(1).max(1000);
const resourceLimitCap = z.number().int().min(0).max(1000);
export const CoordinationResourceLimits = z.strictObject({
  maxAgentConcurrency: resourceLimitCount.optional(),
  agentConcurrency: z.record(Id, resourceLimitCap).optional(),
  maxComputerConcurrency: resourceLimitCount.optional(),
  computerConcurrency: z.record(Id, resourceLimitCap).optional(),
  maxToolConcurrency: resourceLimitCount.optional(),
  toolConcurrency: z.record(Id, resourceLimitCap).optional(),
  maxTotalRetries: resourceLimitCap.optional(),
});
export type CoordinationResourceLimits = z.infer<typeof CoordinationResourceLimits>;
const executionResourceLimits = z.object({
  maxAgentConcurrency: z.number().int().positive().optional(),
  agentConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxComputerConcurrency: z.number().int().positive().optional(),
  computerConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxToolConcurrency: z.number().int().positive().optional(),
  toolConcurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  maxTotalRetries: z.number().int().nonnegative().optional(),
});
export const StartCoordination = command.extend({
  confirmed: z.literal(true),
  retryPolicy: retryLimits.extend({ minutes: z.number().int().min(1).max(525600) }).optional(),
  resourceLimits: CoordinationResourceLimits.optional(),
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
export const StopTimedOutCoordination = command.extend({
  planVersion: z.number().int().positive(),
  nodeKey: Id,
  round: z.number().int().positive(),
  runId: Id,
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
  confirmed: z.literal(true),
});
export type StopTimedOutCoordination = z.infer<typeof StopTimedOutCoordination>;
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
const waitingDetails = z.object({
  category: z.enum(["capacity", "revocation", "timeout", "schedule", "availability"]).optional(),
  revoked: z
    .array(
      z.object({
        kind: z.enum(["mcp_tool", "builtin_tool", "skill", "agent", "ticket_tool"]),
        key: z.string(),
      }),
    )
    .optional(),
  congested: z.array(z.string()).optional(),
  excludedReasons: z.array(z.string()).optional(),
});
const execution = z.object({
  rootTicketId: Id.nullable(),
  retryPolicy: retryLimits.extend({ deadline: IsoDate }).optional(),
  resourceLimits: executionResourceLimits.optional(),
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
      timedOut: z.enum(["run_timeout", "queue_timeout"]).optional(),
      stopped: z
        .object({
          reason: z.enum(["run_timeout", "queue_timeout", "canceled"]),
          at: IsoDate,
        })
        .optional(),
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
    z.object({
      nodeKey: z.string(),
      reason: z.string(),
      missing: z.array(z.string()),
      details: waitingDetails.optional(),
    }),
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

export type CoordinationDraft = z.infer<typeof draft>;
export type AmendedCoordinationDraft = CoordinationDraft & { amendment: z.infer<typeof amendment> };
export type CoordinationDelivery = z.infer<typeof delivery>;
export type CoordinationSummary = z.infer<typeof summary>;
export type CoordinationIssue = z.infer<typeof issue>;
const draftOutput: z.ZodType<CoordinationDraft, CoordinationDraft> = draft;
const amendedDraftOutput: z.ZodType<AmendedCoordinationDraft, AmendedCoordinationDraft> =
  draft.extend({ amendment });
const deliveryOutput: z.ZodType<CoordinationDelivery, CoordinationDelivery> = delivery;
type DeliveryInput = { id: string; version?: number };
const deliveryInput: z.ZodType<DeliveryInput, DeliveryInput> = z.strictObject({
  id: Id,
  version: z.number().int().positive().optional(),
});
type ConfirmDeliveryInput = z.infer<typeof confirmation>;
const confirmDeliveryInput: z.ZodType<ConfirmDeliveryInput, ConfirmDeliveryInput> = confirmation;
const reopenDeliveryInputSchema = command.extend({
  version: z.number().int().positive(),
  reason: z.string().trim().min(1).max(1000).refine(hasNoNulByte),
});
type ReopenDeliveryInput = z.infer<typeof reopenDeliveryInputSchema>;
const reopenDeliveryInput: z.ZodType<ReopenDeliveryInput, ReopenDeliveryInput> =
  reopenDeliveryInputSchema;
const reworkInput: z.ZodType<ReworkCoordination, ReworkCoordination> = ReworkCoordination;
const stopTimedOutInput: z.ZodType<StopTimedOutCoordination, StopTimedOutCoordination> =
  StopTimedOutCoordination;
const reviewInput: z.ZodType<ReviewCoordination, ReviewCoordination> = ReviewCoordination;
const startInput: z.ZodType<StartCoordination, StartCoordination> = StartCoordination;
const controlInput: z.ZodType<ControlCoordination, ControlCoordination> = ControlCoordination;
const proposeInput: z.ZodType<ProposeCoordination, ProposeCoordination> = ProposeCoordination;
const idInput: z.ZodType<{ id: string }, { id: string }> = z.strictObject({ id: Id });
const ticketOutputSchema = ticketSource.extend({
  title: z.string(),
  description: z.string().nullable(),
  planId: Id.nullable(),
  triage: z.boolean(),
});
export type CoordinationTicketSource = z.infer<typeof ticketOutputSchema>;
const ticketOutput: z.ZodType<CoordinationTicketSource, CoordinationTicketSource> =
  ticketOutputSchema;
const validateInput: z.ZodType<{ plan: string }, { plan: string }> = z.strictObject({
  plan: z.string().max(1048576),
});

export const coordinationRpc = {
  coordination: {
    delivery: oc.input(deliveryInput).output(deliveryOutput),
    confirmDelivery: oc.input(confirmDeliveryInput).output(deliveryOutput),
    reopenDelivery: oc.input(reopenDeliveryInput).output(deliveryOutput),
    amendFacts: oc.input(AmendCoordinationFacts).output(amendedDraftOutput),
    rework: oc.input(reworkInput).output(draftOutput),
    stopTimedOut: oc.input(stopTimedOutInput).output(draftOutput),
    review: oc.input(reviewInput).output(draftOutput),
    start: oc.input(startInput).output(draftOutput),
    control: oc.input(controlInput).output(draftOutput),
    propose: oc.input(proposeInput).output(draftOutput),
    ticket: oc.input(idInput).output(ticketOutput),
    get: oc.input(idInput).output(draftOutput),
    list: oc.output(z.array(summary) as z.ZodType<CoordinationSummary[], CoordinationSummary[]>),
    validate: oc
      .input(validateInput)
      .output(z.array(issue) as z.ZodType<CoordinationIssue[], CoordinationIssue[]>),
  },
};
