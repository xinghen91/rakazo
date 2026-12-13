import type { InspectionFinding } from "./findings.js";
import { verifyFinding } from "./findings.js";
import { InspectionError } from "./formula.js";
import { parseIsoMs, requireText } from "./remediation-sources.js";
import type { InspectionRule, InspectionSnapshot, InspectionSource } from "./types.js";

export type {
  AuthorizedBusinessSource,
  BusinessSourceConnectorKind,
  RegisterBusinessSourceInput,
  SourceExtractionOptions,
} from "./remediation-sources.js";
export {
  registerBusinessSource,
  revokeBusinessSource,
  validateSourceExtraction,
} from "./remediation-sources.js";

export type RemediationTriggerKind = "event" | "calendar" | "backfill" | "manual";

export type RemediationStatus = "open" | "in_progress" | "pending_review" | "escalated" | "closed";

interface RemediationFingerprintParts {
  spaceId: string;
  metricKey: string;
  entityKey: string;
  findingKind: InspectionRule;
}

interface RemediationRecheckRecord {
  snapshotId: string;
  revision: number;
  asOf: string;
  calculatedAt: string;
  trigger: RemediationTriggerKind;
  metricKey: string;
  metricVersion: number | null;
  metricValue: number | null;
  findingValue: number;
  evidenceRef: string | null;
  stillExceedsThreshold: boolean;
}

interface RemediationHandoffRecord {
  fromOwnerId: string | null;
  toOwnerId: string;
  handedOffBy: string;
  reason: string;
  at: string;
}

interface RemediationEscalationRecord {
  level: number;
  escalatedTo: string;
  reason: string;
  at: string;
  overdueMinutes: number;
}

interface RemediationEvidenceSubmission {
  submittedBy: string;
  submittedAt: string;
  summary: string;
  evidenceRefs: readonly string[];
  acceptanceNotes?: string;
}

export interface RemediationCase {
  id: string;
  organizationId: string;
  spaceId: string;
  source: InspectionSource;
  sourceId: string | null;
  credentialRef: string | null;
  fingerprint: string;
  fingerprintParts: RemediationFingerprintParts;
  findingKey: string;
  dedupeKey: string;
  cycle: number;
  ticketId: string;
  ticketSourceKey: string;
  status: RemediationStatus;
  ownerId: string;
  fallbackOwnerId: string | null;
  escalationOwnerId: string | null;
  dueAt: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  metricVersion: number | null;
  rechecks: readonly RemediationRecheckRecord[];
  handoffs: readonly RemediationHandoffRecord[];
  escalations: readonly RemediationEscalationRecord[];
  submissions: readonly RemediationEvidenceSubmission[];
  verificationSnapshotId: string | null;
}

type NotificationKind =
  | "remediation_created"
  | "remediation_escalated"
  | "remediation_handoff"
  | "remediation_review_rejected"
  | "remediation_closed"
  | "capability_proposal_ready";

export interface NotificationPlan {
  dedupeKey: string;
  kind: NotificationKind;
  organizationId: string;
  spaceId: string;
  recipientId: string;
  caseId?: string;
  ticketId?: string;
  fingerprint?: string;
  title: string;
  summary: string;
}

export interface RemediationPolicy {
  slaMinutes: number;
  escalationStepMinutes?: number;
  fallbackOwnerId: string;
  escalationOwnerId: string;
  metricKeyOverrides?: Readonly<Partial<Record<InspectionRule, string>>>;
  recurrenceThreshold?: number;
}

interface PlannedRemediationTicket {
  finding: InspectionFinding;
  fingerprint: string;
  fingerprintParts: RemediationFingerprintParts;
  ticketSourceKey: string;
  ownerId: string;
  dueAt: string;
  metricVersion: number | null;
  initialRecheck: RemediationRecheckRecord;
  title: string;
  description: string;
}

interface PlanRemediationDispatchInput {
  existingCases: readonly RemediationCase[];
  findings: readonly InspectionFinding[];
  snapshot: InspectionSnapshot;
  snapshotId: string;
  trigger: RemediationTriggerKind;
  policy: RemediationPolicy;
  sourceId?: string | null;
  credentialRef?: string | null;
  now: string;
}

interface PlanRemediationDispatchResult {
  toCreateTickets: PlannedRemediationTicket[];
  updatedCases: RemediationCase[];
  notifications: NotificationPlan[];
}

