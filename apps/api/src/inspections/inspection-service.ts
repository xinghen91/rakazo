import { randomUUID } from "node:crypto";
import type {
  FindingStatus,
  InspectionFact,
  InspectionFieldMap,
  InspectionFinding,
  InspectionInput,
  InspectionScope,
  InspectionSnapshot,
  InspectionSource,
  MetricCard,
  MetricContribution,
  MetricSuggestion,
  SnapshotComparison,
  SuggestMetricsInput,
} from "@rakazo/core";
import {
  compareSnapshots,
  computeInspection,
  drillInspection,
  InspectionError,
  reconcileFindings,
  suggestMetrics,
  verifyFinding,
} from "@rakazo/core";
import type {
  GenerateSyntheticExampleInput,
  SyntheticInspectionExample,
} from "./inspection-synthetic-examples.js";
import {
  forbidden,
  generateSyntheticInspectionExample,
  normalizeScope,
} from "./inspection-synthetic-examples.js";

export type { GenerateSyntheticExampleInput, SyntheticInspectionExample };
export { generateSyntheticInspectionExample };

export interface StoredInspectionSnapshot {
  id: string;
  snapshot: InspectionSnapshot;
  previousSnapshotId: string | null;
  comparison: SnapshotComparison | null;
  createdAt: string;
}

interface SnapshotSeriesQuery {
  organizationId: string;
  source: InspectionSource;
  exampleOnly: boolean;
  spaceIds?: readonly string[];
  snapshotId?: string;
}

interface SnapshotListQuery {
  organizationId: string;
  source?: InspectionSource;
  exampleOnly: boolean;
  spaceIds: readonly string[];
}

interface FindingLookupQuery {
  organizationId: string;
  source?: InspectionSource;
  exampleOnly: boolean;
  spaceIds?: readonly string[];
  status?: FindingStatus;
}

export interface InspectionRepository {
  getSnapshotById(snapshotId: string): Promise<StoredInspectionSnapshot | null>;
  findLatestSnapshot(query: SnapshotSeriesQuery): Promise<StoredInspectionSnapshot | null>;
  listSnapshots(query: SnapshotListQuery): Promise<StoredInspectionSnapshot[]>;
  saveSnapshot(record: StoredInspectionSnapshot): Promise<void>;
  listFacts(query: SnapshotSeriesQuery): Promise<InspectionFact[]>;
  saveFacts(query: SnapshotSeriesQuery, facts: readonly InspectionFact[]): Promise<void>;
  listFindings(query: FindingLookupQuery): Promise<InspectionFinding[]>;
  getFindingByKey(query: {
    organizationId: string;
    key: string;
  }): Promise<InspectionFinding | null>;
  saveFindings(findings: readonly InspectionFinding[]): Promise<void>;
}

interface InspectionServiceDependencies {
  repository: InspectionRepository;
  resolveScope?: (scope: InspectionScope) => Promise<InspectionScope> | InspectionScope;
  createId?: () => string;
  now?: () => string;
}

interface MetricFieldMappingConflict {
  physicalField: string;
  logicalFields: string[];
  sources: InspectionSource[];
}

interface SuggestMetricsForScopeInput extends SuggestMetricsInput {
  scope: InspectionScope;
  scopeRevision?: string | number;
}

export interface SuggestMetricsForScopeResult {
  scope: InspectionScope;
  suggestions: MetricSuggestion[];
  missingFields: string[];
  mappingConflicts: MetricFieldMappingConflict[];
  hasBlockingIssues: boolean;
  readyToSimulate: boolean;
}

interface ComputeAndStoreSnapshotInput extends InspectionInput {
  scopeRevision?: string | number;
  compareWithPrevious?: boolean;
  previousSnapshotId?: string;
  incremental?: boolean;
}

interface ComputeAndStoreSnapshotResult {
  snapshotId: string;
  snapshot: InspectionSnapshot;
  previousSnapshotId: string | null;
  comparison: SnapshotComparison | null;
  createdAt: string;
}

interface DrillSnapshotMetricInput {
  snapshotId: string;
  metricKey: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  after?: string;
  limit?: number;
}

