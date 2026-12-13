import type { TicketPriority, TicketStatus } from "@rakazo/contracts";
import { coerceTicketPriority, TICKET_PRIORITIES, TICKET_STATUSES } from "@rakazo/contracts";
import { ClientError } from "../primitives/client-error.js";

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

const VALID_STATUS_SET = new Set<string>(TICKET_STATUSES);
const VALID_PRIORITY_SET = new Set<string>(TICKET_PRIORITIES);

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

const CSV_COLUMNS: readonly CsvTicketField[] = [
  "sourceKey",
  "sourceRef",
  "title",
  "description",
  "status",
  "priority",
  "labelKeys",
  "assigneeAgentKey",
  "assigneeCrewKey",
  "assigneeMemberEmail",
  "estimateHours",
  "dueDate",
  "attachmentDigests",
] as const;

const CSV_HEADER_ALIASES: Record<CsvTicketField, readonly string[]> = {
  sourceKey: ["sourcekey", "source_key", "key", "id", "源键", "任务键"],
  sourceRef: ["sourceref", "source_ref", "ref", "编号", "任务编号", "来源编号"],
  title: ["title", "summary", "subject", "name", "标题", "任务标题"],
  description: ["description", "desc", "body", "details", "描述", "详情"],
  status: ["status", "state", "状态"],
  priority: ["priority", "severity", "优先级"],
  labelKeys: ["labelkeys", "label_keys", "labels", "tags", "标签"],
  assigneeAgentKey: [
    "assigneeagentkey",
    "assignee_agent_key",
    "agent",
    "bot",
    "执行agent",
    "执行人agent",
  ],
  assigneeCrewKey: ["assigneecrewkey", "assignee_crew_key", "crew", "team", "执行小队", "小队"],
  assigneeMemberEmail: [
    "assigneememberemail",
    "assignee_member_email",
    "assignee",
    "email",
    "负责人邮箱",
    "成员邮箱",
  ],
  estimateHours: ["estimatehours", "estimate_hours", "estimate", "hours", "估时", "工时"],
  dueDate: ["duedate", "due_date", "due", "deadline", "截止日期"],
  attachmentDigests: ["attachmentdigests", "attachment_digests", "attachments", "附件摘要"],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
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

function mergeRedactionAudits(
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

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatAttachmentDigests(
  attachments: readonly ExportedAttachmentSummary[] | undefined,
): string {
  if (!attachments?.length) return "";
  return attachments
    .map(
      (item) =>
        `${item.sourceKey}|${item.filename}|${item.mimeType}|${item.sizeBytes}|${item.sha256}`,
    )
    .join(";");
}

function parseAttachmentDigests(raw: string): ExportedAttachmentSummary[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const segments = part.split("|");
      if (segments.length >= 5) {
        const [sourceKey, filename, mimeType, sizeText, sha256] = segments;
        return {
          sourceKey: sourceKey || `att-${index + 1}`,
          filename: filename || `attachment-${index + 1}`,
          mimeType: mimeType || "application/octet-stream",
          sizeBytes: Number.isFinite(Number(sizeText))
            ? Math.max(0, Math.trunc(Number(sizeText)))
            : 0,
          sha256: sha256 || "",
        };
      }
      const [filename, sha256] = part.split("#");
      return {
        sourceKey: `att-${index + 1}`,
        filename: (filename ?? "").trim() || `attachment-${index + 1}`,
        mimeType: "application/octet-stream",
        sizeBytes: 0,
        sha256: (sha256 ?? "").trim(),
      };
    });
}

/** Exports tickets as RFC-4180 CSV after scrubbing any embedded sensitive tokens. */
export function exportTicketsToCsv(tickets: readonly ExportedTicket[]): {
  csv: string;
  ticketCount: number;
  redactionAudit: RedactionAuditSummary;
} {
  const { value: sanitizedTickets, audit } = redactSensitiveData(tickets, "csvTickets");
  const headerLine = CSV_COLUMNS.join(",");
  const lines = [headerLine];
  for (const ticket of sanitizedTickets) {
    const values: Record<CsvTicketField, string> = {
      sourceKey: ticket.sourceKey,
      sourceRef: ticket.sourceRef ?? "",
      title: ticket.title,
      description: ticket.description ?? "",
      status: ticket.status,
      priority: ticket.priority,
      labelKeys: (ticket.labelKeys ?? []).join(";"),
      assigneeAgentKey: ticket.assigneeAgentKey ?? "",
      assigneeCrewKey: ticket.assigneeCrewKey ?? "",
      assigneeMemberEmail: ticket.assigneeMemberEmail ?? "",
      estimateHours: ticket.estimateHours == null ? "" : String(ticket.estimateHours),
      dueDate: ticket.dueDate ?? "",
      attachmentDigests: formatAttachmentDigests(ticket.attachments),
    };
    lines.push(CSV_COLUMNS.map((column) => escapeCsvCell(values[column])).join(","));
  }
  return {
    csv: lines.join("\n"),
    ticketCount: sanitizedTickets.length,
    redactionAudit: audit,
  };
}