interface EscalationOutcome {
  escalated: boolean;
  updatedCase: RemediationCase;
  notification: NotificationPlan | null;
}

interface HandoffRemediationInput {
  toOwnerId: string;
  handedOffBy: string;
  reason: string;
  at: string;
}

interface SubmitRemediationEvidenceInput {
  submittedBy: string;
  submittedAt: string;
  summary: string;
  evidenceRefs: readonly string[];
  acceptanceNotes?: string;
}

interface VerifyAndCloseRemediationInput {
  caseRecord: RemediationCase;
  finding: InspectionFinding;
  snapshot: InspectionSnapshot;
  snapshotId: string;
  verifiedBy: string;
  verifiedAt: string;
  maxMetricThreshold?: number;
  requireIndependentReviewer?: boolean;
}

interface VerifyAndCloseRemediationResult {
  closedCase: RemediationCase;
  resolvedFinding: InspectionFinding;
  notification: NotificationPlan;
}

export type CapabilityProposalTargetKind =
  | "skill"
  | "agent"
  | "mcp"
  | "knowledge"
  | "experience"
  | "memory";

export interface CapabilityImprovementProposal {
  id: string;
  organizationId: string;
  status: "draft";
  autoActivated: false;
  requiresHumanReview: true;
  patternKey: string;
  source: InspectionSource;
  metricKey: string;
  findingKind: InspectionRule;
  targetKinds: readonly CapabilityProposalTargetKind[];
  recurrenceCount: number;
  affectedSpaceIds: readonly string[];
  caseIds: readonly string[];
  ticketIds: readonly string[];
  evidenceRefs: readonly string[];
  title: string;
  problemSummary: string;
  proposedGuardrail: string;
  counterexamples: readonly {
    caseId: string;
    spaceId: string;
    entityKey: string;
    findingValue: number;
    evidenceRef: string | null;
  }[];
  createdAt: string;
}

export interface OptionalExternalMemoryClient {
  recordInspectionContext?(payload: {
    organizationId: string;
    spaceId: string;
    snapshotId: string;
    source: InspectionSource;
    summary: string;
  }): Promise<void>;
}

export interface ExternalMemorySyncState {
  status: "disabled" | "synced" | "degraded";
  reason?: string;
}

/** Resolve canonical metric key associated with a source and inspection rule. */
function metricKeyForRule(
  source: InspectionSource,
  rule: InspectionRule,
  overrides?: Readonly<Partial<Record<InspectionRule, string>>>,
): string {
  const custom = overrides?.[rule];
  if (custom?.trim()) return custom.trim();
  if (rule === "missing_data") return "coverage";
  switch (rule) {
    case "material_shortage":
      return "shortage_order_rate";
    case "capacity_shortage":
      return "limited_order_rate";
    case "overdue_unaccepted":
      return "overdue_unaccepted_rate";
    case "late_response":
    case "unassigned_service":
      return "first_response_rate";
    case "unapproved_commitment":
      return "unapproved_commitments";
    default:
      return `${source}_${rule}`;
  }
}

/** Build a stable, collision-free issue fingerprint from (spaceId, metricKey, entityKey, findingKind). */
export function buildIssueFingerprint(parts: RemediationFingerprintParts): string {
  const spaceId = requireText(parts.spaceId, "spaceId");
  const metricKey = requireText(parts.metricKey, "metricKey");
  const entityKey = requireText(parts.entityKey, "entityKey");
  return JSON.stringify([spaceId, metricKey, entityKey, parts.findingKind]);
}

export function fingerprintForFinding(
  finding: InspectionFinding,
  overrides?: Readonly<Partial<Record<InspectionRule, string>>>,
): { fingerprint: string; parts: RemediationFingerprintParts } {
  const metricKey = metricKeyForRule(finding.source, finding.risk.rule, overrides);
  const entityKey = finding.risk.materialId
    ? `${finding.risk.objectId}:${finding.risk.materialId}`
    : finding.risk.objectId;
  const parts: RemediationFingerprintParts = {
    spaceId: finding.risk.spaceId,
    metricKey,
    entityKey,
    findingKind: finding.risk.rule,
  };
  return { fingerprint: buildIssueFingerprint(parts), parts };
}

