import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type {
  Actor,
  AdvanceRolloutStageRpcInput,
  CreateRolloutPlanRpcInput,
} from "@rakazo/contracts";
import { learningRolloutRpc } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterContext } from "../routes/context.js";
import { asTenant } from "../routes/context.js";
import type { LearningRolloutPrismaClient } from "./rollout-prisma-repository.js";
import {
  createInMemoryLearningRolloutRepository,
  learningRolloutRoutes,
} from "./rollout-routes.js";

type RpcRevisionEntry = CreateRolloutPlanRpcInput["baseline"];
type RpcTargetBinding = CreateRolloutPlanRpcInput["targets"][number];
type RpcWindowMetrics = AdvanceRolloutStageRpcInput["metrics"];

const spaceOwnerActor: Actor = {
  userId: "user-owner",
  spaceId: "space-pilot",
  email: "owner@example.com",
  isDeploymentOwner: false,
};

const orgAdminActor: Actor = {
  userId: "user-org-admin",
  spaceId: "space-prod-a",
  email: "org-admin@example.com",
  isDeploymentOwner: false,
};

const regularMemberPilotActor: Actor = {
  userId: "user-member-pilot",
  spaceId: "space-pilot",
  email: "member-pilot@example.com",
  isDeploymentOwner: false,
};

const regularMemberOtherSpaceActor: Actor = {
  userId: "user-member-other",
  spaceId: "space-unrelated",
  email: "member-other@example.com",
  isDeploymentOwner: false,
};

const guestActor: Actor = {
  userId: "user-guest",
  spaceId: "space-pilot",
  email: "guest@example.com",
  isDeploymentOwner: false,
};

const outsiderActor: Actor = {
  userId: "user-outsider",
  spaceId: "space-pilot",
  email: "outsider@example.com",
  isDeploymentOwner: false,
};

const otherOrgOwnerActor: Actor = {
  userId: "user-org2-owner",
  spaceId: "space-org2",
  email: "org2-owner@example.com",
  isDeploymentOwner: false,
};

type MembershipRecord = {
  organizationId: string;
  role: string;
  member: { role: string };
} | null;

function makeRevision(
  revisionId: string,
  options: {
    topicKey?: string;
    requiredPermissions?: string[];
    baseRevisionId?: string | null;
  } = {},
): RpcRevisionEntry {
  const topicKey = options.topicKey ?? "inventory.availability";
  return {
    revisionId,
    requiredPermissions: options.requiredPermissions ?? ["inventory:read"],
    revision: {
      revisionId,
      state: "published",
      candidate: {
        kind: "skill",
        topicKey,
        title: `Inventory check ${revisionId}`,
        scope: "Manufacturing delivery promise",
        exclusions: ["Never commit delivery without manager approval"],
        sourceIds: ["src-alpha", "src-beta"],
        conflictIds: [],
        dependencyIds: ["dep-inventory"],
        counterexamples: [],
        validFrom: null,
        validUntil: null,
        reason: `Approved revision ${revisionId}`,
        baseRevisionId: options.baseRevisionId ?? null,
        independentCases: 3,
        status: "draft",
        requiresReview: true,
        contract: null,
        body: {
          inputs: ["available_qty", "frozen_qty"],
          steps: ["Read inventory", "Subtract frozen stock"],
          outputs: ["usable_qty"],
          onMissing: "Ask for inventory basis",
          tests: ["480 on-hand minus 60 frozen yields 420 usable"],
        },
      },
    },
    review: {
      revisionId,
      authorUserId: "author-1",
      reviewerUserId: "reviewer-1",
      decision: "approved",
      publishedAt: "2026-12-10T00:00:00.000Z",
      withdrawnAt: null,
    },
  };
}

function makeMetrics(
  overrides: {
    windowStartAt?: string;
    windowEndAt?: string;
    baseline?: Partial<RpcWindowMetrics["baseline"]>;
    candidate?: Partial<RpcWindowMetrics["candidate"]>;
  } = {},
): RpcWindowMetrics {
  return {
    windowStartAt: overrides.windowStartAt ?? "2026-12-13T00:00:00.000Z",
    windowEndAt: overrides.windowEndAt ?? "2026-12-13T01:00:00.000Z",
    baseline: {
      sampleCount: 30,
      successCount: 27,
      reworkCount: 3,
      timeoutCount: 1,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
      ...overrides.baseline,
    },
    candidate: {
      sampleCount: 30,
      successCount: 28,
      reworkCount: 2,
      timeoutCount: 1,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
      ...overrides.candidate,
    },
  };
}

