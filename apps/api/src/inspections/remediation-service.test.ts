import type {
  InspectionFact,
  InspectionObject,
  InspectionScope,
  NotificationPlan,
} from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import {
  createInMemoryInspectionRepository,
  createInspectionService,
} from "./inspection-service.js";
import type { CreateRemediationTicketInput } from "./remediation-service.js";
import {
  createInMemoryRemediationRepository,
  createRemediationService,
} from "./remediation-service.js";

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
  qty: number,
  perUnit: number,
  stock: number | null,
  capacity: number,
  version = 1,
  occurredAt = "2026-12-11T09:00:00+08:00",
  extraFields: Record<string, unknown> = {},
): InspectionFact {
  return {
    organizationId: "org-1",
    spaceId: "plant-a",
    objectId,
    ownerId: `owner-${objectId.toLowerCase()}`,
    version,
    occurredAt,
    evidenceRef: `erp-voucher-${objectId}-v${version}`,
    fields: {
      qty,
      perUnit,
      stock,
      capacity,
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
    ownerId: `owner-${objectId.toLowerCase()}`,
  }));
}

function createHarness(options?: { externalMemoryFails?: boolean; clockStart?: string }) {
  let currentTime = options?.clockStart ?? "2026-12-12T12:00:00+08:00";
  let sequence = 0;
  const nextId = () => `id-${++sequence}`;
  const createdTickets: CreateRemediationTicketInput[] = [];
  const notifications: NotificationPlan[] = [];
  const inspectionRepo = createInMemoryInspectionRepository();
  const inspectionService = createInspectionService({
    repository: inspectionRepo,
    createId: nextId,
    now: () => currentTime,
  });
  const remediationRepo = createInMemoryRemediationRepository();
  const externalMemory = options?.externalMemoryFails
    ? {
        recordInspectionContext: vi.fn(async () => {
          throw new Error("connect ECONNREFUSED 127.0.0.1:8888 (external memory offline)");
        }),
      }
    : {
        recordInspectionContext: vi.fn(async () => {}),
      };

  const service = createRemediationService({
    repository: remediationRepo,
    inspectionService,
    createTicket: async (input) => {
      createdTickets.push(input);
      return { ticketId: `TKT-${createdTickets.length}` };
    },
    notify: async (notification) => {
      notifications.push(notification);
    },
    externalMemory,
    createId: nextId,
    now: () => currentTime,
  });

  return {
    service,
    createdTickets,
    notifications,
    externalMemory,
    setTime: (iso: string) => {
      currentTime = iso;
    },
  };
}

