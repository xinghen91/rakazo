import { randomUUID } from "node:crypto";
import type {
  AuthorizedBusinessSource,
  CapabilityImprovementProposal,
  HindsightSyncState,
  InspectionFact,
  InspectionFinding,
  InspectionObject,
  InspectionScope,
  InspectionSnapshot,
  InspectionSource,
  MetricDefinition,
  NotificationPlan,
  OptionalHindsightClient,
  RegisterBusinessSourceInput,
  RemediationCase,
  RemediationPolicy,
  RemediationStatus,
  RemediationTriggerKind,
  SnapshotComparison,
  SourceExtractionOptions,
} from "@rakazo/core";
import {
  evaluateEscalation,
  generateCapabilityImprovementProposals,
  handoffRemediationCase,
  InspectionError,
  materializeRemediationCase,
  planRemediationDispatch,
  registerBusinessSource,
  revokeBusinessSource,
  submitRemediationEvidence,
  syncHindsightIsolated,
  validateSourceExtraction,
  verifyAndCloseRemediation,
} from "@rakazo/core";
import type { InspectionService, StoredInspectionSnapshot } from "./inspection-service.js";

export interface CreateRemediationTicketInput {
  organizationId: string;
  spaceId: string;
  sourceKey: string;
  ownerId: string;
  title: string;
  description: string;
  dueAt: string;
  fingerprint: string;
  metricKey: string;
  metricVersion: number | null;
  credentialRef: string | null;
}

export interface RemediationRepository {
  saveSource(source: AuthorizedBusinessSource): Promise<void>;
  getSourceById(query: {
    organizationId: string;
    sourceId: string;
  }): Promise<AuthorizedBusinessSource | null>;
  listSources(query: {
    organizationId: string;
    spaceIds?: readonly string[];
    source?: InspectionSource;
  }): Promise<AuthorizedBusinessSource[]>;
  saveCase(record: RemediationCase): Promise<void>;
  getCaseById(query: { organizationId: string; caseId: string }): Promise<RemediationCase | null>;
  listCases(query: {
    organizationId: string;
    spaceIds?: readonly string[];
    source?: InspectionSource;
    status?: RemediationStatus;
  }): Promise<RemediationCase[]>;
  saveProposal(proposal: CapabilityImprovementProposal): Promise<void>;
  listProposals(query: { organizationId: string }): Promise<CapabilityImprovementProposal[]>;
  hasNotification(dedupeKey: string): Promise<boolean>;
  recordNotification(dedupeKey: string, notification: NotificationPlan): Promise<void>;
  listNotifications(): Promise<NotificationPlan[]>;
}

export interface RemediationServiceDependencies {
  repository: RemediationRepository;
  inspectionService: InspectionService;
  createTicket: (input: CreateRemediationTicketInput) => Promise<{ ticketId: string }>;
  notify?: (notification: NotificationPlan) => Promise<void>;
  hindsight?: OptionalHindsightClient;
  createId?: () => string;
  now?: () => string;
}

export interface TriggerInspectionInput {
  sourceId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  trigger: Exclude<RemediationTriggerKind, "backfill">;
  asOf: string;
  calculatedAt?: string;
  window?: { start: string; end: string };
  freshUntil?: string;
  ruleVersion?: number;
  metrics?: readonly MetricDefinition[];
  rawFacts: readonly InspectionFact[];
  roster: readonly InspectionObject[] | null;
  policy: RemediationPolicy;
  extractionOptions?: Omit<SourceExtractionOptions, "mode" | "window">;
  incremental?: boolean;
}

export interface TriggerInspectionResult {
  snapshotId: string;
  snapshot: InspectionSnapshot;
  previousSnapshotId: string | null;
  comparison: SnapshotComparison | null;
  findings: InspectionFinding[];
  createdCases: RemediationCase[];
  updatedCases: RemediationCase[];
  notificationsSent: NotificationPlan[];
  generatedProposals: CapabilityImprovementProposal[];
  strippedFields: string[];
  skippedFromInspection: number;
  hindsight: HindsightSyncState;
}

