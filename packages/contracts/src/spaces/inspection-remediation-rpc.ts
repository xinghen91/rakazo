import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, IsoDate } from "../ids.js";
import { FindingStatusSchema, InspectionSourceSchema } from "./inspections-rpc.js";

const id = Id.max(256).refine((value) => value.trim() === value);
const nonEmptyText = (max = 2000) => Id.max(max).refine((value) => value.trim().length > 0);
const scopeRevision = z.union([z.string().trim().min(1).max(128), z.number().int().nonnegative()]);

const windowSchema = z
  .strictObject({
    start: IsoDate,
    end: IsoDate,
  })
  .refine((window) => Date.parse(window.start) < Date.parse(window.end), {
    message: "Inspection window start must precede end.",
  });

const fieldMapSchema = z.record(
  z.string().trim().min(1).max(120),
  z.string().trim().min(1).max(120),
);

export const BusinessSourceConnectorKindSchema = z.enum([
  "readonly_db",
  "sync_api",
  "approved_file",
  "erp_ledger",
  "service_desk",
  "platform_fact",
]);

export const BusinessSourceStatusSchema = z.enum(["active", "revoked"]);

export const RemediationTriggerKindSchema = z.enum(["event", "calendar", "backfill", "manual"]);

export const LiveRemediationTriggerKindSchema = z.enum(["event", "calendar", "manual"]);

export const RemediationStatusSchema = z.enum([
  "open",
  "in_progress",
  "pending_review",
  "escalated",
  "closed",
]);

export const RemediationNotificationKindSchema = z.enum([
  "remediation_created",
  "remediation_escalated",
  "remediation_handoff",
  "remediation_review_rejected",
  "remediation_closed",
  "capability_proposal_ready",
]);

export const CapabilityProposalTargetKindSchema = z.enum([
  "skill",
  "agent",
  "mcp",
  "knowledge",
  "experience",
  "memory",
]);

const inspectionRuleSchema = z.enum([
  "missing_data",
  "overdue_unaccepted",
  "material_shortage",
  "capacity_shortage",
  "late_response",
  "unassigned_service",
  "unapproved_commitment",
]);

const materialDetailSchema = z.strictObject({
  materialId: z.string().nullable(),
  unit: z.string().nullable(),
  perUnit: z.number().finite(),
  stock: z.number().finite(),
  required: z.number().finite(),
  shortage: z.number().finite(),
  fullKits: z.number().finite(),
  remainder: z.number().finite(),
});

const inspectionCheckSchema = z.strictObject({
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
  materials: z.array(materialDetailSchema).readonly().optional(),
  missingFields: z.array(z.string()).readonly(),
  rule: inspectionRuleSchema,
  ruleVersion: z.number().int().positive(),
  dedupeKey: z.string().min(1),
  materialId: z.string().nullable().optional(),
  value: z.number().finite(),
});

const findingEvidenceSchema = z.strictObject({
  revision: z.number().int().positive(),
  asOf: IsoDate,
  calculatedAt: IsoDate,
  version: z.number().int().positive().nullable(),
  evidenceRef: z.string().nullable(),
  value: z.number().finite(),
});

const inspectionFindingSchema = z.strictObject({
  key: z.string().min(1),
  cycle: z.number().int().positive(),
  source: InspectionSourceSchema,
  status: FindingStatusSchema,
  ownerId: id.nullable(),
  risk: inspectionCheckSchema,
  evidence: z.array(findingEvidenceSchema).readonly(),
});

const authorizedBusinessSourceSchema = z.strictObject({
  id,
  organizationId: id,
  spaceIds: z.array(id).min(1).max(200).readonly(),
  source: InspectionSourceSchema,
  name: nonEmptyText(200),
  connectorKind: BusinessSourceConnectorKindSchema,
  credentialRef: nonEmptyText(256),
  allowedFields: z.array(nonEmptyText(120)).min(1).max(200).readonly(),
  fieldMap: fieldMapSchema.optional(),
  timeZone: nonEmptyText(80),
  ownerId: id,
  status: BusinessSourceStatusSchema,
  revision: z.number().int().positive(),
  authorizedAt: IsoDate,
  revokedAt: IsoDate.nullable(),
  revokedBy: id.nullable(),
  revokeReason: z.string().nullable(),
  cursor: z.string().nullable(),
  backfillSupported: z.boolean(),
});

