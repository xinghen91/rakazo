import { oc } from "@orpc/contract";
import { z } from "zod";
import { hasNoNulByte, Id, IsoDate } from "../ids.js";

const business = z.string().trim().min(1).max(24000).refine(hasNoNulByte);
const rules = z.string().trim().max(24000).refine(hasNoNulByte);
export const ProposeCoordination = z.strictObject({
  requestId: z.string().uuid(),
  business,
  rules: rules.optional(),
});
export type ProposeCoordination = z.infer<typeof ProposeCoordination>;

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
  business,
  rules: rules.optional(),
  plan: z.looseObject({
    title: z.string(),
    summary: z.string(),
    facts: z.array(
      z.looseObject({
        key: z.string(),
        source: z.string(),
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
export const coordinationRpc = {
  coordination: {
    propose: oc.input(ProposeCoordination).output(draft),
    get: oc.input(z.strictObject({ id: Id })).output(draft),
    list: oc.output(z.array(summary)),
    validate: oc.input(z.strictObject({ plan: z.string().max(1048576) })).output(z.array(issue)),
  },
};