export interface DrillSnapshotMetricResult {
  snapshotId: string;
  source: InspectionSource;
  revision: number;
  metricKey: string;
  card: MetricCard;
  rows: MetricContribution[];
  next: string | null;
}

interface RunOrganizationInspectionInput extends ComputeAndStoreSnapshotInput {
  verifyFindingKeys?: readonly string[];
}

export interface RunOrganizationInspectionResult extends ComputeAndStoreSnapshotResult {
  findings: InspectionFinding[];
  createdFindings: InspectionFinding[];
  verifiedFindings: InspectionFinding[];
}

export type OpenFindingStatus = Exclude<FindingStatus, "resolved">;

interface TransitionFindingStatusInput {
  findingKey: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  status: OpenFindingStatus;
  ownerId?: string | null;
}

interface VerifyInspectionFindingInput {
  findingKey: string;
  snapshotId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
}

interface GetSnapshotInput {
  snapshotId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
}

interface ListSnapshotsInput {
  scope: InspectionScope;
  scopeRevision?: string | number;
  source?: InspectionSource;
  exampleOnly?: boolean;
}

interface ListFindingsInput {
  scope: InspectionScope;
  scopeRevision?: string | number;
  source?: InspectionSource;
  exampleOnly?: boolean;
  status?: FindingStatus;
}

export interface InspectionService {
  suggestMetricsForScope(input: SuggestMetricsForScopeInput): Promise<SuggestMetricsForScopeResult>;
  computeAndStoreSnapshot(
    input: ComputeAndStoreSnapshotInput,
  ): Promise<ComputeAndStoreSnapshotResult>;
  drillSnapshotMetric(input: DrillSnapshotMetricInput): Promise<DrillSnapshotMetricResult>;
  runOrganizationInspection(
    input: RunOrganizationInspectionInput,
  ): Promise<RunOrganizationInspectionResult>;
  transitionFindingStatus(input: TransitionFindingStatusInput): Promise<InspectionFinding>;
  verifyFinding(input: VerifyInspectionFindingInput): Promise<InspectionFinding>;
  getSnapshot(input: GetSnapshotInput): Promise<StoredInspectionSnapshot>;
  listSnapshots(input: ListSnapshotsInput): Promise<StoredInspectionSnapshot[]>;
  listFindings(input: ListFindingsInput): Promise<InspectionFinding[]>;
  generateSyntheticExample(input?: GenerateSyntheticExampleInput): SyntheticInspectionExample;
}

const OPEN_FINDING_STATUSES = new Set<string>(["new", "assigned", "in_progress", "pending_review"]);

function sameScope(left: InspectionScope, right: InspectionScope): boolean {
  return JSON.stringify(normalizeScope(left)) === JSON.stringify(normalizeScope(right));
}

function spacesAuthorized(
  requiredSpaceIds: readonly string[],
  allowedSpaceIds: readonly string[],
): boolean {
  const allowed = new Set(allowedSpaceIds);
  return requiredSpaceIds.every((spaceId) => allowed.has(spaceId));
}

function validateFieldMap(fieldMap: InspectionFieldMap | undefined): void {
  if (!fieldMap) return;
  for (const [logicalField, physicalField] of Object.entries(fieldMap)) {
    if (!logicalField.trim() || typeof physicalField !== "string" || !physicalField.trim()) {
      throw new InspectionError("BAD_REQUEST", "Field mapping entries must be non-empty strings.");
    }
  }
}

