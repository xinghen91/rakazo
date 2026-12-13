import { randomUUID } from "node:crypto";
import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationPromptInput } from "@rakazo/core";
import {
  buildCoordinationPrompt,
  ClientError,
  containsSecret,
  deadlineSignal,
  MISSING_MODEL_RUN_ERROR,
  MODEL_ACCESS_REQUIRED_RUN_ERROR,
  parseCoordinationPlan,
  withAbort,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { memberHasModelAccess, recordUsage } from "@rakazo/db";

type Scope = Pick<Actor, "userId" | "spaceId">;
const PLANNING_TIMEOUT_MS = 240_000;

export interface CoordinationPlannerDeps {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  resolveModel: (scope: Scope) => Promise<AgentRunRequest["model"]>;
  billingEnabled: boolean;
}

export type CoordinationPlanner = (
  actor: Scope,
  input: CoordinationPromptInput,
  signal?: AbortSignal,
) => Promise<CoordinationPlan>;

function missingModel() {
  return new ClientError(
    "BAD_REQUEST",
    "Connect a model in Settings before drafting a coordination plan.",
    "COORDINATION_MODEL_REQUIRED",
  );
}

export function createCoordinationPlanner(deps: CoordinationPlannerDeps): CoordinationPlanner {
  return async ({ userId, spaceId }, input, signal) => {
    signal?.throwIfAborted();
    if (!input.business.trim()) {
      throw new ClientError("BAD_REQUEST", "Describe the work to plan.");
    }
    if (deps.runtime.describe().capabilities.scripted) throw missingModel();
    const scope = { userId, spaceId };
    if (deps.billingEnabled && !(await memberHasModelAccess(deps.prisma, scope))) {
      throw new ClientError("FORBIDDEN", MODEL_ACCESS_REQUIRED_RUN_ERROR);
    }

    const { system, user } = buildCoordinationPrompt(input);
    const budget = deadlineSignal(PLANNING_TIMEOUT_MS, signal);
    const id = `coordination-plan:${randomUUID()}`;
    const onUsage: NonNullable<AgentRunRequest["onUsage"]> = async (event) => {
      await recordUsage(deps.prisma, event, { ...scope, operationId: id, operationKind: "answer" });
    };
    async function generate(model: AgentRunRequest["model"]) {
      let text: string | undefined;
      for await (const event of deps.runtime.run(
        {
          // Planning has no assigned bot or conversation. Keep runtime state local to this call.
          botId: id,
          threadId: id,
          runId: id,
          model,
          instructions: system,
          prompt: user,
          history: [],
          tools: [],
          allowSilentEmpty: true,
          usageOperationKind: "answer",
          onUsage,
        },
        { ...scope, operationId: id, traceId: id, signal: budget },
      )) {
        if (event.type === "usage" && !event.accounted) await onUsage(event);
        if (event.type === "done") text = event.text;
      }
      return text;
    }

    let model: AgentRunRequest["model"];
    let text: string | undefined;
    try {
      budget.throwIfAborted();
      model = await withAbort(deps.resolveModel(scope), budget);
      budget.throwIfAborted();
      if (!model?.provider?.trim() || !model.id?.trim() || model.provider === "scripted") {
        throw missingModel();
      }
      text = await withAbort(generate(model), budget);
      budget.throwIfAborted();
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ClientError) throw error;
      if (error instanceof Error && error.message === MISSING_MODEL_RUN_ERROR) throw missingModel();
      throw new ClientError(
        "SERVICE_UNAVAILABLE",
        budget.aborted
          ? "The planning model timed out. Try again."
          : "The planning model is unavailable. Check the model connection in Settings and retry.",
        "COORDINATION_MODEL_UNAVAILABLE",
      );
    }
    if (!text?.trim()) {
      throw new ClientError(
        "SERVICE_UNAVAILABLE",
        "The model returned no plan. Check the selected model in Settings and retry.",
        "COORDINATION_MODEL_EMPTY",
      );
    }
    const protectedValues = [
      model.apiKey ?? "",
      model.oauth?.credential.access ?? "",
      model.oauth?.credential.refresh ?? "",
      ...Object.values(model.headers ?? {}),
    ];
    if (containsSecret(text, protectedValues)) {
      throw new ClientError(
        "UNPROCESSABLE_CONTENT",
        "The model returned protected connection data.",
      );
    }
    return parseCoordinationPlan(text);
  };
}