export interface BackfillSourceWindowInput {
  sourceId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  window: { start: string; end: string };
  asOf: string;
  calculatedAt?: string;
  ruleVersion?: number;
  metrics?: readonly MetricDefinition[];
  rawFacts: readonly InspectionFact[];
  roster: readonly InspectionObject[] | null;
  policy: RemediationPolicy;
  extractionOptions?: Omit<SourceExtractionOptions, "mode" | "window">;
  incremental?: boolean;
}

export interface BackfillSourceWindowResult extends TriggerInspectionResult {
  filteredOutOfWindow: number;
}

export interface CheckEscalationsInput {
  scope: InspectionScope;
  policy: Pick<RemediationPolicy, "escalationOwnerId" | "escalationStepMinutes">;
  now?: string;
}

export interface HandoffCaseInput {
  caseId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  toOwnerId: string;
  handedOffBy: string;
  reason: string;
  at?: string;
}

export interface SubmitRemediationInput {
  caseId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  submittedBy: string;
  summary: string;
  evidenceRefs: readonly string[];
  acceptanceNotes?: string;
  submittedAt?: string;
}

export interface VerifyAndCloseCaseInput {
  caseId: string;
  scope: InspectionScope;
  scopeRevision?: string | number;
  verifiedBy: string;
  verifiedAt?: string;
  maxMetricThreshold?: number;
  requireIndependentReviewer?: boolean;
  verificationSnapshotId?: string;
  recompute?: {
    sourceId: string;
    asOf: string;
    calculatedAt?: string;
    window?: { start: string; end: string };
    freshUntil?: string;
    rawFacts: readonly InspectionFact[];
    roster: readonly InspectionObject[] | null;
    extractionOptions?: Omit<SourceExtractionOptions, "mode" | "window">;
    incremental?: boolean;
  };
}

export interface VerifyAndCloseCaseResult {
  closedCase: RemediationCase;
  resolvedFinding: InspectionFinding;
  verificationSnapshotId: string;
  notificationSent: NotificationPlan | null;
  hindsight: HindsightSyncState;
}

export interface RemediationService {
  registerBusinessSource(
    input: Omit<RegisterBusinessSourceInput, "id" | "authorizedAt"> & {
      id?: string;
      authorizedAt?: string;
    },
  ): Promise<AuthorizedBusinessSource>;
  revokeBusinessSource(input: {
    organizationId: string;
    sourceId: string;
    revokedBy: string;
    reason: string;
    revokedAt?: string;
  }): Promise<AuthorizedBusinessSource>;
  listSources(input: {
    organizationId: string;
    spaceIds?: readonly string[];
    source?: InspectionSource;
  }): Promise<AuthorizedBusinessSource[]>;
  triggerInspection(input: TriggerInspectionInput): Promise<TriggerInspectionResult>;
  backfillSourceWindow(input: BackfillSourceWindowInput): Promise<BackfillSourceWindowResult>;
  checkEscalations(input: CheckEscalationsInput): Promise<{
    escalatedCases: RemediationCase[];
    notificationsSent: NotificationPlan[];
  }>;
  handoffCase(input: HandoffCaseInput): Promise<{
    updatedCase: RemediationCase;
    notificationSent: NotificationPlan | null;
  }>;
  submitRemediation(input: SubmitRemediationInput): Promise<RemediationCase>;
  verifyAndCloseCase(input: VerifyAndCloseCaseInput): Promise<VerifyAndCloseCaseResult>;
  generateProposals(input: {
    organizationId: string;
    recurrenceThreshold?: number;
    createdAt?: string;
  }): Promise<CapabilityImprovementProposal[]>;
  listCases(input: {
    organizationId: string;
    spaceIds?: readonly string[];
    source?: InspectionSource;
    status?: RemediationStatus;
  }): Promise<RemediationCase[]>;
  listProposals(input: { organizationId: string }): Promise<CapabilityImprovementProposal[]>;
  getHistoricalSnapshot(input: {
    snapshotId: string;
    scope: InspectionScope;
    scopeRevision?: string | number;
  }): Promise<StoredInspectionSnapshot>;
  listHistoricalSnapshots(input: {
    scope: InspectionScope;
    scopeRevision?: string | number;
    source?: InspectionSource;
  }): Promise<StoredInspectionSnapshot[]>;
}

