import { isDeepStrictEqual } from "node:util";
import type { LearningInput, LearningResult, LearningSource } from "@rakazo/core";
import { buildLearningPrompt, ClientError, compileLearning } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { digest } from "./source-fragments.js";
import type { AuthorizeLearning } from "./sources.js";
import { captureLearningSources } from "./sources.js";

type Outcome = {
  sourceId: string;
  projectId?: string;
  signal: "accepted" | "adopted" | "correction" | "rejected";
  usedRevisionId?: string;
};

export type CompilationContext = Omit<LearningInput, "sources"> & { outcomes?: readonly Outcome[] };

export type LearningCompilation = {
  authorize: AuthorizeLearning;
  /** Resolve approved dependencies and outcomes for this principal in the authorization snapshot. */
  loadContext?: (...args: Parameters<AuthorizeLearning>) => Promise<CompilationContext>;
  /** Bound by the server to the recipient checked by authorize. No fallback to other models. */
  execute?: (prompt: Readonly<ReturnType<typeof buildLearningPrompt>>) => Promise<unknown>;
};

type Captured = Awaited<ReturnType<typeof captureLearningSources>>;

function learningInput(input: Captured["input"], context: CompilationContext): LearningInput {
  const { approvedContracts, previous, dependencyIds, outcomes = [] } = context;
  const bySource = new Map(outcomes.map((outcome) => [outcome.sourceId, outcome]));
  if (bySource.size !== outcomes.length) throw new IsolationError();
  const sources = input.sources.map((source): LearningSource => {
    if (source.kind !== "conversation") return source;
    const outcome = bySource.get(source.id);
    // A project may join several threads. An annotation must never split one thread
    // into multiple successes, even if two fragments have different project labels.
    const lineageKey = source.caseKey;
    if (!outcome) return { ...source, lineageKey };
    bySource.delete(source.id);
    const { projectId, signal, usedRevisionId } = outcome;
    if (!["accepted", "adopted", "correction", "rejected"].includes(signal))
      throw new IsolationError();
    return {
      ...source,
      caseKey: projectId ? digest("project", projectId) : source.caseKey,
      lineageKey,
      signal,
      usedRevisionId,
    };
  });
  // A stale annotation cannot introduce a source or attach itself to an edited message.
  if (bySource.size) throw new IsolationError();
  return { sources, approvedContracts, previous, dependencyIds };
}

async function extract(
  execute: NonNullable<LearningCompilation["execute"]>,
  prompt: ReturnType<typeof buildLearningPrompt>,
) {
  try {
    return await execute(prompt);
  } catch {
    // Provider errors can contain the prompt, credentials and connection details.
    return null;
  }
}

function compilationStatus({ candidates, decisions, issues }: LearningResult) {
  if (candidates.length) return "compiled";
  if (decisions.some(({ action }) => action === "evidence")) return "evidence";
  if (decisions.length) return "unchanged";
  if (!issues.length) return "empty";
  if (issues.some(({ code }) => code === "pending_extraction")) return "pending_extraction";
  return "invalid";
}

type LearningCompilationResult = LearningResult & {
  status: "no_sources" | ReturnType<typeof compilationStatus>;
};

/** Run as the authenticated tenant. Returns review material only, never a publication. */
export async function compileAuthorizedLearning(
  prisma: PrismaClient,
  { authorize, loadContext, execute }: LearningCompilation,
): Promise<LearningCompilationResult> {
  try {
    let snapshot: CompilationContext | undefined;
    const batch = await captureLearningSources(prisma, async (principal, tx) => {
      const grant = await authorize(principal, tx);
      if (!grant || !loadContext) return grant;
      if (
        grant.organizationId !== principal.organizationId ||
        grant.spaceId !== principal.spaceId ||
        grant.userId !== principal.userId ||
        grant.purpose !== "learning"
      )
        throw new IsolationError();
      const current = await loadContext(principal, tx);
      if (!current || (snapshot && !isDeepStrictEqual(current, snapshot)))
        throw new IsolationError();
      snapshot ??= structuredClone(current);
      return grant;
    });
    if (!batch.input.sources.length) {
      return { status: "no_sources", candidates: [], decisions: [], issues: [] };
    }
    const input = learningInput(batch.input, snapshot ?? {});
    if (!execute) return { status: "pending_extraction", ...compileLearning(input, null) };
    const prompt = buildLearningPrompt(input);
    await batch.recheck();
    const reply = await extract(execute, prompt);
    // The model saw the whole batch. Any change, even to an uncited source, invalidates its reply.
    const checked = await batch.recheck();
    const result = compileLearning(learningInput(checked, snapshot ?? {}), reply);
    return { status: compilationStatus(result), ...result };
  } catch (error) {
    if (
      error instanceof IsolationError ||
      (error instanceof ClientError &&
        ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
    )
      throw new IsolationError();
    if (error instanceof ClientError && error.kind === "BAD_REQUEST")
      throw new ClientError("BAD_REQUEST", "Invalid learning context.", "INVALID_LEARNING_INPUT");
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Learning could not be completed.",
      "LEARNING_UNAVAILABLE",
    );
  }
}
