export type InspectionSource = "ticket" | "manufacturing" | "service" | "commitment" | "finance";

export interface InspectionScope {
  organizationId: string;
  spaceIds: readonly string[];
  revision: string | number;
  canDrill: boolean;
  minimumGroupSize?: number;
}

export interface InspectionObject {
  organizationId: string;
  spaceId: string;
  objectId: string;
  projectId?: string | null;
  ownerId?: string | null;
  exampleOnly?: boolean;
}

export interface InspectionFact extends InspectionObject {
  version: number;
  occurredAt: string;
  importedAt?: string;
  evidenceRef?: string;
  fields: Readonly<Record<string, unknown>>;
  withdrawn?: boolean;
  cancelled?: boolean;
  fromInspection?: boolean;
}

export type InspectionFieldMap = Readonly<Record<string, string>>;

export type MetricExpression =
  | number
  | { field: string }
  | {
      op:
        | "add"
        | "subtract"
        | "multiply"
        | "divide"
        | "min"
        | "max"
        | "floor"
        | "gt"
        | "eq"
        | "and"
        | "or"
        | "not";
      args: readonly MetricExpression[];
    };

export interface MetricDefinition {
  source: InspectionSource;
  key: string;
  version: number;
  numerator: MetricExpression;
  denominator?: MetricExpression;
  where?: MetricExpression;
}

export interface InspectionInput {
  source: InspectionSource;
  scope: InspectionScope;
  asOf: string;
  calculatedAt?: string;
  timeZone?: string;
  window?: { start: string; end: string };
  revision?: number;
  ruleVersion?: number;
  connected?: boolean;
  exampleOnly?: boolean;
  freshUntil?: string;
  facts: readonly InspectionFact[];
  roster: readonly InspectionObject[] | null;
  fieldMap?: InspectionFieldMap;
  metrics?: readonly MetricDefinition[];
  fallbackOwnerId?: string;
}

export type MetricStatus =
  | "ok"
  | "partial"
  | "missing_data"
  | "not_connected"
  | "unknown"
  | "no_sample"
  | "suppressed"
  | "stale";

export interface MetricCard {
  key: string;
  version: number;
  status: MetricStatus;
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  excluded: number | null;
  unit: string | null;
}

export type ExclusionReason =
  | "missing_object"
  | "withdrawn"
  | "conflicting_version"
  | "missing_field"
  | "invalid_field"
  | "incompatible_unit"
  | "not_applicable"
  | "invalid_formula"
  | "unknown_roster";

export interface MaterialDetail {
  materialId: string | null;
  unit: string | null;
  perUnit: number;
  stock: number;
  required: number;
  shortage: number;
  fullKits: number;
  remainder: number;
}

export interface InspectionEvidence extends InspectionObject {
  version: number | null;
  occurredAt: string | null;
  importedAt: string | null;
  evidenceRef: string | null;
  unit: string | null;
  rateVersion?: string;
  values: Readonly<Record<string, number>>;
  materials?: readonly MaterialDetail[];
  missingFields: readonly string[];
}

export interface MetricContribution extends InspectionEvidence {
  key: string;
  metricVersion: number;
  numerator: number | null;
  denominator: number | null;
  reason: ExclusionReason | null;
}

export type InspectionRule =
  | "missing_data"
  | "overdue_unaccepted"
  | "material_shortage"
  | "capacity_shortage"
  | "late_response"
  | "unassigned_service"
  | "unapproved_commitment";

export interface InspectionCheck extends InspectionEvidence {
  rule: InspectionRule;
  ruleVersion: number;
  dedupeKey: string;
  materialId?: string | null;
  value: number;
}

export interface InspectionSnapshot {
  scope: InspectionScope;
  source: InspectionSource;
  asOf: string;
  calculatedAt: string;
  revision: number;
  ruleVersion: number;
  timeZone: string;
  window: InspectionInput["window"];
  exampleOnly: boolean;
  connected: boolean;
  stale: boolean;
  cards: MetricCard[];
  contributions: MetricContribution[];
  risks: InspectionCheck[];
  passed: InspectionCheck[];
}

export type SnapshotDiffCause =
  | "scope_change"
  | "definition_change"
  | "data_backfill"
  | "business_change";

export interface MetricCardDiff {
  key: string;
  beforeVersion: number | null;
  afterVersion: number;
  beforeStatus: MetricStatus | null;
  afterStatus: MetricStatus;
  beforeValue: number | null;
  afterValue: number | null;
  valueDelta: number | null;
  numeratorDelta: number | null;
  denominatorDelta: number | null;
  causes: SnapshotDiffCause[];
  conclusive: boolean;
}

export interface SnapshotComparison {
  source: InspectionSource;
  beforeRevision: number;
  afterRevision: number;
  scopeChanged: boolean;
  cards: MetricCardDiff[];
}