function addMinutesIso(iso: string, minutes: number): string {
  const baseMs = parseIsoMs(iso, "base timestamp");
  if (!Number.isSafeInteger(minutes) || minutes < 1) {
    throw new InspectionError("BAD_REQUEST", "SLA minutes must be a positive integer.");
  }
  return new Date(baseMs + minutes * 60_000).toISOString();
}

function findingMetricCard(snapshot: InspectionSnapshot, metricKey: string) {
  return snapshot.cards.find((card) => card.key === metricKey) ?? null;
}

/**
 * Plan remediation ticket creation and recheck updates.
 * An open risk fingerprint creates exactly one ticket; repeated runs append recheck records only.
 */
export function planRemediationDispatch(
  input: PlanRemediationDispatchInput,
): PlanRemediationDispatchResult {
  const { existingCases, findings, snapshot, snapshotId, trigger, policy, now } = input;
  parseIsoMs(now, "now");
  const fallbackOwnerId = requireText(policy.fallbackOwnerId, "policy.fallbackOwnerId");
  const openByFingerprint = new Map<string, RemediationCase>();
  const closedCyclesByFingerprint = new Map<string, number>();

  for (const item of existingCases) {
    if (item.organizationId !== snapshot.scope.organizationId) continue;
    if (item.status !== "closed") {
      openByFingerprint.set(item.fingerprint, item);
    } else {
      closedCyclesByFingerprint.set(
        item.fingerprint,
        Math.max(closedCyclesByFingerprint.get(item.fingerprint) ?? 0, item.cycle),
      );
    }
  }

  const toCreateTickets: PlannedRemediationTicket[] = [];
  const updatedCases: RemediationCase[] = [];
  const notifications: NotificationPlan[] = [];
  const seenFingerprintsInRun = new Set<string>();

  for (const finding of findings) {
    if (finding.status === "resolved") continue;
    if (
      finding.risk.organizationId !== snapshot.scope.organizationId ||
      !snapshot.scope.spaceIds.includes(finding.risk.spaceId)
    ) {
      continue;
    }
    const { fingerprint, parts } = fingerprintForFinding(finding, policy.metricKeyOverrides);
    if (seenFingerprintsInRun.has(fingerprint)) continue;
    seenFingerprintsInRun.add(fingerprint);

    const card = findingMetricCard(snapshot, parts.metricKey);
    const recheck: RemediationRecheckRecord = {
      snapshotId,
      revision: snapshot.revision,
      asOf: snapshot.asOf,
      calculatedAt: snapshot.calculatedAt,
      trigger,
      metricKey: parts.metricKey,
      metricVersion: card?.version ?? null,
      metricValue: card?.value ?? null,
      findingValue: finding.risk.value,
      evidenceRef: finding.risk.evidenceRef,
      stillExceedsThreshold: finding.risk.value > 0,
    };

    const activeCase = openByFingerprint.get(fingerprint);
    if (activeCase) {
      const alreadyRecorded = activeCase.rechecks.some(
        (entry) => entry.snapshotId === snapshotId && entry.revision === snapshot.revision,
      );
      const updated: RemediationCase = alreadyRecorded
        ? activeCase
        : {
            ...activeCase,
            findingKey: finding.key,
            metricVersion: card?.version ?? activeCase.metricVersion,
            updatedAt: now,
            rechecks: [...activeCase.rechecks, recheck],
          };
      updatedCases.push(updated);
      continue;
    }

    const cycle = Math.max(finding.cycle, (closedCyclesByFingerprint.get(fingerprint) ?? 0) + 1);
    const ownerId = finding.ownerId?.trim() || fallbackOwnerId;
    const dueAt = addMinutesIso(now, policy.slaMinutes);
    const ticketSourceKey = `inspection:remediation:${parts.spaceId}:${parts.metricKey}:${parts.entityKey}:${parts.findingKind}:c${cycle}`;
    const title = `[巡检整改] ${parts.metricKey} / ${parts.entityKey} (${parts.findingKind})`;
    const description = [
      `风险指纹: ${fingerprint}`,
      `指标口径版本: v${card?.version ?? 1}`,
      `当前风险值: ${finding.risk.value}`,
      `快照修订: r${snapshot.revision} (${snapshot.asOf})`,
      ...(finding.risk.evidenceRef ? [`证据引用: ${finding.risk.evidenceRef}`] : []),
      ...(input.credentialRef ? [`数据源凭据引用: ${input.credentialRef}`] : []),
    ].join("\n");

    toCreateTickets.push({
      finding,
      fingerprint,
      fingerprintParts: parts,
      ticketSourceKey,
      ownerId,
      dueAt,
      metricVersion: card?.version ?? null,
      initialRecheck: recheck,
      title,
      description,
    });

    notifications.push({
      dedupeKey: `notify:created:${snapshot.scope.organizationId}:${ticketSourceKey}`,
      kind: "remediation_created",
      organizationId: snapshot.scope.organizationId,
      spaceId: parts.spaceId,
      recipientId: ownerId,
      fingerprint,
      title,
      summary: `检测到 ${parts.findingKind}（实体 ${parts.entityKey}，风险值 ${finding.risk.value}），已创建整改工单，截止 ${dueAt}。`,
    });
  }

  return { toCreateTickets, updatedCases, notifications };
}

