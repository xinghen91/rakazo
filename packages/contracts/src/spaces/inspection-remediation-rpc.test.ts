import { describe, expect, it } from "vitest";
import { inspectionRemediationRpc } from "./inspection-remediation-rpc.js";

const { inspectionRemediation } = inspectionRemediationRpc;
const at = "2026-12-13T08:00:00.000Z";
const later = "2026-12-13T12:00:00.000Z";

const sampleSource = {
  id: "src-erp-1",
  organizationId: "org-1",
  spaceIds: ["space-a"],
  source: "manufacturing" as const,
  name: "ERP Production Ledger",
  connectorKind: "erp_ledger" as const,
  credentialRef: "vault://org-1/erp-ro",
  allowedFields: ["capacity", "perUnit", "qty", "stock", "unit"],
  timeZone: "Asia/Shanghai",
  ownerId: "owner-1",
  status: "active" as const,
  revision: 1,
  authorizedAt: at,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  cursor: null,
  backfillSupported: true,
};

const sampleCase = {
  id: "case-1",
  organizationId: "org-1",
  spaceId: "space-a",
  source: "manufacturing" as const,
  sourceId: "src-erp-1",
  credentialRef: "vault://org-1/erp-ro",
  fingerprint: '["space-a","shortage_order_rate","A","material_shortage"]',
  fingerprintParts: {
    spaceId: "space-a",
    metricKey: "shortage_order_rate",
    entityKey: "A",
    findingKind: "material_shortage" as const,
  },
  findingKey: "finding-1",
  dedupeKey: "manufacturing:material_shortage:A",
  cycle: 1,
  ticketId: "tkt-1",
  ticketSourceKey: "inspection:remediation:space-a:shortage_order_rate:A:material_shortage:c1",
  status: "open" as const,
  ownerId: "material-planner",
  fallbackOwnerId: "owner-1",
  escalationOwnerId: "ops-director",
  dueAt: later,
  createdAt: at,
  updatedAt: at,
  closedAt: null,
  closedBy: null,
  metricVersion: 1,
  rechecks: [
    {
      snapshotId: "snap-1",
      revision: 1,
      asOf: at,
      calculatedAt: at,
      trigger: "event" as const,
      metricKey: "shortage_order_rate",
      metricVersion: 1,
      metricValue: 0.25,
      findingValue: 30,
      evidenceRef: "erp-alloc-A-v1",
      stillExceedsThreshold: true,
    },
  ],
  handoffs: [],
  escalations: [],
  submissions: [],
  verificationSnapshotId: null,
};

const sampleNotification = {
  dedupeKey: "notify:created:org-1:tkt-1",
  kind: "remediation_created" as const,
  organizationId: "org-1",
  spaceId: "space-a",
  recipientId: "material-planner",
  caseId: "case-1",
  ticketId: "tkt-1",
  fingerprint: sampleCase.fingerprint,
  title: "Remediation created",
  summary: "Shortage detected for order A.",
};

const sampleProposal = {
  id: "proposal-1",
  organizationId: "org-1",
  status: "draft" as const,
  autoActivated: false as const,
  requiresHumanReview: true as const,
  patternKey: '["org-1","manufacturing","shortage_order_rate","material_shortage"]',
  source: "manufacturing" as const,
  metricKey: "shortage_order_rate",
  findingKind: "material_shortage" as const,
  targetKinds: ["skill", "knowledge", "experience"] as const,
  recurrenceCount: 2,
  affectedSpaceIds: ["space-a"],
  caseIds: ["case-1", "case-2"],
  ticketIds: ["tkt-1", "tkt-2"],
  evidenceRefs: ["erp-alloc-A-v1", "erp-alloc-E-v1"],
  title: "Draft capability proposal",
  problemSummary: "Repeated material shortage across 2 orders.",
  proposedGuardrail: "Verify material stock before committing delivery.",
  counterexamples: [
    {
      caseId: "case-1",
      spaceId: "space-a",
      entityKey: "A",
      findingValue: 30,
      evidenceRef: "erp-alloc-A-v1",
    },
  ],
  createdAt: at,
};

