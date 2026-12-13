import { ClientError } from "../primitives/client-error.js";
import type {
  ExecuteImportResult,
  ExportedAgent,
  ExportedCrew,
  ExportedMcpDeclaration,
  ExportedSkillDeclaration,
  ExportedSpaceMeta,
  ExportedTaskLabel,
  ExportedTaskStatus,
  ExportedTicket,
  ExportedTicketLink,
  ImportBatchCounts,
  ImportBatchItemRecord,
  ImportBatchRecord,
  ImportBatchStatus,
  ImportConflictStrategy,
  ImportEntityKind,
  ImportExportStore,
  ImportPreflightResult,
  MissingDependency,
  MissingDependencyKind,
  PreflightFormatError,
  PreflightItemPlan,
  RedactionAuditSummary,
  RetryImportBatchResult,
  SpacePackageBundle,
  TargetSpaceState,
} from "./package-export.js";
import {
  canonicalEntityFingerprint,
  exportSpaceBundle,
  IMPORT_ENTITY_ORDER,
  isPlainObject,
  mergeRedactionAudits,
  redactSensitiveData,
  SPACE_PACKAGE_SCHEMA_VERSION,
} from "./package-export.js";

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
