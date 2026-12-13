import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor, learningRolloutRpc } from "@rakazo/contracts";
import type { ApprovedRevisionEntry, RolloutCooldownEntry } from "@rakazo/core";
import {
  advanceRolloutStage,
  ClientError,
  createRolloutPlan,
  isRevisionInRollbackCooldown,
  reevaluateRolloutTarget,
  rollbackRollout,
  startCanaryRollout,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  GUEST_ROLE,
  IsolationError,
  isOwnerRole,
  organizationRole,
} from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import type {
  LearningRolloutRepository,
  StoredRolloutRecord,
} from "./rollout-prisma-repository.js";
import {
  createPrismaLearningRolloutRepository,
  mergeRolloutCooldowns,
  mergeRolloutRequestKeys,
  sortStoredRolloutRecords,
} from "./rollout-prisma-repository.js";

export type { LearningRolloutRepository, StoredRolloutRecord };
export { createPrismaLearningRolloutRepository };

type RolloutAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<
        typeof learningRolloutRpc,
        TInitialContext,
        TCurrentContext
      >
    : never;

type SpaceRolloutAccess = {
  spaceId: string;
  organizationId: string;
  isManager: boolean;
};

interface LearningRolloutRoutesOptions {
  repository?: LearningRolloutRepository;
  now?: () => string;
}

function requireTenantScope(actor: Pick<Actor, "spaceId" | "userId">): void {
  const current = currentDbContext();
  if (
    !actor.spaceId ||
    !actor.userId ||
    current?.kind !== "tenant" ||
    current.spaceId !== actor.spaceId ||
    current.userId !== actor.userId
  ) {
    throw new IsolationError();
  }
}