const remediationFingerprintPartsSchema = z.strictObject({
  spaceId: id,
  metricKey: nonEmptyText(120),
  entityKey: nonEmptyText(256),
  findingKind: inspectionRuleSchema,
});

const remediationRecheckRecordSchema = z.strictObject({
  snapshotId: id,
  revision: z.number().int().positive(),
  asOf: IsoDate,
  calculatedAt: IsoDate,
  trigger: RemediationTriggerKindSchema,
  metricKey: nonEmptyText(120),
  metricVersion: z.number().int().positive().nullable(),
  metricValue: z.number().finite().nullable(),
  findingValue: z.number().finite(),
  evidenceRef: z.string().nullable(),
  stillExceedsThreshold: z.boolean(),
});

const remediationHandoffRecordSchema = z.strictObject({
  fromOwnerId: id.nullable(),
  toOwnerId: id,
  handedOffBy: id,
  reason: nonEmptyText(1000),
  at: IsoDate,
});

const remediationEscalationRecordSchema = z.strictObject({
  level: z.number().int().positive(),
  escalatedTo: id,
  reason: nonEmptyText(1000),
  at: IsoDate,
  overdueMinutes: z.number().int().positive(),
});

const remediationEvidenceSubmissionSchema = z.strictObject({
  submittedBy: id,
  submittedAt: IsoDate,
  summary: nonEmptyText(2000),
  evidenceRefs: z.array(nonEmptyText(512)).min(1).max(64).readonly(),
  acceptanceNotes: z.string().optional(),
});

const remediationCaseSchema = z.strictObject({
  id,
  organizationId: id,
  spaceId: id,
  source: InspectionSourceSchema,
  sourceId: id.nullable(),
  credentialRef: z.string().nullable(),
  fingerprint: nonEmptyText(512),
  fingerprintParts: remediationFingerprintPartsSchema,
  findingKey: nonEmptyText(512),
  dedupeKey: nonEmptyText(512),
  cycle: z.number().int().positive(),
  ticketId: id,
  ticketSourceKey: nonEmptyText(512),
  status: RemediationStatusSchema,
  ownerId: id,
  fallbackOwnerId: id.nullable(),
  escalationOwnerId: id.nullable(),
  dueAt: IsoDate,
  createdAt: IsoDate,
  updatedAt: IsoDate,
  closedAt: IsoDate.nullable(),
  closedBy: id.nullable(),
  metricVersion: z.number().int().positive().nullable(),
  rechecks: z.array(remediationRecheckRecordSchema).readonly(),
  handoffs: z.array(remediationHandoffRecordSchema).readonly(),
  escalations: z.array(remediationEscalationRecordSchema).readonly(),
  submissions: z.array(remediationEvidenceSubmissionSchema).readonly(),
  verificationSnapshotId: id.nullable(),
});

const notificationPlanSchema = z.strictObject({
  dedupeKey: nonEmptyText(512),
  kind: RemediationNotificationKindSchema,
  organizationId: id,
  spaceId: id,
  recipientId: id,
  caseId: id.optional(),
  ticketId: id.optional(),
  fingerprint: nonEmptyText(512).optional(),
  title: nonEmptyText(500),
  summary: nonEmptyText(2000),
});

const capabilityImprovementProposalSchema = z.strictObject({
  id,
  organizationId: id,
  status: z.literal("draft"),
  autoActivated: z.literal(false),
  requiresHumanReview: z.literal(true),
  patternKey: nonEmptyText(512),
  source: InspectionSourceSchema,
  metricKey: nonEmptyText(120),
  findingKind: inspectionRuleSchema,
  targetKinds: z.array(CapabilityProposalTargetKindSchema).min(1).max(6).readonly(),
  recurrenceCount: z.number().int().positive(),
  affectedSpaceIds: z.array(id).min(1).max(200).readonly(),
  caseIds: z.array(id).min(1).max(500).readonly(),
  ticketIds: z.array(id).min(1).max(500).readonly(),
  evidenceRefs: z.array(nonEmptyText(512)).max(500).readonly(),
  title: nonEmptyText(500),
  problemSummary: nonEmptyText(2000),
  proposedGuardrail: nonEmptyText(2000),
  counterexamples: z
    .array(
      z.strictObject({
        caseId: id,
        spaceId: id,
        entityKey: nonEmptyText(256),
        findingValue: z.number().finite(),
        evidenceRef: z.string().nullable(),
      }),
    )
    .readonly(),
  createdAt: IsoDate,
});