/** Materialize a RemediationCase after the ticket callback returns a real ticketId. */
export function materializeRemediationCase(input: {
  id: string;
  organizationId: string;
  source: InspectionSource;
  sourceId?: string | null;
  credentialRef?: string | null;
  planned: PlannedRemediationTicket;
  ticketId: string;
  policy: RemediationPolicy;
  now: string;
}): RemediationCase {
  return {
    id: requireText(input.id, "case id"),
    organizationId: input.organizationId,
    spaceId: input.planned.fingerprintParts.spaceId,
    source: input.source,
    sourceId: input.sourceId ?? null,
    credentialRef: input.credentialRef ?? null,
    fingerprint: input.planned.fingerprint,
    fingerprintParts: input.planned.fingerprintParts,
    findingKey: input.planned.finding.key,
    dedupeKey: input.planned.finding.risk.dedupeKey,
    cycle: input.planned.finding.cycle,
    ticketId: requireText(input.ticketId, "ticketId"),
    ticketSourceKey: input.planned.ticketSourceKey,
    status: "open",
    ownerId: input.planned.ownerId,
    fallbackOwnerId: input.policy.fallbackOwnerId,
    escalationOwnerId: input.policy.escalationOwnerId,
    dueAt: input.planned.dueAt,
    createdAt: input.now,
    updatedAt: input.now,
    closedAt: null,
    closedBy: null,
    metricVersion: input.planned.metricVersion,
    rechecks: [input.planned.initialRecheck],
    handoffs: [],
    escalations: [],
    submissions: [],
    verificationSnapshotId: null,
  };
}

/** Evaluate SLA timeout escalation for an open remediation case. Idempotent per escalation level. */
export function evaluateEscalation(
  caseRecord: RemediationCase,
  now: string,
  policy: Pick<RemediationPolicy, "escalationOwnerId" | "escalationStepMinutes">,
): EscalationOutcome {
  const nowMs = parseIsoMs(now, "now");
  if (caseRecord.status === "closed") {
    return { escalated: false, updatedCase: caseRecord, notification: null };
  }
  const dueMs = parseIsoMs(caseRecord.dueAt, "dueAt");
  if (nowMs <= dueMs) {
    return { escalated: false, updatedCase: caseRecord, notification: null };
  }
  const overdueMinutes = Math.max(1, Math.floor((nowMs - dueMs) / 60_000));
  const stepMinutes = policy.escalationStepMinutes ?? 60;
  const targetLevel = Math.floor((overdueMinutes - 1) / stepMinutes) + 1;
  const currentLevel = caseRecord.escalations.at(-1)?.level ?? 0;
  if (targetLevel <= currentLevel) {
    return { escalated: false, updatedCase: caseRecord, notification: null };
  }
  const escalatedTo =
    caseRecord.escalationOwnerId?.trim() ||
    requireText(policy.escalationOwnerId, "policy.escalationOwnerId");
  const escalation: RemediationEscalationRecord = {
    level: targetLevel,
    escalatedTo,
    reason: `整改工单已逾期 ${overdueMinutes} 分钟（L${targetLevel} 自动升级）`,
    at: now,
    overdueMinutes,
  };
  const updatedCase: RemediationCase = {
    ...caseRecord,
    status: "escalated",
    updatedAt: now,
    escalations: [...caseRecord.escalations, escalation],
  };
  const notification: NotificationPlan = {
    dedupeKey: `notify:escalated:${caseRecord.id}:L${targetLevel}`,
    kind: "remediation_escalated",
    organizationId: caseRecord.organizationId,
    spaceId: caseRecord.spaceId,
    recipientId: escalatedTo,
    caseId: caseRecord.id,
    ticketId: caseRecord.ticketId,
    fingerprint: caseRecord.fingerprint,
    title: `[整改逾期升级 L${targetLevel}] ${caseRecord.fingerprintParts.entityKey}`,
    summary: escalation.reason,
  };
  return { escalated: true, updatedCase, notification };
}