function parseRawCsvRows(csvText: string): Array<{ lineNumber: number; cells: string[] }> {
  const source = csvText.replace(/^\uFEFF/, "");
  const rows: Array<{ lineNumber: number; cells: string[] }> = [];
  let currentCells: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let lineNumber = 1;
  let rowStartLine = 1;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (inQuotes) {
      if (char === '"') {
        if (next === '"') {
          currentField += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === "\n") lineNumber += 1;
        currentField += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      currentCells.push(currentField);
      currentField = "";
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && next === "\n") index += 1;
      currentCells.push(currentField);
      if (currentCells.some((cell) => cell.trim() !== "")) {
        rows.push({ lineNumber: rowStartLine, cells: currentCells });
      }
      currentCells = [];
      currentField = "";
      lineNumber += 1;
      rowStartLine = lineNumber;
      continue;
    }
    currentField += char;
  }

  currentCells.push(currentField);
  if (currentCells.some((cell) => cell.trim() !== "")) {
    rows.push({ lineNumber: rowStartLine, cells: currentCells });
  }
  return rows;
}

function resolveCsvColumnMapping(
  headers: readonly string[],
  explicit?: Partial<Record<CsvTicketField, string>>,
): {
  mapping: Partial<Record<CsvTicketField, number>>;
  resolvedMapping: Partial<Record<CsvTicketField, string>>;
  missingMappedColumns: CsvParseError[];
} {
  const headerByLower = new Map<string, { index: number; header: string }>();
  headers.forEach((header, index) => {
    const normalized = header.trim().toLowerCase();
    if (normalized && !headerByLower.has(normalized)) {
      headerByLower.set(normalized, { index, header: header.trim() });
    }
  });

  const mapping: Partial<Record<CsvTicketField, number>> = {};
  const resolvedMapping: Partial<Record<CsvTicketField, string>> = {};
  const missingMappedColumns: CsvParseError[] = [];

  for (const field of CSV_COLUMNS) {
    const customHeader = explicit?.[field]?.trim();
    if (customHeader) {
      const found = headerByLower.get(customHeader.toLowerCase());
      if (!found) {
        missingMappedColumns.push({
          row: 1,
          column: customHeader,
          code: "MISSING_MAPPED_COLUMN",
          message: `Mapped column "${customHeader}" for "${field}" does not exist in CSV header.`,
        });
      } else {
        mapping[field] = found.index;
        resolvedMapping[field] = found.header;
      }
      continue;
    }
    for (const alias of CSV_HEADER_ALIASES[field]) {
      const found = headerByLower.get(alias.toLowerCase());
      if (found) {
        mapping[field] = found.index;
        resolvedMapping[field] = found.header;
        break;
      }
    }
  }

  return { mapping, resolvedMapping, missingMappedColumns };
}

function isValidIsoDateOrDateTime(value: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && value.includes("T");
}

/**
 * Parses a CSV ticket sheet with optional custom column mapping, required-field validation, and
 * row-level error diagnostics.
 */