const hindsightSyncStateSchema = z.strictObject({
  status: z.enum(["disabled", "synced", "degraded"]),
  reason: z.string().optional(),
});

const remediationPolicyInputSchema = z.strictObject({
  fallbackOwnerId: id.optional(),
  escalationOwnerId: id.optional(),
  escalationStepMinutes: z.number().int().positive().max(10080).optional(),
  slaHours: z.number().finite().positive().max(720).optional(),
  maxMetricThreshold: z.number().finite().nonnegative().optional(),
});

const inspectionObjectInputSchema = z.strictObject({
  spaceId: id.optional(),
  objectId: id,
  projectId: id.nullable().optional(),
  ownerId: id.nullable().optional(),
  exampleOnly: z.boolean().optional(),
});

const inspectionFactInputSchema = inspectionObjectInputSchema.extend({
  version: z.number().int().positive(),
  occurredAt: IsoDate,
  importedAt: IsoDate.optional(),
  evidenceRef: nonEmptyText(512).optional(),
  fields: z.record(z.string().trim().min(1).max(120), z.unknown()),
  withdrawn: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  fromInspection: z.boolean().optional(),
});

const registerSourceInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
  source: InspectionSourceSchema,
  name: nonEmptyText(200),
  connectorKind: BusinessSourceConnectorKindSchema,
  credentialRef: nonEmptyText(256),
  allowedFields: z.array(nonEmptyText(120)).min(1).max(200),
  fieldMap: fieldMapSchema.optional(),
  timeZone: nonEmptyText(80).optional(),
  backfillSupported: z.boolean().optional(),
});

const revokeSourceInputSchema = z.strictObject({
  sourceId: id,
  reason: nonEmptyText(500),
});

const listSourcesInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
  source: InspectionSourceSchema.optional(),
});

const listSourcesOutputSchema = z.strictObject({
  items: z.array(authorizedBusinessSourceSchema),
});

const triggerInspectionInputSchema = z.strictObject({
  sourceId: id,
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
  trigger: LiveRemediationTriggerKindSchema,
  useSyntheticDemo: z.boolean().optional(),
  asOf: IsoDate.optional(),
  window: windowSchema.optional(),
  freshUntil: IsoDate.optional(),
  policy: remediationPolicyInputSchema.optional(),
  incremental: z.boolean().optional(),
  facts: z.array(inspectionFactInputSchema).max(5000).optional(),
  roster: z.array(inspectionObjectInputSchema).max(5000).nullable().optional(),
});

const triggerInspectionOutputSchema = z.strictObject({
  snapshotId: id,
  findingsCount: z.number().int().nonnegative(),
  createdCases: z.array(remediationCaseSchema),
  updatedCases: z.array(remediationCaseSchema),
  notificationsSent: z.array(notificationPlanSchema),
  generatedProposals: z.array(capabilityImprovementProposalSchema),
  strippedFields: z.array(z.string()),
  skippedFromInspection: z.number().int().nonnegative(),
  hindsight: hindsightSyncStateSchema,
});

const backfillSourceInputSchema = z.strictObject({
  sourceId: id,
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
  window: windowSchema,
  useSyntheticDemo: z.boolean().optional(),
  asOf: IsoDate.optional(),
  policy: remediationPolicyInputSchema.optional(),
  incremental: z.boolean().optional(),
  facts: z.array(inspectionFactInputSchema).max(5000).optional(),
  roster: z.array(inspectionObjectInputSchema).max(5000).nullable().optional(),
});

const backfillSourceOutputSchema = triggerInspectionOutputSchema.extend({
  filteredOutOfWindow: z.number().int().nonnegative(),
});

const checkEscalationsInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
  escalationOwnerId: id.optional(),
  escalationStepMinutes: z.number().int().positive().max(10080).optional(),
  now: IsoDate.optional(),
});

const checkEscalationsOutputSchema = z.strictObject({
  escalatedCases: z.array(remediationCaseSchema),
  notificationsSent: z.array(notificationPlanSchema),
});

const listCasesInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
  source: InspectionSourceSchema.optional(),
  status: RemediationStatusSchema.optional(),
});

const listCasesOutputSchema = z.strictObject({
  items: z.array(remediationCaseSchema),
});

const handoffCaseInputSchema = z.strictObject({
  caseId: id,
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
  toOwnerId: id,
  reason: nonEmptyText(1000),
});