/** Transfer remediation responsibility to another owner with full handoff audit trail. */
export function handoffRemediationCase(
  caseRecord: RemediationCase,
  input: HandoffRemediationInput,
): { updatedCase: RemediationCase; notification: NotificationPlan } {
  if (caseRecord.status === "closed") {
    throw new InspectionError("CONFLICT", "Closed remediation case cannot be handed off.");
  }
  const toOwnerId = requireText(input.toOwnerId, "toOwnerId");
  const handedOffBy = requireText(input.handedOffBy, "handedOffBy");
  const reason = requireText(input.reason, "handoff reason");
  parseIsoMs(input.at, "handoff timestamp");
  if (toOwnerId === caseRecord.ownerId) {
    throw new InspectionError("BAD_REQUEST", "Handoff target must differ from current owner.");
  }
  const record: RemediationHandoffRecord = {
    fromOwnerId: caseRecord.ownerId,
    toOwnerId,
    handedOffBy,
    reason,
    at: input.at,
  };
  const updatedCase: RemediationCase = {
    ...caseRecord,
    ownerId: toOwnerId,
    status: caseRecord.status === "open" ? "in_progress" : caseRecord.status,
    updatedAt: input.at,
    handoffs: [...caseRecord.handoffs, record],
  };
  const notification: NotificationPlan = {
    dedupeKey: `notify:handoff:${caseRecord.id}:${updatedCase.handoffs.length}`,
    kind: "remediation_handoff",
    organizationId: caseRecord.organizationId,
    spaceId: caseRecord.spaceId,
    recipientId: toOwnerId,
    caseId: caseRecord.id,
    ticketId: caseRecord.ticketId,
    fingerprint: caseRecord.fingerprint,
    title: `[整改责任移交] ${caseRecord.fingerprintParts.entityKey}`,
    summary: `${handedOffBy} 将整改工单移交给 ${toOwnerId}，原因：${reason}`,
  };
  return { updatedCase, notification };
}

/** Submit remediation completion evidence and transition case to pending_review. */
export function submitRemediationEvidence(
  caseRecord: RemediationCase,
  input: SubmitRemediationEvidenceInput,
): RemediationCase {
  if (caseRecord.status === "closed") {
    throw new InspectionError("CONFLICT", "Closed remediation case cannot accept new submissions.");
  }
  const submittedBy = requireText(input.submittedBy, "submittedBy");
  const summary = requireText(input.summary, "evidence summary");
  parseIsoMs(input.submittedAt, "submittedAt");
  const evidenceRefs = [
    ...new Set(input.evidenceRefs.map((ref) => requireText(ref, "evidenceRef"))),
  ];
  if (!evidenceRefs.length) {
    throw new InspectionError("BAD_REQUEST", "Remediation submission requires evidenceRefs.");
  }
  const submission: RemediationEvidenceSubmission = {
    submittedBy,
    submittedAt: input.submittedAt,
    summary,
    evidenceRefs,
    ...(input.acceptanceNotes?.trim() ? { acceptanceNotes: input.acceptanceNotes.trim() } : {}),
  };
  return {
    ...caseRecord,
    status: "pending_review",
    updatedAt: input.submittedAt,
    submissions: [...caseRecord.submissions, submission],
  };
}

/**
 * Independently verify remediation against a fresh, connected, recomputed snapshot.
 * Refuses to close if evidence is missing, reviewer is not independent, finding still fails,
 * or metric still exceeds threshold.
 */
