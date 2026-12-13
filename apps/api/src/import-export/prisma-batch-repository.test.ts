import type { ImportBatchRecord } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { createPrismaBatchRepository } from "./prisma-batch-repository.js";

interface MockImportBatchRow {
  id: string;
  spaceId: string;
  requestId: string | null;
  actorUserId: string;
  schemaVersion: string;
  status: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
}

function createSampleBatch(overrides: Partial<ImportBatchRecord> = {}): ImportBatchRecord {
  return {
    batchId: "imp_batch_001",
    requestId: "req-001",
    spaceId: "space-b",
    actorUserId: "owner-b",
    schemaVersion: "rakazo.space-package/v1",
    conflictStrategy: "skip",
    status: "completed",
    counts: {
      total: 2,
      created: 2,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    },
    missingDependencies: [],
    redactionAudit: {
      redactedFieldCount: 1,
      redactedPatternCount: 0,
      totalRedactedCount: 1,
      redactedPaths: ["mcpServers[0].secretId"],
    },
    items: [
      {
        kind: "ticket",
        sourceKey: "ticket:ALP-1",
        label: "Confirm delivery promise",
        plannedAction: "create",
        status: "created",
        targetId: "t-1",
        attempts: 1,
        error: null,
      },
      {
        kind: "ticket",
        sourceKey: "ticket:ALP-2",
        label: "Follow up shipment",
        plannedAction: "create",
        status: "created",
        targetId: "t-2",
        attempts: 1,
        error: null,
      },
    ],
    retryCount: 0,
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    ...overrides,
  };
}

function createFakeImportBatchPrisma(options?: {
  beforeCreate?: (data: MockImportBatchRow) => Promise<void>;
}) {
  const rows: MockImportBatchRow[] = [];

  const importBatch = {
    findFirst: async ({
      where,
    }: {
      where: { id?: string; spaceId: string; requestId?: string | null };
    }) => {
      const match = rows.find((row) => {
        if (row.spaceId !== where.spaceId) return false;
        if (where.id !== undefined && row.id !== where.id) return false;
        if (where.requestId !== undefined && row.requestId !== where.requestId) return false;
        return true;
      });
      return match ? structuredClone(match) : null;
    },
    create: async ({ data }: { data: MockImportBatchRow }) => {
      if (options?.beforeCreate) {
        await options.beforeCreate(data);
      }
      if (rows.some((row) => row.id === data.id)) {
        throw Object.assign(new Error("Unique constraint failed on import_batches.id"), {
          code: "P2002",
        });
      }
      if (
        data.requestId !== null &&
        rows.some((row) => row.spaceId === data.spaceId && row.requestId === data.requestId)
      ) {
        throw Object.assign(
          new Error("Unique constraint failed on import_batches(spaceId, requestId)"),
          { code: "P2002" },
        );
      }
      const stored = structuredClone(data);
      rows.push(stored);
      return structuredClone(stored);
    },
    update: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Partial<MockImportBatchRow>;
    }) => {
      const row = rows.find((item) => item.id === where.id);
      if (!row) {
        throw Object.assign(new Error("Record not found"), { code: "P2025" });
      }
      Object.assign(row, structuredClone(data));
      return structuredClone(row);
    },
    deleteMany: async ({ where }: { where?: { spaceId?: string } } = {}) => {
      const before = rows.length;
      if (!where?.spaceId) {
        rows.length = 0;
      } else {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (rows[i]?.spaceId === where.spaceId) {
            rows.splice(i, 1);
          }
        }
      }
      return { count: before - rows.length };
    },
  };

  const prisma = {
    importBatch,
    $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(prisma),
  } as unknown as PrismaClient;

  return { prisma, rows };
}

