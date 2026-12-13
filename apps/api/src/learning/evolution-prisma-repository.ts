import { createHash } from "node:crypto";
import type { AssetUsageFeedback, FeedbackEvolutionProposal, LearningRevision } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { readJsonColumn, withTransactionRetry } from "@rakazo/db";
import { z } from "zod";

export type PendingEvolutionDraft = FeedbackEvolutionProposal & {
  draftRevision: LearningRevision;
};

export interface LearningEvolutionRepository {
  listOutcomes(query: {
    organizationId: string;
    spaceId: string;
    assetRevisionIds?: readonly string[];
  }): Promise<AssetUsageFeedback[]>;
  saveOutcomes(query: {
    organizationId: string;
    spaceId: string;
    events: readonly AssetUsageFeedback[];
  }): Promise<void>;
  saveProposals(query: {
    organizationId: string;
    spaceId: string;
    proposals: readonly PendingEvolutionDraft[];
  }): Promise<void>;
  listProposals(query: {
    organizationId: string;
    spaceId: string;
    assetKey?: string;
  }): Promise<PendingEvolutionDraft[]>;
}

interface LearningEvolutionOutcomeRow {
  id: string;
  organizationId: string;
  spaceId: string;
  eventKey: string;
  assetRevisionId: string;
  sourceKind: string;
  record: unknown;
  createdAt: Date;
}

interface LearningEvolutionProposalRow {
  id: string;
  organizationId: string;
  spaceId: string;
  assetKey: string;
  baselineRevisionId: string | null;
  candidateRevisionId: string;
  status: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface LearningEvolutionOutcomeDelegate {
  findMany(args: {
    where: {
      organizationId: string;
      spaceId: string;
      assetRevisionId?: { in: string[] };
    };
    orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
  }): Promise<LearningEvolutionOutcomeRow[]>;
  createMany(args: {
    data: Array<{
      id: string;
      organizationId: string;
      spaceId: string;
      eventKey: string;
      assetRevisionId: string;
      sourceKind: string;
      record: Prisma.InputJsonValue;
      createdAt?: Date;
    }>;
    skipDuplicates?: boolean;
  }): Promise<{ count: number }>;
}

interface LearningEvolutionProposalDelegate {
  findMany(args: {
    where: {
      organizationId: string;
      spaceId: string;
      assetKey?: string;
    };
    orderBy?: Array<{ updatedAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
  }): Promise<LearningEvolutionProposalRow[]>;
  upsert(args: {
    where: {
      spaceId_assetKey_candidateRevisionId: {
        spaceId: string;
        assetKey: string;
        candidateRevisionId: string;
      };
    };
    create: {
      id: string;
      organizationId: string;
      spaceId: string;
      assetKey: string;
      baselineRevisionId: string | null;
      candidateRevisionId: string;
      status: string;
      record: Prisma.InputJsonValue;
      createdAt?: Date;
      updatedAt?: Date;
    };
    update: {
      baselineRevisionId: string | null;
      status: string;
      record: Prisma.InputJsonValue;
      updatedAt?: Date;
    };
  }): Promise<LearningEvolutionProposalRow>;
}

interface LearningEvolutionPrismaTx {
  learningEvolutionOutcome: LearningEvolutionOutcomeDelegate;
  learningEvolutionProposal: LearningEvolutionProposalDelegate;
}

export interface LearningEvolutionPrismaClient extends LearningEvolutionPrismaTx {
  $transaction?: <T>(fn: (tx: LearningEvolutionPrismaTx) => Promise<T>) => Promise<T>;
}

function isAssetUsageFeedbackShape(value: unknown): value is AssetUsageFeedback {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.eventKey === "string" &&
    typeof candidate.sourceKind === "string" &&
    typeof candidate.eventType === "string" &&
    typeof candidate.caseKey === "string" &&
    typeof candidate.occurredAt === "string" &&
    typeof candidate.summary === "string"
  );
}

function isPendingEvolutionDraftShape(value: unknown): value is PendingEvolutionDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const draftRevision = candidate.draftRevision;
  const reviewReport = candidate.reviewReport;
  return (
    typeof candidate.baseRevisionId === "string" &&
    typeof candidate.kind === "string" &&
    typeof candidate.topicKey === "string" &&
    typeof candidate.activeRevisionId === "string" &&
    candidate.pendingReview === true &&
    typeof candidate.candidate === "object" &&
    candidate.candidate !== null &&
    typeof candidate.decision === "object" &&
    candidate.decision !== null &&
    typeof candidate.evaluation === "object" &&
    candidate.evaluation !== null &&
    typeof reviewReport === "object" &&
    reviewReport !== null &&
    typeof draftRevision === "object" &&
    draftRevision !== null &&
    typeof (draftRevision as Record<string, unknown>).revisionId === "string"
  );
}

const assetUsageFeedbackRecordSchema = z.custom<AssetUsageFeedback>(isAssetUsageFeedbackShape);
const pendingEvolutionDraftRecordSchema = z.custom<PendingEvolutionDraft>(
  isPendingEvolutionDraftShape,
);

function stableRowId(prefix: string, parts: readonly string[]): string {
  const digest = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  return `${prefix}_${digest}`;
}

function toInputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function decodeOutcomeRow(row: LearningEvolutionOutcomeRow): AssetUsageFeedback {
  const parsed = readJsonColumn(
    assetUsageFeedbackRecordSchema,
    row.record,
    { table: "learning_evolution_outcomes", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

function decodeProposalRow(row: LearningEvolutionProposalRow): PendingEvolutionDraft {
  const parsed = readJsonColumn(
    pendingEvolutionDraftRecordSchema,
    row.record,
    { table: "learning_evolution_proposals", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

function resolveAssetRevisionId(event: AssetUsageFeedback): string {
  if (typeof event.usedRevisionId === "string" && event.usedRevisionId.length > 0) {
    return event.usedRevisionId;
  }
  const firstCoUsed = event.coUsedRevisionIds?.find((id) => id.length > 0);
  return firstCoUsed ?? "";
}

function parseOccurredAtOrNow(value: string | undefined): Date {
  if (value) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date();
}

export function hasLearningEvolutionDelegates(
  prisma: PrismaClient | LearningEvolutionPrismaClient | null | undefined,
): boolean {
  const candidate = prisma as unknown as Partial<LearningEvolutionPrismaClient> | null | undefined;
  return Boolean(
    candidate?.learningEvolutionOutcome &&
      typeof candidate.learningEvolutionOutcome.findMany === "function" &&
      typeof candidate.learningEvolutionOutcome.createMany === "function" &&
      candidate.learningEvolutionProposal &&
      typeof candidate.learningEvolutionProposal.findMany === "function" &&
      typeof candidate.learningEvolutionProposal.upsert === "function",
  );
}

function resolveEvolutionClient(
  prisma: PrismaClient | LearningEvolutionPrismaClient,
): LearningEvolutionPrismaClient {
  if (!hasLearningEvolutionDelegates(prisma)) {
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Learning evolution persistence models are not available on the Prisma client.",
      "LEARNING_EVOLUTION_STORAGE_UNAVAILABLE",
    );
  }
  return prisma as unknown as LearningEvolutionPrismaClient;
}

async function runEvolutionTransaction<T>(
  client: LearningEvolutionPrismaClient,
  operation: (tx: LearningEvolutionPrismaTx) => Promise<T>,
): Promise<T> {
  if (typeof client.$transaction === "function") {
    const runTx = client.$transaction.bind(client);
    return withTransactionRetry(() => runTx((tx) => operation(tx)));
  }
  return operation(client);
}

export function createPrismaLearningEvolutionRepository(
  prisma: PrismaClient | LearningEvolutionPrismaClient,
): LearningEvolutionRepository {
  return {
    async listOutcomes(query) {
      const client = resolveEvolutionClient(prisma);
      const revisionIds = query.assetRevisionIds?.filter((id) => id.length > 0);
      const rows = await client.learningEvolutionOutcome.findMany({
        where: {
          organizationId: query.organizationId,
          spaceId: query.spaceId,
          ...(revisionIds?.length ? { assetRevisionId: { in: [...revisionIds] } } : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return rows.map(decodeOutcomeRow);
    },

    async saveOutcomes(query) {
      if (query.events.length === 0) return;
      const client = resolveEvolutionClient(prisma);
      const deduped = new Map<string, AssetUsageFeedback>();
      for (const event of query.events) {
        if (!deduped.has(event.eventKey)) {
          deduped.set(event.eventKey, event);
        }
      }
      const data = [...deduped.values()].map((event) => ({
        id: stableRowId("evo_out", [query.spaceId, event.eventKey]),
        organizationId: query.organizationId,
        spaceId: query.spaceId,
        eventKey: event.eventKey,
        assetRevisionId: resolveAssetRevisionId(event),
        sourceKind: event.sourceKind,
        record: toInputJson(event),
        createdAt: parseOccurredAtOrNow(event.occurredAt),
      }));
      await client.learningEvolutionOutcome.createMany({
        data,
        skipDuplicates: true,
      });
    },

    async saveProposals(query) {
      if (query.proposals.length === 0) return;
      const client = resolveEvolutionClient(prisma);
      await runEvolutionTransaction(client, async (tx) => {
        const now = new Date();
        for (const proposal of query.proposals) {
          const assetKey = `${proposal.kind}:${proposal.topicKey}`;
          const candidateRevisionId = proposal.draftRevision.revisionId;
          const baselineRevisionId = proposal.baseRevisionId ?? null;
          const status =
            proposal.reviewReport.lifecycleState ?? proposal.draftRevision.state ?? "draft";
          const recordJson = toInputJson(proposal);
          await tx.learningEvolutionProposal.upsert({
            where: {
              spaceId_assetKey_candidateRevisionId: {
                spaceId: query.spaceId,
                assetKey,
                candidateRevisionId,
              },
            },
            create: {
              id: stableRowId("evo_prop", [query.spaceId, assetKey, candidateRevisionId]),
              organizationId: query.organizationId,
              spaceId: query.spaceId,
              assetKey,
              baselineRevisionId,
              candidateRevisionId,
              status,
              record: recordJson,
              createdAt: now,
              updatedAt: now,
            },
            update: {
              baselineRevisionId,
              status,
              record: recordJson,
              updatedAt: now,
            },
          });
        }
      });
    },

    async listProposals(query) {
      const client = resolveEvolutionClient(prisma);
      const rows = await client.learningEvolutionProposal.findMany({
        where: {
          organizationId: query.organizationId,
          spaceId: query.spaceId,
          ...(query.assetKey ? { assetKey: query.assetKey } : {}),
        },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      });
      return rows.map(decodeProposalRow);
    },
  };
}
