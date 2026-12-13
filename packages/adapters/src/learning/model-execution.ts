import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import { usableModelId } from "@rakazo/contracts";
import { containsSecret, deadlineSignal, withAbort } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  IsolationError,
  memberHasModelAccess,
  organizationModelConnectionIn,
  readSpacePolicy,
  recordUsage,
  runAsSystemInTransaction,
} from "@rakazo/db";
import {
  modelProviderAllowed,
  modelProviderAllowlist,
} from "../models/model-provider-allowlist.js";
import { ORGANIZATION_MODEL_CONNECTION_PREFIX } from "../models/model-roles.js";
import { PiAgentRuntime } from "../runtime/pi/pi-runtime.js";
import { ScriptedAgentRuntime } from "../runtime/scripted-runtime.js";
import type { CompilationContext, LearningCompilation } from "./compile.js";
import { compileAuthorizedLearning } from "./compile.js";
import { authorizeLearningEvents } from "./policy.js";
import type { AuthorizeLearning } from "./sources.js";
import { captureLearningSources } from "./sources.js";

type Principal = Parameters<AuthorizeLearning>[0];
type Scope = Pick<Principal, "userId" | "spaceId">;
type Model = AgentRunRequest["model"];
type Prompt = Parameters<NonNullable<LearningCompilation["execute"]>>[0];

export interface LearningModelDeps {
  prisma: PrismaClient;
  /** Use executor.resolveModel, with no bot override. */
  resolveModel: (scope: Scope) => Promise<Model>;
  billingEnabled: boolean;
  /** Only inject a runtime without session recording. */
  runtime?: AgentRuntime;
}

export interface LearningModelBatch {
  actor: Principal;
  revision: number;
  connectionId: string;
  events: Parameters<typeof authorizeLearningEvents>[1];
  loadContext?: LearningCompilation["loadContext"];
}

async function recipient(tx: Prisma.TransactionClient, actor: Principal, connectionId: string) {
  const { organizationId, spaceId, userId } = actor;
  const member = await tx.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: {
      id: true,
      organizationModelConnectionId: true,
      organizationModelProvider: true,
      organizationModelId: true,
    },
  });
  if (!member) throw new IsolationError();
  if (member.organizationModelConnectionId !== connectionId) return null;
  const row = await runAsSystemInTransaction(tx, "verify the selected learning model", () =>
    tx.organizationModelConnection.findFirst({
      where: {
        id: connectionId,
        organizationId,
        ...organizationModelConnectionIn(actor, connectionId),
      },
      select: { provider: true, modelId: true, createdAt: true },
    }),
  );
  if (
    !row ||
    row.provider !== member.organizationModelProvider ||
    row.modelId !== member.organizationModelId
  )
    throw new IsolationError();
  const { model: lock } = await readSpacePolicy(tx, spaceId);
  if (lock && (lock.provider !== row.provider || lock.modelId !== row.modelId)) return null;
  if (
    !row.provider.trim() ||
    row.provider === "scripted" ||
    row.modelId === "scripted" ||
    usableModelId(row.modelId) !== row.modelId ||
    !modelProviderAllowed(modelProviderAllowlist(), row.provider)
  )
    return null;
  return { ...row, memberId: member.id, lock };
}

function unsafeRecording() {
  return (
    process.env.OTEL_CAPTURE_CONTENT === "true" && !!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()
  );
}

async function generate(
  prisma: PrismaClient,
  runtime: AgentRuntime,
  scope: Scope,
  model: Model,
  prompt: Prompt,
  signal: AbortSignal,
) {
  const id = `learning:${randomUUID()}`;
  const secrets = [
    model.apiKey ?? "",
    model.baseUrl ?? "",
    ...Object.values(model.headers ?? {}),
  ].filter(Boolean);
  const onUsage: NonNullable<AgentRunRequest["onUsage"]> = async (event) => {
    if (containsSecret(event, secrets)) throw new IsolationError();
    await recordUsage(prisma, event, { ...scope, operationId: id, operationKind: "answer" });
  };
  let text: string | undefined;
  if (unsafeRecording() || containsSecret(prompt, secrets)) return null;
  signal.throwIfAborted();
  for await (const event of runtime.run(
    {
      botId: id,
      threadId: id,
      runId: id,
      model,
      instructions: prompt.system,
      prompt: prompt.user,
      history: [],
      tools: [],
      fallbackModels: [],
      allowSilentEmpty: true,
      usageOperationKind: "answer",
      onUsage,
      secrets,
    },
    { ...scope, operationId: id, traceId: id, signal },
  )) {
    signal.throwIfAborted();
    if (event.type === "usage") {
      if (!event.accounted) await onUsage(event);
    } else if (event.type === "done") {
      if (text !== undefined || !event.text?.trim()) return null;
      text = event.text;
    } else if (!["text", "thinking", "turn", "progress"].includes(event.type)) return null;
  }
  if (!text) return null;
  // Preserve the compiler's distinction between unavailable and malformed responses.
  if (text.length > 1_000_000) return {};
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  let reply: unknown;
  try {
    reply = JSON.parse(fenced?.[1] ?? trimmed);
  } catch {
    return {};
  }
  return containsSecret(reply, secrets) ? null : (reply ?? {});
}