describe("createPrismaBatchRepository", () => {
  it("persists batches across repository restarts and isolates spaces", async () => {
    const { prisma, rows } = createFakeImportBatchPrisma();
    const repoBeforeRestart = createPrismaBatchRepository(prisma);
    const batch = createSampleBatch();

    const saved = await repoBeforeRestart.saveBatch(batch, { mode: "create" });
    expect(saved.replayed).toBe(false);
    expect(saved.batch).toEqual(batch);
    expect(rows).toHaveLength(1);

    // Rebuilding a fresh repository against the same Prisma client simulates a process restart.
    const repoAfterRestart = createPrismaBatchRepository(prisma);
    const byId = await repoAfterRestart.getBatch("space-b", "imp_batch_001");
    const byRequest = await repoAfterRestart.findBatchByRequestId("space-b", "req-001");
    expect(byId).toEqual(batch);
    expect(byRequest).toEqual(batch);

    // Batches from space-b must not be readable from another space.
    expect(await repoAfterRestart.getBatch("space-a", "imp_batch_001")).toBeNull();
    expect(await repoAfterRestart.findBatchByRequestId("space-a", "req-001")).toBeNull();
  });

  it("replays the existing batchId on duplicate (spaceId, requestId) and allows multiple null requestIds", async () => {
    const { prisma, rows } = createFakeImportBatchPrisma();
    const repo = createPrismaBatchRepository(prisma);

    const first = createSampleBatch({ batchId: "imp_first", requestId: "req-dup" });
    const second = createSampleBatch({ batchId: "imp_second", requestId: "req-dup" });

    const firstSaved = await repo.saveBatch(first, { mode: "create" });
    const secondSaved = await repo.saveBatch(second, { mode: "create" });

    expect(firstSaved.replayed).toBe(false);
    expect(firstSaved.batch.batchId).toBe("imp_first");
    expect(secondSaved.replayed).toBe(true);
    expect(secondSaved.batch.batchId).toBe("imp_first");
    expect(rows).toHaveLength(1);

    // Multiple batches without requestId are distinct.
    const noReq1 = createSampleBatch({ batchId: "imp_null_1", requestId: null });
    const noReq2 = createSampleBatch({ batchId: "imp_null_2", requestId: null });
    expect((await repo.saveBatch(noReq1, { mode: "create" })).replayed).toBe(false);
    expect((await repo.saveBatch(noReq2, { mode: "create" })).replayed).toBe(false);
    expect(rows).toHaveLength(3);
  });

  it("prevents duplicate rows under concurrent saveBatch calls racing on the same requestId", async () => {
    const bothPassedLookup = deferred<void>();
    let enteredCreate = 0;
    const { prisma, rows } = createFakeImportBatchPrisma({
      beforeCreate: async () => {
        enteredCreate += 1;
        if (enteredCreate === 2) {
          bothPassedLookup.resolve();
        }
        await bothPassedLookup.promise;
      },
    });

    const repo1 = createPrismaBatchRepository(prisma);
    const repo2 = createPrismaBatchRepository(prisma);

    const batchA = createSampleBatch({ batchId: "imp_race_a", requestId: "req-race" });
    const batchB = createSampleBatch({ batchId: "imp_race_b", requestId: "req-race" });

    const [resA, resB] = await Promise.all([
      repo1.saveBatch(batchA, { mode: "create" }),
      repo2.saveBatch(batchB, { mode: "create" }),
    ]);

    expect(rows).toHaveLength(1);
    const winningBatchId = rows[0]?.id;
    expect(winningBatchId).toBe("imp_race_a");
    expect(resA.batch.batchId).toBe(winningBatchId);
    expect(resB.batch.batchId).toBe(winningBatchId);
    expect([resA.replayed, resB.replayed].sort()).toEqual([false, true]);
  });

  it("updates an existing batch in upsert mode for retries while replaying in create mode", async () => {
    const { prisma, rows } = createFakeImportBatchPrisma();
    const repo = createPrismaBatchRepository(prisma);

    const partial = createSampleBatch({
      batchId: "imp_retry_1",
      requestId: "req-retry-1",
      status: "partial_failed",
      counts: { total: 2, created: 1, updated: 0, skippedDuplicate: 0, failed: 1 },
      retryCount: 0,
    });
    await repo.saveBatch(partial, { mode: "create" });

    // Duplicate create with the same batchId replays instead of overwriting.
    const duplicateCreate = await repo.saveBatch(
      createSampleBatch({
        batchId: "imp_retry_1",
        requestId: "req-retry-1",
        status: "completed",
      }),
      { mode: "create" },
    );
    expect(duplicateCreate.replayed).toBe(true);
    expect(duplicateCreate.batch.status).toBe("partial_failed");

    // Retry save (default upsert mode) updates the persisted batch in place.
    const completed = createSampleBatch({
      batchId: "imp_retry_1",
      requestId: "req-retry-1",
      status: "completed",
      retryCount: 1,
      updatedAt: "2026-12-13T10:05:00.000Z",
    });
    const updated = await repo.saveBatch(completed);
    expect(updated.replayed).toBe(false);
    expect(updated.batch.status).toBe("completed");
    expect(updated.batch.retryCount).toBe(1);
    expect(rows).toHaveLength(1);

    const freshRepo = createPrismaBatchRepository(prisma);
    const readBack = await freshRepo.getBatch("space-b", "imp_retry_1");
    expect(readBack?.status).toBe("completed");
    expect(readBack?.retryCount).toBe(1);

    await freshRepo.clear();
    expect(rows).toHaveLength(0);
  });

  it("does not leak batches across spaces when a primary key batchId collides", async () => {
    const { prisma } = createFakeImportBatchPrisma();
    const repo = createPrismaBatchRepository(prisma);

    await repo.saveBatch(
      createSampleBatch({
        batchId: "imp_shared_pk",
        requestId: null,
        spaceId: "space-a",
      }),
      { mode: "create" },
    );

    await expect(
      repo.saveBatch(
        createSampleBatch({
          batchId: "imp_shared_pk",
          requestId: null,
          spaceId: "space-b",
        }),
        { mode: "create" },
      ),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});
