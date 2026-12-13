import type {
  ApprovedRevisionEntry,
  EvolutionRolloutPlan,
  RolloutCooldownEntry,
  RolloutStage,
} from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readJsonColumn, withTransactionRetry } from "@rakazo/db";
import { z } from "zod";

export interface StoredRolloutRecord {
  organizationId: string;
  spaceId: string;
  plan: EvolutionRolloutPlan;
  baseline: ApprovedRevisionEntry;
  candidate: ApprovedRevisionEntry;
  approvedHistory: ApprovedRevisionEntry[];
}

interface SaveRolloutPlanOptions {
  requestKey?: string;
  expectedRevision?: number;
}

interface SaveRolloutPlanResult {
  record: StoredRolloutRecord;
  idempotent: boolean;
}

export interface LearningRolloutRepository {
  getPlan(query: {
    organizationId: string;
    rolloutId: string;
  }): Promise<StoredRolloutRecord | null>;
  savePlan(
    record: StoredRolloutRecord,
    options?: SaveRolloutPlanOptions,
  ): Promise<SaveRolloutPlanResult>;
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

interface LearningRolloutPlanRow {
  id: string;
  organizationId: string;
  spaceId: string | null;
  assetKey: string;
  stage: string;
  record: unknown;
  requestKeys: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface LearningRolloutCooldownRow {
  organizationId: string;
  assetKey: string;
  cooldowns: unknown;
  updatedAt: Date;
}

interface LearningRolloutPlanDelegate {
  findUnique(args: { where: { id: string } }): Promise<LearningRolloutPlanRow | null>;
  findFirst(args: {
    where: { id: string; organizationId: string };
  }): Promise<LearningRolloutPlanRow | null>;
  findMany(args: {
    where: { organizationId: string; assetKey?: string; stage?: string };
  }): Promise<LearningRolloutPlanRow[]>;
  upsert(args: {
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
  }): Promise<LearningRolloutPlanRow>;
}

interface LearningRolloutCooldownDelegate {
  findUnique(args: {
    where: { organizationId_assetKey: { organizationId: string; assetKey: string } };
  }): Promise<LearningRolloutCooldownRow | null>;
  findMany(args: { where: { organizationId: string } }): Promise<LearningRolloutCooldownRow[]>;
  upsert(args: {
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
  }): Promise<LearningRolloutCooldownRow>;
}

interface LearningRolloutPrismaTx {
  learningRolloutPlan: LearningRolloutPlanDelegate;
  learningRolloutCooldown: LearningRolloutCooldownDelegate;
}

export interface LearningRolloutPrismaClient extends LearningRolloutPrismaTx {
  $transaction?: <T>(fn: (tx: LearningRolloutPrismaTx) => Promise<T>) => Promise<T>;
}

export function mergeRolloutCooldowns(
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

export function mergeRolloutRequestKeys(
  ...groups: readonly (readonly string[] | undefined)[]
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const group of groups) {
    if (!group) continue;
    for (const key of group) {
      if (typeof key !== "string" || key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      ordered.push(key);
    }
  }
  return ordered;
}

export function sortStoredRolloutRecords(
  records: readonly StoredRolloutRecord[],
): StoredRolloutRecord[] {
  return [...records].sort(
    (left, right) =>
      right.plan.updatedAt.localeCompare(left.plan.updatedAt) ||
      left.plan.rolloutId.localeCompare(right.plan.rolloutId),
  );
}

const requestKeysColumnSchema = z.array(z.string().min(1));

const rolloutCooldownEntrySchema: z.ZodType<RolloutCooldownEntry> = z.object({
  revisionId: z.string().min(1),
  rolledBackAt: z.string().min(1),
  cooldownUntil: z.string().min(1),
  reasons: z.array(
    z.enum([
      "safety_signal",
      "consecutive_failures",
      "success_rate_degraded",
      "rework_rate_degraded",
      "intervention_rate_degraded",
      "manual_rollback",
    ]),
  ),
  reasonSummary: z.string(),
});

const rolloutCooldownsColumnSchema = z.array(rolloutCooldownEntrySchema);

function isStoredRolloutRecordShape(value: unknown): value is StoredRolloutRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.organizationId !== "string" || typeof candidate.spaceId !== "string") {
    return false;
  }
  const plan = candidate.plan;
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return false;
  const planObj = plan as Record<string, unknown>;
  return (
    typeof planObj.rolloutId === "string" &&
    typeof planObj.assetKey === "string" &&
    typeof planObj.revision === "number" &&
    typeof planObj.stage === "string" &&
    Array.isArray(planObj.processedRequestKeys) &&
    typeof candidate.baseline === "object" &&
    candidate.baseline !== null &&
    typeof candidate.candidate === "object" &&
    candidate.candidate !== null &&
    Array.isArray(candidate.approvedHistory)
  );
}

const storedRolloutRecordSchema = z.custom<StoredRolloutRecord>(isStoredRolloutRecordShape);

function readRequestKeysColumn(row: LearningRolloutPlanRow): string[] {
  return readJsonColumn(
    requestKeysColumnSchema,
    row.requestKeys,
    { table: "learning_rollout_plans", column: "requestKeys", id: row.id },
    { fallback: [] },
  );
}

function deserializeStoredRecord(row: LearningRolloutPlanRow): StoredRolloutRecord {
  const parsed = readJsonColumn(
    storedRolloutRecordSchema,
    row.record,
    { table: "learning_rollout_plans", column: "record", id: row.id },
    "reject",
  );
  const cloned = structuredClone(parsed);
  const mergedKeys = mergeRolloutRequestKeys(
    cloned.plan.processedRequestKeys,
    readRequestKeysColumn(row),
  );
  cloned.organizationId = row.organizationId;
  cloned.spaceId = row.spaceId ?? cloned.spaceId;
  cloned.plan.processedRequestKeys = mergedKeys;
  return cloned;
}

function deserializeCooldowns(row: LearningRolloutCooldownRow): RolloutCooldownEntry[] {
  const parsed = readJsonColumn(
    rolloutCooldownsColumnSchema,
    row.cooldowns,
    {
      table: "learning_rollout_cooldowns",
      column: "cooldowns",
      id: `${row.organizationId}:${row.assetKey}`,
    },
    { fallback: [] },
  );
  return structuredClone(parsed);
}

function parseTimestampOrNow(value: string | undefined): Date {
  if (value) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date();
}

function resolveRolloutClient(
  prisma: PrismaClient | LearningRolloutPrismaClient,
): LearningRolloutPrismaClient {
  const candidate = prisma as unknown as Partial<LearningRolloutPrismaClient>;
  if (!candidate?.learningRolloutPlan || !candidate?.learningRolloutCooldown) {
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Rollout persistence models are not available on the Prisma client.",
      "ROLLOUT_STORAGE_UNAVAILABLE",
    );
  }
  return candidate as LearningRolloutPrismaClient;
}