function storeKey(organizationId: string, id: string): string {
  return JSON.stringify([organizationId, id]);
}

export function createInMemoryRemediationRepository(): RemediationRepository {
  const sources = new Map<string, AuthorizedBusinessSource>();
  const cases = new Map<string, RemediationCase>();
  const proposals = new Map<string, CapabilityImprovementProposal>();
  const notifications = new Map<string, NotificationPlan>();

  return {
    async saveSource(source) {
      sources.set(storeKey(source.organizationId, source.id), structuredClone(source));
    },

    async getSourceById(query) {
      const found = sources.get(storeKey(query.organizationId, query.sourceId));
      return found ? structuredClone(found) : null;
    },

    async listSources(query) {
      const allowed = query.spaceIds ? new Set(query.spaceIds) : null;
      const matched: AuthorizedBusinessSource[] = [];
      for (const item of sources.values()) {
        if (item.organizationId !== query.organizationId) continue;
        if (query.source && item.source !== query.source) continue;
        if (allowed && !item.spaceIds.some((spaceId) => allowed.has(spaceId))) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.id.localeCompare(right.id));
    },

    async saveCase(record) {
      cases.set(storeKey(record.organizationId, record.id), structuredClone(record));
    },

    async getCaseById(query) {
      const found = cases.get(storeKey(query.organizationId, query.caseId));
      return found ? structuredClone(found) : null;
    },

    async listCases(query) {
      const allowed = query.spaceIds ? new Set(query.spaceIds) : null;
      const matched: RemediationCase[] = [];
      for (const item of cases.values()) {
        if (item.organizationId !== query.organizationId) continue;
        if (query.source && item.source !== query.source) continue;
        if (query.status && item.status !== query.status) continue;
        if (allowed && !allowed.has(item.spaceId)) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    },

    async saveProposal(proposal) {
      proposals.set(storeKey(proposal.organizationId, proposal.id), structuredClone(proposal));
    },

    async listProposals(query) {
      const matched: CapabilityImprovementProposal[] = [];
      for (const item of proposals.values()) {
        if (item.organizationId !== query.organizationId) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.patternKey.localeCompare(right.patternKey));
    },

    async hasNotification(dedupeKey) {
      return notifications.has(dedupeKey);
    },

    async recordNotification(dedupeKey, notification) {
      notifications.set(dedupeKey, structuredClone(notification));
    },

    async listNotifications() {
      return [...notifications.values()].map((item) => structuredClone(item));
    },
  };
}

export function createRemediationService(deps: RemediationServiceDependencies): RemediationService {
  const { repository, inspectionService, createTicket, notify, hindsight } = deps;
  const createId = deps.createId ?? (() => randomUUID());
  const now = deps.now ?? (() => new Date().toISOString());

  async function dispatchNotification(
    notification: NotificationPlan,
  ): Promise<NotificationPlan | null> {
    if (await repository.hasNotification(notification.dedupeKey)) {
      return null;
    }
    if (notify) {
      await notify(notification);
    }
    await repository.recordNotification(notification.dedupeKey, notification);
    return notification;
  }

  async function loadSource(
    organizationId: string,
    sourceId: string,
  ): Promise<AuthorizedBusinessSource> {
    const source = await repository.getSourceById({ organizationId, sourceId });
    if (!source) {
      throw new InspectionError("NOT_FOUND", "Authorized business source was not found.");
    }
    return source;
  }

  async function loadCase(scope: InspectionScope, caseId: string): Promise<RemediationCase> {
    const record = await repository.getCaseById({
      organizationId: scope.organizationId,
      caseId,
    });
    if (!record) {
      throw new InspectionError("NOT_FOUND", "Remediation case was not found.");
    }
    if (!scope.spaceIds.includes(record.spaceId)) {
      throw new InspectionError("FORBIDDEN", "Remediation case is outside authorized scope.");
    }
    return record;
  }

  async function refreshProposals(
    organizationId: string,
    recurrenceThreshold: number | undefined,
    createdAt: string,
    recipientId: string,
    spaceId: string,
  ): Promise<{
    generatedProposals: CapabilityImprovementProposal[];
    notificationsSent: NotificationPlan[];
  }> {
    const allCases = await repository.listCases({ organizationId });
    const existing = await repository.listProposals({ organizationId });
    const existingById = new Set(existing.map((item) => item.id));
    const candidates = generateCapabilityImprovementProposals(allCases, {
      organizationId,
      recurrenceThreshold,
      createdAt,
    });
    const generatedProposals: CapabilityImprovementProposal[] = [];
    const notificationsSent: NotificationPlan[] = [];

    for (const proposal of candidates) {
      if (existingById.has(proposal.id)) continue;
      await repository.saveProposal(proposal);
      generatedProposals.push(proposal);
      const sent = await dispatchNotification({
        dedupeKey: `notify:proposal:${proposal.id}`,
        kind: "capability_proposal_ready",
        organizationId,
        spaceId,
        recipientId,
        title: proposal.title,
        summary: proposal.problemSummary,
      });
      if (sent) notificationsSent.push(sent);
    }
    return { generatedProposals, notificationsSent };
  }

  async function executeInspectionPass(
    input: (TriggerInspectionInput | BackfillSourceWindowInput) & {
      mode: "live" | "backfill";
      triggerKind: RemediationTriggerKind;
    },
  ): Promise<BackfillSourceWindowResult> {
    const source = await loadSource(input.scope.organizationId, input.sourceId);
    const extraction = validateSourceExtraction(source, input.scope, input.rawFacts, {
      ...input.extractionOptions,
      mode: input.mode,
      window: input.window,
    });

    const inspection = await inspectionService.runOrganizationInspection({
      source: source.source,
      scope: input.scope,
      scopeRevision: input.scopeRevision,
      asOf: input.asOf,
      calculatedAt: input.calculatedAt,
      timeZone: source.timeZone,
      window: input.window,
      freshUntil: "freshUntil" in input ? input.freshUntil : undefined,
      ruleVersion: input.ruleVersion,
      metrics: input.metrics,
      fieldMap: source.fieldMap,
      facts: extraction.authorizedFacts,
      roster: input.roster,
      fallbackOwnerId: input.policy.fallbackOwnerId,
      incremental: input.incremental ?? input.mode === "backfill",
      connected: true,
    });

    const currentTime = now();
    const existingCases = await repository.listCases({
      organizationId: input.scope.organizationId,
      source: source.source,
    });
    const plan = planRemediationDispatch({
      existingCases,
      findings: inspection.findings,
      snapshot: inspection.snapshot,
      snapshotId: inspection.snapshotId,
      trigger: input.triggerKind,
      policy: input.policy,
      sourceId: source.id,
      credentialRef: source.credentialRef,
      now: currentTime,
    });

    const createdCases: RemediationCase[] = [];
    const notificationsSent: NotificationPlan[] = [];
    const notificationsByFingerprint = new Map(
      plan.notifications.map((item) => [item.fingerprint, item]),
    );

    for (const planned of plan.toCreateTickets) {
      const { ticketId } = await createTicket({
        organizationId: input.scope.organizationId,
        spaceId: planned.fingerprintParts.spaceId,
        sourceKey: planned.ticketSourceKey,
        ownerId: planned.ownerId,
        title: planned.title,
        description: planned.description,
        dueAt: planned.dueAt,
        fingerprint: planned.fingerprint,
        metricKey: planned.fingerprintParts.metricKey,
        metricVersion: planned.metricVersion,
        credentialRef: source.credentialRef,
      });
      const record = materializeRemediationCase({
        id: createId(),
        organizationId: input.scope.organizationId,
        source: source.source,
        sourceId: source.id,
        credentialRef: source.credentialRef,
        planned,
        ticketId,
        policy: input.policy,
        now: currentTime,
      });
      await repository.saveCase(record);
      createdCases.push(record);

      const plannedNotification = notificationsByFingerprint.get(planned.fingerprint);
      if (plannedNotification) {
        const sent = await dispatchNotification({
          ...plannedNotification,
          caseId: record.id,
          ticketId: record.ticketId,
        });
        if (sent) notificationsSent.push(sent);
      }
    }

    for (const updated of plan.updatedCases) {
      await repository.saveCase(updated);
    }

    const proposalResult = await refreshProposals(
      input.scope.organizationId,
      input.policy.recurrenceThreshold,
      currentTime,
      input.policy.escalationOwnerId,
      input.scope.spaceIds[0]!,
    );
    notificationsSent.push(...proposalResult.notificationsSent);

    const hindsightState = await syncHindsightIsolated(hindsight, {
      organizationId: input.scope.organizationId,
      spaceId: input.scope.spaceIds[0]!,
      snapshotId: inspection.snapshotId,
      source: source.source,
      summary: `Inspection ${input.triggerKind} r${inspection.snapshot.revision}: ${inspection.findings.length} findings, ${createdCases.length} tickets created.`,
    });

    return {
      snapshotId: inspection.snapshotId,
      snapshot: inspection.snapshot,
      previousSnapshotId: inspection.previousSnapshotId,
      comparison: inspection.comparison,
      findings: inspection.findings,
      createdCases,
      updatedCases: plan.updatedCases,
      notificationsSent,
      generatedProposals: proposalResult.generatedProposals,
      strippedFields: extraction.strippedFields,
      skippedFromInspection: extraction.skippedFromInspection,
      filteredOutOfWindow: extraction.filteredOutOfWindow,
      hindsight: hindsightState,
    };
  }

  return {
    async registerBusinessSource(input) {
      const registered = registerBusinessSource({
        ...input,
        id: input.id ?? createId(),
        authorizedAt: input.authorizedAt ?? now(),
      });
      await repository.saveSource(registered);
      return registered;
    },

    async revokeBusinessSource(input) {
      const existing = await loadSource(input.organizationId, input.sourceId);
      const revoked = revokeBusinessSource(existing, {
        revokedAt: input.revokedAt ?? now(),
        revokedBy: input.revokedBy,
        reason: input.reason,
      });
      await repository.saveSource(revoked);
      return revoked;
    },

    async listSources(input) {
      return repository.listSources(input);
    },

    async triggerInspection(input) {
      const result = await executeInspectionPass({
        ...input,
        mode: "live",
        triggerKind: input.trigger,
      });
      return result;
    },

    async backfillSourceWindow(input) {
      return executeInspectionPass({
        ...input,
        mode: "backfill",
        triggerKind: "backfill",
      });
    },

    async checkEscalations(input) {
      const currentTime = input.now ?? now();
      const candidates = await repository.listCases({
        organizationId: input.scope.organizationId,
        spaceIds: input.scope.spaceIds,
      });
      const escalatedCases: RemediationCase[] = [];
      const notificationsSent: NotificationPlan[] = [];
      for (const item of candidates) {
        const outcome = evaluateEscalation(item, currentTime, input.policy);
        if (!outcome.escalated) continue;
        await repository.saveCase(outcome.updatedCase);
        escalatedCases.push(outcome.updatedCase);
        if (outcome.notification) {
          const sent = await dispatchNotification(outcome.notification);
          if (sent) notificationsSent.push(sent);
        }
      }
      return { escalatedCases, notificationsSent };
    },

    async handoffCase(input) {
      const existing = await loadCase(input.scope, input.caseId);
      const timestamp = input.at ?? now();
      const { updatedCase, notification } = handoffRemediationCase(existing, {
        toOwnerId: input.toOwnerId,
        handedOffBy: input.handedOffBy,
        reason: input.reason,
        at: timestamp,
      });
      await inspectionService.transitionFindingStatus({
        findingKey: existing.findingKey,
        scope: input.scope,
        scopeRevision: input.scopeRevision,
        status: existing.status === "pending_review" ? "pending_review" : "in_progress",
        ownerId: updatedCase.ownerId,
      });
      await repository.saveCase(updatedCase);
      const notificationSent = await dispatchNotification(notification);
      return { updatedCase, notificationSent };
    },

    async submitRemediation(input) {
      const existing = await loadCase(input.scope, input.caseId);
      const submittedAt = input.submittedAt ?? now();
      const updated = submitRemediationEvidence(existing, {
        submittedBy: input.submittedBy,
        submittedAt,
        summary: input.summary,
        evidenceRefs: input.evidenceRefs,
        acceptanceNotes: input.acceptanceNotes,
      });
      await inspectionService.transitionFindingStatus({
        findingKey: existing.findingKey,
        scope: input.scope,
        scopeRevision: input.scopeRevision,
        status: "pending_review",
        ownerId: updated.ownerId,
      });
      await repository.saveCase(updated);
      return updated;
    },

    async verifyAndCloseCase(input) {
      const existing = await loadCase(input.scope, input.caseId);
      const verifiedAt = input.verifiedAt ?? now();
      let snapshotId = input.verificationSnapshotId;
      let snapshot: InspectionSnapshot;

      if (input.recompute) {
        const source = await loadSource(input.scope.organizationId, input.recompute.sourceId);
        const extraction = validateSourceExtraction(source, input.scope, input.recompute.rawFacts, {
          ...input.recompute.extractionOptions,
          mode: "live",
          window: input.recompute.window,
        });
        const recomputed = await inspectionService.computeAndStoreSnapshot({
          source: source.source,
          scope: input.scope,
          scopeRevision: input.scopeRevision,
          asOf: input.recompute.asOf,
          calculatedAt: input.recompute.calculatedAt,
          timeZone: source.timeZone,
          window: input.recompute.window,
          freshUntil: input.recompute.freshUntil,
          fieldMap: source.fieldMap,
          facts: extraction.authorizedFacts,
          roster: input.recompute.roster,
          incremental: input.recompute.incremental ?? true,
          connected: true,
        });
        snapshotId = recomputed.snapshotId;
        snapshot = recomputed.snapshot;
      } else if (snapshotId) {
        const stored = await inspectionService.getSnapshot({
          snapshotId,
          scope: input.scope,
          scopeRevision: input.scopeRevision,
        });
        snapshot = stored.snapshot;
      } else {
        throw new InspectionError(
          "BAD_REQUEST",
          "Verification requires either verificationSnapshotId or recompute input.",
        );
      }

      const findings = await inspectionService.listFindings({
        scope: input.scope,
        scopeRevision: input.scopeRevision,
        source: existing.source,
      });
      const finding = findings.find((item) => item.key === existing.findingKey);
      if (!finding) {
        throw new InspectionError("NOT_FOUND", "Underlying inspection finding was not found.");
      }

      const outcome = verifyAndCloseRemediation({
        caseRecord: existing,
        finding,
        snapshot,
        snapshotId,
        verifiedBy: input.verifiedBy,
        verifiedAt,
        maxMetricThreshold: input.maxMetricThreshold,
        requireIndependentReviewer: input.requireIndependentReviewer,
      });

      const resolvedFinding = await inspectionService.verifyFinding({
        findingKey: existing.findingKey,
        snapshotId,
        scope: input.scope,
        scopeRevision: input.scopeRevision,
      });
      await repository.saveCase(outcome.closedCase);
      const notificationSent = await dispatchNotification(outcome.notification);
      const hindsightState = await syncHindsightIsolated(hindsight, {
        organizationId: existing.organizationId,
        spaceId: existing.spaceId,
        snapshotId,
        source: existing.source,
        summary: `Remediation case ${existing.id} verified and closed by ${input.verifiedBy}.`,
      });

      return {
        closedCase: outcome.closedCase,
        resolvedFinding,
        verificationSnapshotId: snapshotId,
        notificationSent,
        hindsight: hindsightState,
      };
    },

    async generateProposals(input) {
      const createdAt = input.createdAt ?? now();
      const allCases = await repository.listCases({ organizationId: input.organizationId });
      const proposals = generateCapabilityImprovementProposals(allCases, {
        organizationId: input.organizationId,
        recurrenceThreshold: input.recurrenceThreshold,
        createdAt,
      });
      for (const proposal of proposals) {
        await repository.saveProposal(proposal);
      }
      return proposals;
    },

    async listCases(input) {
      return repository.listCases(input);
    },

    async listProposals(input) {
      return repository.listProposals(input);
    },

    async getHistoricalSnapshot(input) {
      return inspectionService.getSnapshot(input);
    },

    async listHistoricalSnapshots(input) {
      return inspectionService.listSnapshots(input);
    },
  };
}