export function verifyAndCloseRemediation(
  input: VerifyAndCloseRemediationInput,
): VerifyAndCloseRemediationResult {
  const { caseRecord, finding, snapshot, snapshotId, verifiedAt } = input;
  const verifiedBy = requireText(input.verifiedBy, "verifiedBy");
  parseIsoMs(verifiedAt, "verifiedAt");

  if (caseRecord.status !== "pending_review") {
    throw new InspectionError(
      "CONFLICT",
      "Remediation case must be in pending_review before verification.",
      "REMEDIATION_NOT_PENDING_REVIEW",
    );
  }
  const latestSubmission = caseRecord.submissions.at(-1);
  if (!latestSubmission) {
    throw new InspectionError(
      "CONFLICT",
      "Remediation verification requires submitted evidence.",
      "EVIDENCE_REQUIRED",
    );
  }
  if (input.requireIndependentReviewer !== false && latestSubmission.submittedBy === verifiedBy) {
    throw new InspectionError(
      "FORBIDDEN",
      "Remediation closure requires an independent reviewer different from the submitter.",
      "INDEPENDENT_REVIEW_REQUIRED",
    );
  }
  if (
    snapshot.scope.organizationId !== caseRecord.organizationId ||
    !snapshot.scope.spaceIds.includes(caseRecord.spaceId)
  ) {
    throw new InspectionError("FORBIDDEN", "Verification snapshot is outside case scope.");
  }
  if (!snapshot.connected || snapshot.stale) {
    throw new InspectionError(
      "CONFLICT",
      "Verification requires a fresh, connected recomputed snapshot.",
      "RECHECK_REQUIRED",
    );
  }
  const card = findingMetricCard(snapshot, caseRecord.fingerprintParts.metricKey);
  if (input.maxMetricThreshold !== undefined) {
    if (card?.status !== "ok" || card.value === null || card.value > input.maxMetricThreshold) {
      throw new InspectionError(
        "CONFLICT",
        "Recomputed metric still exceeds acceptable threshold; remediation cannot close.",
        "THRESHOLD_STILL_EXCEEDED",
      );
    }
  }

  const resolvedFinding = verifyFinding(finding, snapshot);
  const verificationRecheck: RemediationRecheckRecord = {
    snapshotId,
    revision: snapshot.revision,
    asOf: snapshot.asOf,
    calculatedAt: snapshot.calculatedAt,
    trigger: "manual",
    metricKey: caseRecord.fingerprintParts.metricKey,
    metricVersion: card?.version ?? caseRecord.metricVersion,
    metricValue: card?.value ?? null,
    findingValue: 0,
    evidenceRef: resolvedFinding.evidence.at(-1)?.evidenceRef ?? null,
    stillExceedsThreshold: false,
  };
  const closedCase: RemediationCase = {
    ...caseRecord,
    status: "closed",
    updatedAt: verifiedAt,
    closedAt: verifiedAt,
    closedBy: verifiedBy,
    verificationSnapshotId: snapshotId,
    rechecks: [...caseRecord.rechecks, verificationRecheck],
  };
  const notification: NotificationPlan = {
    dedupeKey: `notify:closed:${caseRecord.id}:${snapshotId}`,
    kind: "remediation_closed",
    organizationId: caseRecord.organizationId,
    spaceId: caseRecord.spaceId,
    recipientId: caseRecord.ownerId,
    caseId: caseRecord.id,
    ticketId: caseRecord.ticketId,
    fingerprint: caseRecord.fingerprint,
    title: `[整改复核关闭] ${caseRecord.fingerprintParts.entityKey}`,
    summary: `经 ${verifiedBy} 基于快照 r${snapshot.revision} 独立复核通过，整改工单已关闭。`,
  };
  return { closedCase, resolvedFinding, notification };
}

function proposalTargetsForRule(rule: InspectionRule): CapabilityProposalTargetKind[] {
  switch (rule) {
    case "material_shortage":
    case "capacity_shortage":
      return ["skill", "knowledge", "experience"];
    case "unapproved_commitment":
      return ["skill", "agent", "knowledge"];
    case "missing_data":
      return ["mcp", "skill", "knowledge"];
    case "late_response":
    case "unassigned_service":
      return ["agent", "skill", "experience"];
    case "overdue_unaccepted":
      return ["skill", "experience"];
  }
}

/**
 * Detect repeated similar remediation issues and emit draft capability improvement proposals
 * for E1/K2 review. Proposals are strictly drafts and never auto-activate.
 */