const validInputs = {
  registerSource: {
    spaceIds: ["space-a"],
    source: "manufacturing" as const,
    name: "ERP Production Ledger",
    connectorKind: "erp_ledger" as const,
    credentialRef: "vault://org-1/erp-ro",
    allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
    fieldMap: { stock: "available_stock" },
    timeZone: "Asia/Shanghai",
    backfillSupported: true,
  },
  revokeSource: {
    sourceId: "src-erp-1",
    reason: "Credential rotated and decommissioned",
  },
  listSources: {
    spaceIds: ["space-a"],
    source: "manufacturing" as const,
  },
  triggerInspection: {
    sourceId: "src-erp-1",
    spaceIds: ["space-a"],
    scopeRevision: 1,
    trigger: "event" as const,
    useSyntheticDemo: true,
    asOf: at,
    policy: {
      fallbackOwnerId: "owner-1",
      escalationOwnerId: "ops-director",
      escalationStepMinutes: 60,
      slaHours: 4,
      maxMetricThreshold: 0.1,
    },
    incremental: false,
  },
  backfillSource: {
    sourceId: "src-erp-1",
    spaceIds: ["space-a"],
    window: { start: at, end: later },
    useSyntheticDemo: true,
    asOf: later,
    incremental: true,
  },
  checkEscalations: {
    spaceIds: ["space-a"],
    escalationOwnerId: "ops-director",
    escalationStepMinutes: 60,
    now: later,
  },
  listCases: {
    spaceIds: ["space-a"],
    source: "manufacturing" as const,
    status: "open" as const,
  },
  handoffCase: {
    caseId: "case-1",
    spaceIds: ["space-a"],
    toOwnerId: "owner-2",
    reason: "Reassigned during shift change",
  },
  submitRemediation: {
    caseId: "case-1",
    spaceIds: ["space-a"],
    summary: "Replenished 50 footpads from backup warehouse",
    evidenceRefs: ["erp-receipt-5001"],
    acceptanceNotes: "Ready for independent verification",
  },
  verifyAndCloseCase: {
    caseId: "case-1",
    spaceIds: ["space-a"],
    useSyntheticRecompute: true,
    sourceId: "src-erp-1",
    maxMetricThreshold: 0,
    requireIndependentReviewer: true,
  },
  listProposals: {
    spaceIds: ["space-a"],
  },
  generateProposals: {
    spaceIds: ["space-a"],
    recurrenceThreshold: 2,
  },
};

describe("inspectionRemediation RPC contract", () => {
  it("exposes all 12 expected procedures", () => {
    expect(Object.keys(inspectionRemediation).sort()).toEqual([
      "backfillSource",
      "checkEscalations",
      "generateProposals",
      "handoffCase",
      "listCases",
      "listProposals",
      "listSources",
      "registerSource",
      "revokeSource",
      "submitRemediation",
      "triggerInspection",
      "verifyAndCloseCase",
    ]);
  });

  it.each(Object.keys(validInputs) as (keyof typeof validInputs)[])(
    "%s accepts valid input and rejects injected privileged scope fields",
    (name) => {
      const schema = inspectionRemediation[name]["~orpc"].inputSchema!;
      const input = validInputs[name];
      expect(schema.parse(input)).toEqual(input);

      for (const forbiddenKey of [
        "organizationId",
        "userId",
        "canDrill",
        "role",
        "revokedBy",
        "submittedBy",
        "verifiedBy",
        "handedOffBy",
      ]) {
        expect(schema.safeParse({ ...input, [forbiddenKey]: "forged" }).success).toBe(false);
      }
    },
  );

  it("rejects malformed inputs across source, window, trigger, evidence, and threshold constraints", () => {
    expect(
      inspectionRemediation.registerSource["~orpc"].inputSchema!.safeParse({
        ...validInputs.registerSource,
        connectorKind: "direct_admin_db",
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.registerSource["~orpc"].inputSchema!.safeParse({
        ...validInputs.registerSource,
        allowedFields: [],
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.triggerInspection["~orpc"].inputSchema!.safeParse({
        ...validInputs.triggerInspection,
        trigger: "backfill",
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.backfillSource["~orpc"].inputSchema!.safeParse({
        ...validInputs.backfillSource,
        window: { start: later, end: at },
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.submitRemediation["~orpc"].inputSchema!.safeParse({
        ...validInputs.submitRemediation,
        evidenceRefs: [],
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.generateProposals["~orpc"].inputSchema!.safeParse({
        recurrenceThreshold: 1,
      }).success,
    ).toBe(false);
    expect(
      inspectionRemediation.listCases["~orpc"].inputSchema!.safeParse({
        status: "invalid_status",
      }).success,
    ).toBe(false);
  });

  it("validates strict output schemas for sources, inspection runs, backfill, handoff, and proposals", () => {
    expect(inspectionRemediation.registerSource["~orpc"].outputSchema!.parse(sampleSource)).toEqual(
      sampleSource,
    );

    const triggerOutput = {
      snapshotId: "snap-1",
      findingsCount: 1,
      createdCases: [sampleCase],
      updatedCases: [],
      notificationsSent: [sampleNotification],
      generatedProposals: [sampleProposal],
      strippedFields: ["secret_col"],
      skippedFromInspection: 0,
      memorySync: { status: "degraded" as const, reason: "External memory service unavailable" },
    };
    expect(
      inspectionRemediation.triggerInspection["~orpc"].outputSchema!.parse(triggerOutput),
    ).toEqual(triggerOutput);
    expect(
      inspectionRemediation.backfillSource["~orpc"].outputSchema!.parse({
        ...triggerOutput,
        filteredOutOfWindow: 2,
      }),
    ).toEqual({
      ...triggerOutput,
      filteredOutOfWindow: 2,
    });
    expect(
      inspectionRemediation.handoffCase["~orpc"].outputSchema!.parse({
        updatedCase: sampleCase,
        notificationSent: null,
      }),
    ).toEqual({
      updatedCase: sampleCase,
      notificationSent: null,
    });
    expect(
      inspectionRemediation.listProposals["~orpc"].outputSchema!.safeParse({
        items: [{ ...sampleProposal, autoActivated: true }],
      }).success,
    ).toBe(false);
  });
});
