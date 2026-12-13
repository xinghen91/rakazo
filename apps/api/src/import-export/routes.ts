import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor, importExportRpc } from "@rakazo/contracts";
import type {
  ImportBatchRecord,
  ImportConflictStrategy,
  ImportExportStore,
  RedactionAuditSummary,
} from "@rakazo/core";
import {
  ClientError,
  executeImport,
  exportSpaceBundle,
  exportTicketsToCsv,
  getImportBatch,
  parseTicketsCsv,
  preflightImport,
  retryImportBatch,
  SPACE_PACKAGE_SCHEMA_VERSION,
  ticketsCsvToBundle,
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
import { createPrismaBatchRepository } from "./prisma-batch-repository.js";
import type { ImportBatchRepository, SpaceImportExportAccess } from "./prisma-store.js";
import { createPrismaImportExportStore } from "./prisma-store.js";

export type { ImportBatchRepository, SpaceImportExportAccess };
export { createPrismaImportExportStore };

type ImportExportAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<typeof importExportRpc, TInitialContext, TCurrentContext>
    : never;

interface ImportExportRoutesOptions {
  batchRepository?: ImportBatchRepository;
  createStore?: (params: {
    prisma: PrismaClient;
    access: SpaceImportExportAccess;
    actor: Actor;
    batchRepository: ImportBatchRepository;
  }) => ImportExportStore;
  now?: () => string;
}

function cloneBatch(batch: ImportBatchRecord): ImportBatchRecord {
  return structuredClone(batch);
}

function mergeAudits(
  first: RedactionAuditSummary,
  second: RedactionAuditSummary,
): RedactionAuditSummary {
  const redactedFieldCount = first.redactedFieldCount + second.redactedFieldCount;
  const redactedPatternCount = first.redactedPatternCount + second.redactedPatternCount;
  return {
    redactedFieldCount,
    redactedPatternCount,
    totalRedactedCount: redactedFieldCount + redactedPatternCount,
    redactedPaths: [...new Set([...first.redactedPaths, ...second.redactedPaths])].sort(),
  };
}

export function createInMemoryBatchRepository(): ImportBatchRepository {
  const byId = new Map<string, ImportBatchRecord>();
  const byRequestId = new Map<string, string>();

  const batchKey = (spaceId: string, batchId: string) => `${spaceId}:${batchId}`;
  const reqKey = (spaceId: string, requestId: string) => `${spaceId}:${requestId}`;

  return {
    async getBatch(spaceId, batchId) {
      const record = byId.get(batchKey(spaceId, batchId));
      return record ? cloneBatch(record) : null;
    },
    async findBatchByRequestId(spaceId, requestId) {
      const id = byRequestId.get(reqKey(spaceId, requestId));
      if (!id) return null;
      const record = byId.get(batchKey(spaceId, id));
      return record ? cloneBatch(record) : null;
    },
    async saveBatch(batch, options) {
      const mode = options?.mode ?? "upsert";
      const key = batchKey(batch.spaceId, batch.batchId);
      const existingById = byId.get(key);
      if (existingById) {
        if (mode === "create") {
          return { batch: cloneBatch(existingById), replayed: true };
        }
        const copy = cloneBatch(batch);
        byId.set(key, copy);
        if (copy.requestId) {
          byRequestId.set(reqKey(copy.spaceId, copy.requestId), copy.batchId);
        }
        return { batch: cloneBatch(copy), replayed: false };
      }

      if (batch.requestId) {
        const existingId = byRequestId.get(reqKey(batch.spaceId, batch.requestId));
        if (existingId) {
          const existingByRequest = byId.get(batchKey(batch.spaceId, existingId));
          if (existingByRequest) {
            return { batch: cloneBatch(existingByRequest), replayed: true };
          }
        }
      }

      const copy = cloneBatch(batch);
      byId.set(key, copy);
      if (copy.requestId) {
        byRequestId.set(reqKey(copy.spaceId, copy.requestId), copy.batchId);
      }
      return { batch: cloneBatch(copy), replayed: false };
    },
    async clear() {
      byId.clear();
      byRequestId.clear();
    },
  };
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

async function resolveSpaceImportExportAccess(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceImportExportAccess> {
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
      "Active space membership is required for space import/export.",
      "SPACE_MEMBERSHIP_REQUIRED",
    );
  }
  if (membership.member.role === GUEST_ROLE) {
    throw new ClientError(
      "FORBIDDEN",
      "Guests cannot access space import/export operations.",
      "IMPORT_EXPORT_FORBIDDEN",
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

async function requireImportExportManager(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceImportExportAccess> {
  const access = await resolveSpaceImportExportAccess(prisma, actor);
  if (!access.isManager) {
    throw new ClientError(
      "FORBIDDEN",
      "Only space or organization managers can execute or retry space imports.",
      "IMPORT_EXPORT_MANAGER_REQUIRED",
    );
  }
  return access;
}

export function importExportRoutes(
  { deps, authed }: RouterContext,
  options: ImportExportRoutesOptions = {},
) {
  let defaultPrismaBatchRepository: ImportBatchRepository | undefined;
  const resolveBatchRepository = (): ImportBatchRepository => {
    if (options.batchRepository) return options.batchRepository;
    if (!defaultPrismaBatchRepository) {
      defaultPrismaBatchRepository = createPrismaBatchRepository(deps.prisma);
    }
    return defaultPrismaBatchRepository;
  };
  const buildStore = (
    access: SpaceImportExportAccess,
    actor: Actor,
    batchRepository: ImportBatchRepository = resolveBatchRepository(),
  ): ImportExportStore =>
    options.createStore
      ? options.createStore({ prisma: deps.prisma, access, actor, batchRepository })
      : createPrismaImportExportStore({
          prisma: deps.prisma,
          access,
          actor,
          batchRepository,
        });
  const nowIso = () => options.now?.() ?? new Date().toISOString();

  const procedures = (authed as RouterContext["authed"] & ImportExportAuthed).importExport;

  return {
    importExport: {
      exportBundle: procedures.exportBundle.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const includeArchivedTickets = input.includeArchivedTickets ?? false;
        const snapshot = await store.getSpaceSnapshot(access.spaceId, { includeArchivedTickets });
        return exportSpaceBundle(snapshot, {
          exportedAt: nowIso(),
          includeArchivedTickets,
        });
      }),

      exportTicketsCsv: procedures.exportTicketsCsv.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const includeArchivedTickets = input.includeArchivedTickets ?? false;
        const snapshot = await store.getSpaceSnapshot(access.spaceId, { includeArchivedTickets });
        const bundle = exportSpaceBundle(snapshot, {
          exportedAt: nowIso(),
          includeArchivedTickets,
        });
        const exported = exportTicketsToCsv(bundle.tickets);
        return {
          ...exported,
          redactionAudit: mergeAudits(bundle.redactionAudit, exported.redactionAudit),
        };
      }),

      preflight: procedures.preflight.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const conflictStrategy: ImportConflictStrategy = input.conflictStrategy ?? "skip";

        if (input.csv !== undefined) {
          const csvParse = parseTicketsCsv(input.csv, {
            columnMapping: input.columnMapping,
            defaultStatus: input.defaultStatus,
            defaultPriority: input.defaultPriority,
          });
          if (csvParse.errors.length > 0) {
            return {
              valid: false,
              canExecute: false,
              schemaVersion: SPACE_PACKAGE_SCHEMA_VERSION,
              conflictStrategy,
              formatErrors: csvParse.errors.map((err) => ({
                path: err.column ? `row:${err.row}.${err.column}` : `row:${err.row}`,
                code: err.code,
                message: err.message,
              })),
              items: [],
              missingDependencies: [],
              redactionAudit: {
                redactedFieldCount: 0,
                redactedPatternCount: 0,
                totalRedactedCount: 0,
                redactedPaths: [],
              },
              summary: {
                totalItems: 0,
                toCreate: 0,
                toUpdate: 0,
                toSkipDuplicate: 0,
                formatErrorCount: csvParse.errors.length,
                missingDependencyCount: 0,
              },
              csvParse,
            };
          }
          const snapshot = await store.getSpaceSnapshot(access.spaceId, {
            includeArchivedTickets: false,
          });
          const bundle = ticketsCsvToBundle(
            csvParse,
            { sourceSpaceId: access.spaceId, name: snapshot.space.name },
            nowIso(),
          );
          const targetState = await store.getTargetState(access.spaceId);
          return {
            ...preflightImport(bundle, targetState, { conflictStrategy }),
            csvParse,
          };
        }

        const targetState = await store.getTargetState(access.spaceId);
        return {
          ...preflightImport(input.bundle, targetState, { conflictStrategy }),
          csvParse: null,
        };
      }),

      execute: procedures.execute.handler(async ({ context, input }) => {
        const access = await requireImportExportManager(deps.prisma, context.actor);
        const baseRepository = resolveBatchRepository();
        let conflictReplayBatch: ImportBatchRecord | null = null;
        const executeRepository: ImportBatchRepository = {
          getBatch: (spaceId, batchId) => baseRepository.getBatch(spaceId, batchId),
          findBatchByRequestId: (spaceId, requestId) =>
            baseRepository.findBatchByRequestId(spaceId, requestId),
          saveBatch: async (batch) => {
            const saved = await baseRepository.saveBatch(batch, { mode: "create" });
            if (saved.replayed) {
              conflictReplayBatch = saved.batch;
            }
            return saved;
          },
          clear: () => baseRepository.clear(),
        };
        const store = buildStore(access, context.actor, executeRepository);

        let bundlePayload: unknown = input.bundle;
        if (input.csv !== undefined) {
          const csvParse = parseTicketsCsv(input.csv, {
            columnMapping: input.columnMapping,
            defaultStatus: input.defaultStatus,
            defaultPriority: input.defaultPriority,
          });
          if (csvParse.errors.length > 0) {
            const detail = csvParse.errors
              .map((err) => `row ${err.row}${err.column ? ` (${err.column})` : ""}: ${err.message}`)
              .join("; ");
            throw new ClientError("BAD_REQUEST", `CSV import failed validation: ${detail}`);
          }
          const snapshot = await store.getSpaceSnapshot(access.spaceId, {
            includeArchivedTickets: false,
          });
          bundlePayload = ticketsCsvToBundle(
            csvParse,
            { sourceSpaceId: access.spaceId, name: snapshot.space.name },
            nowIso(),
          );
        }

        const executed = await executeImport(store, {
          spaceId: access.spaceId,
          actorUserId: context.actor.userId,
          bundle: bundlePayload,
          requestId: input.requestId,
          batchId: input.batchId,
          conflictStrategy: input.conflictStrategy,
          now: nowIso(),
        });
        if (!executed.replayed && conflictReplayBatch) {
          return { batch: conflictReplayBatch, replayed: true };
        }
        return executed;
      }),

      getBatch: procedures.getBatch.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        return await getImportBatch(store, {
          spaceId: access.spaceId,
          batchId: input.batchId,
        });
      }),

      retryBatch: procedures.retryBatch.handler(async ({ context, input }) => {
        const access = await requireImportExportManager(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        return await retryImportBatch(store, {
          spaceId: access.spaceId,
          batchId: input.batchId,
          actorUserId: context.actor.userId,
          itemSourceKeys: input.itemSourceKeys,
          now: nowIso(),
        });
      }),
    },
  };
}