function collectMappingConflicts(
  suggestions: readonly MetricSuggestion[],
  fieldMap: InspectionFieldMap | undefined,
): MetricFieldMappingConflict[] {
  const byPhysical = new Map<
    string,
    { logicalFields: Set<string>; sources: Set<InspectionSource> }
  >();
  const record = (physicalField: string, logicalField: string, source?: InspectionSource) => {
    let bucket = byPhysical.get(physicalField);
    if (!bucket) {
      bucket = { logicalFields: new Set(), sources: new Set() };
      byPhysical.set(physicalField, bucket);
    }
    bucket.logicalFields.add(logicalField);
    if (source) bucket.sources.add(source);
  };

  for (const suggestion of suggestions) {
    for (const conflictField of suggestion.conflicts) {
      const physical = suggestion.fieldMap[conflictField] ?? conflictField;
      record(physical, conflictField, suggestion.source);
    }
  }

  if (fieldMap) {
    for (const [logicalField, physicalField] of Object.entries(fieldMap)) {
      record(physicalField, logicalField);
    }
  }

  return [...byPhysical.entries()]
    .filter(([, entry]) => entry.logicalFields.size > 1)
    .map(([physicalField, entry]) => ({
      physicalField,
      logicalFields: [...entry.logicalFields].sort(),
      sources: [...entry.sources].sort(),
    }))
    .sort((left, right) => left.physicalField.localeCompare(right.physicalField));
}

function seriesKey(query: Pick<SnapshotSeriesQuery, "organizationId" | "source" | "exampleOnly">) {
  return JSON.stringify([query.organizationId, query.source, query.exampleOnly]);
}

function findingStoreKey(organizationId: string, key: string) {
  return JSON.stringify([organizationId, key]);
}

export function createInMemoryInspectionRepository(): InspectionRepository {
  const snapshots = new Map<string, StoredInspectionSnapshot>();
  const snapshotOrder: string[] = [];
  const factsBySeries = new Map<string, InspectionFact[]>();
  const findingsByKey = new Map<string, InspectionFinding>();

  return {
    async getSnapshotById(snapshotId) {
      const stored = snapshots.get(snapshotId);
      return stored ? structuredClone(stored) : null;
    },

    async findLatestSnapshot(query) {
      const requestedSpaces = query.spaceIds ? [...new Set(query.spaceIds)].sort() : null;
      const requestedSpaceKey = requestedSpaces ? JSON.stringify(requestedSpaces) : null;
      let best: { record: StoredInspectionSnapshot; exactSpace: boolean; order: number } | null =
        null;

      for (let index = 0; index < snapshotOrder.length; index++) {
        const record = snapshots.get(snapshotOrder[index]!);
        if (!record) continue;
        const { snapshot } = record;
        if (
          snapshot.scope.organizationId !== query.organizationId ||
          snapshot.source !== query.source ||
          snapshot.exampleOnly !== query.exampleOnly
        ) {
          continue;
        }
        if (requestedSpaces && !spacesAuthorized(snapshot.scope.spaceIds, requestedSpaces)) {
          continue;
        }
        const exactSpace =
          requestedSpaceKey !== null &&
          JSON.stringify([...snapshot.scope.spaceIds].sort()) === requestedSpaceKey;
        if (
          !best ||
          snapshot.revision > best.record.snapshot.revision ||
          (snapshot.revision === best.record.snapshot.revision &&
            ((exactSpace && !best.exactSpace) ||
              (exactSpace === best.exactSpace && index > best.order)))
        ) {
          best = { record, exactSpace, order: index };
        }
      }

      return best ? structuredClone(best.record) : null;
    },

    async listSnapshots(query) {
      const allowed = new Set(query.spaceIds);
      const matched: StoredInspectionSnapshot[] = [];
      for (const id of snapshotOrder) {
        const record = snapshots.get(id);
        if (!record) continue;
        const { snapshot } = record;
        if (
          snapshot.scope.organizationId !== query.organizationId ||
          snapshot.exampleOnly !== query.exampleOnly ||
          (query.source && snapshot.source !== query.source) ||
          !snapshot.scope.spaceIds.every((spaceId) => allowed.has(spaceId))
        ) {
          continue;
        }
        matched.push(structuredClone(record));
      }
      return matched.sort(
        (left, right) =>
          right.snapshot.revision - left.snapshot.revision ||
          right.createdAt.localeCompare(left.createdAt),
      );
    },

    async saveSnapshot(record) {
      if (!snapshots.has(record.id)) snapshotOrder.push(record.id);
      snapshots.set(record.id, structuredClone(record));
    },

    async listFacts(query) {
      const stored = factsBySeries.get(seriesKey(query)) ?? [];
      if (!query.spaceIds) return structuredClone(stored);
      const allowed = new Set(query.spaceIds);
      return structuredClone(stored.filter((fact) => allowed.has(fact.spaceId)));
    },

    async saveFacts(query, facts) {
      const key = seriesKey(query);
      const existing = factsBySeries.get(key) ?? [];
      const scopedSpaces = query.spaceIds ? new Set(query.spaceIds) : null;
      const preserved = scopedSpaces
        ? existing.filter((fact) => !scopedSpaces.has(fact.spaceId))
        : [];
      const authorizedFacts = facts.filter(
        (fact) =>
          fact.organizationId === query.organizationId &&
          (fact.exampleOnly === true) === query.exampleOnly &&
          (!scopedSpaces || scopedSpaces.has(fact.spaceId)),
      );
      factsBySeries.set(key, structuredClone([...preserved, ...authorizedFacts]));
    },

    async listFindings(query) {
      const allowedSpaces = query.spaceIds ? new Set(query.spaceIds) : null;
      const result: InspectionFinding[] = [];
      for (const finding of findingsByKey.values()) {
        if (
          finding.risk.organizationId !== query.organizationId ||
          (finding.risk.exampleOnly === true) !== query.exampleOnly ||
          (query.source && finding.source !== query.source) ||
          (query.status && finding.status !== query.status) ||
          (allowedSpaces && !allowedSpaces.has(finding.risk.spaceId))
        ) {
          continue;
        }
        result.push(structuredClone(finding));
      }
      return result;
    },

    async getFindingByKey(query) {
      const stored = findingsByKey.get(findingStoreKey(query.organizationId, query.key));
      return stored ? structuredClone(stored) : null;
    },

    async saveFindings(findings) {
      for (const finding of findings) {
        findingsByKey.set(
          findingStoreKey(finding.risk.organizationId, finding.key),
          structuredClone(finding),
        );
      }
    },
  };
}

