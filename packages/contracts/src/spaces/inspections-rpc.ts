import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, IsoDate } from "../ids.js";

const id = Id.max(256).refine((value) => value.trim() === value);
const requestId = Id.max(128).refine((value) => value.trim() === value);
const scopeRevision = z.union([z.string().trim().min(1).max(128), z.number().int().nonnegative()]);
const windowSchema = z
  .strictObject({
    start: IsoDate,
    end: IsoDate,
  })
  .refine((window) => Date.parse(window.start) < Date.parse(window.end), {
    message: "Inspection window start must precede end.",
  });

export const InspectionSourceSchema = z.enum([
  "ticket",
  "manufacturing",
  "service",
  "commitment",
  "finance",
]);
export type InspectionSourceContract = z.infer<typeof InspectionSourceSchema>;

export const FindingStatusSchema = z.enum([
  "new",
  "assigned",
  "in_progress",
  "pending_review",
  "resolved",
]);
export const OpenFindingStatusSchema = z.enum(["new", "assigned", "in_progress", "pending_review"]);

const MetricStatusSchema = z.enum([
  "ok",
  "partial",
  "missing_data",
  "not_connected",
  "unknown",
  "no_sample",
  "suppressed",
  "stale",
]);

const ExclusionReasonSchema = z.enum([
  "missing_object",
  "withdrawn",
  "conflicting_version",
  "missing_field",
  "invalid_field",
  "incompatible_unit",
  "not_applicable",
  "invalid_formula",
  "unknown_roster",
]);

const InspectionRuleSchema = z.enum([
  "missing_data",
  "overdue_unaccepted",
  "material_shortage",
  "capacity_shortage",
  "late_response",
  "unassigned_service",
  "unapproved_commitment",
]);

const SnapshotDiffCauseSchema = z.enum([
  "scope_change",
  "definition_change",
  "data_backfill",
  "business_change",
]);

const MetricOperatorSchema = z.enum([
  "add",
  "subtract",
  "multiply",
  "divide",
  "min",
  "max",
  "floor",
  "gt",
  "eq",
  "and",
  "or",
  "not",
]);

export type MetricOperatorContract = z.infer<typeof MetricOperatorSchema>;

export type MetricExpressionContract =
  | number
  | { field: string }
  | { op: MetricOperatorContract; args: readonly MetricExpressionContract[] };

const MetricExpressionSchema: z.ZodType<MetricExpressionContract> = z.lazy(() =>
  z.union([
    z.number().finite(),
    z.strictObject({ field: z.string().trim().min(1).max(120) }),
    z.strictObject({
      op: MetricOperatorSchema,
      args: z.array(MetricExpressionSchema).min(1).max(2).readonly(),
    }),
  ]),
);

const InspectionFieldMapSchema = z.record(
  z.string().trim().min(1).max(120),
  z.string().trim().min(1).max(120),
);

const MetricDefinitionSchema = z.strictObject({
  source: InspectionSourceSchema,
  key: z.string().trim().min(1).max(120),
  version: z.number().int().positive(),
  numerator: MetricExpressionSchema,
  denominator: MetricExpressionSchema.optional(),
  where: MetricExpressionSchema.optional(),
});

const InspectionScopeSchema = z.strictObject({
  organizationId: id,
  spaceIds: z.array(id).min(1).max(200).readonly(),
  revision: scopeRevision,
  canDrill: z.boolean(),
  minimumGroupSize: z.number().int().positive().max(1000).optional(),
});

const MetricSuggestionSchema = MetricDefinitionSchema.extend({
  status: z.literal("draft"),
  basis: z.array(z.string().min(1).max(120)),
  requiredFields: z.array(z.string().min(1).max(120)),
  missingFields: z.array(z.string().min(1).max(120)),
  conflicts: z.array(z.string().min(1).max(120)),
  fieldMap: InspectionFieldMapSchema,
});

const MetricFieldMappingConflictSchema = z.strictObject({
  physicalField: z.string().min(1).max(120),
  logicalFields: z.array(z.string().min(1).max(120)).min(2),
  sources: z.array(InspectionSourceSchema),
});

const MaterialDetailSchema = z.strictObject({
  materialId: z.string().nullable(),
  unit: z.string().nullable(),
  perUnit: z.number().finite(),
  stock: z.number().finite(),
  required: z.number().finite(),
  shortage: z.number().finite(),
  fullKits: z.number().finite(),
  remainder: z.number().finite(),
});

const InspectionEvidenceSchema = z.strictObject({
  organizationId: id,
  spaceId: id,
  objectId: id,
  projectId: id.nullable().optional(),
  ownerId: id.nullable().optional(),
  exampleOnly: z.boolean().optional(),
  version: z.number().int().positive().nullable(),
  occurredAt: z.string().nullable(),
  importedAt: z.string().nullable(),
  evidenceRef: z.string().nullable(),
  unit: z.string().nullable(),
  rateVersion: z.string().optional(),
  values: z.record(z.string(), z.number().finite()),
  materials: z.array(MaterialDetailSchema).readonly().optional(),
  missingFields: z.array(z.string()).readonly(),
});