export function parseTicketsCsv(
  csvText: string,
  options: {
    columnMapping?: Partial<Record<CsvTicketField, string>>;
    defaultStatus?: TicketStatus;
    defaultPriority?: TicketPriority;
  } = {},
): CsvParseResult {
  const rows = parseRawCsvRows(csvText);
  if (rows.length === 0) {
    return {
      tickets: [],
      errors: [
        {
          row: 1,
          column: "",
          code: "EMPTY_CSV",
          message: "CSV input is empty.",
        },
      ],
      totalRows: 0,
      validRows: 0,
      headers: [],
      resolvedMapping: {},
    };
  }

  const headerRow = rows[0]!;
  const headers = headerRow.cells.map((cell) => cell.trim());
  const { mapping, resolvedMapping, missingMappedColumns } = resolveCsvColumnMapping(
    headers,
    options.columnMapping,
  );
  const errors: CsvParseError[] = [...missingMappedColumns];

  if (mapping.title === undefined) {
    errors.push({
      row: 1,
      column: "title",
      code: "MISSING_REQUIRED_COLUMN",
      message: 'Required column "title" is missing from CSV header.',
    });
  }
  if (mapping.sourceKey === undefined && mapping.sourceRef === undefined) {
    errors.push({
      row: 1,
      column: "sourceKey",
      code: "MISSING_REQUIRED_COLUMN",
      message: 'CSV header must include "sourceKey" or "sourceRef" for idempotent import.',
    });
  }

  const dataRows = rows.slice(1);
  if (errors.length > 0) {
    return {
      tickets: [],
      errors,
      totalRows: dataRows.length,
      validRows: 0,
      headers,
      resolvedMapping,
    };
  }

  const seenKeys = new Set<string>();
  const tickets: ExportedTicket[] = [];

  for (const row of dataRows) {
    const read = (field: CsvTicketField): string => {
      const colIndex = mapping[field];
      return colIndex === undefined ? "" : (row.cells[colIndex] ?? "").trim();
    };

    const rowErrors: CsvParseError[] = [];
    const title = read("title");
    if (!title) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.title ?? "title",
        code: "REQUIRED_FIELD",
        message: `Row ${row.lineNumber}: title is required.`,
      });
    }

    const rawSourceRef = read("sourceRef");
    const sourceKey = read("sourceKey") || rawSourceRef;
    if (!sourceKey) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.sourceKey ?? "sourceKey",
        code: "REQUIRED_FIELD",
        message: `Row ${row.lineNumber}: sourceKey is required.`,
      });
    } else if (seenKeys.has(sourceKey)) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.sourceKey ?? "sourceKey",
        code: "DUPLICATE_SOURCE_KEY",
        message: `Row ${row.lineNumber}: duplicate sourceKey "${sourceKey}" in CSV.`,
      });
    }

    const rawStatus = read("status");
    let status: TicketStatus = options.defaultStatus ?? "todo";
    if (rawStatus) {
      const normalizedStatus = rawStatus.toLowerCase();
      if (!VALID_STATUS_SET.has(normalizedStatus)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.status ?? "status",
          code: "INVALID_STATUS",
          message: `Row ${row.lineNumber}: invalid status "${rawStatus}". Allowed: ${TICKET_STATUSES.join(", ")}.`,
        });
      } else {
        status = normalizedStatus as TicketStatus;
      }
    }

    const rawPriority = read("priority");
    let priority: TicketPriority = options.defaultPriority ?? "normal";
    if (rawPriority) {
      const normalizedPriority = rawPriority.toLowerCase();
      const mapped = normalizedPriority === "medium" ? "normal" : normalizedPriority;
      if (!VALID_PRIORITY_SET.has(mapped)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.priority ?? "priority",
          code: "INVALID_PRIORITY",
          message: `Row ${row.lineNumber}: invalid priority "${rawPriority}". Allowed: ${TICKET_PRIORITIES.join(", ")}.`,
        });
      } else {
        priority = mapped as TicketPriority;
      }
    }

    const rawEstimate = read("estimateHours");
    let estimateHours: number | null | undefined;
    if (rawEstimate) {
      const numeric = Number(rawEstimate);
      if (!Number.isFinite(numeric) || numeric < 0) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.estimateHours ?? "estimateHours",
          code: "INVALID_NUMBER",
          message: `Row ${row.lineNumber}: estimateHours "${rawEstimate}" must be a non-negative number.`,
        });
      } else {
        estimateHours = numeric;
      }
    }

    const rawDueDate = read("dueDate");
    let dueDate: string | null | undefined;
    if (rawDueDate) {
      if (!isValidIsoDateOrDateTime(rawDueDate)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.dueDate ?? "dueDate",
          code: "INVALID_DATE",
          message: `Row ${row.lineNumber}: dueDate "${rawDueDate}" must be a valid ISO date.`,
        });
      } else {
        dueDate = rawDueDate;
      }
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }

    seenKeys.add(sourceKey);
    const description = read("description");
    const labelKeys = read("labelKeys")
      ? read("labelKeys")
          .split(";")
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined;
    const assigneeAgentKey = read("assigneeAgentKey") || undefined;
    const assigneeCrewKey = read("assigneeCrewKey") || undefined;
    const assigneeMemberEmail = read("assigneeMemberEmail") || undefined;
    const attachments = parseAttachmentDigests(read("attachmentDigests"));

    tickets.push({
      sourceKey,
      ...(rawSourceRef ? { sourceRef: rawSourceRef } : {}),
      title,
      ...(description ? { description } : {}),
      status,
      priority,
      ...(labelKeys && labelKeys.length > 0 ? { labelKeys } : {}),
      ...(assigneeAgentKey ? { assigneeAgentKey } : {}),
      ...(assigneeCrewKey ? { assigneeCrewKey } : {}),
      ...(assigneeMemberEmail ? { assigneeMemberEmail } : {}),
      ...(estimateHours !== undefined ? { estimateHours } : {}),
      ...(dueDate !== undefined ? { dueDate } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  }

  return {
    tickets,
    errors,
    totalRows: dataRows.length,
    validRows: tickets.length,
    headers,
    resolvedMapping,
  };
}

export function ticketsCsvToBundle(
  csvResult: CsvParseResult,
  space: { sourceSpaceId: string; name: string },
  exportedAt = new Date().toISOString(),
): SpacePackageBundle {
  return exportSpaceBundle(
    {
      space,
      tickets: csvResult.tickets as Array<ExportedTicket & Record<string, unknown>>,
    },
    { exportedAt },
  );
}

interface ExtractedBundleEntry {
  kind: ImportEntityKind;
  sourceKey: string;
  label: string;
  entity: Record<string, unknown>;
  fingerprint: string;
}

function validateAndExtractBundle(input: unknown): {
  schemaVersion: string | null;
  formatErrors: PreflightFormatError[];
  bundle: SpacePackageBundle | null;
  entries: ExtractedBundleEntry[];
  redactionAudit: RedactionAuditSummary;
} {
  const emptyAudit: RedactionAuditSummary = {
    redactedFieldCount: 0,
    redactedPatternCount: 0,
    totalRedactedCount: 0,
    redactedPaths: [],
  };

  if (!isPlainObject(input)) {
    return {
      schemaVersion: null,
      formatErrors: [
        { path: "$", code: "INVALID_BUNDLE", message: "Import bundle must be a JSON object." },
      ],
      bundle: null,
      entries: [],
      redactionAudit: emptyAudit,
    };
  }

  const formatErrors: PreflightFormatError[] = [];
  const schemaVersion = typeof input.schemaVersion === "string" ? input.schemaVersion : null;
  if (schemaVersion !== SPACE_PACKAGE_SCHEMA_VERSION) {
    formatErrors.push({
      path: "schemaVersion",
      code: "UNSUPPORTED_SCHEMA_VERSION",
      message: `Unsupported schemaVersion "${String(input.schemaVersion ?? "")}". Expected "${SPACE_PACKAGE_SCHEMA_VERSION}".`,
    });
  }

  if (!isPlainObject(input.space) || !String(input.space.name ?? "").trim()) {
    formatErrors.push({
      path: "space",
      code: "MISSING_SPACE_METADATA",
      message: "Bundle must include space metadata with a non-empty name.",
    });
  }

  const arraySections: ReadonlyArray<{ key: string; kind: ImportEntityKind }> = [
    { key: "statuses", kind: "status" },
    { key: "labels", kind: "label" },
    { key: "skills", kind: "skill" },
    { key: "mcpServers", kind: "mcp" },
    { key: "agents", kind: "agent" },
    { key: "crews", kind: "crew" },
    { key: "tickets", kind: "ticket" },
    { key: "ticketLinks", kind: "ticket_link" },
  ];

  for (const section of arraySections) {
    const rawSection = input[section.key];
    if (rawSection !== undefined && !Array.isArray(rawSection)) {
      formatErrors.push({
        path: section.key,
        code: "INVALID_SECTION",
        message: `Section "${section.key}" must be an array.`,
      });
    }
  }

  if (formatErrors.length > 0) {
    return {
      schemaVersion,
      formatErrors,
      bundle: null,
      entries: [],
      redactionAudit: emptyAudit,
    };
  }

  const { value: sanitizedRaw, audit: inputAudit } = redactSensitiveData(input, "importBundle");
  const existingAudit = isPlainObject(sanitizedRaw.redactionAudit)
    ? {
        redactedFieldCount: Number(sanitizedRaw.redactionAudit.redactedFieldCount ?? 0),
        redactedPatternCount: Number(sanitizedRaw.redactionAudit.redactedPatternCount ?? 0),
        totalRedactedCount: Number(sanitizedRaw.redactionAudit.totalRedactedCount ?? 0),
        redactedPaths: Array.isArray(sanitizedRaw.redactionAudit.redactedPaths)
          ? sanitizedRaw.redactionAudit.redactedPaths.map(String)
          : [],
      }
    : undefined;
  const redactionAudit = mergeRedactionAudits(existingAudit, inputAudit);

  const normalized = exportSpaceBundle(
    {
      space: sanitizedRaw.space as ExportedSpaceMeta & Record<string, unknown>,
      statuses:
        (sanitizedRaw.statuses as Array<ExportedTaskStatus & Record<string, unknown>>) ?? [],
      labels: (sanitizedRaw.labels as Array<ExportedTaskLabel & Record<string, unknown>>) ?? [],
      skills:
        (sanitizedRaw.skills as Array<ExportedSkillDeclaration & Record<string, unknown>>) ?? [],
      mcpServers:
        (sanitizedRaw.mcpServers as Array<ExportedMcpDeclaration & Record<string, unknown>>) ?? [],
      agents: (sanitizedRaw.agents as Array<ExportedAgent & Record<string, unknown>>) ?? [],
      crews: (sanitizedRaw.crews as Array<ExportedCrew & Record<string, unknown>>) ?? [],
      tickets: (sanitizedRaw.tickets as Array<ExportedTicket & Record<string, unknown>>) ?? [],
      ticketLinks:
        (sanitizedRaw.ticketLinks as Array<ExportedTicketLink & Record<string, unknown>>) ?? [],
    },
    {
      exportedAt:
        typeof sanitizedRaw.exportedAt === "string" && sanitizedRaw.exportedAt
          ? sanitizedRaw.exportedAt
          : new Date().toISOString(),
    },
  );
  normalized.redactionAudit = redactionAudit;

  const entries: ExtractedBundleEntry[] = [];
  const seenByKind = new Map<ImportEntityKind, Set<string>>();

  function collectSection<T extends { sourceKey: string }>(
    kind: ImportEntityKind,
    sectionName: string,
    items: readonly T[],
    getLabel: (item: T) => string,
  ) {
    const seen = seenByKind.get(kind) ?? new Set<string>();
    seenByKind.set(kind, seen);
    items.forEach((item, index) => {
      const key = item.sourceKey.trim();
      if (!key) {
        formatErrors.push({
          path: `${sectionName}[${index}].sourceKey`,
          code: "MISSING_SOURCE_KEY",
          message: `${sectionName}[${index}] is missing a non-empty sourceKey.`,
        });
        return;
      }
      if (seen.has(key)) {
        formatErrors.push({
          path: `${sectionName}[${index}].sourceKey`,
          code: "DUPLICATE_SOURCE_KEY",
          message: `Duplicate sourceKey "${key}" in "${sectionName}".`,
        });
        return;
      }
      seen.add(key);
      const record = item as unknown as Record<string, unknown>;
      entries.push({
        kind,
        sourceKey: key,
        label: getLabel(item),
        entity: record,
        fingerprint: canonicalEntityFingerprint(record),
      });
    });
  }

  collectSection("status", "statuses", normalized.statuses, (item) => item.name || item.sourceKey);
  collectSection("label", "labels", normalized.labels, (item) => item.name || item.sourceKey);
  collectSection("skill", "skills", normalized.skills, (item) => item.name || item.sourceKey);
  collectSection("mcp", "mcpServers", normalized.mcpServers, (item) => item.name || item.sourceKey);
  collectSection("agent", "agents", normalized.agents, (item) => item.name || item.sourceKey);
  collectSection("crew", "crews", normalized.crews, (item) => item.name || item.sourceKey);
  collectSection("ticket", "tickets", normalized.tickets, (item) => {
    if (!item.title.trim()) {
      formatErrors.push({
        path: `tickets.${item.sourceKey}.title`,
        code: "MISSING_TITLE",
        message: `Ticket "${item.sourceKey}" is missing a title.`,
      });
    }
    return item.title || item.sourceKey;
  });
  collectSection(
    "ticket_link",
    "ticketLinks",
    normalized.ticketLinks,
    (item) => `${item.fromSourceKey} ${item.kind} ${item.toSourceKey}`,
  );

  return {
    schemaVersion,
    formatErrors,
    bundle: normalized,
    entries,
    redactionAudit,
  };
}

function detectMissingDependencies(
  bundle: SpacePackageBundle,
  targetState: TargetSpaceState,
): MissingDependency[] {
  const installedSkills = new Set(targetState.installedSkillKeys);
  const configuredMcps = new Set(targetState.configuredMcpKeys);
  const connectedProviders = new Set(
    targetState.connectedModelProviders.map((provider) => provider.trim().toLowerCase()),
  );
  const members = new Set(targetState.memberEmails.map((email) => email.trim().toLowerCase()));
  const declaredSkills = new Set(bundle.skills.map((skill) => skill.sourceKey));
  const declaredMcps = new Set(bundle.mcpServers.map((mcp) => mcp.sourceKey));

  const refs = new Map<
    string,
    { kind: MissingDependencyKind; key: string; referencedBy: Set<string> }
  >();
  const addRef = (kind: MissingDependencyKind, key: string, refSource: string) => {
    const mapKey = `${kind}:${key}`;
    const existing = refs.get(mapKey) ?? { kind, key, referencedBy: new Set<string>() };
    existing.referencedBy.add(refSource);
    refs.set(mapKey, existing);
  };

  for (const skill of bundle.skills) {
    if (!installedSkills.has(skill.sourceKey)) {
      addRef("skill", skill.sourceKey, `skill:${skill.sourceKey}`);
    }
  }
  for (const mcp of bundle.mcpServers) {
    if (!configuredMcps.has(mcp.sourceKey)) {
      addRef("mcp", mcp.sourceKey, `mcp:${mcp.sourceKey}`);
    }
  }
  for (const agent of bundle.agents) {
    for (const skillKey of agent.skillKeys ?? []) {
      if (!installedSkills.has(skillKey)) {
        addRef("skill", skillKey, `agent:${agent.sourceKey}`);
      }
    }
    for (const mcpKey of agent.mcpServerKeys ?? []) {
      if (!configuredMcps.has(mcpKey)) {
        addRef("mcp", mcpKey, `agent:${agent.sourceKey}`);
      }
    }
    if (agent.modelProvider) {
      const providerKey = agent.modelProvider.trim().toLowerCase();
      if (providerKey && !connectedProviders.has(providerKey)) {
        addRef("model_connection", agent.modelProvider, `agent:${agent.sourceKey}`);
      }
    }
  }
  for (const ticket of bundle.tickets) {
    if (ticket.assigneeMemberEmail) {
      const normalizedEmail = ticket.assigneeMemberEmail.trim().toLowerCase();
      if (normalizedEmail && !members.has(normalizedEmail)) {
        addRef("member", ticket.assigneeMemberEmail, `ticket:${ticket.sourceKey}`);
      }
    }
  }

  const missing: MissingDependency[] = [];
  for (const item of refs.values()) {
    const referencedBy = [...item.referencedBy].sort();
    if (item.kind === "skill") {
      const declared = declaredSkills.has(item.key);
      missing.push({
        kind: "skill",
        dependencyKey: item.key,
        referencedBy,
        severity: declared ? "warning" : "blocking",
        message: declared
          ? `Skill "${item.key}" is declared in the package but not yet installed in the target space.`
          : `Skill "${item.key}" is referenced by agents but missing from both the package and target space.`,
        suggestedAction: `Install skill "${item.key}" in target space Skill Settings and verify agent bindings.`,
      });
    } else if (item.kind === "mcp") {
      const declared = declaredMcps.has(item.key);
      missing.push({
        kind: "mcp",
        dependencyKey: item.key,
        referencedBy,
        severity: "warning",
        message: declared
          ? `MCP server "${item.key}" credentials were redacted on export and must be configured in the target space.`
          : `MCP server "${item.key}" is referenced by agents but not configured in the target space.`,
        suggestedAction: `Connect and authorize MCP server "${item.key}" in target space MCP Settings.`,
      });
    } else if (item.kind === "model_connection") {
      missing.push({
        kind: "model_connection",
        dependencyKey: item.key,
        referencedBy,
        severity: "warning",
        message: `Model provider "${item.key}" is not connected in the target space.`,
        suggestedAction: `Configure a credential for model provider "${item.key}" in Model Settings or reassign the agent model.`,
      });
    } else {
      missing.push({
        kind: "member",
        dependencyKey: item.key,
        referencedBy,
        severity: "warning",
        message: `Assignee member "${item.key}" does not exist in the target space.`,
        suggestedAction: `Invite "${item.key}" to the target space or reassign the affected tickets after import.`,
      });
    }
  }

  return missing.sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) || left.dependencyKey.localeCompare(right.dependencyKey),
  );
}