export function createInspectionService(deps: InspectionServiceDependencies): InspectionService {
  const { repository, resolveScope } = deps;
  const createId = deps.createId ?? (() => randomUUID());
  const now = deps.now ?? (() => new Date().toISOString());

  async function verifyCallerScope(
    rawScope: InspectionScope,
    expectedRevision?: string | number,
    requireCanDrill = false,
  ): Promise<InspectionScope> {
    const normalized = normalizeScope(rawScope);
    if (expectedRevision !== undefined && expectedRevision !== normalized.revision) {
      forbidden("Inspection scope revision does not match.");
    }
    let effective = normalized;
    if (resolveScope) {
      const authoritative = normalizeScope(await resolveScope(normalized));
      if (!sameScope(normalized, authoritative)) {
        forbidden("Caller inspection scope does not match current authorization.");
      }
      effective = authoritative;
    }
    if (requireCanDrill && !effective.canDrill) {
      forbidden("Detailed inspection access is not permitted for this scope.");
    }
    return effective;
  }

  async function resolvePreviousSnapshot(
    scope: InspectionScope,
    source: InspectionSource,
    exampleOnly: boolean,
    previousSnapshotId?: string,
  ): Promise<StoredInspectionSnapshot | null> {
    if (previousSnapshotId !== undefined) {
      const explicit = await repository.getSnapshotById(previousSnapshotId);
      if (!explicit) {
        throw new InspectionError("NOT_FOUND", "Previous inspection snapshot was not found.");
      }
      if (
        explicit.snapshot.scope.organizationId !== scope.organizationId ||
        !spacesAuthorized(explicit.snapshot.scope.spaceIds, scope.spaceIds)
      ) {
        forbidden("Previous inspection snapshot is outside authorized scope.");
      }
      return explicit;
    }
    return repository.findLatestSnapshot({
      organizationId: scope.organizationId,
      source,
      exampleOnly,
      spaceIds: scope.spaceIds,
    });
  }

  async function computeAndStoreSnapshot(
    input: ComputeAndStoreSnapshotInput,
  ): Promise<ComputeAndStoreSnapshotResult> {
    const scope = await verifyCallerScope(input.scope, input.scopeRevision, false);
    validateFieldMap(input.fieldMap);
    const exampleOnly = input.exampleOnly === true;
    const series: SnapshotSeriesQuery = {
      organizationId: scope.organizationId,
      source: input.source,
      exampleOnly,
      spaceIds: scope.spaceIds,
    };

    const latest = await repository.findLatestSnapshot(series);
    const previousForComparison =
      input.compareWithPrevious === false
        ? null
        : input.previousSnapshotId !== undefined
          ? await resolvePreviousSnapshot(
              scope,
              input.source,
              exampleOnly,
              input.previousSnapshotId,
            )
          : latest;

    const revision = input.revision ?? (latest ? latest.snapshot.revision + 1 : 1);
    const effectiveFacts =
      input.incremental === true
        ? [...(await repository.listFacts(series)), ...input.facts]
        : [...input.facts];

    const snapshot = computeInspection({
      ...input,
      scope,
      exampleOnly,
      revision,
      facts: effectiveFacts,
    });

    const comparison = previousForComparison
      ? compareSnapshots(previousForComparison.snapshot, snapshot)
      : null;

    const record: StoredInspectionSnapshot = {
      id: createId(),
      snapshot,
      previousSnapshotId: previousForComparison?.id ?? null,
      comparison,
      createdAt: now(),
    };
    await repository.saveSnapshot(record);

    if (snapshot.connected) {
      await repository.saveFacts({ ...series, snapshotId: record.id }, effectiveFacts);
    }

    return {
      snapshotId: record.id,
      snapshot: record.snapshot,
      previousSnapshotId: record.previousSnapshotId,
      comparison: record.comparison,
      createdAt: record.createdAt,
    };
  }

  return {
    async suggestMetricsForScope(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, false);
      validateFieldMap(input.fieldMap);
      const suggestions = suggestMetrics({
        source: input.source,
        industry: input.industry,
        goals: input.goals,
        rules: input.rules,
        fields: input.fields,
        fieldMap: input.fieldMap,
      });
      const missingFields = [
        ...new Set(suggestions.flatMap((suggestion) => suggestion.missingFields)),
      ].sort();
      const mappingConflicts = collectMappingConflicts(suggestions, input.fieldMap);
      const hasBlockingIssues = missingFields.length > 0 || mappingConflicts.length > 0;
      return {
        scope,
        suggestions,
        missingFields,
        mappingConflicts,
        hasBlockingIssues,
        readyToSimulate: suggestions.length > 0 && !hasBlockingIssues,
      };
    },

    computeAndStoreSnapshot,

    async drillSnapshotMetric(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, true);
      const record = await repository.getSnapshotById(input.snapshotId);
      if (!record) {
        throw new InspectionError("NOT_FOUND", "Inspection snapshot was not found.");
      }
      if (record.snapshot.scope.organizationId !== scope.organizationId) {
        forbidden();
      }
      const { rows, next } = drillInspection(record.snapshot, scope, input.metricKey, {
        after: input.after,
        limit: input.limit,
      });
      const card = record.snapshot.cards.find((item) => item.key === input.metricKey);
      if (!card) {
        throw new InspectionError("NOT_FOUND", "Metric unavailable.");
      }
      return {
        snapshotId: record.id,
        source: record.snapshot.source,
        revision: record.snapshot.revision,
        metricKey: input.metricKey,
        card,
        rows,
        next,
      };
    },

    async runOrganizationInspection(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, true);
      const computed = await computeAndStoreSnapshot({ ...input, scope });
      const previousFindings = await repository.listFindings({
        organizationId: scope.organizationId,
        source: input.source,
        exampleOnly: computed.snapshot.exampleOnly,
        spaceIds: scope.spaceIds,
      });
      const reconciled = reconcileFindings(previousFindings, computed.snapshot);
      const findingMap = new Map(reconciled.findings.map((item) => [item.key, item]));
      const verifiedFindings: InspectionFinding[] = [];

      for (const findingKey of input.verifyFindingKeys ?? []) {
        const candidate =
          findingMap.get(findingKey) ??
          (await repository.getFindingByKey({
            organizationId: scope.organizationId,
            key: findingKey,
          }));
        if (!candidate) {
          throw new InspectionError("NOT_FOUND", "Inspection finding was not found.");
        }
        if (
          candidate.risk.organizationId !== scope.organizationId ||
          !spacesAuthorized([candidate.risk.spaceId], scope.spaceIds)
        ) {
          forbidden("Finding unavailable.");
        }
        const resolved = verifyFinding(candidate, computed.snapshot);
        findingMap.set(resolved.key, resolved);
        verifiedFindings.push(resolved);
      }

      const findings = [...findingMap.values()];
      await repository.saveFindings(findings);

      return {
        ...computed,
        findings,
        createdFindings: reconciled.created,
        verifiedFindings,
      };
    },

    async transitionFindingStatus(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, true);
      if ((input.status as string) === "resolved") {
        throw new InspectionError(
          "CONFLICT",
          "Review requires new, passing evidence for this finding.",
          "RECHECK_REQUIRED",
        );
      }
      if (!OPEN_FINDING_STATUSES.has(input.status)) {
        throw new InspectionError("BAD_REQUEST", "Invalid inspection finding status.");
      }
      const existing = await repository.getFindingByKey({
        organizationId: scope.organizationId,
        key: input.findingKey,
      });
      if (!existing) {
        throw new InspectionError("NOT_FOUND", "Inspection finding was not found.");
      }
      if (!spacesAuthorized([existing.risk.spaceId], scope.spaceIds)) {
        forbidden("Finding unavailable.");
      }
      if (existing.status === "resolved") {
        throw new InspectionError(
          "CONFLICT",
          "Resolved finding cannot transition status directly.",
        );
      }
      const updated: InspectionFinding = {
        ...existing,
        status: input.status,
        ownerId: input.ownerId !== undefined ? input.ownerId : existing.ownerId,
      };
      await repository.saveFindings([updated]);
      return updated;
    },

    async verifyFinding(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, true);
      const existing = await repository.getFindingByKey({
        organizationId: scope.organizationId,
        key: input.findingKey,
      });
      if (!existing) {
        throw new InspectionError("NOT_FOUND", "Inspection finding was not found.");
      }
      if (
        existing.risk.organizationId !== scope.organizationId ||
        !spacesAuthorized([existing.risk.spaceId], scope.spaceIds)
      ) {
        forbidden("Finding unavailable.");
      }
      const record = await repository.getSnapshotById(input.snapshotId);
      if (!record) {
        throw new InspectionError("NOT_FOUND", "Inspection snapshot was not found.");
      }
      if (!sameScope(record.snapshot.scope, scope)) {
        forbidden("Snapshot scope does not match current authorization.");
      }
      const resolved = verifyFinding(existing, record.snapshot);
      await repository.saveFindings([resolved]);
      return resolved;
    },

    async getSnapshot(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, false);
      const record = await repository.getSnapshotById(input.snapshotId);
      if (!record) {
        throw new InspectionError("NOT_FOUND", "Inspection snapshot was not found.");
      }
      const snapshotScope = normalizeScope(record.snapshot.scope);
      if (
        snapshotScope.organizationId !== scope.organizationId ||
        !spacesAuthorized(snapshotScope.spaceIds, scope.spaceIds)
      ) {
        forbidden();
      }
      if (scope.canDrill) {
        return record;
      }
      return {
        ...record,
        snapshot: {
          ...record.snapshot,
          contributions: [],
          risks: [],
          passed: [],
        },
      };
    },

    async listSnapshots(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, false);
      return repository.listSnapshots({
        organizationId: scope.organizationId,
        source: input.source,
        exampleOnly: input.exampleOnly === true,
        spaceIds: scope.spaceIds,
      });
    },

    async listFindings(input) {
      const scope = await verifyCallerScope(input.scope, input.scopeRevision, true);
      return repository.listFindings({
        organizationId: scope.organizationId,
        source: input.source,
        exampleOnly: input.exampleOnly === true,
        spaceIds: scope.spaceIds,
        status: input.status,
      });
    },

    generateSyntheticExample(input) {
      return generateSyntheticInspectionExample(input);
    },
  };
}
