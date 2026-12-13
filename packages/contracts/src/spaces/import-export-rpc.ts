import { oc } from "@orpc/contract";
import { z } from "zod";
import { TicketPrioritySchema, TicketStatusSchema } from "../artifacts/board.js";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";

export const IMPORT_EXPORT_SCHEMA_VERSION = "rakazo.space-package/v1" as const;

const safeId = Id.max(160);

function safeText(max = 2000) {
  return z.string().max(max).refine(hasNoNulByte, NO_NUL_MESSAGE);
}

function nonEmptyText(max = 2000) {
  return safeText(max).refine((value) => value.trim().length > 0, "Must not be blank");
}

const metadataRecord = z.record(safeText(120), z.unknown());

const importEntityKindSchema = z.enum([
  "status",
  "label",
  "skill",
  "mcp",
  "agent",
  "crew",
  "ticket",
  "ticket_link",
]);

const importConflictStrategySchema = z.enum(["skip", "update"]);
const missingDependencyKindSchema = z.enum(["skill", "mcp", "model_connection", "member"]);
const preflightItemActionSchema = z.enum(["create", "skip_duplicate", "update"]);
const importBatchStatusSchema = z.enum(["completed", "partial_failed", "failed"]);
const importBatchItemStatusSchema = z.enum(["created", "updated", "skipped_duplicate", "failed"]);

const redactionAuditSummarySchema = z.strictObject({
  redactedFieldCount: z.int().nonnegative(),
  redactedPatternCount: z.int().nonnegative(),
  totalRedactedCount: z.int().nonnegative(),
  redactedPaths: z.array(safeText(500)),
});

const exportedSpaceMetaSchema = z.strictObject({
  sourceSpaceId: safeId,
  name: nonEmptyText(200),
  identifier: safeText(80).nullable().optional(),
  description: safeText(4000).optional(),
  defaultLanguage: z.enum(["zh-CN", "en"]).optional(),
  priorityLevels: z.union([z.literal(4), z.literal(5)]).optional(),
  metadata: metadataRecord.optional(),
});

const exportedTaskStatusSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(120),
  category: nonEmptyText(80),
  color: safeText(40).optional(),
  position: z.int().optional(),
  isDefault: z.boolean().optional(),
  description: safeText(1000).optional(),
});

const exportedTaskLabelSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(120),
  color: safeText(40).optional(),
  description: safeText(1000).optional(),
  groupName: safeText(120).nullable().optional(),
});

const exportedSkillDeclarationSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(200),
  version: safeText(80).optional(),
  origin: safeText(80).optional(),
  description: safeText(4000).optional(),
  entryPath: safeText(500).optional(),
  metadata: metadataRecord.optional(),
});

const exportedMcpDeclarationSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(200),
  serverUrl: safeText(1000).optional(),
  transport: safeText(80).optional(),
  allowedTools: z.array(safeText(200)).max(256).optional(),
  accountHint: safeText(200).optional(),
  metadata: metadataRecord.optional(),
});

const exportedAgentSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(200),
  description: safeText(4000).optional(),
  instructions: safeText(32_000).optional(),
  modelProvider: safeText(120).nullable().optional(),
  modelId: safeText(200).nullable().optional(),
  privacyMode: safeText(80).nullable().optional(),
  skillKeys: z.array(safeId).max(256).optional(),
  mcpServerKeys: z.array(safeId).max(256).optional(),
  metadata: metadataRecord.optional(),
});

const exportedCrewSchema = z.strictObject({
  sourceKey: safeId,
  name: nonEmptyText(200),
  description: safeText(4000).optional(),
  instructions: safeText(32_000).optional(),
  leaderAgentKey: safeId.nullable().optional(),
  memberAgentKeys: z.array(safeId).max(256).optional(),
  sharedTaskDirectory: z.boolean().optional(),
  metadata: metadataRecord.optional(),
});

const exportedAttachmentSummarySchema = z.strictObject({
  sourceKey: safeId,
  filename: nonEmptyText(300),
  mimeType: nonEmptyText(200),
  sizeBytes: z.int().nonnegative(),
  sha256: safeText(128),
  contentPreview: safeText(2000).optional(),
});

