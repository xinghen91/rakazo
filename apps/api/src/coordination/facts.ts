import { appContract, Id } from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationValue } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import { z } from "zod";
import type { Progress } from "./execution.js";

export const factAmendmentCommand = appContract.coordination.amendFacts["~orpc"].inputSchema!;

// Store each answer once in the encrypted progress log, outside the hashed proposal.
export const factReceipt = z.object({
  requestId: z.string().uuid(),
  digest: z.string(),
  userId: Id,
  revision: z.number().int().positive(),
  at: z.string().datetime(),
  reason: z.string(),
  planVersion: z.number().int().positive(),
  factVersion: z.number().int().nonnegative(),
  changes: z.array(factAmendmentCommand.shape.changes.element),
  direct: z.array(Id),
  affected: z.array(Id),
  newlyReady: z.array(Id),
});

export function factState(plan: CoordinationPlan, log: Progress) {
  const facts: Record<string, CoordinationValue> = {};
  let factVersion = 0;
  const declarations = new Map(plan.facts.map((fact) => [fact.key, fact]));
  const requiredVersion = new Map<string, number>();
  for (const entry of log.factAmendments ?? []) {
    if (entry.changes.length) factVersion++;
    if (entry.factVersion !== factVersion)
      throw new ClientError("CONFLICT", "The recorded fact versions do not match.");
    for (const key of entry.affected) requiredVersion.set(key, factVersion);
    for (const { key, value, unit } of entry.changes) {
      const fact = declarations.get(key);
      if (
        key in facts ||
        !fact ||
        fact.value !== null ||
        fact.unit !== unit ||
        fact.type !== typeof value ||
        (typeof value === "string" && !value.trim())
      )
        throw new ClientError("CONFLICT", "The recorded answers do not match the plan.");
      facts[key] = value;
    }
  }
  // Before the first amendment, legacy assignments implicitly used version zero.
  // Later answers on independent branches must not invalidate their evidence.
  for (const assignment of log.assignments) {
    const pinned = assignment.factVersion ?? 0;
    if (pinned > factVersion || pinned < (requiredVersion.get(assignment.nodeKey) ?? 0))
      throw new ClientError("CONFLICT", "The assignment does not match its recorded inputs.");
  }
  return { facts, factVersion };
}
