import { describe, expect, it } from "vitest";
import { computeInspection } from "./compute.js";
import { reconcileFindings } from "./findings.js";
import {
  buildIssueFingerprint,
  evaluateEscalation,
  fingerprintForFinding,
  generateCapabilityImprovementProposals,
  handoffRemediationCase,
  materializeRemediationCase,
  planRemediationDispatch,
  registerBusinessSource,
  revokeBusinessSource,
  submitRemediationEvidence,
  syncExternalMemoryIsolated,
  validateSourceExtraction,
  verifyAndCloseRemediation,
} from "./remediation-workflow.js";
import type { InspectionFact, InspectionObject, InspectionScope } from "./types.js";

const SCOPE: InspectionScope = {
  organizationId: "org-1",
  spaceIds: ["plant-a"],
  revision: 1,
  canDrill: true,
};

const POLICY = {
  slaMinutes: 120,
  escalationStepMinutes: 60,
  fallbackOwnerId: "ops-fallback",
  escalationOwnerId: "plant-director",
  recurrenceThreshold: 2,
};

function makeOrder(
  objectId: string,
  stock: number | null,
  version = 1,
  extraFields: Record<string, unknown> = {},
  occurredAt = "2026-12-11T08:00:00+08:00",
): InspectionFact {
  return {
    organizationId: "org-1",
    spaceId: "plant-a",
    objectId,
    ownerId: "material-planner",
    version,
    occurredAt,
    evidenceRef: `erp-stock-${objectId}-v${version}`,
    fields: {
      qty: 120,
      perUnit: 4,
      stock,
      capacity: 130,
      unit: "把",
      ...extraFields,
    },
  };
}

function makeRoster(ids: string[]): InspectionObject[] {
  return ids.map((objectId) => ({
    organizationId: "org-1",
    spaceId: "plant-a",
    objectId,
    ownerId: "material-planner",
  }));
}