const handoffCaseOutputSchema = z.strictObject({
  updatedCase: remediationCaseSchema,
  notificationSent: notificationPlanSchema.nullable(),
});

const submitRemediationInputSchema = z.strictObject({
  caseId: id,
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
  summary: nonEmptyText(2000),
  evidenceRefs: z.array(nonEmptyText(512)).min(1).max(64),
  acceptanceNotes: nonEmptyText(2000).optional(),
});

const verifyAndCloseCaseInputSchema = z.strictObject({
  caseId: id,
  spaceIds: z.array(id).min(1).max(100).optional(),
  scopeRevision: scopeRevision.optional(),
  verificationSnapshotId: id.optional(),
  useSyntheticRecompute: z.boolean().optional(),
  sourceId: id.optional(),
  maxMetricThreshold: z.number().finite().nonnegative().optional(),
  requireIndependentReviewer: z.boolean().optional(),
  asOf: IsoDate.optional(),
  facts: z.array(inspectionFactInputSchema).max(5000).optional(),
  roster: z.array(inspectionObjectInputSchema).max(5000).nullable().optional(),
});

const verifyAndCloseCaseOutputSchema = z.strictObject({
  closedCase: remediationCaseSchema,
  resolvedFinding: inspectionFindingSchema,
  verificationSnapshotId: id,
  notificationSent: notificationPlanSchema.nullable(),
  hindsight: hindsightSyncStateSchema,
});

const listProposalsInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
});

const generateProposalsInputSchema = z.strictObject({
  spaceIds: z.array(id).min(1).max(100).optional(),
  recurrenceThreshold: z.number().int().min(2).max(100).optional(),
});

const proposalsListOutputSchema = z.strictObject({
  items: z.array(capabilityImprovementProposalSchema),
});

export type AuthorizedBusinessSourceContract = z.infer<typeof authorizedBusinessSourceSchema>;
export type RemediationCaseContract = z.infer<typeof remediationCaseSchema>;
export type RemediationNotificationContract = z.infer<typeof notificationPlanSchema>;
export type CapabilityImprovementProposalContract = z.infer<
  typeof capabilityImprovementProposalSchema
>;
export type HindsightSyncStateContract = z.infer<typeof hindsightSyncStateSchema>;
export type RegisterSourceRpcInput = z.infer<typeof registerSourceInputSchema>;
export type RevokeSourceRpcInput = z.infer<typeof revokeSourceInputSchema>;
export type ListSourcesRpcInput = z.infer<typeof listSourcesInputSchema>;
export type ListSourcesRpcOutput = z.infer<typeof listSourcesOutputSchema>;
export type TriggerInspectionRpcInput = z.infer<typeof triggerInspectionInputSchema>;
export type TriggerInspectionRpcOutput = z.infer<typeof triggerInspectionOutputSchema>;
export type BackfillSourceRpcInput = z.infer<typeof backfillSourceInputSchema>;
export type BackfillSourceRpcOutput = z.infer<typeof backfillSourceOutputSchema>;
export type CheckEscalationsRpcInput = z.infer<typeof checkEscalationsInputSchema>;
export type CheckEscalationsRpcOutput = z.infer<typeof checkEscalationsOutputSchema>;
export type ListCasesRpcInput = z.infer<typeof listCasesInputSchema>;
export type ListCasesRpcOutput = z.infer<typeof listCasesOutputSchema>;
export type HandoffCaseRpcInput = z.infer<typeof handoffCaseInputSchema>;
export type HandoffCaseRpcOutput = z.infer<typeof handoffCaseOutputSchema>;
export type SubmitRemediationRpcInput = z.infer<typeof submitRemediationInputSchema>;
export type VerifyAndCloseCaseRpcInput = z.infer<typeof verifyAndCloseCaseInputSchema>;
export type VerifyAndCloseCaseRpcOutput = z.infer<typeof verifyAndCloseCaseOutputSchema>;
export type ListProposalsRpcInput = z.infer<typeof listProposalsInputSchema>;
export type GenerateProposalsRpcInput = z.infer<typeof generateProposalsInputSchema>;
export type ProposalsListRpcOutput = z.infer<typeof proposalsListOutputSchema>;

const registerSourceInput: z.ZodType<RegisterSourceRpcInput, RegisterSourceRpcInput> =
  registerSourceInputSchema;
const authorizedBusinessSourceOutput: z.ZodType<
  AuthorizedBusinessSourceContract,
  AuthorizedBusinessSourceContract
