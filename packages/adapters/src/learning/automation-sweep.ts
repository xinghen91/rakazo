import type { AgentRuntime, BackgroundJobPayloads, JobPublisher } from "@rakazo/adapter-kit";
import { parseBackgroundJob } from "@rakazo/adapter-kit";
import { Id, usableModelId } from "@rakazo/contracts";
import { ClientError, deadlineSignal } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  LIVE_ORGANIZATION,
  organizationRole,
  runAsTenant,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { runAutomaticCompilation } from "./automatic.js";
import type { Partition } from "./capture-fragments.js";
import type { LearningModelDeps } from "./model-execution.js";
import { learningPreviewModel } from "./model-execution.js";
import { digest } from "./source-fragments.js";
import { learningCaptureSweep } from "./sweep.js";

const scanLimit = 8;
const flags = { conversation: "conversations", document: "documents", memory: "memories" } as const;
type Position = { spaceId: string; policyRevision: number; kind: string };
type Payload = BackgroundJobPayloads["learning.compile"];

const select = {
  spaceId: true,
  organizationId: true,
  policyRevision: true,
  kind: true,
  enabled: true,
  enabledByUserId: true,
  consentVersion: true,
  completed: true,
  cursor: {
    select: {
      completed: true,
      policy: {
        select: {
          enabled: true,
          revision: true,
          connectionId: true,
          recipientOrgId: true,
          conversations: true,
          documents: true,
          memories: true,
        },
      },
    },
  },
} satisfies Prisma.LearningCompilationQueueSelect;
type Queue = Prisma.LearningCompilationQueueGetPayload<{ select: typeof select }>;

function system() {
  const context = currentDbContext();
  return context?.kind === "system" && !!context.reason.trim();
}

function source(kind: string): kind is Partition["kind"] {
  return kind === "conversation" || kind === "document" || kind === "memory";
}

function pending(row: Queue) {
  const { enabledByUserId, kind, cursor, policyRevision } = row;
  const { policy } = cursor;
  if (
    !row.enabled ||
    !enabledByUserId?.trim() ||
    row.consentVersion <= 0n ||
    row.completed >= cursor.completed ||
    !policy.enabled ||
    policy.revision !== policyRevision ||
    policy.recipientOrgId !== row.organizationId ||
    !policy.connectionId ||
    !source(kind) ||
    !policy[flags[kind]]
  )
    return;
  return { userId: enabledByUserId, kind, connectionId: policy.connectionId };
}

// The space identifies one organization. Seek by value so deleting or disabling
// the last partition of a page never invalidates the scan position.
function page(prisma: PrismaClient, after?: Position) {
  return prisma.learningCompilationQueue.findMany({
    where: {
      enabled: true,
      enabledByUserId: { not: null },
      cursor: {
        completed: { gt: 0n },
        policy: {
          enabled: true,
          connectionId: { not: null },
          space: { pausedAt: null, deletingAt: null, organization: LIVE_ORGANIZATION },
        },
      },
      ...(after && {
        OR: [
          { spaceId: { gt: after.spaceId } },
          { spaceId: after.spaceId, policyRevision: { gt: after.policyRevision } },
          {
            spaceId: after.spaceId,
            policyRevision: after.policyRevision,
            kind: { gt: after.kind },
          },
        ],
      }),
    },
    select,
    orderBy: [{ spaceId: "asc" }, { policyRevision: "asc" }, { kind: "asc" }],
    take: scanLimit + 1,
  });
}

/** Capture first. Only the durable job may acquire a lease or invoke the model. */
export function learningAutomationSweep(prisma: PrismaClient, jobs: JobPublisher) {
  const capture = learningCaptureSweep(prisma);
  let after: Position | undefined;
  return async (signal: AbortSignal) => {
    if (!system()) throw new IsolationError();
    if (signal.aborted) return;
    try {
      await capture(signal);
    } catch {
      if (!signal.aborted) getLogger().warn("learning capture scan failed");
    }
    if (signal.aborted) return;
    let rows: Queue[];
    try {
      rows = await page(prisma, after);
    } catch {
      if (!signal.aborted) getLogger().warn("learning automation scan failed");
      return;
    }
    for (const row of rows.slice(0, scanLimit)) {
      if (signal.aborted) return;
      const { spaceId, policyRevision } = row;
      after = { spaceId, policyRevision, kind: row.kind };
      const target = pending(row);
      if (!target) continue;
      const { kind } = target;
      const consentVersion = String(row.consentVersion);
      const completed = String(row.completed);
      try {
        await jobs.enqueue({
          name: "learning.compile",
          payload: { spaceId, policyRevision, kind, consentVersion, completed },
          replaceKey: `learning.compile:${digest(spaceId, policyRevision, kind, consentVersion, completed)}`,
          keepExisting: true,
          maxAttempts: 3,
        });
      } catch {
        if (!signal.aborted) getLogger().warn("learning automation enqueue failed");
      }
    }
    if (rows.length <= scanLimit) after = undefined;
  };
}

