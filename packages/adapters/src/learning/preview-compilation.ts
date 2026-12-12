import { isDeepStrictEqual } from "node:util";
import { LearningCompilationPreview } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError, withTransactionRetry } from "@rakazo/db";
import { checkLearningLinks } from "./capture.js";
import type { Partition } from "./capture-fragments.js";
import type { createLearningModelExecution } from "./model-execution.js";

type Execute = ReturnType<typeof createLearningModelExecution>;
export type Checked = Awaited<ReturnType<typeof checkLearningLinks>>;
export type CompilationDependencies = {
  prisma: Pick<PrismaClient, "$transaction">;
  /** Server-bound execution only. Preview has no default runtime, persistence or fallback. */
  execute: Execute;
  /** Background dispatch also requires live consent and the same lease on every read. */
  beforeDispatch?: (tx: Prisma.TransactionClient) => Promise<void>;
};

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
  return LearningCompilationPreview.parse(result);
}

/** Preview one captured partition as the current tenant. Never hold a transaction over execution. */
export function previewLearningCompilation(
  deps: CompilationDependencies,
  partition: Partition,
  linkIds: readonly string[],
  signal?: AbortSignal,
) {
  return checkedCompilation(
    deps,
    partition,
    linkIds,
    signal,
    async () => null,
    async (_tx, _batch, _context, _result, summary) => summary,
  );
}

/** Only the final, re-authorized database transaction can commit a compilation.
 * Retrying serialization conflicts never invokes the model a second time. */
export async function checkedCompilation<Context, Result>(
  { prisma, execute, beforeDispatch }: CompilationDependencies,
  { kind, revision, connectionId }: Partition,
  linkIds: readonly string[],
  signal: AbortSignal | undefined,
  prepare: (tx: Prisma.TransactionClient, batch: Checked) => Promise<Context>,
  finish: (
    tx: Prisma.TransactionClient,
    batch: Checked,
    context: Context,
    result: Awaited<ReturnType<Execute>>,
    summary: ReturnType<typeof summarize>,
  ) => Promise<Result>,
) {
  try {
    const partition = { kind, revision, connectionId };
    const ids = [...linkIds];
    signal?.throwIfAborted();
    const { snapshot, context } = await prisma.$transaction(
      async (tx) => {
        const snapshot = structuredClone(await checkLearningLinks(tx, partition, ids));
        await beforeDispatch?.(tx);
        return { snapshot, context: await prepare(tx, snapshot) };
      },
      { isolationLevel: "RepeatableRead" },
    );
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
          await beforeDispatch?.(tx);
          return {};
        },
      },
      signal,
    );

    signal?.throwIfAborted();
    // A checked selection cannot be empty. The executor may have lost visibility
    // even if access was restored by the time of the final check.
    if (result.status === "no_sources") throw new IsolationError();
    const summary = summarize(snapshot, result);
    return await withTransactionRetry(() =>
      prisma.$transaction(
        async (tx) => {
          signal?.throwIfAborted();
          verify(await checkLearningLinks(tx, partition, ids));
          const receipt = await finish(tx, snapshot, context, result, summary);
          signal?.throwIfAborted();
          return receipt;
        },
        { isolationLevel: "RepeatableRead" },
      ),
    );
  } catch (error) {
    if (
      error instanceof IsolationError ||
      (error instanceof ClientError &&
        ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
    )
      throw new IsolationError();
    if (error instanceof ClientError && error.kind === "CONFLICT")
      throw new ClientError("CONFLICT", "The learning revision changed.");
    if (error instanceof ClientError && error.kind === "BAD_REQUEST")
      throw new ClientError("BAD_REQUEST", "Invalid learning preview request.");
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Learning preview is unavailable.",
      "LEARNING_UNAVAILABLE",
    );
  }
}