/**
 * Validates a package bundle, compares stable `sourceKey` records against the target space to
 * classify `create` / `skip_duplicate` / `update`, and itemizes missing external dependencies.
 */
export function preflightImport(
  bundleInput: unknown,
  targetState: TargetSpaceState,
  options: { conflictStrategy?: ImportConflictStrategy } = {},
): ImportPreflightResult {
  const conflictStrategy: ImportConflictStrategy = options.conflictStrategy ?? "skip";
  const extracted = validateAndExtractBundle(bundleInput);

  if (!extracted.bundle || extracted.formatErrors.length > 0) {
    return {
      valid: false,
      canExecute: false,
      schemaVersion: extracted.schemaVersion,
      conflictStrategy,
      formatErrors: extracted.formatErrors,
      items: [],
      missingDependencies: [],
      redactionAudit: extracted.redactionAudit,
      summary: {
        totalItems: 0,
        toCreate: 0,
        toUpdate: 0,
        toSkipDuplicate: 0,
        formatErrorCount: extracted.formatErrors.length,
        missingDependencyCount: 0,
      },
    };
  }

  const items: PreflightItemPlan[] = [];
  let toCreate = 0;
  let toUpdate = 0;
  let toSkipDuplicate = 0;

  for (const entry of extracted.entries) {
    const existingFingerprint = targetState.existingEntities[entry.kind]?.[entry.sourceKey];
    if (existingFingerprint === undefined) {
      toCreate += 1;
      items.push({
        kind: entry.kind,
        sourceKey: entry.sourceKey,
        label: entry.label,
        action: "create",
      });
    } else if (existingFingerprint === entry.fingerprint) {
      toSkipDuplicate += 1;
      items.push({
        kind: entry.kind,
        sourceKey: entry.sourceKey,
        label: entry.label,
        action: "skip_duplicate",
        reason: "Identical entity already exists in target space.",
      });
    } else if (conflictStrategy === "update") {
      toUpdate += 1;
      items.push({
        kind: entry.kind,
        sourceKey: entry.sourceKey,
        label: entry.label,
        action: "update",
        reason: "Existing entity differs and conflictStrategy is set to update.",
      });
    } else {
      toSkipDuplicate += 1;
      items.push({
        kind: entry.kind,
        sourceKey: entry.sourceKey,
        label: entry.label,
        action: "skip_duplicate",
        reason: "Duplicate sourceKey already exists in target space.",
      });
    }
  }

  const missingDependencies = detectMissingDependencies(extracted.bundle, targetState);

  return {
    valid: true,
    canExecute: true,
    schemaVersion: extracted.bundle.schemaVersion,
    conflictStrategy,
    formatErrors: [],
    items,
    missingDependencies,
    redactionAudit: extracted.redactionAudit,
    summary: {
      totalItems: items.length,
      toCreate,
      toUpdate,
      toSkipDuplicate,
      formatErrorCount: 0,
      missingDependencyCount: missingDependencies.length,
    },
  };
}