async function runRolloutTransaction<T>(
  client: LearningRolloutPrismaClient,
  operation: (tx: LearningRolloutPrismaTx) => Promise<T>,
): Promise<T> {
  if (typeof client.$transaction === "function") {
    const runTx = client.$transaction.bind(client);
    return withTransactionRetry(() => runTx((tx) => operation(tx)));
  }
  return operation(client);
}

export function createPrismaLearningRolloutRepository(
  prisma: PrismaClient | LearningRolloutPrismaClient,
): LearningRolloutRepository {
  return {
    async getPlan(query) {
      const client = resolveRolloutClient(prisma);
      const row = await client.learningRolloutPlan.findFirst({
        where: { id: query.rolloutId, organizationId: query.organizationId },
      });
      return row ? deserializeStoredRecord(row) : null;
    },

    async savePlan(record, options) {
      const client = resolveRolloutClient(prisma);
      const rolloutId = record.plan.rolloutId;
      const incomingRequestKey = options?.requestKey;
      const expectedRevision = options?.expectedRevision;

      return runRolloutTransaction(client, async (tx) => {
        const existingRow = await tx.learningRolloutPlan.findUnique({
          where: { id: rolloutId },
        });

        if (existingRow) {
          if (existingRow.organizationId !== record.organizationId) {
            throw new ClientError(
              "CONFLICT",
              "A rollout plan with this rolloutId already exists.",
              "ROLLOUT_ALREADY_EXISTS",
            );
          }

          const existingRecord = deserializeStoredRecord(existingRow);
          const existingKeys = mergeRolloutRequestKeys(
            readRequestKeysColumn(existingRow),
            existingRecord.plan.processedRequestKeys,
          );

          if (incomingRequestKey && existingKeys.includes(incomingRequestKey)) {
            existingRecord.plan.processedRequestKeys = existingKeys;
            return { record: existingRecord, idempotent: true };
          }

          if (expectedRevision === undefined) {
            throw new ClientError(
              "CONFLICT",
              "A rollout plan with this rolloutId already exists.",
              "ROLLOUT_ALREADY_EXISTS",
            );
          }

          if (existingRecord.plan.revision !== expectedRevision) {
            throw new ClientError(
              "CONFLICT",
              `Stale rollout revision: expected ${expectedRevision}, actual ${existingRecord.plan.revision}.`,
              "STALE_ROLLOUT_REVISION",
            );
          }

          const nextKeys = mergeRolloutRequestKeys(
            existingKeys,
            record.plan.processedRequestKeys,
            incomingRequestKey ? [incomingRequestKey] : undefined,
          );
          const nextRecord = structuredClone(record);
          nextRecord.plan.processedRequestKeys = nextKeys;
          const updatedAt = parseTimestampOrNow(nextRecord.plan.updatedAt);

          await tx.learningRolloutPlan.upsert({
            where: { id: rolloutId },
            create: {
              id: rolloutId,
              organizationId: nextRecord.organizationId,
              spaceId: nextRecord.spaceId,
              assetKey: nextRecord.plan.assetKey,
              stage: nextRecord.plan.stage,
              record: nextRecord,
              requestKeys: nextKeys,
              createdAt: parseTimestampOrNow(nextRecord.plan.createdAt),
              updatedAt,
            },
            update: {
              spaceId: nextRecord.spaceId,
              assetKey: nextRecord.plan.assetKey,
              stage: nextRecord.plan.stage,
              record: nextRecord,
              requestKeys: nextKeys,
              updatedAt,
            },
          });

          return { record: nextRecord, idempotent: false };
        }

        if (expectedRevision !== undefined) {
          throw new ClientError("NOT_FOUND", "Rollout plan was not found.", "ROLLOUT_NOT_FOUND");
        }

        const nextKeys = mergeRolloutRequestKeys(
          record.plan.processedRequestKeys,
          incomingRequestKey ? [incomingRequestKey] : undefined,
        );
        const nextRecord = structuredClone(record);
        nextRecord.plan.processedRequestKeys = nextKeys;
        const createdAt = parseTimestampOrNow(nextRecord.plan.createdAt);
        const updatedAt = parseTimestampOrNow(nextRecord.plan.updatedAt);

        await tx.learningRolloutPlan.upsert({
          where: { id: rolloutId },
          create: {
            id: rolloutId,
            organizationId: nextRecord.organizationId,
            spaceId: nextRecord.spaceId,
            assetKey: nextRecord.plan.assetKey,
            stage: nextRecord.plan.stage,
            record: nextRecord,
            requestKeys: nextKeys,
            createdAt,
            updatedAt,
          },
          update: {
            spaceId: nextRecord.spaceId,
            assetKey: nextRecord.plan.assetKey,
            stage: nextRecord.plan.stage,
            record: nextRecord,
            requestKeys: nextKeys,
            updatedAt,
          },
        });

        return { record: nextRecord, idempotent: false };
      });
    },

    async listPlans(query) {
      const client = resolveRolloutClient(prisma);
      const rows = await client.learningRolloutPlan.findMany({
        where: {
          organizationId: query.organizationId,
          ...(query.assetKey ? { assetKey: query.assetKey } : {}),
          ...(query.stage ? { stage: query.stage } : {}),
        },
      });
      return sortStoredRolloutRecords(rows.map(deserializeStoredRecord));
    },

    async listCooldowns(query) {
      const client = resolveRolloutClient(prisma);
      if (query.assetKey) {
        const row = await client.learningRolloutCooldown.findUnique({
          where: {
            organizationId_assetKey: {
              organizationId: query.organizationId,
              assetKey: query.assetKey,
            },
          },
        });
        return row ? mergeRolloutCooldowns([], deserializeCooldowns(row)) : [];
      }
      const rows = await client.learningRolloutCooldown.findMany({
        where: { organizationId: query.organizationId },
      });
      let merged: RolloutCooldownEntry[] = [];
      for (const row of rows) {
        merged = mergeRolloutCooldowns(merged, deserializeCooldowns(row));
      }
      return merged;
    },

    async saveCooldowns(query) {
      const client = resolveRolloutClient(prisma);
      await runRolloutTransaction(client, async (tx) => {
        const existing = await tx.learningRolloutCooldown.findUnique({
          where: {
            organizationId_assetKey: {
              organizationId: query.organizationId,
              assetKey: query.assetKey,
            },
          },
        });
        const merged = mergeRolloutCooldowns(
          existing ? deserializeCooldowns(existing) : [],
          query.cooldowns,
        );
        const updatedAt = new Date();
        await tx.learningRolloutCooldown.upsert({
          where: {
            organizationId_assetKey: {
              organizationId: query.organizationId,
              assetKey: query.assetKey,
            },
          },
          create: {
            organizationId: query.organizationId,
            assetKey: query.assetKey,
            cooldowns: merged,
            updatedAt,
          },
          update: {
            cooldowns: merged,
            updatedAt,
          },
        });
      });
    },
  };
}