> = authorizedBusinessSourceSchema;
const revokeSourceInput: z.ZodType<RevokeSourceRpcInput, RevokeSourceRpcInput> =
  revokeSourceInputSchema;
const listSourcesInput: z.ZodType<ListSourcesRpcInput, ListSourcesRpcInput> =
  listSourcesInputSchema;
const listSourcesOutput: z.ZodType<ListSourcesRpcOutput, ListSourcesRpcOutput> =
  listSourcesOutputSchema;
const triggerInspectionInput: z.ZodType<TriggerInspectionRpcInput, TriggerInspectionRpcInput> =
  triggerInspectionInputSchema;
const triggerInspectionOutput: z.ZodType<TriggerInspectionRpcOutput, TriggerInspectionRpcOutput> =
  triggerInspectionOutputSchema;
const backfillSourceInput: z.ZodType<BackfillSourceRpcInput, BackfillSourceRpcInput> =
  backfillSourceInputSchema;
const backfillSourceOutput: z.ZodType<BackfillSourceRpcOutput, BackfillSourceRpcOutput> =
  backfillSourceOutputSchema;
const checkEscalationsInput: z.ZodType<CheckEscalationsRpcInput, CheckEscalationsRpcInput> =
  checkEscalationsInputSchema;
const checkEscalationsOutput: z.ZodType<CheckEscalationsRpcOutput, CheckEscalationsRpcOutput> =
  checkEscalationsOutputSchema;
const listCasesInput: z.ZodType<ListCasesRpcInput, ListCasesRpcInput> = listCasesInputSchema;
const listCasesOutput: z.ZodType<ListCasesRpcOutput, ListCasesRpcOutput> = listCasesOutputSchema;
const handoffCaseInput: z.ZodType<HandoffCaseRpcInput, HandoffCaseRpcInput> =
  handoffCaseInputSchema;
const handoffCaseOutput: z.ZodType<HandoffCaseRpcOutput, HandoffCaseRpcOutput> =
  handoffCaseOutputSchema;
const submitRemediationInput: z.ZodType<SubmitRemediationRpcInput, SubmitRemediationRpcInput> =
  submitRemediationInputSchema;
const remediationCaseOutput: z.ZodType<RemediationCaseContract, RemediationCaseContract> =
  remediationCaseSchema;
const verifyAndCloseCaseInput: z.ZodType<VerifyAndCloseCaseRpcInput, VerifyAndCloseCaseRpcInput> =
  verifyAndCloseCaseInputSchema;
const verifyAndCloseCaseOutput: z.ZodType<
  VerifyAndCloseCaseRpcOutput,
  VerifyAndCloseCaseRpcOutput
> = verifyAndCloseCaseOutputSchema;
const listProposalsInput: z.ZodType<ListProposalsRpcInput, ListProposalsRpcInput> =
  listProposalsInputSchema;
const generateProposalsInput: z.ZodType<GenerateProposalsRpcInput, GenerateProposalsRpcInput> =
  generateProposalsInputSchema;
const proposalsListOutput: z.ZodType<ProposalsListRpcOutput, ProposalsListRpcOutput> =
  proposalsListOutputSchema;

// Caller inputs omit privileged scope fields (organizationId, userId, canDrill, role).
// The server resolves organization membership, allowed spaces, and role authorization.
export const inspectionRemediationRpc = {
  inspectionRemediation: {
    registerSource: oc.input(registerSourceInput).output(authorizedBusinessSourceOutput),
    revokeSource: oc.input(revokeSourceInput).output(authorizedBusinessSourceOutput),
    listSources: oc.input(listSourcesInput).output(listSourcesOutput),
    triggerInspection: oc.input(triggerInspectionInput).output(triggerInspectionOutput),
    backfillSource: oc.input(backfillSourceInput).output(backfillSourceOutput),
    checkEscalations: oc.input(checkEscalationsInput).output(checkEscalationsOutput),
    listCases: oc.input(listCasesInput).output(listCasesOutput),
    handoffCase: oc.input(handoffCaseInput).output(handoffCaseOutput),
    submitRemediation: oc.input(submitRemediationInput).output(remediationCaseOutput),
    verifyAndCloseCase: oc.input(verifyAndCloseCaseInput).output(verifyAndCloseCaseOutput),
    listProposals: oc.input(listProposalsInput).output(proposalsListOutput),
    generateProposals: oc.input(generateProposalsInput).output(proposalsListOutput),
  },
};