const exportedTicketSchema = z.strictObject({
  sourceKey: safeId,
  sourceRef: safeText(120).optional(),
  title: nonEmptyText(400),
  description: safeText(32_000).nullable().optional(),
  status: TicketStatusSchema,
  priority: TicketPrioritySchema,
  statusKey: safeId.nullable().optional(),
  labelKeys: z.array(safeId).max(64).optional(),
  assigneeAgentKey: safeId.nullable().optional(),
  assigneeCrewKey: safeId.nullable().optional(),
  assigneeMemberEmail: safeText(320).nullable().optional(),
  estimateHours: z.number().finite().min(0).max(100_000).nullable().optional(),
  dueDate: safeText(64).nullable().optional(),
  completedAt: safeText(64).nullable().optional(),
  archivedAt: safeText(64).nullable().optional(),
  attachments: z.array(exportedAttachmentSummarySchema).max(64).optional(),
  metadata: metadataRecord.optional(),
});

const exportedTicketLinkSchema = z.strictObject({
  sourceKey: safeId,
  fromSourceKey: safeId,
  toSourceKey: safeId,
  kind: nonEmptyText(80),
});

export const spacePackageBundleSchema = z.strictObject({
  schemaVersion: z.literal(IMPORT_EXPORT_SCHEMA_VERSION),
  exportedAt: IsoDate,
  space: exportedSpaceMetaSchema,
  statuses: z.array(exportedTaskStatusSchema).max(200),
  labels: z.array(exportedTaskLabelSchema).max(500),
  skills: z.array(exportedSkillDeclarationSchema).max(200),
  mcpServers: z.array(exportedMcpDeclarationSchema).max(200),
  agents: z.array(exportedAgentSchema).max(200),
  crews: z.array(exportedCrewSchema).max(200),
  tickets: z.array(exportedTicketSchema).max(5000),
  ticketLinks: z.array(exportedTicketLinkSchema).max(10_000),
  redactionAudit: redactionAuditSummarySchema,
});

const spacePackageBundleInputSchema = z.strictObject({
  schemaVersion: nonEmptyText(120),
  exportedAt: IsoDate.optional(),
  space: exportedSpaceMetaSchema,
  statuses: z.array(exportedTaskStatusSchema).max(200).optional(),
  labels: z.array(exportedTaskLabelSchema).max(500).optional(),
  skills: z.array(exportedSkillDeclarationSchema).max(200).optional(),
  mcpServers: z.array(exportedMcpDeclarationSchema).max(200).optional(),
  agents: z.array(exportedAgentSchema).max(200).optional(),
  crews: z.array(exportedCrewSchema).max(200).optional(),
  tickets: z.array(exportedTicketSchema).max(5000).optional(),
  ticketLinks: z.array(exportedTicketLinkSchema).max(10_000).optional(),
  redactionAudit: redactionAuditSummarySchema.optional(),
});

const csvColumnMappingSchema = z.strictObject({
  sourceKey: nonEmptyText(120).optional(),
  sourceRef: nonEmptyText(120).optional(),
  title: nonEmptyText(120).optional(),
  description: nonEmptyText(120).optional(),
  status: nonEmptyText(120).optional(),
  priority: nonEmptyText(120).optional(),
  labelKeys: nonEmptyText(120).optional(),
  assigneeAgentKey: nonEmptyText(120).optional(),
  assigneeCrewKey: nonEmptyText(120).optional(),
  assigneeMemberEmail: nonEmptyText(120).optional(),
  estimateHours: nonEmptyText(120).optional(),
  dueDate: nonEmptyText(120).optional(),
  attachmentDigests: nonEmptyText(120).optional(),
});

const csvParseErrorSchema = z.strictObject({
  row: z.int().positive(),
  column: safeText(200),
  code: nonEmptyText(80),
  message: nonEmptyText(1000),
});

const csvParseResultSchema = z.strictObject({
  tickets: z.array(exportedTicketSchema),
  errors: z.array(csvParseErrorSchema),
  totalRows: z.int().nonnegative(),
  validRows: z.int().nonnegative(),
  headers: z.array(safeText(200)),
  resolvedMapping: csvColumnMappingSchema,
});

const missingDependencySchema = z.strictObject({
  kind: missingDependencyKindSchema,
  dependencyKey: safeId,
  referencedBy: z.array(safeText(300)),
  severity: z.enum(["blocking", "warning"]),
  message: nonEmptyText(1000),
  suggestedAction: nonEmptyText(1000),
});

const preflightFormatErrorSchema = z.strictObject({
  path: safeText(300),
  code: nonEmptyText(80),
  message: nonEmptyText(1000),
});

const preflightItemPlanSchema = z.strictObject({
  kind: importEntityKindSchema,
  sourceKey: safeId,
  label: nonEmptyText(400),
  action: preflightItemActionSchema,
  reason: safeText(1000).optional(),
});

