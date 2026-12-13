import type { ApprovedRevisionEntry, RolloutCooldownEntry } from "@rakazo/core";
import { ClientError, createRolloutPlan, rollbackRollout, startCanaryRollout } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type {
  LearningRolloutPrismaClient,
  StoredRolloutRecord,
} from "./rollout-prisma-repository.js";
import { createPrismaLearningRolloutRepository } from "./rollout-prisma-repository.js";

interface FakePlanRow {
  id: string;
  organizationId: string;
  spaceId: string;
  assetKey: string;
  stage: string;
  record: unknown;
  requestKeys: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeCooldownRow {
  organizationId: string;
  assetKey: string;
  cooldowns: unknown;
  updatedAt: Date;
}

function createFakeRolloutDatabase() {
  const plans = new Map<string, FakePlanRow>();
  const cooldowns = new Map<string, FakeCooldownRow>();
  let txCount = 0;

  const cooldownKey = (organizationId: string, assetKey: string) =>
    JSON.stringify([organizationId, assetKey]);

  function makeClient(): LearningRolloutPrismaClient {
    const buildTx = (
      planStore: Map<string, FakePlanRow>,
      cooldownStore: Map<string, FakeCooldownRow>,
    ) => ({
      learningRolloutPlan: {
        async findUnique({ where }: { where: { id: string } }) {
          const row = planStore.get(where.id);
          return row ? structuredClone(row) : null;
        },
        async findFirst({ where }: { where: { id: string; organizationId: string } }) {
          const row = planStore.get(where.id);
          if (!row || row.organizationId !== where.organizationId) return null;
          return structuredClone(row);
        },
        async findMany({
          where,
        }: {
          where: { organizationId: string; assetKey?: string; stage?: string };
        }) {
          const matched: FakePlanRow[] = [];
          for (const row of planStore.values()) {
            if (row.organizationId !== where.organizationId) continue;
            if (where.assetKey && row.assetKey !== where.assetKey) continue;
            if (where.stage && row.stage !== where.stage) continue;
            matched.push(structuredClone(row));
          }
          return matched;
        },
        async upsert({
          where,
          create,
          update,
        }: {
          where: { id: string };
          create: {
            id: string;
            organizationId: string;
            spaceId: string;
            assetKey: string;
            stage: string;
            record: unknown;
            requestKeys: unknown;
            createdAt?: Date;
            updatedAt?: Date;
          };
          update: {
            spaceId: string;
            assetKey: string;
            stage: string;
            record: unknown;
            requestKeys: unknown;
            updatedAt?: Date;
          };
        }) {
          const existing = planStore.get(where.id);
          const next: FakePlanRow = existing
            ? {
                ...existing,
                spaceId: update.spaceId,
                assetKey: update.assetKey,
                stage: update.stage,
                record: structuredClone(update.record),
                requestKeys: structuredClone(update.requestKeys),
                updatedAt: update.updatedAt ?? new Date(),
              }
            : {
                id: create.id,
                organizationId: create.organizationId,
                spaceId: create.spaceId,
                assetKey: create.assetKey,
                stage: create.stage,
                record: structuredClone(create.record),
                requestKeys: structuredClone(create.requestKeys),
                createdAt: create.createdAt ?? new Date(),
                updatedAt: create.updatedAt ?? new Date(),
              };
          planStore.set(where.id, next);
          return structuredClone(next);
        },
      },
      learningRolloutCooldown: {
        async findUnique({
          where,
        }: {
          where: { organizationId_assetKey: { organizationId: string; assetKey: string } };
        }) {
          const row = cooldownStore.get(
            cooldownKey(
              where.organizationId_assetKey.organizationId,
              where.organizationId_assetKey.assetKey,
            ),
          );
          return row ? structuredClone(row) : null;
        },
        async findMany({ where }: { where: { organizationId: string } }) {
          const matched: FakeCooldownRow[] = [];
          for (const row of cooldownStore.values()) {
            if (row.organizationId !== where.organizationId) continue;
            matched.push(structuredClone(row));
          }
          return matched;
        },
        async upsert({
          where,
          create,
          update,
        }: {
          where: { organizationId_assetKey: { organizationId: string; assetKey: string } };
          create: {
            organizationId: string;
            assetKey: string;
            cooldowns: unknown;
            updatedAt?: Date;
          };
          update: {
            cooldowns: unknown;
            updatedAt?: Date;
          };
        }) {
          const key = cooldownKey(
            where.organizationId_assetKey.organizationId,
            where.organizationId_assetKey.assetKey,
          );
          const existing = cooldownStore.get(key);
          const next: FakeCooldownRow = existing
            ? {
                ...existing,
                cooldowns: structuredClone(update.cooldowns),
                updatedAt: update.updatedAt ?? new Date(),
              }
            : {
                organizationId: create.organizationId,
                assetKey: create.assetKey,
                cooldowns: structuredClone(create.cooldowns),
                updatedAt: create.updatedAt ?? new Date(),
              };
          cooldownStore.set(key, next);
          return structuredClone(next);
        },
      },
    });

    const root = buildTx(plans, cooldowns);
    return {
      ...root,
      async $transaction<T>(fn: (tx: typeof root) => Promise<T>): Promise<T> {
        txCount += 1;
        const stagedPlans = new Map(
          [...plans.entries()].map(([k, v]) => [k, structuredClone(v)] as const),
        );
        const stagedCooldowns = new Map(
          [...cooldowns.entries()].map(([k, v]) => [k, structuredClone(v)] as const),
        );
        const result = await fn(buildTx(stagedPlans, stagedCooldowns));
        plans.clear();
        for (const [k, v] of stagedPlans.entries()) plans.set(k, v);
        cooldowns.clear();
        for (const [k, v] of stagedCooldowns.entries()) cooldowns.set(k, v);
        return result;
      },
    };
  }

  return {
    makeClient,
    plans,
    cooldowns,
    getTxCount: () => txCount,
  };
}

function makeRevision(
  revisionId: string,
  topicKey = "inventory.availability",
): ApprovedRevisionEntry {
  return {
    revisionId,
    requiredPermissions: ["inventory:read"],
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
        baseRevisionId: null,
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
      authorUserId: "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY",
      reviewerUserId: "25mV0UIX5NlRnDRkfUoArQZGzXG3kXxo",
      decision: "approved",
      publishedAt: "2026-12-10T00:00:00.000Z",
      withdrawnAt: null,
    },
  };
}

