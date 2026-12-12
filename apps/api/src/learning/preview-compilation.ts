import { isDeepStrictEqual } from "node:util";
import type { Partition } from "@rakazo/adapters/learning";
import { checkLearningLinks } from "@rakazo/adapters/learning";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import * as z from "zod";
import type { createLearningModelExecution } from "./model-execution.js";

type Execute = ReturnType<typeof createLearningModelExecution>;
type Checked = Awaited<ReturnType<typeof checkLearningLinks>>;
type Dependencies = {
  prisma: Pick<PrismaClient, "$transaction">;
  /** Server-bound execution only. Preview has no default runtime, persistence or fallback. */
  execute: Execute;
};

// Even a valid title, topic key or revision diff can quote the source verbatim.
const kind = z.enum(["skill", "agent", "mcp", "knowledge", "experience", "memory"]);
const preview = z.object({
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

function summarize(batch: Checked, result: Awaited<ReturnType<Execute>>) {
  const fragments = new Set(batch.links.map((link) => link.fragmentId));
  const outside = (id: string) => !fragments.has(id);
  for (const candidate of result.candidates) {
    if (
      !candidate.sourceIds.length ||
      candidate.sourceIds.some(outside) ||
      candidate.conflictIds.some(outside) ||
      candidate.counterexamples.some((example) => example.sourceIds.some(outside))
    )
      throw new IsolationError();
  }
  if (result.decisions.some((decision) => decision.addedSourceIds.some(outside)))
    throw new IsolationError();
  return preview.parse(result);
}

/** Preview one captured partition as the current tenant. Never hold a transaction over execution. */
export async function previewLearningCompilation(
  { prisma, execute }: Dependencies,
  { kind, revision, connectionId }: Partition,
  linkIds: readonly string[],
  signal?: AbortSignal,
) {
  try {
    const partition = { kind, revision, connectionId };
    const ids = [...linkIds];
    const read = () =>
      prisma.$transaction((tx) => checkLearningLinks(tx, partition, ids), {
        isolationLevel: "RepeatableRead",
      });
    signal?.throwIfAborted();
    const snapshot = structuredClone(await read());
    const verify = (current: Checked) => {
      if (!isDeepStrictEqual(current, snapshot)) throw new IsolationError();
    };
    signal?.throwIfAborted();
    const result = await execute(
      {
        actor: { ...snapshot.actor },
        revision,
        connectionId,
        events: structuredClone(snapshot.events),
        // A conversation event identifies a message, not its version. Pin the ledger
        // links again in the executor's own source snapshot, including before dispatch.
        loadContext: async (actor, tx) => {
          if (!isDeepStrictEqual(actor, snapshot.actor)) throw new IsolationError();
          verify(await checkLearningLinks(tx, partition, ids));
          return {};
        },
      },
      signal,
    );
    verify(await read());
    signal?.throwIfAborted();
    // A checked selection cannot be empty. The executor may have lost visibility
    // even if access was restored by the time of the final check.
    if (result.status === "no_sources") throw new IsolationError();
    return summarize(snapshot, result);
  } catch (error) {
    if (
      error instanceof IsolationError ||
      (error instanceof ClientError &&
        ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
    )
      throw new IsolationError();
    if (error instanceof ClientError && error.kind === "BAD_REQUEST")
      throw new ClientError("BAD_REQUEST", "Invalid learning preview request.");
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Learning preview is unavailable.",
      "LEARNING_UNAVAILABLE",
    );
  }
}