function createHarness(options?: {
  memberships?: Record<string, MembershipRecord>;
  tenantActorOverride?: Actor | null;
  skipTenantScope?: boolean;
  now?: () => string;
  useDefaultPrismaRepository?: boolean;
  prismaRolloutClient?: LearningRolloutPrismaClient;
}) {
  const memberships: Record<string, MembershipRecord> = options?.memberships ?? {
    [`${spaceOwnerActor.spaceId}:${spaceOwnerActor.userId}`]: {
      organizationId: "org-1",
      role: "owner",
      member: { role: "member" },
    },
    [`${orgAdminActor.spaceId}:${orgAdminActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "admin" },
    },
    [`${regularMemberPilotActor.spaceId}:${regularMemberPilotActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "member" },
    },
    [`${regularMemberOtherSpaceActor.spaceId}:${regularMemberOtherSpaceActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "member" },
    },
    [`${guestActor.spaceId}:${guestActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "guest" },
    },
    [`${otherOrgOwnerActor.spaceId}:${otherOrgOwnerActor.userId}`]: {
      organizationId: "org-2",
      role: "owner",
      member: { role: "member" },
    },
  };

  const findFirst = vi.fn(
    async ({
      where,
    }: {
      where: {
        spaceId: string;
        userId: string;
      };
    }) => memberships[`${where.spaceId}:${where.userId}`] ?? null,
  );

  const deps = {
    prisma: {
      spaceMember: { findFirst },
      ...(options?.prismaRolloutClient ?? {}),
    } as unknown as PrismaClient,
  } as unknown as RouterContext["deps"];

  const repository = options?.useDefaultPrismaRepository
    ? undefined
    : createInMemoryLearningRolloutRepository();
  const os = implement(learningRolloutRpc).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    const actor = context.actor;
    if (!actor) throw new ORPCError("UNAUTHORIZED");
    if (options?.skipTenantScope) {
      return next({ context: { ...context, actor } });
    }
    const tenantActor = options?.tenantActorOverride ?? actor;
    return asTenant(tenantActor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...learningRolloutRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      {
        ...(repository ? { repository } : {}),
        now: options?.now ?? (() => "2026-12-13T00:00:00.000Z"),
      },
    ),
  });

  const clientFor = (actor: Actor | null) =>
    createRouterClient(router, {
      context: { actor },
    });

  return { clientFor, findFirst, repository };
}

async function expectClientErrorCode(
  action: Promise<unknown>,
  code: string,
  kind?: ClientError["kind"],
): Promise<ClientError> {
  try {
    await action;
  } catch (error) {
    expect(error).toBeInstanceOf(ClientError);
    const clientError = error as ClientError;
    expect(clientError.code).toBe(code);
    if (kind) {
      expect(clientError.kind).toBe(kind);
    }
    return clientError;
  }
  throw new Error(`Expected ClientError with code=${code}`);
}