const MetricCardSchema = z.strictObject({
  key: z.string().min(1).max(120),
  version: z.number().int().positive(),
  status: MetricStatusSchema,
  value: z.number().finite().nullable(),
  numerator: z.number().finite().nullable(),
  denominator: z.number().finite().nullable(),
  excluded: z.number().int().nonnegative().nullable(),
  unit: z.string().nullable(),
});

const MetricContributionSchema = InspectionEvidenceSchema.extend({
  key: z.string().min(1).max(120),
  metricVersion: z.number().int().positive(),
  numerator: z.number().finite().nullable(),
  denominator: z.number().finite().nullable(),
  reason: ExclusionReasonSchema.nullable(),
});

const InspectionCheckSchema = InspectionEvidenceSchema.extend({
  rule: InspectionRuleSchema,
  ruleVersion: z.number().int().positive(),
  dedupeKey: z.string().min(1),
  materialId: z.string().nullable().optional(),
  value: z.number().finite(),
});

const InspectionSnapshotSchema = z.strictObject({
  scope: InspectionScopeSchema,
  source: InspectionSourceSchema,
  asOf: IsoDate,
  calculatedAt: IsoDate,
  revision: z.number().int().positive(),
  ruleVersion: z.number().int().positive(),
  timeZone: z.string().min(1).max(80),
  window: windowSchema.optional(),
  exampleOnly: z.boolean(),
  connected: z.boolean(),
  stale: z.boolean(),
  cards: z.array(MetricCardSchema),
  contributions: z.array(MetricContributionSchema),
  risks: z.array(InspectionCheckSchema),
  passed: z.array(InspectionCheckSchema),
});

const MetricCardDiffSchema = z.strictObject({
  key: z.string().min(1).max(120),
  beforeVersion: z.number().int().positive().nullable(),
  afterVersion: z.number().int().positive(),
  beforeStatus: MetricStatusSchema.nullable(),
  afterStatus: MetricStatusSchema,
  beforeValue: z.number().finite().nullable(),
  afterValue: z.number().finite().nullable(),
  valueDelta: z.number().finite().nullable(),
  numeratorDelta: z.number().finite().nullable(),
  denominatorDelta: z.number().finite().nullable(),
  causes: z.array(SnapshotDiffCauseSchema),
  conclusive: z.boolean(),
});

const SnapshotComparisonSchema = z.strictObject({
  source: InspectionSourceSchema,
  beforeRevision: z.number().int().positive(),
  afterRevision: z.number().int().positive(),
  scopeChanged: z.boolean(),
  cards: z.array(MetricCardDiffSchema),
});

const StoredInspectionSnapshotSchema = z.strictObject({
  id,
  snapshot: InspectionSnapshotSchema,
  previousSnapshotId: id.nullable(),
  comparison: SnapshotComparisonSchema.nullable(),
  createdAt: IsoDate,
});

const FindingEvidenceSchema = z.strictObject({
  revision: z.number().int().positive(),
  asOf: IsoDate,
  calculatedAt: IsoDate,
  version: z.number().int().positive().nullable(),
  evidenceRef: z.string().nullable(),
  value: z.number().finite(),
});

const InspectionFindingSchema = z.strictObject({
  key: z.string().min(1),
  cycle: z.number().int().positive(),
  source: InspectionSourceSchema,
  status: FindingStatusSchema,
  ownerId: id.nullable(),
  risk: InspectionCheckSchema,
  evidence: z.array(FindingEvidenceSchema).readonly(),
});

// Caller inputs omit privileged scope fields (organizationId, userId, canDrill, role).
// The server resolves organization membership, allowed spaces, and drill permission.
const scopedInput = {
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
};

const InspectionObjectInputSchema = z.strictObject({
  spaceId: id.optional(),
  objectId: id,
  projectId: id.nullable().optional(),
  ownerId: id.nullable().optional(),
  exampleOnly: z.boolean().optional(),
});

const InspectionFactInputSchema = InspectionObjectInputSchema.extend({
  version: z.number().int().positive(),
  occurredAt: IsoDate,
  importedAt: IsoDate.optional(),
  evidenceRef: z.string().trim().min(1).max(512).optional(),
  fields: z.record(z.string().trim().min(1).max(120), z.unknown()),
  withdrawn: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  fromInspection: z.boolean().optional(),
});

const SuggestMetricsInputSchema = z.strictObject({
  ...scopedInput,
  source: InspectionSourceSchema.optional(),
  industry: z.string().trim().min(1).max(200).optional(),
  goals: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  rules: z
    .array(
      z.union([
        z.string().trim().min(1).max(500),
        z.strictObject({
          id: z.string().trim().min(1).max(120),
          rule: z.string().trim().min(1).max(500),
        }),
      ]),
    )
    .max(50)
    .optional(),
  fields: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  fieldMap: InspectionFieldMapSchema.optional(),
});