async function resolveSpaceRolloutAccess(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceRolloutAccess> {
  requireTenantScope(actor);
  const membership = await prisma.spaceMember.findFirst({
    where: {
      spaceId: actor.spaceId,
      userId: actor.userId,
      space: { pausedAt: null, deletingAt: null },
      member: { user: { deactivatedAt: null } },
    },
    select: {
      organizationId: true,
      role: true,
      member: { select: { role: true } },
    },
  });
  if (!membership) {
    throw new ClientError(
      "FORBIDDEN",
      "Active space membership is required for learning rollouts.",
      "SPACE_MEMBERSHIP_REQUIRED",
    );
  }
  if (membership.member.role === GUEST_ROLE) {
    throw new ClientError(
      "FORBIDDEN",
      "Guests cannot access learning rollout operations.",
      "LEARNING_ROLLOUT_FORBIDDEN",
    );
  }
  const isManager =
    isOwnerRole(membership.role) || organizationRole(membership.member.role) !== "member";
  return {
    spaceId: actor.spaceId,
    organizationId: membership.organizationId,
    isManager,
  };
}

async function requireRolloutManager(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceRolloutAccess> {
  const access = await resolveSpaceRolloutAccess(prisma, actor);
  if (!access.isManager) {
    throw new ClientError(
      "FORBIDDEN",
      "Only space or organization managers can manage learning rollouts.",
      "LEARNING_ROLLOUT_MANAGER_REQUIRED",
    );
  }
  return access;
}

function cooldownStoreKey(organizationId: string, assetKey: string): string {
  return JSON.stringify([organizationId, assetKey]);
}

function mergeApprovedHistory(
  stored: readonly ApprovedRevisionEntry[],
  extra?: readonly ApprovedRevisionEntry[],
): ApprovedRevisionEntry[] {
  const byRevision = new Map<string, ApprovedRevisionEntry>();
  for (const entry of stored) {
    byRevision.set(entry.revisionId, entry);
  }
  for (const entry of extra ?? []) {
    byRevision.set(entry.revisionId, entry);
  }
  return [...byRevision.values()];
}

export function createInMemoryLearningRolloutRepository(): LearningRolloutRepository {
  const plans = new Map<string, StoredRolloutRecord>();
  const cooldownsByAsset = new Map<
    string,
    { organizationId: string; assetKey: string; entries: RolloutCooldownEntry[] }
  >();

  return {
    async getPlan(query) {
      const found = plans.get(query.rolloutId);
      if (!found || found.organizationId !== query.organizationId) return null;
      return structuredClone(found);
    },

    async savePlan(record, options) {
      const rolloutId = record.plan.rolloutId;
      const existing = plans.get(rolloutId);
      const incomingRequestKey = options?.requestKey;
      const expectedRevision = options?.expectedRevision;

      if (existing) {
        if (existing.organizationId !== record.organizationId) {
          throw new ClientError(
            "CONFLICT",
            "A rollout plan with this rolloutId already exists.",
            "ROLLOUT_ALREADY_EXISTS",
          );
        }
        if (incomingRequestKey && existing.plan.processedRequestKeys.includes(incomingRequestKey)) {
          return { record: structuredClone(existing), idempotent: true };
        }
        if (expectedRevision === undefined) {
          throw new ClientError(
            "CONFLICT",
            "A rollout plan with this rolloutId already exists.",
            "ROLLOUT_ALREADY_EXISTS",
          );
        }
        if (existing.plan.revision !== expectedRevision) {
          throw new ClientError(
            "CONFLICT",
            `Stale rollout revision: expected ${expectedRevision}, actual ${existing.plan.revision}.`,
            "STALE_ROLLOUT_REVISION",
          );
        }
      } else if (expectedRevision !== undefined) {
        throw new ClientError("NOT_FOUND", "Rollout plan was not found.", "ROLLOUT_NOT_FOUND");
      }

      const nextRecord = structuredClone(record);
      nextRecord.plan.processedRequestKeys = mergeRolloutRequestKeys(
        existing?.plan.processedRequestKeys,
        nextRecord.plan.processedRequestKeys,
        incomingRequestKey ? [incomingRequestKey] : undefined,
      );
      plans.set(rolloutId, structuredClone(nextRecord));
      return { record: nextRecord, idempotent: false };
    },

    async listPlans(query) {
      const matched: StoredRolloutRecord[] = [];
      for (const record of plans.values()) {
        if (record.organizationId !== query.organizationId) continue;
        if (query.assetKey && record.plan.assetKey !== query.assetKey) continue;
        if (query.stage && record.plan.stage !== query.stage) continue;
        matched.push(structuredClone(record));
      }
      return sortStoredRolloutRecords(matched);
    },

    async listCooldowns(query) {
      if (query.assetKey) {
        const bucket = cooldownsByAsset.get(cooldownStoreKey(query.organizationId, query.assetKey));
        return bucket ? structuredClone(bucket.entries) : [];
      }
      let merged: RolloutCooldownEntry[] = [];
      for (const bucket of cooldownsByAsset.values()) {
        if (bucket.organizationId !== query.organizationId) continue;
        merged = mergeRolloutCooldowns(merged, bucket.entries);
      }
      return merged;
    },

    async saveCooldowns(query) {
      const key = cooldownStoreKey(query.organizationId, query.assetKey);
      const existing = cooldownsByAsset.get(key)?.entries ?? [];
      cooldownsByAsset.set(key, {
        organizationId: query.organizationId,
        assetKey: query.assetKey,
        entries: mergeRolloutCooldowns(existing, query.cooldowns),
      });
    },
  };
}

export function learningRolloutRoutes(
  { deps, authed }: RouterContext,
  options?: LearningRolloutRoutesOptions,
) {
  let cachedRepository: LearningRolloutRepository | undefined = options?.repository;
  function getRepository(): LearningRolloutRepository {
    if (!cachedRepository) {
      cachedRepository = createPrismaLearningRolloutRepository(deps.prisma);
    }
    return cachedRepository;
  }
  const now = options?.now ?? (() => new Date().toISOString());
  const procedures = (authed as RouterContext["authed"] & RolloutAuthed).learningRollout;

  async function loadRecord(
    organizationId: string,
    rolloutId: string,
  ): Promise<StoredRolloutRecord> {
    const record = await getRepository().getPlan({ organizationId, rolloutId });
    if (!record) {
      throw new ClientError("NOT_FOUND", "Rollout plan was not found.", "ROLLOUT_NOT_FOUND");
    }
    return record;
  }

  return {
    learningRollout: {
      createPlan: procedures.createPlan.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const repository = getRepository();
        const existing = await repository.getPlan({
          organizationId: access.organizationId,
          rolloutId: input.rolloutId,
        });
        if (existing) {
          if (existing.plan.processedRequestKeys.includes(input.requestKey)) {
            return { plan: existing.plan, idempotent: true };
          }
          throw new ClientError(
            "CONFLICT",
            "A rollout plan with this rolloutId already exists.",
            "ROLLOUT_ALREADY_EXISTS",
          );
        }
        const assetKey = `${input.candidate.revision.candidate.kind}:${input.candidate.revision.candidate.topicKey}`;
        const existingCooldowns = await repository.listCooldowns({
          organizationId: access.organizationId,
          assetKey,
        });
        const timestamp = input.now ?? now();
        const plan = createRolloutPlan({
          rolloutId: input.rolloutId,
          baseline: input.baseline,
          candidate: input.candidate,
          targets: input.targets,
          canarySpaceIds: input.canarySpaceIds,
          canaryRatio: input.canaryRatio,
          gradualRatio: input.gradualRatio,
          thresholds: input.thresholds,
          existingCooldowns,
          overrideCooldown: input.overrideCooldown,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: timestamp,
        });
        const saved = await repository.savePlan(
          {
            organizationId: access.organizationId,
            spaceId: access.spaceId,
            plan,
            baseline: input.baseline,
            candidate: input.candidate,
            approvedHistory: [input.baseline, input.candidate],
          },
          { requestKey: input.requestKey },
        );
        return { plan: saved.record.plan, idempotent: saved.idempotent };
      }),

      startCanary: procedures.startCanary.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const repository = getRepository();
        const stored = await loadRecord(access.organizationId, input.rolloutId);
        const latestCooldowns = await repository.listCooldowns({
          organizationId: access.organizationId,
          assetKey: stored.plan.assetKey,
        });
        const candidate = input.candidate ?? stored.candidate;
        const result = startCanaryRollout({
          plan: {
            ...stored.plan,
            rollbackCooldowns: mergeRolloutCooldowns(
              stored.plan.rollbackCooldowns,
              latestCooldowns,
            ),
          },
          expectedRevision: input.expectedRevision,
          candidate,
          overrideCooldown: input.overrideCooldown,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: input.now ?? now(),
        });
        if (!result.idempotent) {
          const saved = await repository.savePlan(
            {
              ...stored,
              candidate,
              approvedHistory: mergeApprovedHistory(stored.approvedHistory, [candidate]),
              plan: result.plan,
            },
            { requestKey: input.requestKey, expectedRevision: input.expectedRevision },
          );
          return { plan: saved.record.plan, idempotent: saved.idempotent };
        }
        return result;
      }),

      advance: procedures.advance.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const repository = getRepository();
        const stored = await loadRecord(access.organizationId, input.rolloutId);
        const candidate = input.candidate ?? stored.candidate;
        const approvedHistory = mergeApprovedHistory(stored.approvedHistory, input.approvedHistory);
        const result = advanceRolloutStage({
          plan: stored.plan,
          expectedRevision: input.expectedRevision,
          candidate,
          approvedHistory,
          metrics: input.metrics,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: input.now ?? now(),
        });
        if (!result.idempotent) {
          const saved = await repository.savePlan(
            {
              ...stored,
              candidate,
              approvedHistory,
              plan: result.plan,
            },
            { requestKey: input.requestKey, expectedRevision: input.expectedRevision },
          );
          if (!saved.idempotent && saved.record.plan.rollbackCooldowns.length > 0) {
            await repository.saveCooldowns({
              organizationId: access.organizationId,
              assetKey: saved.record.plan.assetKey,
              cooldowns: saved.record.plan.rollbackCooldowns,
            });
          }
          return { plan: saved.record.plan, idempotent: saved.idempotent };
        }
        return result;
      }),

      rollback: procedures.rollback.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const repository = getRepository();
        const stored = await loadRecord(access.organizationId, input.rolloutId);
        const approvedHistory = mergeApprovedHistory(stored.approvedHistory, input.approvedHistory);
        const result = rollbackRollout({
          plan: stored.plan,
          expectedRevision: input.expectedRevision,
          approvedHistory,
          targetRevisionId: input.targetRevisionId,
          reason: input.reason,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: input.now ?? now(),
        });
        if (!result.idempotent) {
          const saved = await repository.savePlan(
            {
              ...stored,
              approvedHistory,
              plan: result.plan,
            },
            { requestKey: input.requestKey, expectedRevision: input.expectedRevision },
          );
          if (!saved.idempotent && saved.record.plan.rollbackCooldowns.length > 0) {
            await repository.saveCooldowns({
              organizationId: access.organizationId,
              assetKey: saved.record.plan.assetKey,
              cooldowns: saved.record.plan.rollbackCooldowns,
            });
          }
          return { plan: saved.record.plan, idempotent: saved.idempotent };
        }
        return result;
      }),

      reevaluateTarget: procedures.reevaluateTarget.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const repository = getRepository();
        const stored = await loadRecord(access.organizationId, input.rolloutId);
        const candidate = input.candidate ?? stored.candidate;
        const result = reevaluateRolloutTarget({
          plan: stored.plan,
          expectedRevision: input.expectedRevision,
          candidate,
          bindingId: input.bindingId,
          updatedBinding: input.updatedBinding,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: input.now ?? now(),
        });
        if (!result.idempotent) {
          const saved = await repository.savePlan(
            {
              ...stored,
              candidate,
              plan: result.plan,
            },
            { requestKey: input.requestKey, expectedRevision: input.expectedRevision },
          );
          return { plan: saved.record.plan, idempotent: saved.idempotent };
        }
        return result;
      }),

      listPlans: procedures.listPlans.handler(async ({ context, input }) => {
        const access = await resolveSpaceRolloutAccess(deps.prisma, context.actor);
        const repository = getRepository();
        const timestamp = input.now ?? now();
        const records = await repository.listPlans({
          organizationId: access.organizationId,
          assetKey: input.assetKey,
          stage: input.stage,
        });
        const visible = access.isManager
          ? records
          : records.filter(
              (record) =>
                record.spaceId === access.spaceId ||
                record.plan.targets.some((target) => target.spaceId === access.spaceId),
            );
        const allCooldowns = await repository.listCooldowns({
          organizationId: access.organizationId,
          assetKey: input.assetKey,
        });
        const activeCooldowns = allCooldowns.filter(
          (entry) => isRevisionInRollbackCooldown([entry], entry.revisionId, timestamp).active,
        );
        return {
          organizationId: access.organizationId,
          spaceId: access.spaceId,
          plans: visible.map((record) => record.plan),
          activeCooldowns,
        };
      }),
    },
  };
}
