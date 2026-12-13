import type { ImportBatchRecord } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";
import { z } from "zod";
import type { ImportBatchRepository, SaveBatchOptions, SaveBatchResult } from "./prisma-store.js";

const storedMissingDependencySchema = z.object({
  kind: z.enum(["skill", "mcp", "model_connection", "member"]),
  dependencyKey: z.string(),
  referencedBy: z.array(z.string()),
  severity: z.enum(["blocking", "warning"]),
  message: z.string(),
  suggestedAction: z.string(),
});

const storedRedactionAuditSchema = z.object({
  redactedFieldCount: z.number(),
  redactedPatternCount: z.number(),
  totalRedactedCount: z.number(),
  redactedPaths: z.array(z.string()),
});

const storedBatchItemSchema = z.object({
  kind: z.enum(["status", "label", "skill", "mcp", "agent", "crew", "ticket", "ticket_link"]),
  sourceKey: z.string(),
  label: z.string(),
  plannedAction: z.enum(["create", "skip_duplicate", "update"]),
  status: z.enum(["created", "updated", "skipped_duplicate", "failed"]),
  targetId: z.string().nullable(),
  attempts: z.number(),
  error: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const storedBatchCountsSchema = z.object({
  total: z.number(),
  created: z.number(),
  updated: z.number(),
  skippedDuplicate: z.number(),
  failed: z.number(),
});

const storedImportBatchRecordSchema = z.object({
  batchId: z.string(),
  requestId: z.string().nullable(),
  spaceId: z.string(),
  actorUserId: z.string(),
  schemaVersion: z.string(),
  conflictStrategy: z.enum(["skip", "update"]),
  status: z.enum(["completed", "partial_failed", "failed"]),
  counts: storedBatchCountsSchema,
  missingDependencies: z.array(storedMissingDependencySchema),
  redactionAudit: storedRedactionAuditSchema,
  items: z.array(storedBatchItemSchema),
  retryCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

interface StoredImportBatchRow {
  id: string;
  spaceId: string;
  record: unknown;
}

interface ImportBatchDelegate {
  findFirst(args: {
    where: { id?: string; spaceId: string; requestId?: string | null };
    select?: { id?: boolean; spaceId?: boolean; record?: boolean };
  }): Promise<StoredImportBatchRow | null>;
  create(args: {
    data: {
      id: string;
      spaceId: string;
      requestId: string | null;
      actorUserId: string;
      schemaVersion: string;
      status: string;
      record: Prisma.InputJsonValue;
      createdAt: Date;
      updatedAt: Date;
    };
    select?: { id?: boolean; spaceId?: boolean; record?: boolean };
  }): Promise<StoredImportBatchRow>;
  update(args: {
    where: { id: string };
    data: {
      actorUserId: string;
      schemaVersion: string;
      status: string;
      record: Prisma.InputJsonValue;
      updatedAt: Date;
    };
    select?: { id?: boolean; spaceId?: boolean; record?: boolean };
  }): Promise<StoredImportBatchRow>;
  deleteMany(args?: { where?: { spaceId?: string } }): Promise<{ count: number }>;
}

const batchSelect = { id: true, spaceId: true, record: true } as const;

function hasImportBatchDelegate(client: unknown): client is { importBatch: ImportBatchDelegate } {
  if (typeof client !== "object" || client === null || !("importBatch" in client)) {
    return false;
  }
  const delegate = client.importBatch;
  return typeof delegate === "object" && delegate !== null;
}

function getImportBatchDelegate(client: unknown): ImportBatchDelegate {
  if (hasImportBatchDelegate(client)) {
    return client.importBatch;
  }
  throw new Error(
    "PrismaClient is missing the importBatch delegate. Ensure the import_batches migration and Prisma client generation are applied.",
  );
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function parseTimestamp(iso: string): Date {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function cloneBatch(batch: ImportBatchRecord): ImportBatchRecord {
  return structuredClone(batch);
}

function readStoredBatch(row: StoredImportBatchRow): ImportBatchRecord {
  const parsed = readJsonColumn(
    storedImportBatchRecordSchema,
    row.record,
    { table: "import_batches", column: "record", id: row.id },
    "reject",
  );
  return cloneBatch(parsed);
}

export function createPrismaBatchRepository(prisma: PrismaClient): ImportBatchRepository {
  async function getBatch(spaceId: string, batchId: string): Promise<ImportBatchRecord | null> {
    const delegate = getImportBatchDelegate(prisma);
    const row = await delegate.findFirst({
      where: { id: batchId, spaceId },
      select: batchSelect,
    });
    return row ? readStoredBatch(row) : null;
  }

  async function findBatchByRequestId(
    spaceId: string,
    requestId: string,
  ): Promise<ImportBatchRecord | null> {
    const delegate = getImportBatchDelegate(prisma);
    const row = await delegate.findFirst({
      where: { spaceId, requestId },
      select: batchSelect,
    });
    return row ? readStoredBatch(row) : null;
  }

  async function saveBatch(
    batch: ImportBatchRecord,
    options?: SaveBatchOptions,
  ): Promise<SaveBatchResult> {
    const mode = options?.mode ?? "upsert";
    const copy = cloneBatch(batch);
    const recordJson = copy as unknown as Prisma.InputJsonValue;
    const createdAt = parseTimestamp(copy.createdAt);
    const updatedAt = parseTimestamp(copy.updatedAt);

    try {
      return await prisma.$transaction(async (tx) => {
        const delegate = getImportBatchDelegate(tx);

        const existingById = await delegate.findFirst({
          where: { id: copy.batchId, spaceId: copy.spaceId },
          select: batchSelect,
        });
        if (existingById) {
          if (mode === "create") {
            return { batch: readStoredBatch(existingById), replayed: true };
          }
          const updated = await delegate.update({
            where: { id: existingById.id },
            data: {
              actorUserId: copy.actorUserId,
              schemaVersion: copy.schemaVersion,
              status: copy.status,
              record: recordJson,
              updatedAt,
            },
            select: batchSelect,
          });
          return { batch: readStoredBatch(updated), replayed: false };
        }

        if (copy.requestId) {
          const existingByRequest = await delegate.findFirst({
            where: { spaceId: copy.spaceId, requestId: copy.requestId },
            select: batchSelect,
          });
          if (existingByRequest) {
            return { batch: readStoredBatch(existingByRequest), replayed: true };
          }
        }

        const created = await delegate.create({
          data: {
            id: copy.batchId,
            spaceId: copy.spaceId,
            requestId: copy.requestId,
            actorUserId: copy.actorUserId,
            schemaVersion: copy.schemaVersion,
            status: copy.status,
            record: recordJson,
            createdAt,
            updatedAt,
          },
          select: batchSelect,
        });
        return { batch: readStoredBatch(created), replayed: false };
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
      // Concurrent insert raced on (spaceId, requestId) or PK id: read back the winning row
      // outside the aborted PostgreSQL transaction so the caller receives a clean replay.
      if (copy.requestId) {
        const existingByRequest = await findBatchByRequestId(copy.spaceId, copy.requestId);
        if (existingByRequest) {
          return { batch: existingByRequest, replayed: true };
        }
      }
      const existingById = await getBatch(copy.spaceId, copy.batchId);
      if (existingById) {
        return { batch: existingById, replayed: true };
      }
      throw error;
    }
  }

  async function clear(): Promise<void> {
    const delegate = getImportBatchDelegate(prisma);
    await delegate.deleteMany({});
  }

  return {
    getBatch,
    findBatchByRequestId,
    saveBatch,
    clear,
  };
}