export function generateCapabilityImprovementProposals(
  cases: readonly RemediationCase[],
  options: {
    organizationId: string;
    recurrenceThreshold?: number;
    createdAt: string;
    createId?: (patternKey: string) => string;
  },
): CapabilityImprovementProposal[] {
  parseIsoMs(options.createdAt, "createdAt");
  const threshold = options.recurrenceThreshold ?? 2;
  if (!Number.isSafeInteger(threshold) || threshold < 2) {
    throw new InspectionError("BAD_REQUEST", "recurrenceThreshold must be an integer >= 2.");
  }
  const grouped = new Map<string, RemediationCase[]>();
  for (const item of cases) {
    if (item.organizationId !== options.organizationId) continue;
    const patternKey = JSON.stringify([
      item.organizationId,
      item.source,
      item.fingerprintParts.metricKey,
      item.fingerprintParts.findingKind,
    ]);
    const list = grouped.get(patternKey) ?? [];
    list.push(item);
    grouped.set(patternKey, list);
  }

  const proposals: CapabilityImprovementProposal[] = [];
  for (const [patternKey, group] of grouped.entries()) {
    const distinctEvents = new Set(group.map((item) => `${item.fingerprint}:c${item.cycle}`));
    if (distinctEvents.size < threshold) continue;
    const sample = group[0]!;
    const affectedSpaceIds = [...new Set(group.map((item) => item.spaceId))].sort();
    const caseIds = [...new Set(group.map((item) => item.id))].sort();
    const ticketIds = [...new Set(group.map((item) => item.ticketId))].sort();
    const evidenceRefs = [
      ...new Set(
        group.flatMap((item) => [
          ...item.rechecks.flatMap((recheck) => (recheck.evidenceRef ? [recheck.evidenceRef] : [])),
          ...item.submissions.flatMap((sub) => sub.evidenceRefs),
        ]),
      ),
    ].sort();
    const counterexamples = group.map((item) => {
      const firstRecheck = item.rechecks[0];
      return {
        caseId: item.id,
        spaceId: item.spaceId,
        entityKey: item.fingerprintParts.entityKey,
        findingValue: firstRecheck?.findingValue ?? 0,
        evidenceRef: firstRecheck?.evidenceRef ?? null,
      };
    });
    const id = options.createId
      ? options.createId(patternKey)
      : `proposal:${sample.source}:${sample.fingerprintParts.metricKey}:${sample.fingerprintParts.findingKind}:n${distinctEvents.size}`;
    proposals.push({
      id,
      organizationId: options.organizationId,
      status: "draft",
      autoActivated: false,
      requiresHumanReview: true,
      patternKey,
      source: sample.source,
      metricKey: sample.fingerprintParts.metricKey,
      findingKind: sample.fingerprintParts.findingKind,
      targetKinds: proposalTargetsForRule(sample.fingerprintParts.findingKind),
      recurrenceCount: distinctEvents.size,
      affectedSpaceIds,
      caseIds,
      ticketIds,
      evidenceRefs,
      title: `能力改进草稿：预防 ${sample.fingerprintParts.metricKey}（${sample.fingerprintParts.findingKind}）重复发生`,
      problemSummary: `在 ${affectedSpaceIds.length} 个空间累计出现 ${distinctEvents.size} 次同类风险（${sample.fingerprintParts.findingKind}），建议提炼前置校验与处置规则送审。`,
      proposedGuardrail: `在 ${sample.source} 流程执行前增加 ${sample.fingerprintParts.findingKind} 核验步骤，并以本次 ${counterexamples.length} 组反例作为回归集送交 E1/K2 审核。`,
      counterexamples,
      createdAt: options.createdAt,
    });
  }
  return proposals.sort((left, right) => left.patternKey.localeCompare(right.patternKey));
}

/**
 * Isolate optional external memory sync so a disconnected or failing memory service
 * never interrupts business data extraction, metric recomputation, or remediation workflows.
 */
export async function syncExternalMemoryIsolated(
  client: OptionalExternalMemoryClient | undefined,
  payload: {
    organizationId: string;
    spaceId: string;
    snapshotId: string;
    source: InspectionSource;
    summary: string;
  },
): Promise<ExternalMemorySyncState> {
  if (!client?.recordInspectionContext) {
    return { status: "disabled" };
  }
  try {
    await client.recordInspectionContext(payload);
    return { status: "synced" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "External memory service unavailable";
    return { status: "degraded", reason };
  }
}