describe("O2 remediation-workflow domain logic", () => {
  it("registers authorized business sources, rejects plaintext secrets, enforces allowedFields, and blocks after revocation", () => {
    expect(() =>
      registerBusinessSource({
        id: "src-bad",
        organizationId: "org-1",
        spaceIds: ["plant-a"],
        source: "manufacturing",
        name: "ERP 生产只读库",
        connectorKind: "readonly_db",
        credentialRef: "postgres://admin:supersecret@db.internal:5432/erp",
        allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
        ownerId: "data-steward",
        authorizedAt: "2026-12-12T08:00:00+08:00",
      }),
    ).toThrow(/plaintext secret/i);

    const source = registerBusinessSource({
      id: "src-erp",
      organizationId: "org-1",
      spaceIds: ["plant-a"],
      source: "manufacturing",
      name: "ERP 生产只读库",
      connectorKind: "erp_ledger",
      credentialRef: "vault:org-1:erp-readonly-v1",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "data-steward",
      authorizedAt: "2026-12-12T08:00:00+08:00",
    });
    expect(source.status).toBe("active");
    expect(source.credentialRef).toBe("vault:org-1:erp-readonly-v1");

    expect(() =>
      validateSourceExtraction(source, SCOPE, [makeOrder("A", 450, 1, { secretMargin: 999 })]),
    ).toThrow(/not within the authorized extraction scope/i);

    const extracted = validateSourceExtraction(
      source,
      SCOPE,
      [
        makeOrder("A", 450, 1, { secretMargin: 999 }),
        { ...makeOrder("B", 450, 1), fromInspection: true },
      ],
      { strictFields: false, requireEvidenceRef: true },
    );
    expect(extracted.authorizedFacts).toHaveLength(1);
    expect(extracted.authorizedFacts[0]?.fields).not.toHaveProperty("secretMargin");
    expect(extracted.strippedFields).toEqual(["secretMargin"]);
    expect(extracted.skippedFromInspection).toBe(1);

    const backfilled = validateSourceExtraction(
      source,
      SCOPE,
      [
        makeOrder("A", 450, 1, {}, "2026-12-10T23:59:59+08:00"),
        makeOrder("B", 500, 1, {}, "2026-12-11T09:00:00+08:00"),
        makeOrder("C", 500, 1, {}, "2026-12-12T00:00:00+08:00"),
      ],
      {
        mode: "backfill",
        window: { start: "2026-12-11T00:00:00+08:00", end: "2026-12-12T00:00:00+08:00" },
      },
    );
    expect(backfilled.authorizedFacts.map((item) => item.objectId)).toEqual(["B"]);
    expect(backfilled.filteredOutOfWindow).toBe(2);

    const revoked = revokeBusinessSource(source, {
      revokedAt: "2026-12-12T10:00:00+08:00",
      revokedBy: "security-admin",
      reason: "ERP 凭据轮换暂停授权",
    });
    expect(revoked.status).toBe("revoked");
    expect(revoked.revision).toBe(2);
    expect(() => validateSourceExtraction(revoked, SCOPE, [makeOrder("A", 450, 1)])).toThrow(
      /revoked/i,
    );
  });

  it("deduplicates open issues by stable (spaceId, metricKey, entityKey, findingKind) fingerprint and appends rechecks without duplicating tickets", () => {
    const roster = makeRoster(["A", "B"]);
    const snap1 = computeInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:00:00+08:00",
      timeZone: "Asia/Shanghai",
      revision: 1,
      roster,
      facts: [makeOrder("A", 450, 1), makeOrder("B", 500, 1)],
    });
    const { findings: findings1 } = reconcileFindings([], snap1);
    const shortage = findings1.find((item) => item.risk.rule === "material_shortage")!;
    expect(fingerprintForFinding(shortage).fingerprint).toBe(
      buildIssueFingerprint({
        spaceId: "plant-a",
        metricKey: "shortage_order_rate",
        entityKey: "A",
        findingKind: "material_shortage",
      }),
    );

    const firstPlan = planRemediationDispatch({
      existingCases: [],
      findings: findings1,
      snapshot: snap1,
      snapshotId: "snap-1",
      trigger: "calendar",
      policy: POLICY,
      sourceId: "src-erp",
      credentialRef: "vault:org-1:erp-readonly-v1",
      now: "2026-12-12T12:05:00+08:00",
    });
    expect(firstPlan.toCreateTickets).toHaveLength(1);
    expect(firstPlan.toCreateTickets[0]?.ticketSourceKey).toMatch(/^inspection:remediation:/);
    expect(firstPlan.notifications).toHaveLength(1);

    const createdCase = materializeRemediationCase({
      id: "case-1",
      organizationId: "org-1",
      source: "manufacturing",
      sourceId: "src-erp",
      credentialRef: "vault:org-1:erp-readonly-v1",
      planned: firstPlan.toCreateTickets[0]!,
      ticketId: "TKT-1001",
      policy: POLICY,
      now: "2026-12-12T12:05:00+08:00",
    });

    const snap2 = computeInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T13:00:00+08:00",
      calculatedAt: "2026-12-12T13:00:00+08:00",
      timeZone: "Asia/Shanghai",
      revision: 2,
      roster,
      facts: [makeOrder("A", 455, 2), makeOrder("B", 500, 1)],
    });
    const { findings: findings2 } = reconcileFindings(findings1, snap2);
    const secondPlan = planRemediationDispatch({
      existingCases: [createdCase],
      findings: findings2,
      snapshot: snap2,
      snapshotId: "snap-2",
      trigger: "event",
      policy: POLICY,
      sourceId: "src-erp",
      credentialRef: "vault:org-1:erp-readonly-v1",
      now: "2026-12-12T13:05:00+08:00",
    });
    expect(secondPlan.toCreateTickets).toHaveLength(0);
    expect(secondPlan.notifications).toHaveLength(0);
    expect(secondPlan.updatedCases).toHaveLength(1);
    expect(secondPlan.updatedCases[0]?.rechecks).toHaveLength(2);
    expect(secondPlan.updatedCases[0]?.rechecks[1]?.snapshotId).toBe("snap-2");
  });

  it("enforces escalation, owner handoff audit, evidence submission, independent verification, and draft proposal generation", () => {
    const roster = makeRoster(["A", "B"]);
    const snap1 = computeInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:00:00+08:00",
      timeZone: "Asia/Shanghai",
      revision: 1,
      roster,
      facts: [makeOrder("A", 450, 1), makeOrder("B", 500, 1)],
    });
    const { findings: findings1 } = reconcileFindings([], snap1);
    const plan1 = planRemediationDispatch({
      existingCases: [],
      findings: findings1,
      snapshot: snap1,
      snapshotId: "snap-1",
      trigger: "calendar",
      policy: POLICY,
      now: "2026-12-12T12:00:00+08:00",
    });
    const baseCase = materializeRemediationCase({
      id: "case-A",
      organizationId: "org-1",
      source: "manufacturing",
      planned: plan1.toCreateTickets[0]!,
      ticketId: "TKT-A",
      policy: POLICY,
      now: "2026-12-12T12:00:00+08:00",
    });

    const escalated = evaluateEscalation(baseCase, "2026-12-12T14:30:00+08:00", POLICY);
    expect(escalated.escalated).toBe(true);
    expect(escalated.updatedCase.status).toBe("escalated");
    expect(escalated.updatedCase.escalations).toHaveLength(1);
    expect(escalated.notification?.recipientId).toBe("plant-director");

    const repeatEscalation = evaluateEscalation(
      escalated.updatedCase,
      "2026-12-12T14:45:00+08:00",
      POLICY,
    );
    expect(repeatEscalation.escalated).toBe(false);

    const handedOff = handoffRemediationCase(escalated.updatedCase, {
      toOwnerId: "senior-buyer",
      handedOffBy: "plant-director",
      reason: "紧急补采跨仓调拨",
      at: "2026-12-12T14:50:00+08:00",
    });
    expect(handedOff.updatedCase.ownerId).toBe("senior-buyer");
    expect(handedOff.updatedCase.handoffs).toEqual([
      {
        fromOwnerId: "material-planner",
        toOwnerId: "senior-buyer",
        handedOffBy: "plant-director",
        reason: "紧急补采跨仓调拨",
        at: "2026-12-12T14:50:00+08:00",
      },
    ]);

    const submitted = submitRemediationEvidence(handedOff.updatedCase, {
      submittedBy: "senior-buyer",
      submittedAt: "2026-12-12T15:10:00+08:00",
      summary: "已完成 30 个脚垫调拨入库",
      evidenceRefs: ["receipt-in-20261212-01"],
    });
    expect(submitted.status).toBe("pending_review");

    const pendingFinding = { ...findings1[0]!, status: "pending_review" as const };

    const stillShortSnap = computeInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T15:20:00+08:00",
      calculatedAt: "2026-12-12T15:20:00+08:00",
      timeZone: "Asia/Shanghai",
      revision: 2,
      roster,
      facts: [makeOrder("A", 460, 2), makeOrder("B", 500, 1)],
    });
    expect(() =>
      verifyAndCloseRemediation({
        caseRecord: submitted,
        finding: pendingFinding,
        snapshot: stillShortSnap,
        snapshotId: "snap-still-short",
        verifiedBy: "qa-auditor",
        verifiedAt: "2026-12-12T15:25:00+08:00",
        maxMetricThreshold: 0,
      }),
    ).toThrow(/threshold|recheck/i);

    const passingSnap = computeInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T16:00:00+08:00",
      calculatedAt: "2026-12-12T16:00:00+08:00",
      timeZone: "Asia/Shanghai",
      revision: 3,
      roster,
      facts: [makeOrder("A", 480, 3), makeOrder("B", 500, 1)],
    });
    expect(() =>
      verifyAndCloseRemediation({
        caseRecord: submitted,
        finding: pendingFinding,
        snapshot: passingSnap,
        snapshotId: "snap-pass",
        verifiedBy: "senior-buyer",
        verifiedAt: "2026-12-12T16:05:00+08:00",
        maxMetricThreshold: 0,
      }),
    ).toThrow(/independent reviewer/i);

    const closed = verifyAndCloseRemediation({
      caseRecord: submitted,
      finding: pendingFinding,
      snapshot: passingSnap,
      snapshotId: "snap-pass",
      verifiedBy: "qa-auditor",
      verifiedAt: "2026-12-12T16:05:00+08:00",
      maxMetricThreshold: 0,
    });
    expect(closed.closedCase.status).toBe("closed");
    expect(closed.closedCase.closedBy).toBe("qa-auditor");
    expect(closed.resolvedFinding.status).toBe("resolved");

    expect(
      generateCapabilityImprovementProposals([closed.closedCase], {
        organizationId: "org-1",
        createdAt: "2026-12-12T16:10:00+08:00",
      }),
    ).toEqual([]);

    const secondCase = {
      ...closed.closedCase,
      id: "case-B",
      ticketId: "TKT-B",
      fingerprint: buildIssueFingerprint({
        spaceId: "plant-a",
        metricKey: "shortage_order_rate",
        entityKey: "C",
        findingKind: "material_shortage",
      }),
      fingerprintParts: {
        ...closed.closedCase.fingerprintParts,
        entityKey: "C",
      },
    };
    const proposals = generateCapabilityImprovementProposals([closed.closedCase, secondCase], {
      organizationId: "org-1",
      createdAt: "2026-12-12T16:10:00+08:00",
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      status: "draft",
      autoActivated: false,
      requiresHumanReview: true,
      recurrenceCount: 2,
      metricKey: "shortage_order_rate",
      findingKind: "material_shortage",
    });
  });

  it("isolates external memory connection errors without throwing", async () => {
    const disabled = await syncExternalMemoryIsolated(undefined, {
      organizationId: "org-1",
      spaceId: "plant-a",
      snapshotId: "snap-1",
      source: "manufacturing",
      summary: "ok",
    });
    expect(disabled).toEqual({ status: "disabled" });

    const degraded = await syncExternalMemoryIsolated(
      {
        recordInspectionContext: async () => {
          throw new Error("connect ECONNREFUSED 127.0.0.1:8888");
        },
      },
      {
        organizationId: "org-1",
        spaceId: "plant-a",
        snapshotId: "snap-1",
        source: "manufacturing",
        summary: "ok",
      },
    );
    expect(degraded).toEqual({
      status: "degraded",
      reason: "connect ECONNREFUSED 127.0.0.1:8888",
    });
  });
});
