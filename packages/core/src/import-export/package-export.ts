import type { TicketPriority, TicketStatus } from "@rakazo/contracts";
import { coerceTicketPriority, TICKET_PRIORITIES, TICKET_STATUSES } from "@rakazo/contracts";

export const SPACE_PACKAGE_SCHEMA_VERSION = "rakazo.space-package/v1" as const;
export const SUPPORTED_PACKAGE_SCHEMA_VERSIONS = [SPACE_PACKAGE_SCHEMA_VERSION] as const;

export type ImportEntityKind =
  | "status"
  | "label"
  | "skill"
  | "mcp"
  | "agent"
  | "crew"
  | "ticket"
  | "ticket_link";

export const IMPORT_ENTITY_ORDER: readonly ImportEntityKind[] = [
  "status",
  "label",
  "skill",
  "mcp",
  "agent",
  "crew",
  "ticket",
  "ticket_link",
] as const;

export type ImportConflictStrategy = "skip" | "update";

export interface RedactionAuditSummary {
  redactedFieldCount: number;
  redactedPatternCount: number;
  totalRedactedCount: number;
  redactedPaths: string[];
}

export interface ExportedSpaceMeta {
  sourceSpaceId: string;
  name: string;
  identifier?: string | null;
  description?: string;
  defaultLanguage?: "zh-CN" | "en";
  priorityLevels?: 4 | 5;
  metadata?: Record<string, unknown>;
}

export interface ExportedTaskStatus {
  sourceKey: string;
  name: string;
  category: string;
  color?: string;
  position?: number;
  isDefault?: boolean;
  description?: string;
}

export interface ExportedTaskLabel {
  sourceKey: string;
  name: string;
  color?: string;
  description?: string;
  groupName?: string | null;
}

export interface ExportedSkillDeclaration {
  sourceKey: string;
  name: string;
  version?: string;
  origin?: string;
  description?: string;
  entryPath?: string;
  metadata?: Record<string, unknown>;
}

export interface ExportedMcpDeclaration {
  sourceKey: string;
  name: string;
  serverUrl?: string;
  transport?: string;
  allowedTools?: string[];
  accountHint?: string;
  metadata?: Record<string, unknown>;
}

export interface ExportedAgent {
  sourceKey: string;
  name: string;
  description?: string;
  instructions?: string;
  modelProvider?: string | null;
  modelId?: string | null;
  privacyMode?: string | null;
  skillKeys?: string[];
  mcpServerKeys?: string[];
  metadata?: Record<string, unknown>;
}