const RunInspectionInputSchema = z
  .strictObject({
    ...scopedInput,
    source: InspectionSourceSchema.optional(),
    useSyntheticDemo: z.boolean().optional(),
    syntheticStage: z.enum(["initial", "backfilled"]).optional(),
    asOf: IsoDate.optional(),
    calculatedAt: IsoDate.optional(),
    timeZone: z.string().trim().min(1).max(80).optional(),
    window: windowSchema.optional(),
    revision: z.number().int().positive().optional(),
    ruleVersion: z.number().int().positive().optional(),
    connected: z.boolean().optional(),
    exampleOnly: z.boolean().optional(),
    freshUntil: IsoDate.optional(),
    facts: z.array(InspectionFactInputSchema).max(5000).optional(),
    roster: z.array(InspectionObjectInputSchema).max(5000).nullable().optional(),
    fieldMap: InspectionFieldMapSchema.optional(),
    metrics: z.array(MetricDefinitionSchema).max(100).optional(),
    fallbackOwnerId: id.optional(),
    compareWithPrevious: z.boolean().optional(),
    previousSnapshotId: id.optional(),
    incremental: z.boolean().optional(),
    verifyFindingKeys: z.array(id).max(100).optional(),
    requestId: requestId.optional(),
  })
  .refine((input) => input.useSyntheticDemo === true || input.source !== undefined, {
    path: ["source"],
    message: "Inspection source is required unless useSyntheticDemo is true.",
  });

const ListSnapshotsInputSchema = z
  .strictObject({
    ...scopedInput,
    source: InspectionSourceSchema.optional(),
    exampleOnly: z.boolean().optional(),
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    seedDemoIfEmpty: z.boolean().optional(),
  })
  .refine((input) => !input.from || !input.to || Date.parse(input.from) <= Date.parse(input.to), {
    path: ["to"],
    message: "Snapshot time range start must not exceed end.",
  });

const GetSnapshotInputSchema = z.strictObject({
  ...scopedInput,
  snapshotId: id,
});

const DrillMetricInputSchema = z.strictObject({
  ...scopedInput,
  snapshotId: id,
  metricKey: z.string().trim().min(1).max(120),
  after: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const ListFindingsInputSchema = z.strictObject({
  ...scopedInput,
  source: InspectionSourceSchema.optional(),
  exampleOnly: z.boolean().optional(),
  status: FindingStatusSchema.optional(),
});

const TransitionFindingInputSchema = z.strictObject({
  ...scopedInput,
  findingKey: id,
  status: OpenFindingStatusSchema,
  ownerId: id.nullable().optional(),
  requestId: requestId.optional(),
});

const VerifyFindingInputSchema = z.strictObject({
  ...scopedInput,
  findingKey: id,
  snapshotId: id,
  requestId: requestId.optional(),
});

export const inspectionsRpc = {
  inspections: {
    suggestMetrics: oc.input(SuggestMetricsInputSchema).output(
      z.strictObject({
        scope: InspectionScopeSchema,
        suggestions: z.array(MetricSuggestionSchema),
        missingFields: z.array(z.string()),
        mappingConflicts: z.array(MetricFieldMappingConflictSchema),
        hasBlockingIssues: z.boolean(),
        readyToSimulate: z.boolean(),
      }),
    ),
    run: oc.input(RunInspectionInputSchema).output(
      z.strictObject({
        snapshotId: id,
        snapshot: InspectionSnapshotSchema,
        previousSnapshotId: id.nullable(),
        comparison: SnapshotComparisonSchema.nullable(),
        createdAt: IsoDate,
        findings: z.array(InspectionFindingSchema),
        createdFindings: z.array(InspectionFindingSchema),
        verifiedFindings: z.array(InspectionFindingSchema),
      }),
    ),
    listSnapshots: oc.input(ListSnapshotsInputSchema).output(
      z.strictObject({
        items: z.array(StoredInspectionSnapshotSchema),
      }),
    ),
    getSnapshot: oc.input(GetSnapshotInputSchema).output(StoredInspectionSnapshotSchema),
    drillMetric: oc.input(DrillMetricInputSchema).output(
      z.strictObject({
        snapshotId: id,
        source: InspectionSourceSchema,
        revision: z.number().int().positive(),
        metricKey: z.string().min(1).max(120),
        card: MetricCardSchema,
        rows: z.array(MetricContributionSchema),
        next: z.string().nullable(),
      }),
    ),
    listFindings: oc.input(ListFindingsInputSchema).output(
      z.strictObject({
        items: z.array(InspectionFindingSchema),
      }),
    ),
    transitionFinding: oc.input(TransitionFindingInputSchema).output(InspectionFindingSchema),
    verifyFinding: oc.input(VerifyFindingInputSchema).output(InspectionFindingSchema),
  },
};