function makeStoredRecord(params: {
  rolloutId: string;
  organizationId?: string;
  spaceId?: string;
  topicKey?: string;
  requestKey?: string;
  now?: string;
}): StoredRolloutRecord {
  const baseline = makeRevision(`${params.rolloutId}-v1`, params.topicKey);
  const candidate = makeRevision(`${params.rolloutId}-v2`, params.topicKey);
  const plan = createRolloutPlan({
    rolloutId: params.rolloutId,
    baseline,
    candidate,
    targets: [
      {
        bindingId: `bind-${params.rolloutId}`,
        spaceId: params.spaceId ?? "space-pilot",
        currentRevisionId: baseline.revisionId,
        policy: "auto_compatible",
      },
    ],
    canarySpaceIds: [params.spaceId ?? "space-pilot"],
    requestKey: params.requestKey ?? `req-create-${params.rolloutId}`,
    now: params.now ?? "2026-12-13T00:00:00.000Z",
  });
  return {
    organizationId: params.organizationId ?? "org-1",
    spaceId: params.spaceId ?? "space-pilot",
    plan,
    baseline,
    candidate,
    approvedHistory: [baseline, candidate],
  };
}

describe("createPrismaLearningRolloutRepository", () => {
  it("persists plans and cooldowns across repository instances (simulated process restart) and replays requestKeys idempotently inside a transaction", async () => {
    const db = createFakeRolloutDatabase();
    const repoBeforeRestart = createPrismaLearningRolloutRepository(db.makeClient());

    const initial = makeStoredRecord({
      rolloutId: "rollout-persist-1",
      requestKey: "req-create-1",
      now: "2026-12-13T00:00:00.000Z",
    });

    const created = await repoBeforeRestart.savePlan(initial, { requestKey: "req-create-1" });
    expect(created.idempotent).toBe(false);
    expect(db.getTxCount()).toBe(1);

    const canary = startCanaryRollout({
      plan: created.record.plan,
      expectedRevision: 1,
      candidate: initial.candidate,
      requestKey: "req-canary-1",
      now: "2026-12-13T00:05:00.000Z",
    });
    const savedCanary = await repoBeforeRestart.savePlan(
      { ...created.record, plan: canary.plan },
      { requestKey: "req-canary-1", expectedRevision: 1 },
    );
    expect(savedCanary.idempotent).toBe(false);
    expect(savedCanary.record.plan.revision).toBe(2);

    const rolledBack = rollbackRollout({
      plan: savedCanary.record.plan,
      expectedRevision: 2,
      approvedHistory: initial.approvedHistory,
      targetRevisionId: initial.baseline.revisionId,
      reason: "Operator rollback before restart",
      requestKey: "req-rollback-1",
      now: "2026-12-13T00:10:00.000Z",
    });
    const savedRollback = await repoBeforeRestart.savePlan(
      { ...savedCanary.record, plan: rolledBack.plan },
      { requestKey: "req-rollback-1", expectedRevision: 2 },
    );
    expect(savedRollback.idempotent).toBe(false);
    await repoBeforeRestart.saveCooldowns({
      organizationId: "org-1",
      assetKey: rolledBack.plan.assetKey,
      cooldowns: rolledBack.plan.rollbackCooldowns,
    });

    // Recreate repository with a fresh Prisma client backed by the same DB tables (simulated restart).
    const repoAfterRestart = createPrismaLearningRolloutRepository(db.makeClient());

    const loaded = await repoAfterRestart.getPlan({
      organizationId: "org-1",
      rolloutId: "rollout-persist-1",
    });
    expect(loaded).not.toBeNull();
    expect(loaded?.plan.stage).toBe("rolled_back");
    expect(loaded?.plan.revision).toBe(3);
    expect(loaded?.plan.processedRequestKeys).toEqual([
      "req-create-1",
      "req-canary-1",
      "req-rollback-1",
    ]);

    // Replaying an already-processed requestKey after restart is idempotent without mutating DB state.
    const replayedCreate = await repoAfterRestart.savePlan(initial, { requestKey: "req-create-1" });
    expect(replayedCreate.idempotent).toBe(true);
    expect(replayedCreate.record.plan.revision).toBe(3);
    expect(replayedCreate.record.plan.stage).toBe("rolled_back");

    const replayedRollback = await repoAfterRestart.savePlan(
      { ...savedCanary.record, plan: rolledBack.plan },
      { requestKey: "req-rollback-1", expectedRevision: 2 },
    );
    expect(replayedRollback.idempotent).toBe(true);
    expect(replayedRollback.record.plan.revision).toBe(3);

    // Cooldowns also survive restart and can be read by assetKey or org-wide.
    const assetCooldowns = await repoAfterRestart.listCooldowns({
      organizationId: "org-1",
      assetKey: rolledBack.plan.assetKey,
    });
    expect(assetCooldowns.map((entry) => entry.revisionId)).toEqual([initial.candidate.revisionId]);
    const orgCooldowns = await repoAfterRestart.listCooldowns({ organizationId: "org-1" });
    expect(orgCooldowns.map((entry) => entry.revisionId)).toEqual([initial.candidate.revisionId]);
  });

  it("enforces optimistic concurrency, prevents duplicate rolloutId creation and cross-org overwrites, and filters/sorts listPlans", async () => {
    const db = createFakeRolloutDatabase();
    const repo = createPrismaLearningRolloutRepository(db.makeClient());

    const planA = makeStoredRecord({
      rolloutId: "rollout-a",
      organizationId: "org-1",
      topicKey: "inventory.availability",
      requestKey: "req-a-1",
      now: "2026-12-13T01:00:00.000Z",
    });
    const planB = makeStoredRecord({
      rolloutId: "rollout-b",
      organizationId: "org-1",
      topicKey: "shipping.eta",
      requestKey: "req-b-1",
      now: "2026-12-13T02:00:00.000Z",
    });
    const planOtherOrg = makeStoredRecord({
      rolloutId: "rollout-org2",
      organizationId: "org-2",
      topicKey: "inventory.availability",
      requestKey: "req-org2-1",
      now: "2026-12-13T03:00:00.000Z",
    });

    await repo.savePlan(planA, { requestKey: "req-a-1" });
    await repo.savePlan(planB, { requestKey: "req-b-1" });
    await repo.savePlan(planOtherOrg, { requestKey: "req-org2-1" });

    // Advance planB to canary so stage filtering can be verified.
    const planBCanary = startCanaryRollout({
      plan: planB.plan,
      expectedRevision: 1,
      candidate: planB.candidate,
      requestKey: "req-b-canary",
      now: "2026-12-13T02:30:00.000Z",
    });
    await repo.savePlan(
      { ...planB, plan: planBCanary.plan },
      { requestKey: "req-b-canary", expectedRevision: 1 },
    );

    // Duplicate rolloutId with a different requestKey is rejected.
    await expect(repo.savePlan(planA, { requestKey: "req-a-duplicate" })).rejects.toMatchObject({
      code: "ROLLOUT_ALREADY_EXISTS",
      kind: "CONFLICT",
    });

    // Cross-org creation using an existing rolloutId is rejected without leaking or overwriting.
    const crossOrgCollision = makeStoredRecord({
      rolloutId: "rollout-a",
      organizationId: "org-2",
      requestKey: "req-cross-org",
    });
    await expect(
      repo.savePlan(crossOrgCollision, { requestKey: "req-cross-org" }),
    ).rejects.toMatchObject({
      code: "ROLLOUT_ALREADY_EXISTS",
      kind: "CONFLICT",
    });
    expect(await repo.getPlan({ organizationId: "org-2", rolloutId: "rollout-a" })).toBeNull();

    // Stale expectedRevision is rejected inside the transaction.
    await expect(
      repo.savePlan(
        { ...planB, plan: { ...planBCanary.plan, revision: 3 } },
        { requestKey: "req-b-stale", expectedRevision: 1 },
      ),
    ).rejects.toMatchObject({
      code: "STALE_ROLLOUT_REVISION",
      kind: "CONFLICT",
    });

    // listPlans sorts by updatedAt DESC, rolloutId ASC and applies optional filters.
    const allOrg1 = await repo.listPlans({ organizationId: "org-1" });
    expect(allOrg1.map((item) => item.plan.rolloutId)).toEqual(["rollout-b", "rollout-a"]);

    const byAsset = await repo.listPlans({
      organizationId: "org-1",
      assetKey: "skill:inventory.availability",
    });
    expect(byAsset.map((item) => item.plan.rolloutId)).toEqual(["rollout-a"]);

    const byStage = await repo.listPlans({
      organizationId: "org-1",
      stage: "canary",
    });
    expect(byStage.map((item) => item.plan.rolloutId)).toEqual(["rollout-b"]);
  });

  it("merges cooldowns by keeping the later cooldownUntil and rejects unavailable Prisma models", async () => {
    const db = createFakeRolloutDatabase();
    const repo = createPrismaLearningRolloutRepository(db.makeClient());

    const earlier: RolloutCooldownEntry = {
      revisionId: "rev-bad-1",
      rolledBackAt: "2026-12-13T00:00:00.000Z",
      cooldownUntil: "2026-12-14T00:00:00.000Z",
      reasons: ["manual_rollback"],
      reasonSummary: "First rollback",
    };
    const later: RolloutCooldownEntry = {
      ...earlier,
      cooldownUntil: "2026-12-15T00:00:00.000Z",
      reasonSummary: "Extended cooldown",
    };
    const second: RolloutCooldownEntry = {
      revisionId: "rev-bad-0",
      rolledBackAt: "2026-12-13T01:00:00.000Z",
      cooldownUntil: "2026-12-14T01:00:00.000Z",
      reasons: ["safety_signal"],
      reasonSummary: "Safety rollback",
    };

    await repo.saveCooldowns({
      organizationId: "org-1",
      assetKey: "skill:inventory.availability",
      cooldowns: [earlier],
    });
    await repo.saveCooldowns({
      organizationId: "org-1",
      assetKey: "skill:inventory.availability",
      cooldowns: [later, second],
    });

    const loaded = await repo.listCooldowns({
      organizationId: "org-1",
      assetKey: "skill:inventory.availability",
    });
    expect(loaded.map((entry) => entry.revisionId)).toEqual(["rev-bad-0", "rev-bad-1"]);
    expect(loaded[1]?.cooldownUntil).toBe("2026-12-15T00:00:00.000Z");

    const incompleteRepo = createPrismaLearningRolloutRepository({
      spaceMember: { findFirst: vi.fn() },
    } as unknown as LearningRolloutPrismaClient);
    await expect(
      incompleteRepo.getPlan({ organizationId: "org-1", rolloutId: "rollout-missing" }),
    ).rejects.toBeInstanceOf(ClientError);
  });
});