/** Never inherit session recording from the interactive runtime or go online for a scripted app. */
export function learningPreviewModel(
  deps: Omit<LearningModelDeps, "runtime">,
  mode: string,
  runtime: AgentRuntime,
) {
  const offline = mode !== "pi" || runtime.describe().capabilities.scripted;
  return createLearningModelExecution({
    ...deps,
    runtime: offline ? new ScriptedAgentRuntime() : new PiAgentRuntime(),
  });
}

/** Tenant-only entry point. Keep execute private so no caller can substitute arbitrary text. */
export function createLearningModelExecution({
  prisma,
  resolveModel,
  billingEnabled,
  runtime = new PiAgentRuntime(),
}: LearningModelDeps) {
  return async (batch: LearningModelBatch, signal?: AbortSignal) => {
    const { revision, connectionId, loadContext } = batch;
    const { organizationId, spaceId, userId } = batch.actor;
    const actor = { organizationId, spaceId, userId };
    const scope = { spaceId, userId };
    const events = authorizeLearningEvents(
      { revision, connectionId },
      structuredClone(batch.events),
    );
    let target: Awaited<ReturnType<typeof recipient>> | undefined;
    let context: CompilationContext | undefined;
    const authorize: AuthorizeLearning = async (principal, tx) => {
      if (!isDeepStrictEqual(actor, principal)) throw new IsolationError();
      const grant = await events(principal, tx);
      if (!grant) throw new IsolationError();
      const current = await recipient(tx, principal, connectionId);
      if (target !== undefined && !isDeepStrictEqual(target, current)) throw new IsolationError();
      target = current;
      if (loadContext) {
        const next = await loadContext(principal, tx);
        if (!next || (context && !isDeepStrictEqual(next, context))) throw new IsolationError();
        context ??= structuredClone(next);
      }
      return grant;
    };
    const execute: LearningCompilation["execute"] = async (prompt) => {
      if (!target || runtime.describe().capabilities.scripted || unsafeRecording()) return null;
      const budget = deadlineSignal(60_000, signal);
      budget.throwIfAborted();
      const canUseModel = () =>
        !billingEnabled || withAbort(memberHasModelAccess(prisma, scope), budget);
      if (!(await canUseModel())) return null;
      budget.throwIfAborted();
      const resolved = await withAbort(resolveModel({ ...scope }), budget);
      const model = { ...resolved, headers: resolved.headers && { ...resolved.headers } };
      if (
        model.billing !== "organization" ||
        model.connectionId !== ORGANIZATION_MODEL_CONNECTION_PREFIX + connectionId ||
        model.provider !== target.provider ||
        model.id !== target.modelId ||
        !model.apiKey?.trim() ||
        model.oauth ||
        !(await canUseModel())
      )
        return null;

      // Resolution may wait on the credential store. Recheck every fragment, including
      // uncited ones, under the same policy, model and dependency snapshot before dispatch.
      const fresh = await withAbort(captureLearningSources(prisma, authorize), budget);
      const { families } = JSON.parse(prompt.user) as { families: { id: string }[][] };
      const sent = families
        .flat()
        .map(({ id }) => id)
        .sort();
      const current = fresh.input.sources.map(({ id }) => id).sort();
      if (!isDeepStrictEqual(sent, current)) throw new IsolationError();
      const reply = await withAbort(
        generate(prisma, runtime, scope, model, prompt, budget),
        budget,
      );
      budget.throwIfAborted();
      return reply;
    };
    return compileAuthorizedLearning(prisma, {
      authorize,
      loadContext: async () => context ?? {},
      execute,
    });
  };
}