export interface ExportedCrew {
  sourceKey: string;
  name: string;
  description?: string;
  instructions?: string;
  leaderAgentKey?: string | null;
  memberAgentKeys?: string[];
  sharedTaskDirectory?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ExportedAttachmentSummary {
  sourceKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  contentPreview?: string;
}

export interface ExportedTicket {
  sourceKey: string;
  sourceRef?: string;
  title: string;
  description?: string | null;
  status: TicketStatus;
  priority: TicketPriority;
  statusKey?: string | null;
  labelKeys?: string[];
  assigneeAgentKey?: string | null;
  assigneeCrewKey?: string | null;
  assigneeMemberEmail?: string | null;
  estimateHours?: number | null;
  dueDate?: string | null;
  completedAt?: string | null;
  archivedAt?: string | null;
  attachments?: ExportedAttachmentSummary[];
  metadata?: Record<string, unknown>;
}

export interface ExportedTicketLink {
  sourceKey: string;
  fromSourceKey: string;
  toSourceKey: string;
  kind: string;
}

export interface SpaceSnapshot {
  space: ExportedSpaceMeta & Record<string, unknown>;
  statuses?: Array<ExportedTaskStatus & Record<string, unknown>>;
  labels?: Array<ExportedTaskLabel & Record<string, unknown>>;
  skills?: Array<ExportedSkillDeclaration & Record<string, unknown>>;
  mcpServers?: Array<ExportedMcpDeclaration & Record<string, unknown>>;
  agents?: Array<ExportedAgent & Record<string, unknown>>;
  crews?: Array<ExportedCrew & Record<string, unknown>>;
  tickets?: Array<ExportedTicket & Record<string, unknown>>;
  ticketLinks?: Array<ExportedTicketLink & Record<string, unknown>>;
  credentials?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  [extra: string]: unknown;
}

export interface SpacePackageBundle {
  schemaVersion: typeof SPACE_PACKAGE_SCHEMA_VERSION;
  exportedAt: string;
  space: ExportedSpaceMeta;
  statuses: ExportedTaskStatus[];
  labels: ExportedTaskLabel[];
  skills: ExportedSkillDeclaration[];
  mcpServers: ExportedMcpDeclaration[];
  agents: ExportedAgent[];
  crews: ExportedCrew[];
  tickets: ExportedTicket[];
  ticketLinks: ExportedTicketLink[];
  redactionAudit: RedactionAuditSummary;
}

export type CsvTicketField =
  | "sourceKey"
  | "sourceRef"
  | "title"
  | "description"
  | "status"
  | "priority"
  | "labelKeys"
  | "assigneeAgentKey"
  | "assigneeCrewKey"
  | "assigneeMemberEmail"
  | "estimateHours"
  | "dueDate"
  | "attachmentDigests";

export interface CsvParseError {
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface CsvParseResult {
  tickets: ExportedTicket[];
  errors: CsvParseError[];
  totalRows: number;
  validRows: number;
  headers: string[];
  resolvedMapping: Partial<Record<CsvTicketField, string>>;
}

export type MissingDependencyKind = "skill" | "mcp" | "model_connection" | "member";

export interface MissingDependency {
  kind: MissingDependencyKind;
  dependencyKey: string;
  referencedBy: string[];
  severity: "blocking" | "warning";
  message: string;
  suggestedAction: string;
}

export interface PreflightFormatError {
  path: string;
  code: string;
  message: string;
}

export type PreflightItemAction = "create" | "skip_duplicate" | "update";

export interface PreflightItemPlan {
  kind: ImportEntityKind;
  sourceKey: string;
  label: string;
  action: PreflightItemAction;
  reason?: string;
}

export interface TargetSpaceState {
  spaceId: string;
  existingEntities: Record<ImportEntityKind, Record<string, string>>;
  installedSkillKeys: readonly string[];
  configuredMcpKeys: readonly string[];
  connectedModelProviders: readonly string[];
  memberEmails: readonly string[];
}

export interface ImportPreflightResult {
  valid: boolean;
  canExecute: boolean;
  schemaVersion: string | null;
  conflictStrategy: ImportConflictStrategy;
  formatErrors: PreflightFormatError[];
  items: PreflightItemPlan[];
  missingDependencies: MissingDependency[];
  redactionAudit: RedactionAuditSummary;
  summary: {
    totalItems: number;
    toCreate: number;
    toUpdate: number;
    toSkipDuplicate: number;
    formatErrorCount: number;
    missingDependencyCount: number;
  };
}

export type ImportBatchStatus = "completed" | "partial_failed" | "failed";
export type ImportBatchItemStatus = "created" | "updated" | "skipped_duplicate" | "failed";

export interface ImportBatchItemRecord {
  kind: ImportEntityKind;
  sourceKey: string;
  label: string;
  plannedAction: PreflightItemAction;
  status: ImportBatchItemStatus;
  targetId: string | null;
  attempts: number;
  error: string | null;
  payload?: Record<string, unknown>;
}

export interface ImportBatchCounts {
  total: number;
  created: number;
  updated: number;
  skippedDuplicate: number;
  failed: number;
}

export interface ImportBatchRecord {
  batchId: string;
  requestId: string | null;
  spaceId: string;
  actorUserId: string;
  schemaVersion: string;
  conflictStrategy: ImportConflictStrategy;
  status: ImportBatchStatus;
  counts: ImportBatchCounts;
  missingDependencies: MissingDependency[];
  redactionAudit: RedactionAuditSummary;
  items: ImportBatchItemRecord[];
  retryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExecuteImportResult {
  batch: ImportBatchRecord;
  replayed: boolean;
}

export interface RetryImportBatchResult {
  batch: ImportBatchRecord;
  retriedItemCount: number;
  resolvedItemCount: number;
}

export interface ImportExportStore {
  getSpaceSnapshot(
    spaceId: string,
    options?: { includeArchivedTickets?: boolean },
  ): Promise<SpaceSnapshot>;
  getTargetState(spaceId: string): Promise<TargetSpaceState>;
  applyEntity(
    spaceId: string,
    kind: ImportEntityKind,
    entity: Record<string, unknown>,
    action: "create" | "update",
  ): Promise<{ targetId: string }>;
  getBatch(spaceId: string, batchId: string): Promise<ImportBatchRecord | null>;
  findBatchByRequestId(spaceId: string, requestId: string): Promise<ImportBatchRecord | null>;
  saveBatch(batch: ImportBatchRecord): Promise<void>;
}

export const VALID_STATUS_SET = new Set<string>(TICKET_STATUSES);
export const VALID_PRIORITY_SET = new Set<string>(TICKET_PRIORITIES);

const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /^api[-_]?key$/i,
  /^x[-_]?api[-_]?key$/i,
  /^oauth[-_]?token$/i,
  /^access[-_]?token$/i,
  /^refresh[-_]?token$/i,
  /^id[-_]?token$/i,
  /^bearer[-_]?token$/i,
  /^session[-_]?token$/i,
  /^auth[-_]?token$/i,
  /^token$/i,
  /token$/i,
  /^client[-_]?secret$/i,
  /^webhook[-_]?secret$/i,
  /^signing[-_]?secret$/i,
  /^app[-_]?secret$/i,
  /^secret(s|id|key|value)?$/i,
  /secret$/i,
  /^set[-_]?cookie$/i,
  /^cookie(s)?$/i,
  /cookie$/i,
  /^private[-_]?key$/i,
  /^ssh[-_]?key$/i,
  /^pem$/i,
  /^passphrase$/i,
  /^pass(word|wd)$/i,
  /^credential(s)?$/i,
  /^authorization$/i,
  /^auth[-_]?header(s)?$/i,
];

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{12,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*\b/gi,
];

const URL_CREDENTIALS_PATTERN = /\b(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSensitiveKey(key: string): boolean {
  const trimmed = key.trim();
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function sanitizeStringValue(
  value: string,
  path: string,
  audit: { redactedPatternCount: number; redactedPaths: Set<string> },
): string {
  let next = value;
  let hitCount = 0;

  next = next.replace(URL_CREDENTIALS_PATTERN, (_match, protocol: string) => {
    hitCount += 1;
    return `${protocol}[REDACTED]@`;
  });

  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    next = next.replace(pattern, () => {
      hitCount += 1;
      return "[REDACTED]";
    });
  }

  if (hitCount > 0) {
    audit.redactedPatternCount += hitCount;
    audit.redactedPaths.add(path);
  }
  return next;
}

/**
 * Recursively strips credential fields (API keys, OAuth tokens, secrets, cookies, private keys,
 * authorization headers) and scrubs embedded secret patterns from strings.
 */
export function redactSensitiveData<T>(
  input: T,
  rootPath = "root",
): { value: T; audit: RedactionAuditSummary } {
  const tracker = {
    redactedFieldCount: 0,
    redactedPatternCount: 0,
    redactedPaths: new Set<string>(),
  };

  function walk(node: unknown, path: string): unknown {
    if (typeof node === "string") {
      return sanitizeStringValue(node, path, tracker);
    }
    if (Array.isArray(node)) {
      return node.map((item, index) => walk(item, `${path}[${index}]`));
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const cleaned: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) {
      const childPath = `${path}.${key}`;
      if (isSensitiveKey(key)) {
        if (child !== undefined && child !== null && child !== "") {
          tracker.redactedFieldCount += 1;
          tracker.redactedPaths.add(childPath);
        }
        continue;
      }
      cleaned[key] = walk(child, childPath);
    }
    return cleaned;
  }

  const value = walk(input, rootPath) as T;
  const redactedPaths = [...tracker.redactedPaths].sort();
  return {
    value,
    audit: {
      redactedFieldCount: tracker.redactedFieldCount,
      redactedPatternCount: tracker.redactedPatternCount,
      totalRedactedCount: tracker.redactedFieldCount + tracker.redactedPatternCount,
      redactedPaths,
    },
  };
}

export function mergeRedactionAudits(
  ...audits: readonly (RedactionAuditSummary | undefined)[]
): RedactionAuditSummary {
  let redactedFieldCount = 0;
  let redactedPatternCount = 0;
  const paths = new Set<string>();
  for (const audit of audits) {
    if (!audit) continue;
    redactedFieldCount += audit.redactedFieldCount;
    redactedPatternCount += audit.redactedPatternCount;
    for (const entry of audit.redactedPaths) paths.add(entry);
  }
  return {
    redactedFieldCount,
    redactedPatternCount,
    totalRedactedCount: redactedFieldCount + redactedPatternCount,
    redactedPaths: [...paths].sort(),
  };
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  if (!isPlainObject(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    if (entry !== undefined) sorted[key] = sortObjectKeys(entry);
  }
  return sorted;
}

export function canonicalEntityFingerprint(entity: Record<string, unknown>): string {
  return JSON.stringify(sortObjectKeys(entity));
}

function normalizeStatus(value: string | null | undefined): TicketStatus {
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (VALID_STATUS_SET.has(lowered)) return lowered as TicketStatus;
  }
  return "todo";
}

function cleanMetadata(
  record: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!record || Object.keys(record).length === 0) return undefined;
  return record;
}

function normalizeSpaceMeta(raw: Record<string, unknown>): ExportedSpaceMeta {
  const meta: ExportedSpaceMeta = {
    sourceSpaceId: String(raw.sourceSpaceId ?? ""),
    name: String(raw.name ?? ""),
  };
  if (raw.identifier !== undefined) meta.identifier = raw.identifier as string | null;
  if (typeof raw.description === "string") meta.description = raw.description;
  if (raw.defaultLanguage === "zh-CN" || raw.defaultLanguage === "en") {
    meta.defaultLanguage = raw.defaultLanguage;
  }
  if (raw.priorityLevels === 4 || raw.priorityLevels === 5) {
    meta.priorityLevels = raw.priorityLevels;
  }
  if (isPlainObject(raw.metadata)) {
    const cleaned = cleanMetadata(raw.metadata);
    if (cleaned) meta.metadata = cleaned;
  }
  return meta;
}

function normalizeAttachmentSummary(raw: Record<string, unknown>): ExportedAttachmentSummary {
  return {
    sourceKey: String(raw.sourceKey ?? ""),
    filename: String(raw.filename ?? ""),
    mimeType: String(raw.mimeType ?? "application/octet-stream"),
    sizeBytes: Number.isFinite(Number(raw.sizeBytes))
      ? Math.max(0, Math.trunc(Number(raw.sizeBytes)))
      : 0,
    sha256: String(raw.sha256 ?? ""),
    ...(typeof raw.contentPreview === "string" ? { contentPreview: raw.contentPreview } : {}),
  };
}

function normalizeExportedTicket(raw: Record<string, unknown>): ExportedTicket {
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments
        .filter(isPlainObject)
        .map(normalizeAttachmentSummary)
        .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey))
    : undefined;
  return {
    sourceKey: String(raw.sourceKey ?? ""),
    ...(typeof raw.sourceRef === "string" && raw.sourceRef ? { sourceRef: raw.sourceRef } : {}),
    title: String(raw.title ?? ""),
    ...(raw.description !== undefined ? { description: raw.description as string | null } : {}),
    status: normalizeStatus(typeof raw.status === "string" ? raw.status : undefined),
    priority: coerceTicketPriority(typeof raw.priority === "string" ? raw.priority : undefined),
    ...(raw.statusKey !== undefined ? { statusKey: raw.statusKey as string | null } : {}),
    ...(Array.isArray(raw.labelKeys)
      ? { labelKeys: [...new Set(raw.labelKeys.map(String))].sort() }
      : {}),
    ...(raw.assigneeAgentKey !== undefined
      ? { assigneeAgentKey: raw.assigneeAgentKey as string | null }
      : {}),
    ...(raw.assigneeCrewKey !== undefined
      ? { assigneeCrewKey: raw.assigneeCrewKey as string | null }
      : {}),
    ...(raw.assigneeMemberEmail !== undefined
      ? { assigneeMemberEmail: raw.assigneeMemberEmail as string | null }
      : {}),
    ...(raw.estimateHours !== undefined
      ? { estimateHours: raw.estimateHours as number | null }
      : {}),
    ...(raw.dueDate !== undefined ? { dueDate: raw.dueDate as string | null } : {}),
    ...(raw.completedAt !== undefined ? { completedAt: raw.completedAt as string | null } : {}),
    ...(raw.archivedAt !== undefined ? { archivedAt: raw.archivedAt as string | null } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(isPlainObject(raw.metadata) && Object.keys(raw.metadata).length > 0
      ? { metadata: raw.metadata }
      : {}),
  };
}

/**
 * Exports a space snapshot into a deterministic, versioned JSON package bundle while stripping
 * all credentials and recording a redaction audit summary.
 */
export function exportSpaceBundle(
  snapshot: SpaceSnapshot,
  options: { exportedAt?: string; includeArchivedTickets?: boolean } = {},
): SpacePackageBundle {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const includeArchivedTickets = options.includeArchivedTickets ?? true;
  const { value: sanitized, audit } = redactSensitiveData(snapshot, "snapshot");

  const statuses: ExportedTaskStatus[] = (sanitized.statuses ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      category: String(item.category),
      ...(typeof item.color === "string" ? { color: item.color } : {}),
      ...(typeof item.position === "number" ? { position: item.position } : {}),
      ...(typeof item.isDefault === "boolean" ? { isDefault: item.isDefault } : {}),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const labels: ExportedTaskLabel[] = (sanitized.labels ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      ...(typeof item.color === "string" ? { color: item.color } : {}),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(item.groupName !== undefined ? { groupName: item.groupName } : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const skills: ExportedSkillDeclaration[] = (sanitized.skills ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      ...(typeof item.version === "string" ? { version: item.version } : {}),
      ...(typeof item.origin === "string" ? { origin: item.origin } : {}),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(typeof item.entryPath === "string" ? { entryPath: item.entryPath } : {}),
      ...(isPlainObject(item.metadata) && Object.keys(item.metadata).length > 0
        ? { metadata: item.metadata }
        : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const mcpServers: ExportedMcpDeclaration[] = (sanitized.mcpServers ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      ...(typeof item.serverUrl === "string" ? { serverUrl: item.serverUrl } : {}),
      ...(typeof item.transport === "string" ? { transport: item.transport } : {}),
      ...(Array.isArray(item.allowedTools)
        ? { allowedTools: [...new Set(item.allowedTools.map(String))].sort() }
        : {}),
      ...(typeof item.accountHint === "string" ? { accountHint: item.accountHint } : {}),
      ...(isPlainObject(item.metadata) && Object.keys(item.metadata).length > 0
        ? { metadata: item.metadata }
        : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const agents: ExportedAgent[] = (sanitized.agents ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(typeof item.instructions === "string" ? { instructions: item.instructions } : {}),
      ...(item.modelProvider !== undefined ? { modelProvider: item.modelProvider } : {}),
      ...(item.modelId !== undefined ? { modelId: item.modelId } : {}),
      ...(item.privacyMode !== undefined ? { privacyMode: item.privacyMode } : {}),
      ...(Array.isArray(item.skillKeys)
        ? { skillKeys: [...new Set(item.skillKeys.map(String))].sort() }
        : {}),
      ...(Array.isArray(item.mcpServerKeys)
        ? { mcpServerKeys: [...new Set(item.mcpServerKeys.map(String))].sort() }
        : {}),
      ...(isPlainObject(item.metadata) && Object.keys(item.metadata).length > 0
        ? { metadata: item.metadata }
        : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const crews: ExportedCrew[] = (sanitized.crews ?? [])
    .map((item) => ({
      sourceKey: String(item.sourceKey),
      name: String(item.name),
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(typeof item.instructions === "string" ? { instructions: item.instructions } : {}),
      ...(item.leaderAgentKey !== undefined ? { leaderAgentKey: item.leaderAgentKey } : {}),
      ...(Array.isArray(item.memberAgentKeys)
        ? { memberAgentKeys: [...new Set(item.memberAgentKeys.map(String))].sort() }
        : {}),
      ...(typeof item.sharedTaskDirectory === "boolean"
        ? { sharedTaskDirectory: item.sharedTaskDirectory }
        : {}),
      ...(isPlainObject(item.metadata) && Object.keys(item.metadata).length > 0
        ? { metadata: item.metadata }
        : {}),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const rawTickets = (sanitized.tickets ?? []).filter(
    (ticket) => includeArchivedTickets || !ticket.archivedAt,
  );
  const tickets = rawTickets
    .map((ticket) => normalizeExportedTicket(ticket))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  const includedTicketKeys = new Set(tickets.map((ticket) => ticket.sourceKey));
  const ticketLinks: ExportedTicketLink[] = (sanitized.ticketLinks ?? [])
    .filter(
      (link) =>
        includedTicketKeys.has(String(link.fromSourceKey)) &&
        includedTicketKeys.has(String(link.toSourceKey)),
    )
    .map((link) => ({
      sourceKey:
        typeof link.sourceKey === "string" && link.sourceKey.trim()
          ? link.sourceKey.trim()
          : `${link.fromSourceKey}:${link.kind}:${link.toSourceKey}`,
      fromSourceKey: String(link.fromSourceKey),
      toSourceKey: String(link.toSourceKey),
      kind: String(link.kind),
    }))
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));

  return {
    schemaVersion: SPACE_PACKAGE_SCHEMA_VERSION,
    exportedAt,
    space: normalizeSpaceMeta(sanitized.space),
    statuses,
    labels,
    skills,
    mcpServers,
    agents,
    crews,
    tickets,
    ticketLinks,
    redactionAudit: audit,
  };
}