const importPreflightResultSchema = z.strictObject({
  valid: z.boolean(),
  canExecute: z.boolean(),
  schemaVersion: safeText(120).nullable(),
  conflictStrategy: importConflictStrategySchema,
  formatErrors: z.array(preflightFormatErrorSchema),
  items: z.array(preflightItemPlanSchema),
  missingDependencies: z.array(missingDependencySchema),
  redactionAudit: redactionAuditSummarySchema,
  summary: z.strictObject({
    totalItems: z.int().nonnegative(),
    toCreate: z.int().nonnegative(),
    toUpdate: z.int().nonnegative(),
    toSkipDuplicate: z.int().nonnegative(),
    formatErrorCount: z.int().nonnegative(),
    missingDependencyCount: z.int().nonnegative(),
  }),
  csvParse: csvParseResultSchema.nullable().optional(),
});

const importBatchItemRecordSchema = z.strictObject({
  kind: importEntityKindSchema,
  sourceKey: safeId,
  label: nonEmptyText(400),
  plannedAction: preflightItemActionSchema,
  status: importBatchItemStatusSchema,
  targetId: safeId.nullable(),
  attempts: z.int().nonnegative(),
  error: safeText(2000).nullable(),
  payload: metadataRecord.optional(),
});

const importBatchCountsSchema = z.strictObject({
  total: z.int().nonnegative(),
  created: z.int().nonnegative(),
  updated: z.int().nonnegative(),
  skippedDuplicate: z.int().nonnegative(),
  failed: z.int().nonnegative(),
});

const importBatchRecordSchema = z.strictObject({
  batchId: safeId,
  requestId: safeId.nullable(),
  spaceId: safeId,
  actorUserId: safeId,
  schemaVersion: nonEmptyText(120),
  conflictStrategy: importConflictStrategySchema,
  status: importBatchStatusSchema,
  counts: importBatchCountsSchema,
  missingDependencies: z.array(missingDependencySchema),
  redactionAudit: redactionAuditSummarySchema,
  items: z.array(importBatchItemRecordSchema),
  retryCount: z.int().nonnegative(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});

const importPayloadFields = {
  bundle: spacePackageBundleInputSchema.optional(),
  csv: z.string().min(1).max(2_000_000).refine(hasNoNulByte, NO_NUL_MESSAGE).optional(),
  columnMapping: csvColumnMappingSchema.optional(),
  defaultStatus: TicketStatusSchema.optional(),
  defaultPriority: TicketPrioritySchema.optional(),
  conflictStrategy: importConflictStrategySchema.optional(),
};

function hasSingleImportSource(value: { bundle?: unknown; csv?: string }): boolean {
  return Boolean(value.bundle) !== Boolean(value.csv);
}

// Space import/export procedures bind caller identity and space authorization on the server.
// Never accept caller claims, target space/organization overrides, or raw credential fields.
export const importExportRpc = {
  importExport: {
    exportBundle: oc
      .input(
        z.strictObject({
          includeArchivedTickets: z.boolean().optional(),
        }),
      )
      .output(spacePackageBundleSchema),
    exportTicketsCsv: oc
      .input(
        z.strictObject({
          includeArchivedTickets: z.boolean().optional(),
        }),
      )
      .output(
        z.strictObject({
          csv: z.string(),
          ticketCount: z.int().nonnegative(),
          redactionAudit: redactionAuditSummarySchema,
        }),
      ),
    preflight: oc
      .input(
        z.strictObject(importPayloadFields).refine(hasSingleImportSource, {
          message: "Provide exactly one of bundle or csv.",
        }),
      )
      .output(importPreflightResultSchema),
    execute: oc
      .input(
        z
          .strictObject({
            ...importPayloadFields,
            requestId: safeId.optional(),
            batchId: safeId.optional(),
          })
          .refine(hasSingleImportSource, {
            message: "Provide exactly one of bundle or csv.",
          }),
      )
      .output(
        z.strictObject({
          batch: importBatchRecordSchema,
          replayed: z.boolean(),
        }),
      ),
    getBatch: oc
      .input(
        z.strictObject({
          batchId: safeId,
        }),
      )
      .output(importBatchRecordSchema),
    retryBatch: oc
      .input(
        z.strictObject({
          batchId: safeId,
          itemSourceKeys: z.array(safeId).min(1).max(500).optional(),
        }),
      )
      .output(
        z.strictObject({
          batch: importBatchRecordSchema,
          retriedItemCount: z.int().nonnegative(),
          resolvedItemCount: z.int().nonnegative(),
        }),
      ),
  },
};