function generateBatchId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `imp_${uuid.replace(/-/g, "").slice(0, 20)}`;
  return `imp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function computeBatchCounts(items: readonly ImportBatchItemRecord[]): ImportBatchCounts {
  let created = 0;
  let updated = 0;
  let skippedDuplicate = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === "created") created += 1;
    else if (item.status === "updated") updated += 1;
    else if (item.status === "skipped_duplicate") skippedDuplicate += 1;
    else failed += 1;
  }
  return {
    total: items.length,
    created,
    updated,
    skippedDuplicate,
    failed,
  };
}

function computeBatchStatus(counts: ImportBatchCounts): ImportBatchStatus {
  if (counts.failed === 0) return "completed";
  if (counts.created + counts.updated + counts.skippedDuplicate === 0) return "failed";
  return "partial_failed";
}

/**
 * Executes an idempotent import batch against `store`. Replaying the same `requestId` or `batchId`
 * returns the original batch without writing again; re-importing the same bundle with a new
 * request skips already imported `sourceKey` items; failed items remain retryable via `retryBatch`.
 */
export async function executeImport(
  store: ImportExportStore,
  input: {
    spaceId: string;
    actorUserId: string;
    bundle: unknown;
    requestId?: string;
    batchId?: string;
    conflictStrategy?: ImportConflictStrategy;
    now?: string;
  },
): Promise<ExecuteImportResult> {
  const { spaceId, actorUserId, conflictStrategy = "skip" } = input;
  const requestId = input.requestId?.trim() || null;
  const requestedBatchId = input.batchId?.trim() || null;

  if (requestId) {
    const existingByRequest = await store.findBatchByRequestId(spaceId, requestId);
    if (existingByRequest) {
      return { batch: existingByRequest, replayed: true };
    }
  }
  if (requestedBatchId) {
    const existingById = await store.getBatch(spaceId, requestedBatchId);
    if (existingById) {
      return { batch: existingById, replayed: true };
    }
  }

  const extracted = validateAndExtractBundle(input.bundle);
  const targetState = await store.getTargetState(spaceId);
  const preflight = preflightImport(input.bundle, targetState, { conflictStrategy });

  if (!preflight.valid || !extracted.bundle) {
    const detail = preflight.formatErrors.map((err) => `${err.path}: ${err.message}`).join("; ");
    throw new ClientError("BAD_REQUEST", `Import bundle failed validation: ${detail}`);
  }

  const entryByCompositeKey = new Map<string, ExtractedBundleEntry>(
    extracted.entries.map((entry) => [`${entry.kind}:${entry.sourceKey}`, entry]),
  );

  const batchItems: ImportBatchItemRecord[] = [];

  for (const planned of preflight.items) {
    const entry = entryByCompositeKey.get(`${planned.kind}:${planned.sourceKey}`);
    if (!entry) continue;

    if (planned.action === "skip_duplicate") {
      batchItems.push({
        kind: planned.kind,
        sourceKey: planned.sourceKey,
        label: planned.label,
        plannedAction: planned.action,
        status: "skipped_duplicate",
        targetId: null,
        attempts: 0,
        error: null,
      });
      continue;
    }

    try {
      const applied = await store.applyEntity(spaceId, planned.kind, entry.entity, planned.action);
      batchItems.push({
        kind: planned.kind,
        sourceKey: planned.sourceKey,
        label: planned.label,
        plannedAction: planned.action,
        status: planned.action === "update" ? "updated" : "created",
        targetId: applied.targetId,
        attempts: 1,
        error: null,
      });
    } catch (error) {
      batchItems.push({
        kind: planned.kind,
        sourceKey: planned.sourceKey,
        label: planned.label,
        plannedAction: planned.action,
        status: "failed",
        targetId: null,
        attempts: 1,
        error: error instanceof Error ? error.message : String(error),
        payload: entry.entity,
      });
    }
  }

  const timestamp = input.now ?? new Date().toISOString();
  const counts = computeBatchCounts(batchItems);
  const batch: ImportBatchRecord = {
    batchId: requestedBatchId ?? generateBatchId(),
    requestId,
    spaceId,
    actorUserId,
    schemaVersion: extracted.bundle.schemaVersion,
    conflictStrategy,
    status: computeBatchStatus(counts),
    counts,
    missingDependencies: preflight.missingDependencies,
    redactionAudit: preflight.redactionAudit,
    items: batchItems,
    retryCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await store.saveBatch(batch);
  return { batch, replayed: false };
}

export async function getImportBatch(
  store: ImportExportStore,
  input: { spaceId: string; batchId: string },
): Promise<ImportBatchRecord> {
  const batch = await store.getBatch(input.spaceId, input.batchId);
  if (!batch) {
    throw new ClientError("NOT_FOUND", `Import batch "${input.batchId}" was not found.`);
  }
  return batch;
}

/**
 * Retries ONLY failed items in an existing batch without re-executing succeeded or skipped items.
 */
export async function retryImportBatch(
  store: ImportExportStore,
  input: {
    spaceId: string;
    batchId: string;
    actorUserId: string;
    itemSourceKeys?: readonly string[];
    now?: string;
  },
): Promise<RetryImportBatchResult> {
  const batch = await getImportBatch(store, { spaceId: input.spaceId, batchId: input.batchId });
  const filterKeys = input.itemSourceKeys?.length ? new Set(input.itemSourceKeys) : null;

  let retriedItemCount = 0;
  let resolvedItemCount = 0;

  const nextItems: ImportBatchItemRecord[] = [];
  for (const item of batch.items) {
    if (item.status !== "failed" || (filterKeys && !filterKeys.has(item.sourceKey))) {
      nextItems.push(item);
      continue;
    }
    retriedItemCount += 1;
    const action: "create" | "update" = item.plannedAction === "update" ? "update" : "create";
    if (!item.payload) {
      nextItems.push({
        ...item,
        attempts: item.attempts + 1,
        error: "Failed item payload is unavailable for retry.",
      });
      continue;
    }
    try {
      const applied = await store.applyEntity(input.spaceId, item.kind, item.payload, action);
      resolvedItemCount += 1;
      nextItems.push({
        kind: item.kind,
        sourceKey: item.sourceKey,
        label: item.label,
        plannedAction: item.plannedAction,
        status: action === "update" ? "updated" : "created",
        targetId: applied.targetId,
        attempts: item.attempts + 1,
        error: null,
      });
    } catch (error) {
      nextItems.push({
        ...item,
        attempts: item.attempts + 1,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const counts = computeBatchCounts(nextItems);
  const updatedBatch: ImportBatchRecord = {
    ...batch,
    actorUserId: input.actorUserId,
    status: computeBatchStatus(counts),
    counts,
    items: nextItems,
    retryCount: batch.retryCount + (retriedItemCount > 0 ? 1 : 0),
    updatedAt: input.now ?? new Date().toISOString(),
  };

  await store.saveBatch(updatedBatch);
  return {
    batch: updatedBatch,
    retriedItemCount,
    resolvedItemCount,
  };
}

export interface InMemorySpaceData {
  space: ExportedSpaceMeta & Record<string, unknown>;
  entities?: Partial<Record<ImportEntityKind, Array<Record<string, unknown>>>>;
  installedSkillKeys?: string[];
  configuredMcpKeys?: string[];
  connectedModelProviders?: string[];
  memberEmails?: string[];
  credentials?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
}

export type EntityFaultInjector = (context: {
  spaceId: string;
  kind: ImportEntityKind;
  sourceKey: string;
  action: "create" | "update";
  attempt: number;
}) => Error | null | undefined;

function emptyEntityMap(): Record<ImportEntityKind, Map<string, Record<string, unknown>>> {
  return {
    status: new Map(),
    label: new Map(),
    skill: new Map(),
    mcp: new Map(),
    agent: new Map(),
    crew: new Map(),
    ticket: new Map(),
    ticket_link: new Map(),
  };
}

export function createInMemoryImportExportStore(
  options: { spaces?: Record<string, InMemorySpaceData>; faultInjector?: EntityFaultInjector } = {},
): ImportExportStore & {
  seedSpace(spaceId: string, data: InMemorySpaceData): void;
  listSpaceEntities(spaceId: string, kind: ImportEntityKind): Record<string, unknown>[];
  setFaultInjector(injector: EntityFaultInjector | undefined): void;
} {
  const spaces = new Map<
    string,
    {
      meta: ExportedSpaceMeta & Record<string, unknown>;
      entities: Record<ImportEntityKind, Map<string, Record<string, unknown>>>;
      installedSkillKeys: Set<string>;
      configuredMcpKeys: Set<string>;
      connectedModelProviders: Set<string>;
      memberEmails: Set<string>;
      credentials?: Record<string, unknown>;
      secrets?: Record<string, unknown>;
    }
  >();
  const batches = new Map<string, ImportBatchRecord>();
  const requestIndex = new Map<string, string>();
  const attemptCounters = new Map<string, number>();
  let idCounter = 0;
  let faultInjector = options.faultInjector;

  function ensureSpace(spaceId: string) {
    let state = spaces.get(spaceId);
    if (!state) {
      state = {
        meta: { sourceSpaceId: spaceId, name: spaceId },
        entities: emptyEntityMap(),
        installedSkillKeys: new Set(),
        configuredMcpKeys: new Set(),
        connectedModelProviders: new Set(),
        memberEmails: new Set(),
      };
      spaces.set(spaceId, state);
    }
    return state;
  }

  function seedSpace(spaceId: string, data: InMemorySpaceData) {
    const entities = emptyEntityMap();
    for (const kind of IMPORT_ENTITY_ORDER) {
      for (const row of data.entities?.[kind] ?? []) {
        const key = String(row.sourceKey ?? "");
        if (key) entities[kind].set(key, structuredClone(row));
      }
    }
    spaces.set(spaceId, {
      meta: structuredClone(data.space),
      entities,
      installedSkillKeys: new Set(data.installedSkillKeys ?? []),
      configuredMcpKeys: new Set(data.configuredMcpKeys ?? []),
      connectedModelProviders: new Set(data.connectedModelProviders ?? []),
      memberEmails: new Set(data.memberEmails ?? []),
      ...(data.credentials ? { credentials: structuredClone(data.credentials) } : {}),
      ...(data.secrets ? { secrets: structuredClone(data.secrets) } : {}),
    });
  }

  for (const [spaceId, data] of Object.entries(options.spaces ?? {})) {
    seedSpace(spaceId, data);
  }

  return {
    seedSpace,
    setFaultInjector(injector) {
      faultInjector = injector;
    },
    listSpaceEntities(spaceId, kind) {
      const state = spaces.get(spaceId);
      if (!state) return [];
      return [...state.entities[kind].values()].map((item) => structuredClone(item));
    },
    async getSpaceSnapshot(spaceId, snapshotOptions) {
      const state = ensureSpace(spaceId);
      const includeArchived = snapshotOptions?.includeArchivedTickets ?? true;
      const tickets = [...state.entities.ticket.values()].filter(
        (ticket) => includeArchived || !ticket.archivedAt,
      );
      return {
        space: structuredClone(state.meta),
        statuses: [...state.entities.status.values()] as Array<
          ExportedTaskStatus & Record<string, unknown>
        >,
        labels: [...state.entities.label.values()] as Array<
          ExportedTaskLabel & Record<string, unknown>
        >,
        skills: [...state.entities.skill.values()] as Array<
          ExportedSkillDeclaration & Record<string, unknown>
        >,
        mcpServers: [...state.entities.mcp.values()] as Array<
          ExportedMcpDeclaration & Record<string, unknown>
        >,
        agents: [...state.entities.agent.values()] as Array<
          ExportedAgent & Record<string, unknown>
        >,
        crews: [...state.entities.crew.values()] as Array<ExportedCrew & Record<string, unknown>>,
        tickets: tickets as Array<ExportedTicket & Record<string, unknown>>,
        ticketLinks: [...state.entities.ticket_link.values()] as Array<
          ExportedTicketLink & Record<string, unknown>
        >,
        ...(state.credentials ? { credentials: structuredClone(state.credentials) } : {}),
        ...(state.secrets ? { secrets: structuredClone(state.secrets) } : {}),
      };
    },
    async getTargetState(spaceId) {
      const state = ensureSpace(spaceId);
      const existingEntities: Record<ImportEntityKind, Record<string, string>> = {
        status: {},
        label: {},
        skill: {},
        mcp: {},
        agent: {},
        crew: {},
        ticket: {},
        ticket_link: {},
      };
      for (const kind of IMPORT_ENTITY_ORDER) {
        for (const [key, entity] of state.entities[kind]) {
          existingEntities[kind][key] = canonicalEntityFingerprint(entity);
        }
      }
      return {
        spaceId,
        existingEntities,
        installedSkillKeys: [...state.installedSkillKeys],
        configuredMcpKeys: [...state.configuredMcpKeys],
        connectedModelProviders: [...state.connectedModelProviders],
        memberEmails: [...state.memberEmails],
      };
    },
    async applyEntity(spaceId, kind, entity, action) {
      const sourceKey = String(entity.sourceKey ?? "");
      const counterKey = `${spaceId}:${kind}:${sourceKey}`;
      const attempt = (attemptCounters.get(counterKey) ?? 0) + 1;
      attemptCounters.set(counterKey, attempt);
      const fault = faultInjector?.({ spaceId, kind, sourceKey, action, attempt });
      if (fault) throw fault;

      const state = ensureSpace(spaceId);
      state.entities[kind].set(sourceKey, structuredClone(entity));
      idCounter += 1;
      return { targetId: `${spaceId}:${kind}:${idCounter}` };
    },
    async getBatch(spaceId, batchId) {
      const record = batches.get(`${spaceId}:${batchId}`);
      return record ? structuredClone(record) : null;
    },
    async findBatchByRequestId(spaceId, requestId) {
      const batchId = requestIndex.get(`${spaceId}:${requestId}`);
      if (!batchId) return null;
      const record = batches.get(`${spaceId}:${batchId}`);
      return record ? structuredClone(record) : null;
    },
    async saveBatch(batch) {
      batches.set(`${batch.spaceId}:${batch.batchId}`, structuredClone(batch));
      if (batch.requestId) {
        requestIndex.set(`${batch.spaceId}:${batch.requestId}`, batch.batchId);
      }
    },
  };
}