type WorkerDeps = {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  mode: string;
  resolveModel: LearningModelDeps["resolveModel"];
  billingEnabled?: boolean;
  signal?: AbortSignal;
};

type Run = (...args: Required<Parameters<typeof runAutomaticCompilation>>) => Promise<unknown>;

/** Never accept a principal or a model from the job. Bind the live signer and
 * check the same consent and prefix again inside the compiler's lease. */
export function createLearningAutomationWorker(
  { prisma, runtime, mode, resolveModel, billingEnabled, signal }: WorkerDeps,
  run: Run = runAutomaticCompilation,
) {
  return async (payload: Payload): Promise<void> => {
    if (!system() || mode !== "pi" || !runtime || !resolveModel) return;
    let job: Payload;
    try {
      const parsed = parseBackgroundJob("learning.compile", payload);
      if (parsed.name !== "learning.compile") return;
      job = parsed.payload;
    } catch {
      return;
    }
    const { spaceId, policyRevision, kind, consentVersion, completed } = job;
    if (!Id.safeParse(spaceId).success) return;
    try {
      if (runtime.describe().capabilities.scripted) return;
      signal?.throwIfAborted();
      const row = await prisma.learningCompilationQueue.findFirst({
        where: {
          spaceId,
          policyRevision,
          kind,
          enabled: true,
          enabledByUserId: { not: null },
          consentVersion: BigInt(consentVersion),
          completed: BigInt(completed),
        },
        select,
      });
      if (
        !row ||
        row.spaceId !== spaceId ||
        row.policyRevision !== policyRevision ||
        row.kind !== kind ||
        String(row.consentVersion) !== consentVersion ||
        String(row.completed) !== completed
      )
        return;
      const target = pending(row);
      if (!target) return;
      const { userId, connectionId } = target;
      const { organizationId } = row;
      await runAsTenant({ spaceId, userId }, async () => {
        const member = await prisma.spaceMember.findFirst({
          where: {
            spaceId,
            organizationId,
            userId,
            organizationModelConnectionId: connectionId,
            member: { user: { deactivatedAt: null } },
            space: { pausedAt: null, deletingAt: null, organization: LIVE_ORGANIZATION },
          },
          select: {
            member: { select: { role: true } },
            organizationModelProvider: true,
            organizationModelId: true,
          },
        });
        if (
          !member ||
          organizationRole(member.member.role) === "member" ||
          !member.organizationModelProvider?.trim() ||
          member.organizationModelProvider === "scripted" ||
          !member.organizationModelId ||
          usableModelId(member.organizationModelId) !== member.organizationModelId ||
          member.organizationModelId === "scripted"
        )
          return;
        // A worker without API overrides needs the persisted deployment setting.
        const billing =
          billingEnabled ??
          (
            await prisma.deploymentSettings.findUnique({
              where: { id: "default" },
              select: { modelCreditsEnabled: true },
            })
          )?.modelCreditsEnabled;
        if (billing === undefined) return;
        signal?.throwIfAborted();
        const execute = learningPreviewModel(
          { prisma, billingEnabled: billing, resolveModel },
          mode,
          runtime,
        );
        await run(
          { prisma, execute },
          { kind, revision: policyRevision, connectionId },
          deadlineSignal(120_000, signal),
          { completed: row.completed, consentVersion: row.consentVersion },
        );
      });
    } catch (error) {
      if (
        error instanceof IsolationError ||
        (error instanceof ClientError &&
          ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
      )
        return;
      throw new Error("Learning compilation failed.");
    }
  };
}
