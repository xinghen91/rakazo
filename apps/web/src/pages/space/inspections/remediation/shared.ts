import type {
  AuthorizedBusinessSource,
  BusinessSourceConnectorKind,
  CapabilityImprovementProposal,
  ExternalMemorySyncState,
  InspectionFinding,
  InspectionSource,
  NotificationPlan,
  RemediationCase,
  RemediationPolicy,
  RemediationStatus,
  RemediationTriggerKind,
} from "@rakazo/core";
import type { RpcClient } from "../../../../lib/query/rpc";
import { errorCode } from "../../../../lib/query/user-error";

type TriggerInspectionRpcOutput = {
  snapshotId: string;
  findingsCount: number;
  createdCases: RemediationCase[];
  updatedCases: RemediationCase[];
  notificationsSent: NotificationPlan[];
  generatedProposals: CapabilityImprovementProposal[];
  strippedFields: string[];
  skippedFromInspection: number;
  memorySync: ExternalMemorySyncState;
};

type BackfillSourceRpcOutput = TriggerInspectionRpcOutput & {
  filteredOutOfWindow: number;
};

type VerifyAndCloseRpcOutput = {
  closedCase: RemediationCase;
  resolvedFinding: InspectionFinding;
  verificationSnapshotId: string;
  notificationSent: NotificationPlan | null;
  memorySync: ExternalMemorySyncState;
};

export type InspectionRemediationRpc = {
  listSources(input: { spaceIds?: readonly string[] }): Promise<{
    items: AuthorizedBusinessSource[];
  }>;
  registerSource(input: {
    spaceIds: readonly string[];
    source: InspectionSource;
    name: string;
    connectorKind: BusinessSourceConnectorKind;
    credentialRef: string;
    allowedFields: readonly string[];
    timeZone?: string;
    backfillSupported?: boolean;
  }): Promise<AuthorizedBusinessSource>;
  revokeSource(input: { sourceId: string; reason: string }): Promise<AuthorizedBusinessSource>;
  triggerInspection(input: {
    sourceId: string;
    spaceIds?: readonly string[];
    trigger: Exclude<RemediationTriggerKind, "backfill">;
    useSyntheticDemo?: boolean;
    policy?: Partial<RemediationPolicy>;
  }): Promise<TriggerInspectionRpcOutput>;
  backfillSource(input: {
    sourceId: string;
    spaceIds?: readonly string[];
    window: { start: string; end: string };
    useSyntheticDemo?: boolean;
    policy?: Partial<RemediationPolicy>;
  }): Promise<BackfillSourceRpcOutput>;
  checkEscalations(input: {
    spaceIds?: readonly string[];
    escalationOwnerId?: string;
    escalationStepMinutes?: number;
  }): Promise<{
    escalatedCases: RemediationCase[];
    notificationsSent: NotificationPlan[];
  }>;
  listCases(input: {
    spaceIds?: readonly string[];
    status?: RemediationStatus;
  }): Promise<{ items: RemediationCase[] }>;
  handoffCase(input: {
    caseId: string;
    spaceIds?: readonly string[];
    toOwnerId: string;
    reason: string;
  }): Promise<{ updatedCase: RemediationCase; notificationSent: NotificationPlan | null }>;
  submitRemediation(input: {
    caseId: string;
    spaceIds?: readonly string[];
    summary: string;
    evidenceRefs: readonly string[];
    acceptanceNotes?: string;
  }): Promise<RemediationCase>;
  verifyAndCloseCase(input: {
    caseId: string;
    spaceIds?: readonly string[];
    useSyntheticRecompute?: boolean;
    sourceId?: string;
    requireIndependentReviewer?: boolean;
  }): Promise<VerifyAndCloseRpcOutput>;
  listProposals(input: { spaceIds?: readonly string[] }): Promise<{
    items: CapabilityImprovementProposal[];
  }>;
  generateProposals(input: {
    spaceIds?: readonly string[];
    recurrenceThreshold?: number;
  }): Promise<{ items: CapabilityImprovementProposal[] }>;
};

export function getRemediationRpc(rpc: RpcClient): InspectionRemediationRpc {
  return (rpc as unknown as { inspectionRemediation: InspectionRemediationRpc })
    .inspectionRemediation;
}

export type SpaceOption = { readonly id: string; readonly name: string };
export type CaseStatusFilter = "all" | RemediationStatus;
export type BannerState = { tone: "success" | "warning" | "error"; message: string } | null;
export type ActiveCaseAction = {
  caseId: string;
  kind: "handoff" | "submit";
} | null;

export type RunSummaryState = {
  mode: "event" | "calendar" | "backfill";
  snapshotId: string;
  findingsCount: number;
  createdCount: number;
  updatedCount: number;
  notificationsCount: number;
  proposalsCount: number;
  strippedFields: string[];
  skippedFromInspection: number;
  filteredOutOfWindow?: number;
  memorySync: ExternalMemorySyncState;
};

export const DEFAULT_ALLOWED_FIELDS: Record<InspectionSource, string> = {
  manufacturing: "qty, capacity, unit, perUnit, stock, output",
  ticket: "acceptedAt, dueAt, status, assigneeId, severity",
  service: "firstResponseAt, createdAt, slaMinutes, ownerId",
  commitment: "approved, blocked, status, amount, ownerId",
  finance: "amount, currency, status, invoiceNo, settledAt",
};

export function parseCommaList(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,，]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function defaultWindowDates(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  return {
    start: `${start.toISOString().slice(0, 10)}T00:00:00Z`,
    end: `${end.toISOString().slice(0, 10)}T23:59:59Z`,
  };
}

export function isPermissionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED";
}

export function caseStatusBadgeVariant(
  status: RemediationStatus,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "escalated":
      return "destructive";
    case "open":
      return "outline";
    case "in_progress":
      return "default";
    case "pending_review":
    case "closed":
      return "secondary";
  }
}
