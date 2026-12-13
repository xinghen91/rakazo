import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type {
  ApprovedRevisionEntry,
  EvolutionRolloutPlan,
  RolloutCooldownEntry,
  RolloutStage,
} from "@rakazo/core";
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
import type { learningRolloutRpc } from "../../../../packages/contracts/src/spaces/learning-rollout-rpc.js";
import type { RouterContext } from "../routes/context.js";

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

export interface StoredRolloutRecord {
  organizationId: string;
  spaceId: string;
  plan: EvolutionRolloutPlan;
  baseline: ApprovedRevisionEntry;
  candidate: ApprovedRevisionEntry;
  approvedHistory: ApprovedRevisionEntry[];
}

export interface LearningRolloutRepository {
  getPlan(query: {
    organizationId: string;
    rolloutId: string;
  }): Promise<StoredRolloutRecord | null>;
  savePlan(record: StoredRolloutRecord): Promise<void>;
  listPlans(query: {
    organizationId: string;
    assetKey?: string;
    stage?: RolloutStage;
  }): Promise<StoredRolloutRecord[]>;
  listCooldowns(query: {
    organizationId: string;
    assetKey?: string;
  }): Promise<RolloutCooldownEntry[]>;
  saveCooldowns(query: {
    organizationId: string;
    assetKey: string;
    cooldowns: readonly RolloutCooldownEntry[];
  }): Promise<void>;
}

export interface LearningRolloutRoutesOptions {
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

function planStoreKey(organizationId: string, rolloutId: string): string {
  return JSON.stringify([organizationId, rolloutId]);
}

function cooldownStoreKey(organizationId: string, assetKey: string): string {
  return JSON.stringify([organizationId, assetKey]);
}

function mergeCooldowns(
  existing: readonly RolloutCooldownEntry[],
  incoming: readonly RolloutCooldownEntry[],
): RolloutCooldownEntry[] {
  const byRevision = new Map<string, RolloutCooldownEntry>();
  for (const entry of [...existing, ...incoming]) {
    const prior = byRevision.get(entry.revisionId);
    if (!prior || Date.parse(entry.cooldownUntil) >= Date.parse(prior.cooldownUntil)) {
      byRevision.set(entry.revisionId, structuredClone(entry));
    }
  }
  return [...byRevision.values()].sort((left, right) =>
    left.revisionId.localeCompare(right.revisionId),
  );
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
      const found = plans.get(planStoreKey(query.organizationId, query.rolloutId));
      return found ? structuredClone(found) : null;
    },

    async savePlan(record) {
      plans.set(
        planStoreKey(record.organizationId, record.plan.rolloutId),
        structuredClone(record),
      );
    },

    async listPlans(query) {
      const matched: StoredRolloutRecord[] = [];
      for (const record of plans.values()) {
        if (record.organizationId !== query.organizationId) continue;
        if (query.assetKey && record.plan.assetKey !== query.assetKey) continue;
        if (query.stage && record.plan.stage !== query.stage) continue;
        matched.push(structuredClone(record));
      }
      return matched.sort(
        (left, right) =>
          right.plan.updatedAt.localeCompare(left.plan.updatedAt) ||
          left.plan.rolloutId.localeCompare(right.plan.rolloutId),
      );
    },

    async listCooldowns(query) {
      if (query.assetKey) {
        const bucket = cooldownsByAsset.get(cooldownStoreKey(query.organizationId, query.assetKey));
        return bucket ? structuredClone(bucket.entries) : [];
      }
      let merged: RolloutCooldownEntry[] = [];
      for (const bucket of cooldownsByAsset.values()) {
        if (bucket.organizationId !== query.organizationId) continue;
        merged = mergeCooldowns(merged, bucket.entries);
      }
      return merged;
    },

    async saveCooldowns(query) {
      const key = cooldownStoreKey(query.organizationId, query.assetKey);
      const existing = cooldownsByAsset.get(key)?.entries ?? [];
      cooldownsByAsset.set(key, {
        organizationId: query.organizationId,
        assetKey: query.assetKey,
        entries: mergeCooldowns(existing, query.cooldowns),
      });
    },
  };
}

const defaultRolloutRepository = createInMemoryLearningRolloutRepository();

export function learningRolloutRoutes(
  { deps, authed }: RouterContext,
  options?: LearningRolloutRoutesOptions,
) {
  const repository = options?.repository ?? defaultRolloutRepository;
  const now = options?.now ?? (() => new Date().toISOString());
  const procedures = (authed as RouterContext["authed"] & RolloutAuthed).learningRollout;

  async function loadRecord(
    organizationId: string,
    rolloutId: string,
  ): Promise<StoredRolloutRecord> {
    const record = await repository.getPlan({ organizationId, rolloutId });
    if (!record) {
      throw new ClientError("NOT_FOUND", "Rollout plan was not found.", "ROLLOUT_NOT_FOUND");
    }
    return record;
  }

  return {
    learningRollout: {
      createPlan: procedures.createPlan.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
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
        await repository.savePlan({
          organizationId: access.organizationId,
          spaceId: access.spaceId,
          plan,
          baseline: input.baseline,
          candidate: input.candidate,
          approvedHistory: [input.baseline, input.candidate],
        });
        return { plan, idempotent: false };
      }),

      startCanary: procedures.startCanary.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
        const stored = await loadRecord(access.organizationId, input.rolloutId);
        const latestCooldowns = await repository.listCooldowns({
          organizationId: access.organizationId,
          assetKey: stored.plan.assetKey,
        });
        const candidate = input.candidate ?? stored.candidate;
        const result = startCanaryRollout({
          plan: {
            ...stored.plan,
            rollbackCooldowns: mergeCooldowns(stored.plan.rollbackCooldowns, latestCooldowns),
          },
          expectedRevision: input.expectedRevision,
          candidate,
          overrideCooldown: input.overrideCooldown,
          actorUserId: context.actor.userId,
          requestKey: input.requestKey,
          now: input.now ?? now(),
        });
        if (!result.idempotent) {
          await repository.savePlan({
            ...stored,
            candidate,
            approvedHistory: mergeApprovedHistory(stored.approvedHistory, [candidate]),
            plan: result.plan,
          });
        }
        return result;
      }),

      advance: procedures.advance.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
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
          await repository.savePlan({
            ...stored,
            candidate,
            approvedHistory,
            plan: result.plan,
          });
          if (result.plan.rollbackCooldowns.length > 0) {
            await repository.saveCooldowns({
              organizationId: access.organizationId,
              assetKey: result.plan.assetKey,
              cooldowns: result.plan.rollbackCooldowns,
            });
          }
        }
        return result;
      }),

      rollback: procedures.rollback.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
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
          await repository.savePlan({
            ...stored,
            approvedHistory,
            plan: result.plan,
          });
          if (result.plan.rollbackCooldowns.length > 0) {
            await repository.saveCooldowns({
              organizationId: access.organizationId,
              assetKey: result.plan.assetKey,
              cooldowns: result.plan.rollbackCooldowns,
            });
          }
        }
        return result;
      }),

      reevaluateTarget: procedures.reevaluateTarget.handler(async ({ context, input }) => {
        const access = await requireRolloutManager(deps.prisma, context.actor);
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
          await repository.savePlan({
            ...stored,
            candidate,
            plan: result.plan,
          });
        }
        return result;
      }),

      listPlans: procedures.listPlans.handler(async ({ context, input }) => {
        const access = await resolveSpaceRolloutAccess(deps.prisma, context.actor);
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