describe("learningRolloutRoutes", () => {
  it("progresses through draft -> canary -> observe -> gradual -> active while honoring pin/notify/auto_compatible policies", async () => {
    const { clientFor } = createHarness();
    const ownerClient = clientFor(spaceOwnerActor);
    const adminClient = clientFor(orgAdminActor);

    const baseline = makeRevision("rev-v1");
    const candidate = makeRevision("rev-v2", { baseRevisionId: "rev-v1" });
    const targets: RpcTargetBinding[] = [
      {
        bindingId: "bind-pilot-auto",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "bind-pilot-pin",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "pin",
      },
      {
        bindingId: "bind-pilot-notify",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "notify",
      },
      {
        bindingId: "bind-prod-auto",
        spaceId: "space-prod-a",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "bind-prod-custom",
        spaceId: "space-prod-b",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
        hasLocalCustomization: true,
        localCustomizationKeys: ["prompt.override"],
      },
    ];

    const created = await ownerClient.learningRollout.createPlan({
      rolloutId: "rollout-full-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      canaryRatio: 0.25,
      gradualRatio: 0.6,
      requestKey: "req-create-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    expect(created.idempotent).toBe(false);
    expect(created.plan.stage).toBe("draft");
    expect(created.plan.revision).toBe(1);

    const replayedCreate = await ownerClient.learningRollout.createPlan({
      rolloutId: "rollout-full-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-create-1",
      now: "2026-12-13T00:00:00.000Z",
    });
    expect(replayedCreate.idempotent).toBe(true);
    expect(replayedCreate.plan.revision).toBe(1);

    const canary = await ownerClient.learningRollout.startCanary({
      rolloutId: "rollout-full-1",
      expectedRevision: 1,
      requestKey: "req-canary-1",
      now: "2026-12-13T00:05:00.000Z",
    });
    expect(canary.plan.stage).toBe("canary");
    expect(canary.plan.revision).toBe(2);

    const byBinding = (plan: typeof canary.plan, id: string) =>
      plan.targets.find((target) => target.bindingId === id);

    expect(byBinding(canary.plan, "bind-pilot-auto")).toMatchObject({
      status: "switched",
      effectiveRevisionId: "rev-v2",
    });
    expect(byBinding(canary.plan, "bind-pilot-pin")).toMatchObject({
      status: "kept_pinned",
      effectiveRevisionId: "rev-v1",
    });
    expect(byBinding(canary.plan, "bind-pilot-notify")).toMatchObject({
      status: "awaiting_confirmation",
      effectiveRevisionId: "rev-v1",
    });
    expect(byBinding(canary.plan, "bind-prod-auto")).toMatchObject({
      status: "pending_gradual",
      effectiveRevisionId: "rev-v1",
      inCanaryCohort: false,
    });

    const confirmedNotify = await adminClient.learningRollout.reevaluateTarget({
      rolloutId: "rollout-full-1",
      expectedRevision: 2,
      bindingId: "bind-pilot-notify",
      updatedBinding: { confirmedUpgrade: true },
      requestKey: "req-confirm-notify-1",
      now: "2026-12-13T00:10:00.000Z",
    });
    expect(confirmedNotify.plan.revision).toBe(3);
    expect(byBinding(confirmedNotify.plan, "bind-pilot-notify")).toMatchObject({
      status: "switched",
      effectiveRevisionId: "rev-v2",
      confirmedUpgrade: true,
    });

    // Insufficient candidate samples keep the plan in canary under observe verdict.
    const observed = await ownerClient.learningRollout.advance({
      rolloutId: "rollout-full-1",
      expectedRevision: 3,
      metrics: makeMetrics({
        candidate: { sampleCount: 5, successCount: 5, reworkCount: 0 },
      }),
      requestKey: "req-observe-1",
      now: "2026-12-13T01:00:00.000Z",
    });
    expect(observed.plan.stage).toBe("canary");
    expect(observed.plan.lastEvaluation?.verdict).toBe("observe");
    expect(observed.plan.revision).toBe(4);

    // Healthy window advances canary -> gradual.
    const gradual = await ownerClient.learningRollout.advance({
      rolloutId: "rollout-full-1",
      expectedRevision: 4,
      metrics: makeMetrics(),
      requestKey: "req-gradual-1",
      now: "2026-12-13T02:00:00.000Z",
    });
    expect(gradual.plan.stage).toBe("gradual");
    expect(gradual.plan.lastEvaluation?.verdict).toBe("advance");
    expect(gradual.plan.revision).toBe(5);

    // Second healthy window advances gradual -> active.
    const active = await adminClient.learningRollout.advance({
      rolloutId: "rollout-full-1",
      expectedRevision: 5,
      metrics: makeMetrics({
        windowStartAt: "2026-12-13T02:00:00.000Z",
        windowEndAt: "2026-12-13T03:00:00.000Z",
      }),
      requestKey: "req-active-1",
      now: "2026-12-13T03:00:00.000Z",
    });
    expect(active.plan.stage).toBe("active");
    expect(active.plan.revision).toBe(6);
    expect(byBinding(active.plan, "bind-prod-auto")).toMatchObject({
      status: "switched",
      effectiveRevisionId: "rev-v2",
    });
    expect(byBinding(active.plan, "bind-pilot-pin")).toMatchObject({
      status: "kept_pinned",
      effectiveRevisionId: "rev-v1",
    });
    expect(byBinding(active.plan, "bind-prod-custom")).toMatchObject({
      status: "blocked_local_customization",
      effectiveRevisionId: "rev-v1",
      preservedLocalCustomizationKeys: ["prompt.override"],
    });
  });

  it("auto-rolls back on degraded metrics and blocks re-promoting the bad revision during cooldown", async () => {
    const { clientFor } = createHarness();
    const ownerClient = clientFor(spaceOwnerActor);

    const baseline = makeRevision("rev-v1");
    const badCandidate = makeRevision("rev-v2-bad", { baseRevisionId: "rev-v1" });
    const targets: RpcTargetBinding[] = [
      {
        bindingId: "bind-pilot",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
        revokedPermissions: ["erp:write"],
      },
      {
        bindingId: "bind-custom",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
        hasLocalCustomization: true,
        localCustomizationKeys: ["local.threshold"],
      },
    ];

    await ownerClient.learningRollout.createPlan({
      rolloutId: "rollout-degrade-1",
      baseline,
      candidate: badCandidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-create-degrade",
      now: "2026-12-13T00:00:00.000Z",
    });

    await ownerClient.learningRollout.startCanary({
      rolloutId: "rollout-degrade-1",
      expectedRevision: 1,
      requestKey: "req-canary-degrade",
      now: "2026-12-13T00:05:00.000Z",
    });

    const rolledBack = await ownerClient.learningRollout.advance({
      rolloutId: "rollout-degrade-1",
      expectedRevision: 2,
      metrics: makeMetrics({
        candidate: {
          sampleCount: 30,
          successCount: 18,
          reworkCount: 10,
          timeoutCount: 4,
          humanInterventionCount: 6,
          consecutiveFailures: 0,
        },
      }),
      requestKey: "req-advance-degrade",
      now: "2026-12-13T01:05:00.000Z",
    });
    expect(rolledBack.plan.stage).toBe("rolled_back");
    expect(rolledBack.plan.lastEvaluation?.verdict).toBe("rollback");
    expect(rolledBack.plan.rollbackCooldowns).toHaveLength(1);
    expect(rolledBack.plan.rollbackCooldowns[0]?.revisionId).toBe("rev-v2-bad");
    const byBinding = (id: string) =>
      rolledBack.plan.targets.find((target) => target.bindingId === id);
    expect(byBinding("bind-pilot")).toMatchObject({
      effectiveRevisionId: "rev-v1",
      status: "rolled_back",
      revokedPermissionsKeptRevoked: ["erp:write"],
    });
    expect(byBinding("bind-custom")).toMatchObject({
      effectiveRevisionId: "rev-v1",
      preservedLocalCustomizationKeys: ["local.threshold"],
    });

    const listed = await ownerClient.learningRollout.listPlans({
      assetKey: "skill:inventory.availability",
      now: "2026-12-13T02:00:00.000Z",
    });
    expect(listed.activeCooldowns.map((entry) => entry.revisionId)).toEqual(["rev-v2-bad"]);

    // Re-creating a rollout with the same rolled-back revision during cooldown is blocked.
    await expectClientErrorCode(
      ownerClient.learningRollout.createPlan({
        rolloutId: "rollout-degrade-retry",
        baseline,
        candidate: badCandidate,
        targets,
        canarySpaceIds: ["space-pilot"],
        requestKey: "req-create-retry",
        now: "2026-12-13T02:00:00.000Z",
      }),
      "ROLLOUT_COOLDOWN_ACTIVE",
      "CONFLICT",
    );

    // Explicit overrideCooldown permits intentional re-attempt.
    const overridden = await ownerClient.learningRollout.createPlan({
      rolloutId: "rollout-degrade-override",
      baseline,
      candidate: badCandidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      overrideCooldown: true,
      requestKey: "req-create-override",
      now: "2026-12-13T02:00:00.000Z",
    });
    expect(overridden.plan.stage).toBe("draft");

    // Starting canary without overrideCooldown is still blocked by the active organization cooldown.
    await expectClientErrorCode(
      ownerClient.learningRollout.startCanary({
        rolloutId: "rollout-degrade-override",
        expectedRevision: 1,
        requestKey: "req-canary-blocked-by-cooldown",
        now: "2026-12-13T02:05:00.000Z",
      }),
      "ROLLOUT_COOLDOWN_ACTIVE",
      "CONFLICT",
    );

    // Once cooldown expires (> 24h default), activeCooldowns clears and normal creation succeeds.
    const afterCooldown = await ownerClient.learningRollout.listPlans({
      assetKey: "skill:inventory.availability",
      now: "2026-12-15T00:00:00.000Z",
    });
    expect(afterCooldown.activeCooldowns).toEqual([]);
  });

  it("supports manual rollback without restoring revoked permissions or overwriting local customizations, and rejects stale expectedRevision", async () => {
    const { clientFor } = createHarness();
    const ownerClient = clientFor(spaceOwnerActor);

    const baseline = makeRevision("rev-v1");
    const candidate = makeRevision("rev-v2", { baseRevisionId: "rev-v1" });
    const targets: RpcTargetBinding[] = [
      {
        bindingId: "bind-pilot",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
        revokedPermissions: ["finance:export"],
      },
      {
        bindingId: "bind-local",
        spaceId: "space-pilot",
        currentRevisionId: "rev-v1",
        policy: "auto_compatible",
        hasLocalCustomization: true,
        localCustomizationKeys: ["workflow.custom_step"],
      },
    ];

    await ownerClient.learningRollout.createPlan({
      rolloutId: "rollout-manual-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-create-manual",
      now: "2026-12-13T00:00:00.000Z",
    });

    await ownerClient.learningRollout.startCanary({
      rolloutId: "rollout-manual-1",
      expectedRevision: 1,
      requestKey: "req-canary-manual",
      now: "2026-12-13T00:05:00.000Z",
    });

    // Stale expectedRevision (1 instead of 2) triggers optimistic concurrency conflict.
    await expectClientErrorCode(
      ownerClient.learningRollout.rollback({
        rolloutId: "rollout-manual-1",
        expectedRevision: 1,
        reason: "Stale client attempt",
        requestKey: "req-rollback-stale",
        now: "2026-12-13T00:10:00.000Z",
      }),
      "STALE_ROLLOUT_REVISION",
      "CONFLICT",
    );

    const manualRollback = await ownerClient.learningRollout.rollback({
      rolloutId: "rollout-manual-1",
      expectedRevision: 2,
      targetRevisionId: "rev-v1",
      reason: "Operator manual rollback after customer alert",
      requestKey: "req-rollback-manual",
      now: "2026-12-13T00:15:00.000Z",
    });
    expect(manualRollback.plan.stage).toBe("rolled_back");
    expect(manualRollback.plan.revision).toBe(3);
    const byBinding = (id: string) =>
      manualRollback.plan.targets.find((target) => target.bindingId === id);
    expect(byBinding("bind-pilot")).toMatchObject({
      effectiveRevisionId: "rev-v1",
      status: "rolled_back",
      revokedPermissionsKeptRevoked: ["finance:export"],
    });
    expect(byBinding("bind-local")).toMatchObject({
      effectiveRevisionId: "rev-v1",
      preservedLocalCustomizationKeys: ["workflow.custom_step"],
    });
    expect(manualRollback.plan.rollbackCooldowns[0]?.revisionId).toBe("rev-v2");

    // Duplicate requestKey replays idempotently.
    const replayedRollback = await ownerClient.learningRollout.rollback({
      rolloutId: "rollout-manual-1",
      expectedRevision: 2,
      targetRevisionId: "rev-v1",
      reason: "Operator manual rollback after customer alert",
      requestKey: "req-rollback-manual",
      now: "2026-12-13T00:16:00.000Z",
    });
    expect(replayedRollback.idempotent).toBe(true);
    expect(replayedRollback.plan.revision).toBe(3);
  });

  it("enforces space/org manager authorization, member read-only visibility, guest/outsider rejection, and tenant isolation", async () => {
    const { clientFor } = createHarness();
    const ownerClient = clientFor(spaceOwnerActor);
    const pilotMemberClient = clientFor(regularMemberPilotActor);
    const otherSpaceMemberClient = clientFor(regularMemberOtherSpaceActor);
    const guestClient = clientFor(guestActor);
    const outsiderClient = clientFor(outsiderActor);
    const otherOrgClient = clientFor(otherOrgOwnerActor);
    const unauthedClient = clientFor(null);

    const baseline = makeRevision("rev-v1");
    const candidate = makeRevision("rev-v2", { baseRevisionId: "rev-v1" });
    const createPayload = {
      rolloutId: "rollout-auth-1",
      baseline,
      candidate,
      targets: [
        {
          bindingId: "bind-pilot",
          spaceId: "space-pilot",
          currentRevisionId: "rev-v1",
          policy: "auto_compatible" as const,
        },
      ],
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-auth-create",
      now: "2026-12-13T00:00:00.000Z",
    };

    // Unauthenticated rejected.
    await expect(unauthedClient.learningRollout.listPlans({})).rejects.toBeInstanceOf(ORPCError);

    // Regular member cannot write.
    await expectClientErrorCode(
      pilotMemberClient.learningRollout.createPlan(createPayload),
      "LEARNING_ROLLOUT_MANAGER_REQUIRED",
      "FORBIDDEN",
    );

    // Guest and outsider rejected on both write and read.
    await expectClientErrorCode(
      guestClient.learningRollout.createPlan(createPayload),
      "LEARNING_ROLLOUT_FORBIDDEN",
      "FORBIDDEN",
    );
    await expectClientErrorCode(
      guestClient.learningRollout.listPlans({}),
      "LEARNING_ROLLOUT_FORBIDDEN",
      "FORBIDDEN",
    );
    await expectClientErrorCode(
      outsiderClient.learningRollout.createPlan(createPayload),
      "SPACE_MEMBERSHIP_REQUIRED",
      "FORBIDDEN",
    );
    await expectClientErrorCode(
      outsiderClient.learningRollout.listPlans({}),
      "SPACE_MEMBERSHIP_REQUIRED",
      "FORBIDDEN",
    );

    // Space owner creates the rollout.
    await ownerClient.learningRollout.createPlan(createPayload);

    // Regular member in space-pilot can read plans affecting space-pilot, but cannot start canary.
    const memberList = await pilotMemberClient.learningRollout.listPlans({});
    expect(memberList.plans.map((plan) => plan.rolloutId)).toEqual(["rollout-auth-1"]);
    await expectClientErrorCode(
      pilotMemberClient.learningRollout.startCanary({
        rolloutId: "rollout-auth-1",
        expectedRevision: 1,
        requestKey: "req-member-canary",
      }),
      "LEARNING_ROLLOUT_MANAGER_REQUIRED",
      "FORBIDDEN",
    );

    // Regular member in an unrelated space in the same org does not see space-pilot's plan.
    const unrelatedMemberList = await otherSpaceMemberClient.learningRollout.listPlans({});
    expect(unrelatedMemberList.plans).toEqual([]);

    // Owner in another organization cannot see or modify org-1's plan.
    const otherOrgList = await otherOrgClient.learningRollout.listPlans({});
    expect(otherOrgList.plans).toEqual([]);
    await expectClientErrorCode(
      otherOrgClient.learningRollout.startCanary({
        rolloutId: "rollout-auth-1",
        expectedRevision: 1,
        requestKey: "req-cross-org",
      }),
      "ROLLOUT_NOT_FOUND",
      "NOT_FOUND",
    );

    // Tenant scope mismatch throws IsolationError.
    const mismatchedHarness = createHarness({ tenantActorOverride: orgAdminActor });
    await expect(
      mismatchedHarness.clientFor(spaceOwnerActor).learningRollout.listPlans({}),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("lazily wires Prisma persistence by default, survives simulated restart with cooldowns, and replays requestKeys idempotently", async () => {
    type PlanRow = {
      id: string;
      organizationId: string;
      spaceId: string;
      assetKey: string;
      stage: string;
      record: unknown;
      requestKeys: unknown;
      createdAt: Date;
      updatedAt: Date;
    };
    type CooldownRow = {
      organizationId: string;
      assetKey: string;
      cooldowns: unknown;
      updatedAt: Date;
    };
    const plans = new Map<string, PlanRow>();
    const cooldowns = new Map<string, CooldownRow>();
    const cooldownKey = (orgId: string, assetKey: string) => JSON.stringify([orgId, assetKey]);
    let planAccessCount = 0;

    const buildPrismaRolloutClient = (): LearningRolloutPrismaClient => {
      const tx = {
        learningRolloutPlan: {
          async findUnique({ where }: { where: { id: string } }) {
            planAccessCount += 1;
            const row = plans.get(where.id);
            return row ? structuredClone(row) : null;
          },
          async findFirst({ where }: { where: { id: string; organizationId: string } }) {
            planAccessCount += 1;
            const row = plans.get(where.id);
            if (!row || row.organizationId !== where.organizationId) return null;
            return structuredClone(row);
          },
          async findMany({
            where,
          }: {
            where: { organizationId: string; assetKey?: string; stage?: string };
          }) {
            planAccessCount += 1;
            const result: PlanRow[] = [];
            for (const row of plans.values()) {
              if (row.organizationId !== where.organizationId) continue;
              if (where.assetKey && row.assetKey !== where.assetKey) continue;
              if (where.stage && row.stage !== where.stage) continue;
              result.push(structuredClone(row));
            }
            return result;
          },
          async upsert({
            where,
            create,
            update,
          }: {
            where: { id: string };
            create: Omit<PlanRow, "createdAt" | "updatedAt"> & {
              createdAt?: Date;
              updatedAt?: Date;
            };
            update: Pick<PlanRow, "spaceId" | "assetKey" | "stage" | "record" | "requestKeys"> & {
              updatedAt?: Date;
            };
          }) {
            planAccessCount += 1;
            const existing = plans.get(where.id);
            const next: PlanRow = existing
              ? {
                  ...existing,
                  ...update,
                  record: structuredClone(update.record),
                  requestKeys: structuredClone(update.requestKeys),
                  updatedAt: update.updatedAt ?? new Date(),
                }
              : {
                  ...create,
                  record: structuredClone(create.record),
                  requestKeys: structuredClone(create.requestKeys),
                  createdAt: create.createdAt ?? new Date(),
                  updatedAt: create.updatedAt ?? new Date(),
                };
            plans.set(where.id, next);
            return structuredClone(next);
          },
        },
        learningRolloutCooldown: {
          async findUnique({
            where,
          }: {
            where: { organizationId_assetKey: { organizationId: string; assetKey: string } };
          }) {
            const row = cooldowns.get(
              cooldownKey(
                where.organizationId_assetKey.organizationId,
                where.organizationId_assetKey.assetKey,
              ),
            );
            return row ? structuredClone(row) : null;
          },
          async findMany({ where }: { where: { organizationId: string } }) {
            const result: CooldownRow[] = [];
            for (const row of cooldowns.values()) {
              if (row.organizationId !== where.organizationId) continue;
              result.push(structuredClone(row));
            }
            return result;
          },
          async upsert({
            where,
            create,
            update,
          }: {
            where: { organizationId_assetKey: { organizationId: string; assetKey: string } };
            create: Omit<CooldownRow, "updatedAt"> & { updatedAt?: Date };
            update: Pick<CooldownRow, "cooldowns"> & { updatedAt?: Date };
          }) {
            const key = cooldownKey(
              where.organizationId_assetKey.organizationId,
              where.organizationId_assetKey.assetKey,
            );
            const existing = cooldowns.get(key);
            const next: CooldownRow = existing
              ? {
                  ...existing,
                  cooldowns: structuredClone(update.cooldowns),
                  updatedAt: update.updatedAt ?? new Date(),
                }
              : {
                  ...create,
                  cooldowns: structuredClone(create.cooldowns),
                  updatedAt: create.updatedAt ?? new Date(),
                };
            cooldowns.set(key, next);
            return structuredClone(next);
          },
        },
      };
      return {
        ...tx,
        async $transaction<T>(fn: (inner: typeof tx) => Promise<T>): Promise<T> {
          return fn(tx);
        },
      };
    };

    // Constructing routes does not touch Prisma eagerly.
    const firstProcess = createHarness({
      useDefaultPrismaRepository: true,
      prismaRolloutClient: buildPrismaRolloutClient(),
    });
    expect(planAccessCount).toBe(0);

    const ownerBeforeRestart = firstProcess.clientFor(spaceOwnerActor);
    const baseline = makeRevision("rev-persist-v1");
    const candidate = makeRevision("rev-persist-v2", { baseRevisionId: "rev-persist-v1" });
    const targets: RpcTargetBinding[] = [
      {
        bindingId: "bind-persist-pilot",
        spaceId: "space-pilot",
        currentRevisionId: "rev-persist-v1",
        policy: "auto_compatible",
      },
      {
        bindingId: "bind-persist-pin",
        spaceId: "space-pilot",
        currentRevisionId: "rev-persist-v1",
        policy: "pin",
      },
    ];

    await ownerBeforeRestart.learningRollout.createPlan({
      rolloutId: "rollout-restart-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-restart-create",
      now: "2026-12-13T00:00:00.000Z",
    });
    await ownerBeforeRestart.learningRollout.startCanary({
      rolloutId: "rollout-restart-1",
      expectedRevision: 1,
      requestKey: "req-restart-canary",
      now: "2026-12-13T00:05:00.000Z",
    });
    const rolledBack = await ownerBeforeRestart.learningRollout.rollback({
      rolloutId: "rollout-restart-1",
      expectedRevision: 2,
      targetRevisionId: "rev-persist-v1",
      reason: "Manual rollback prior to restart",
      requestKey: "req-restart-rollback",
      now: "2026-12-13T00:10:00.000Z",
    });
    expect(rolledBack.plan.stage).toBe("rolled_back");
    expect(rolledBack.plan.revision).toBe(3);

    // Simulate a fresh server process with a new route tree and Prisma client backed by the same DB.
    const restartedProcess = createHarness({
      useDefaultPrismaRepository: true,
      prismaRolloutClient: buildPrismaRolloutClient(),
    });
    const ownerAfterRestart = restartedProcess.clientFor(spaceOwnerActor);

    const listed = await ownerAfterRestart.learningRollout.listPlans({
      assetKey: "skill:inventory.availability",
      stage: "rolled_back",
      now: "2026-12-13T01:00:00.000Z",
    });
    expect(listed.plans.map((plan) => plan.rolloutId)).toEqual(["rollout-restart-1"]);
    expect(listed.activeCooldowns.map((entry) => entry.revisionId)).toEqual(["rev-persist-v2"]);

    const filteredEmpty = await ownerAfterRestart.learningRollout.listPlans({
      assetKey: "skill:inventory.availability",
      stage: "canary",
      now: "2026-12-13T01:00:00.000Z",
    });
    expect(filteredEmpty.plans).toEqual([]);

    // Replaying previously committed requestKeys after restart returns idempotent results without mutation.
    const replayedCreate = await ownerAfterRestart.learningRollout.createPlan({
      rolloutId: "rollout-restart-1",
      baseline,
      candidate,
      targets,
      canarySpaceIds: ["space-pilot"],
      requestKey: "req-restart-create",
      now: "2026-12-13T01:05:00.000Z",
    });
    expect(replayedCreate.idempotent).toBe(true);
    expect(replayedCreate.plan.revision).toBe(3);

    const replayedRollback = await ownerAfterRestart.learningRollout.rollback({
      rolloutId: "rollout-restart-1",
      expectedRevision: 2,
      targetRevisionId: "rev-persist-v1",
      reason: "Manual rollback prior to restart",
      requestKey: "req-restart-rollback",
      now: "2026-12-13T01:06:00.000Z",
    });
    expect(replayedRollback.idempotent).toBe(true);
    expect(replayedRollback.plan.revision).toBe(3);
    expect(replayedRollback.plan.history).toHaveLength(rolledBack.plan.history.length);

    // Persisted cooldown continues to block re-promoting the rolled-back revision after restart.
    await expectClientErrorCode(
      ownerAfterRestart.learningRollout.createPlan({
        rolloutId: "rollout-restart-retry",
        baseline,
        candidate,
        targets,
        canarySpaceIds: ["space-pilot"],
        requestKey: "req-restart-retry",
        now: "2026-12-13T01:10:00.000Z",
      }),
      "ROLLOUT_COOLDOWN_ACTIVE",
      "CONFLICT",
    );
  });
});