describe("O2 remediation-service orchestration", () => {
  it("runs calendar and event inspections with single-ticket deduplication, consistent credential/metric version, and full external memory disconnection isolation", async () => {
    const harness = createHarness({ externalMemoryFails: true });
    const source = await harness.service.registerBusinessSource({
      id: "src-mfg-erp",
      organizationId: "org-1",
      spaceIds: ["plant-a"],
      source: "manufacturing",
      name: "ERP 排产与库存只读源",
      connectorKind: "erp_ledger",
      credentialRef: "vault:org-1:erp-ro-cred-v3",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "data-steward",
    });

    const roster = makeRoster(["A", "B", "C", "D"]);
    const factsV1 = [
      makeOrder("A", 120, 4, 450, 130, 1),
      makeOrder("B", 80, 2, 160, 80, 1),
      makeOrder("C", 50, 4, 220, 45, 1),
      makeOrder("D", 50, 4, null, 60, 1),
    ];

    // 1. Calendar inspection while external memory is completely unreachable.
    const first = await harness.service.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "calendar",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: factsV1,
      roster,
      policy: POLICY,
    });
    expect(first.memorySync.status).toBe("degraded");
    expect(first.memorySync.reason).toContain("ECONNREFUSED");
    // Order A (material_shortage), Order C (capacity_shortage), Order D (missing_data) -> 3 distinct issues, 3 tickets.
    expect(first.createdCases).toHaveLength(3);
    expect(harness.createdTickets).toHaveLength(3);
    expect(
      harness.createdTickets.every((t) => t.credentialRef === "vault:org-1:erp-ro-cred-v3"),
    ).toBe(true);
    expect(
      harness.createdTickets.every((t) => t.sourceKey.startsWith("inspection:remediation:")),
    ).toBe(true);
    const caseA = first.createdCases.find((item) => item.fingerprintParts.entityKey === "A")!;
    expect(caseA.credentialRef).toBe("vault:org-1:erp-ro-cred-v3");
    expect(caseA.metricVersion).toBe(1);

    // 2. Event-triggered re-inspection of the exact same open risks -> ZERO duplicate tickets, rechecks appended.
    harness.setTime("2026-12-12T12:30:00+08:00");
    const second = await harness.service.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "event",
      asOf: "2026-12-12T12:30:00+08:00",
      calculatedAt: "2026-12-12T12:30:00+08:00",
      rawFacts: [makeOrder("A", 120, 4, 452, 130, 2)],
      roster,
      policy: POLICY,
      incremental: true,
    });
    expect(second.memorySync.status).toBe("degraded");
    expect(second.createdCases).toHaveLength(0);
    expect(harness.createdTickets).toHaveLength(3);
    const updatedCaseA = second.updatedCases.find((item) => item.id === caseA.id)!;
    expect(updatedCaseA.rechecks).toHaveLength(2);
    expect(updatedCaseA.rechecks[1]?.trigger).toBe("event");
  });

  it("supports historical window backfill, blocks future pulls after source revocation, and keeps historical snapshots readable", async () => {
    const harness = createHarness({ externalMemoryFails: true });
    const source = await harness.service.registerBusinessSource({
      id: "src-backfill",
      organizationId: "org-1",
      spaceIds: ["plant-a"],
      source: "manufacturing",
      name: "ERP 历史窗口回补源",
      connectorKind: "sync_api",
      credentialRef: "vault:org-1:erp-sync-token-v1",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "data-steward",
      backfillSupported: true,
    });

    const roster = makeRoster(["A", "B", "C", "D"]);
    const initial = await harness.service.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "calendar",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: [
        makeOrder("A", 120, 4, 450, 130, 1, "2026-12-11T09:00:00+08:00"),
        makeOrder("B", 80, 2, 160, 80, 1, "2026-12-11T09:00:00+08:00"),
        makeOrder("C", 50, 4, 220, 45, 1, "2026-12-11T09:00:00+08:00"),
        makeOrder("D", 50, 4, null, 60, 1, "2026-12-11T09:00:00+08:00"),
      ],
      roster,
      policy: POLICY,
    });
    expect(initial.snapshot.cards.find((c) => c.key === "coverage")?.value).toBe(0.75);

    // Backfill historical window with D arrived + out-of-window record filtered out.
    harness.setTime("2026-12-12T13:00:00+08:00");
    const backfilled = await harness.service.backfillSourceWindow({
      sourceId: source.id,
      scope: SCOPE,
      window: { start: "2026-12-11T00:00:00+08:00", end: "2026-12-12T00:00:00+08:00" },
      asOf: "2026-12-12T12:00:00+08:00",
      calculatedAt: "2026-12-12T13:00:00+08:00",
      rawFacts: [
        makeOrder("D", 50, 4, 200, 60, 2, "2026-12-11T10:00:00+08:00"),
        makeOrder("D", 50, 4, 999, 60, 3, "2026-12-12T05:00:00+08:00"),
      ],
      roster,
      policy: POLICY,
      incremental: true,
    });
    expect(backfilled.filteredOutOfWindow).toBe(1);
    expect(backfilled.snapshot.cards.find((c) => c.key === "coverage")?.value).toBe(1);
    expect(backfilled.comparison?.cards.find((c) => c.key === "coverage")?.causes).toContain(
      "data_backfill",
    );
    expect(backfilled.memorySync.status).toBe("degraded");

    // Revoke source -> future extraction & backfill are blocked, but historical snapshots stay readable.
    await harness.service.revokeBusinessSource({
      organizationId: "org-1",
      sourceId: source.id,
      revokedBy: "security-admin",
      reason: "停止外部同步授权",
    });
    await expect(
      harness.service.triggerInspection({
        sourceId: source.id,
        scope: SCOPE,
        trigger: "event",
        asOf: "2026-12-12T14:00:00+08:00",
        rawFacts: [makeOrder("A", 120, 4, 480, 130, 2)],
        roster,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({ code: "SOURCE_REVOKED" });
    await expect(
      harness.service.backfillSourceWindow({
        sourceId: source.id,
        scope: SCOPE,
        window: { start: "2026-12-11T00:00:00+08:00", end: "2026-12-12T00:00:00+08:00" },
        asOf: "2026-12-12T14:00:00+08:00",
        rawFacts: [],
        roster,
        policy: POLICY,
      }),
    ).rejects.toMatchObject({ code: "SOURCE_REVOKED" });

    const historical = await harness.service.getHistoricalSnapshot({
      snapshotId: backfilled.snapshotId,
      scope: SCOPE,
    });
    expect(historical.id).toBe(backfilled.snapshotId);
    const historyList = await harness.service.listHistoricalSnapshots({
      scope: SCOPE,
      source: "manufacturing",
    });
    expect(historyList).toHaveLength(2);
  });

  it("completes escalation, owner handoff, evidence submission, independent verification closure, and automatic draft capability proposals", async () => {
    const harness = createHarness({ externalMemoryFails: true });
    const source = await harness.service.registerBusinessSource({
      id: "src-lifecycle",
      organizationId: "org-1",
      spaceIds: ["plant-a"],
      source: "manufacturing",
      name: "工厂生产数据源",
      connectorKind: "readonly_db",
      credentialRef: "vault:org-1:plant-db-ro",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "data-steward",
    });

    const roster = makeRoster(["A", "B"]);
    const run1 = await harness.service.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "calendar",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: [makeOrder("A", 120, 4, 450, 130, 1), makeOrder("B", 80, 2, 160, 80, 1)],
      roster,
      policy: POLICY,
    });
    const caseA = run1.createdCases[0]!;
    expect(caseA.status).toBe("open");
    expect(run1.generatedProposals).toEqual([]);

    // Overdue escalation at 14:30 (> 12:00 + 120m).
    const escalations = await harness.service.checkEscalations({
      scope: SCOPE,
      policy: POLICY,
      now: "2026-12-12T14:30:00+08:00",
    });
    expect(escalations.escalatedCases).toHaveLength(1);
    expect(escalations.escalatedCases[0]?.status).toBe("escalated");
    expect(escalations.notificationsSent[0]?.kind).toBe("remediation_escalated");

    // Owner handoff with audit trail.
    const handoff = await harness.service.handoffCase({
      caseId: caseA.id,
      scope: SCOPE,
      toOwnerId: "senior-buyer",
      handedOffBy: "plant-director",
      reason: "主计划员休假，由资深采购接手补料",
      at: "2026-12-12T14:40:00+08:00",
    });
    expect(handoff.updatedCase.ownerId).toBe("senior-buyer");
    expect(handoff.updatedCase.handoffs).toHaveLength(1);
    expect(handoff.notificationSent?.kind).toBe("remediation_handoff");

    // Submit remediation evidence.
    const submitted = await harness.service.submitRemediation({
      caseId: caseA.id,
      scope: SCOPE,
      submittedBy: "senior-buyer",
      summary: "已从二号仓调拨 30 个脚垫并入库",
      evidenceRefs: ["transfer-slip-8801"],
      submittedAt: "2026-12-12T15:00:00+08:00",
    });
    expect(submitted.status).toBe("pending_review");

    // Recompute still shows shortage (stock 460 < 480) -> verification MUST refuse to close.
    await expect(
      harness.service.verifyAndCloseCase({
        caseId: caseA.id,
        scope: SCOPE,
        verifiedBy: "qa-auditor",
        verifiedAt: "2026-12-12T15:10:00+08:00",
        maxMetricThreshold: 0,
        recompute: {
          sourceId: source.id,
          asOf: "2026-12-12T15:10:00+08:00",
          calculatedAt: "2026-12-12T15:10:00+08:00",
          rawFacts: [makeOrder("A", 120, 4, 460, 130, 2)],
          roster,
          incremental: true,
        },
      }),
    ).rejects.toMatchObject({ code: "THRESHOLD_STILL_EXCEEDED" });

    // Submitter cannot self-approve even when stock is replenished.
    await expect(
      harness.service.verifyAndCloseCase({
        caseId: caseA.id,
        scope: SCOPE,
        verifiedBy: "senior-buyer",
        verifiedAt: "2026-12-12T15:20:00+08:00",
        maxMetricThreshold: 0,
        recompute: {
          sourceId: source.id,
          asOf: "2026-12-12T15:20:00+08:00",
          calculatedAt: "2026-12-12T15:20:00+08:00",
          rawFacts: [makeOrder("A", 120, 4, 480, 130, 3)],
          roster,
          incremental: true,
        },
      }),
    ).rejects.toMatchObject({ code: "INDEPENDENT_REVIEW_REQUIRED" });

    // Independent reviewer verifies with replenished stock (480) -> closes case & resolves finding even with external memory down.
    const closed = await harness.service.verifyAndCloseCase({
      caseId: caseA.id,
      scope: SCOPE,
      verifiedBy: "qa-auditor",
      verifiedAt: "2026-12-12T15:30:00+08:00",
      maxMetricThreshold: 0,
      recompute: {
        sourceId: source.id,
        asOf: "2026-12-12T15:30:00+08:00",
        calculatedAt: "2026-12-12T15:30:00+08:00",
        rawFacts: [makeOrder("A", 120, 4, 480, 130, 4)],
        roster,
        incremental: true,
      },
    });
    expect(closed.closedCase.status).toBe("closed");
    expect(closed.closedCase.closedBy).toBe("qa-auditor");
    expect(closed.resolvedFinding.status).toBe("resolved");
    expect(closed.notificationSent?.kind).toBe("remediation_closed");
    expect(closed.memorySync.status).toBe("degraded");

    // Second similar material_shortage on Order B triggers automatic draft capability improvement proposal (not auto-activated).
    harness.setTime("2026-12-12T16:00:00+08:00");
    const runRecurrence = await harness.service.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "event",
      asOf: "2026-12-12T16:00:00+08:00",
      calculatedAt: "2026-12-12T16:00:00+08:00",
      rawFacts: [makeOrder("B", 80, 2, 120, 80, 2)],
      roster,
      policy: POLICY,
      incremental: true,
    });
    expect(runRecurrence.createdCases).toHaveLength(1);
    expect(runRecurrence.generatedProposals).toHaveLength(1);
    expect(runRecurrence.generatedProposals[0]).toMatchObject({
      status: "draft",
      autoActivated: false,
      requiresHumanReview: true,
      metricKey: "shortage_order_rate",
      findingKind: "material_shortage",
      recurrenceCount: 2,
    });
    expect(
      runRecurrence.notificationsSent.some((n) => n.kind === "capability_proposal_ready"),
    ).toBe(true);
    const savedProposals = await harness.service.listProposals({ organizationId: "org-1" });
    expect(savedProposals).toHaveLength(1);
  });
});
