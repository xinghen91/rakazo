import type {
  InspectionFact,
  InspectionObject,
  InspectionScope,
  InspectionSnapshot,
  InspectionSource,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  createInMemoryInspectionRepository,
  createInspectionService,
  generateSyntheticInspectionExample,
} from "./inspection-service.js";

const BASE_SCOPE: InspectionScope = {
  organizationId: "org-1",
  spaceIds: ["plant-a"],
  revision: 1,
  canDrill: true,
};

const AS_OF = "2026-12-12T12:00:00+08:00";
const BACKFILLED_AT = "2026-12-12T13:00:00+08:00";
const REPLENISHED_AT = "2026-12-12T14:00:00+08:00";
const RECURRENCE_AT = "2026-12-12T15:00:00+08:00";

function makeOrderObject(
  objectId: string,
  overrides: Partial<InspectionObject> = {},
): InspectionObject {
  return {
    organizationId: BASE_SCOPE.organizationId,
    spaceId: "plant-a",
    objectId,
    ownerId: `owner-${objectId.toLowerCase()}`,
    ...overrides,
  };
}

function makeOrderFact(
  objectId: string,
  qty: number,
  perUnit: number,
  stock: number | null,
  capacity: number,
  overrides: Partial<InspectionFact> = {},
): InspectionFact {
  return {
    ...makeOrderObject(objectId),
    version: 1,
    occurredAt: "2026-12-11T00:00:00+08:00",
    evidenceRef: `alloc-${objectId}-v${overrides.version ?? 1}`,
    fields: { qty, perUnit, stock, capacity, unit: "把" },
    ...overrides,
  };
}

function createDeterministicService(options?: {
  resolveScope?: (scope: InspectionScope) => Promise<InspectionScope> | InspectionScope;
}) {
  let sequence = 0;
  const repository = createInMemoryInspectionRepository();
  const service = createInspectionService({
    repository,
    resolveScope: options?.resolveScope,
    createId: () => `snap-${++sequence}`,
    now: () => `2026-12-12T12:00:0${sequence}.000Z`,
  });
  return { repository, service };
}

function findCard(snapshot: InspectionSnapshot, key: string) {
  const card = snapshot.cards.find((item) => item.key === key);
  if (!card) throw new Error(`Missing card ${key}`);
  return card;
}

describe("inspection-service", () => {
  describe("suggestMetricsForScope", () => {
    it("generates draft metric suggestions with missing field checklist and conflict detection", async () => {
      const { service } = createDeterministicService();

      const missingResult = await service.suggestMetricsForScope({
        scope: BASE_SCOPE,
        industry: "离散制造",
        goals: ["提升可排产比例"],
        rules: [{ id: "M01", rule: "缺料不能承诺" }],
        fields: ["demand_qty", "capacity", "unit", "perUnit"],
        fieldMap: { qty: "demand_qty" },
      });

      expect(missingResult.scope).toEqual(BASE_SCOPE);
      expect(missingResult.suggestions.some((item) => item.key === "shortage_order_rate")).toBe(
        true,
      );
      expect(missingResult.suggestions.some((item) => item.key === "unapproved_commitments")).toBe(
        true,
      );
      expect(missingResult.missingFields).toContain("stock");
      expect(missingResult.hasBlockingIssues).toBe(true);
      expect(missingResult.readyToSimulate).toBe(false);

      const conflictResult = await service.suggestMetricsForScope({
        scope: BASE_SCOPE,
        source: "manufacturing",
        fields: ["shared_col", "unit", "perUnit", "stock"],
        fieldMap: { qty: "shared_col", capacity: "shared_col" },
      });
      expect(conflictResult.mappingConflicts).toEqual([
        {
          physicalField: "shared_col",
          logicalFields: ["capacity", "qty"],
          sources: ["manufacturing"],
        },
      ]);
      expect(conflictResult.hasBlockingIssues).toBe(true);
      expect(conflictResult.readyToSimulate).toBe(false);

      const readyResult = await service.suggestMetricsForScope({
        scope: BASE_SCOPE,
        source: "manufacturing",
        fields: ["demand_qty", "alloc_cap", "unit", "perUnit", "stock"],
        fieldMap: { qty: "demand_qty", capacity: "alloc_cap" },
      });
      expect(readyResult.missingFields).toEqual([]);
      expect(readyResult.mappingConflicts).toEqual([]);
      expect(readyResult.hasBlockingIssues).toBe(false);
      expect(readyResult.readyToSimulate).toBe(true);
    });

    it("rejects unauthorized scope or blank field mapping", async () => {
      const { service } = createDeterministicService();

      await expect(
        service.suggestMetricsForScope({
          scope: { ...BASE_SCOPE, spaceIds: [] },
          source: "manufacturing",
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      await expect(
        service.suggestMetricsForScope({
          scope: BASE_SCOPE,
          source: "manufacturing",
          fieldMap: { qty: "   " },
        }),
      ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    });
  });

  describe("two-revision snapshot comparison and incremental backfill", () => {
    it("keeps constrained orders at 2 while coverage rises 75% to 100%, separating data_backfill from business_change", async () => {
      const { service } = createDeterministicService();
      const roster = ["A", "B", "C", "D"].map((id) => makeOrderObject(id));
      const orderA = makeOrderFact("A", 120, 4, 450, 130);
      const orderB = makeOrderFact("B", 80, 2, 160, 80);
      const orderC = makeOrderFact("C", 50, 4, 220, 45);
      const orderDMissing = makeOrderFact("D", 50, 4, null, 60, { version: 1 });
      const orderDBackfilled = makeOrderFact("D", 50, 4, 200, 60, {
        version: 2,
        importedAt: BACKFILLED_AT,
      });
      const orderAReplenished = makeOrderFact("A", 120, 4, 480, 130, {
        version: 2,
        importedAt: REPLENISHED_AT,
      });

      const v1 = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderA, orderB, orderC, orderDMissing],
      });

      expect(v1.snapshot.revision).toBe(1);
      expect(v1.comparison).toBeNull();
      expect(findCard(v1.snapshot, "schedule_rate")).toMatchObject({
        numerator: 237,
        denominator: 250,
        value: 237 / 250,
        status: "partial",
      });
      expect(findCard(v1.snapshot, "limited_order_rate")).toMatchObject({
        numerator: 2,
        denominator: 3,
        value: 2 / 3,
        status: "partial",
      });
      expect(findCard(v1.snapshot, "shortage_order_rate")).toMatchObject({
        numerator: 1,
        denominator: 3,
        value: 1 / 3,
        status: "partial",
      });
      expect(findCard(v1.snapshot, "coverage")).toMatchObject({
        numerator: 3,
        denominator: 4,
        value: 0.75,
        status: "ok",
      });
      expect(findCard(v1.snapshot, "net_revenue")).toMatchObject({
        status: "not_connected",
        value: null,
      });

      const v2 = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: BACKFILLED_AT,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderDBackfilled],
        incremental: true,
      });

      expect(v2.snapshot.revision).toBe(2);
      expect(v2.previousSnapshotId).toBe(v1.snapshotId);
      expect(findCard(v2.snapshot, "schedule_rate")).toMatchObject({
        numerator: 287,
        denominator: 300,
        value: 287 / 300,
        status: "ok",
      });
      expect(findCard(v2.snapshot, "limited_order_rate")).toMatchObject({
        numerator: 2,
        denominator: 4,
        value: 0.5,
        status: "ok",
      });
      expect(findCard(v2.snapshot, "shortage_order_rate")).toMatchObject({
        numerator: 1,
        denominator: 4,
        value: 0.25,
        status: "ok",
      });
      expect(findCard(v2.snapshot, "coverage")).toMatchObject({
        numerator: 4,
        denominator: 4,
        value: 1,
        status: "ok",
      });
      expect(findCard(v2.snapshot, "net_revenue")).toMatchObject({
        status: "not_connected",
        value: null,
      });

      expect(v2.comparison).not.toBeNull();
      expect(v2.comparison!.scopeChanged).toBe(false);
      expect(v2.comparison!.cards.find((card) => card.key === "limited_order_rate")).toMatchObject({
        numeratorDelta: 0,
        denominatorDelta: 1,
        causes: ["data_backfill"],
        conclusive: false,
      });
      expect(v2.comparison!.cards.find((card) => card.key === "coverage")).toMatchObject({
        beforeValue: 0.75,
        afterValue: 1,
        numeratorDelta: 1,
        denominatorDelta: 0,
        causes: ["data_backfill"],
        conclusive: true,
      });

      const v3 = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: REPLENISHED_AT,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderAReplenished],
        incremental: true,
      });

      expect(v3.snapshot.revision).toBe(3);
      expect(v3.previousSnapshotId).toBe(v2.snapshotId);
      expect(v3.comparison!.cards.find((card) => card.key === "limited_order_rate")).toMatchObject({
        numeratorDelta: -1,
        denominatorDelta: 0,
        causes: ["business_change"],
        conclusive: true,
      });

      const pageOne = await service.drillSnapshotMetric({
        snapshotId: v1.snapshotId,
        metricKey: "schedule_rate",
        scope: BASE_SCOPE,
        limit: 2,
      });
      expect(pageOne.rows.map((row) => row.objectId)).toEqual(["A", "B"]);
      expect(pageOne.rows[0]).toMatchObject({
        numerator: 112,
        denominator: 120,
        materials: [{ required: 480, shortage: 30, remainder: 2 }],
      });
      const pageTwo = await service.drillSnapshotMetric({
        snapshotId: v1.snapshotId,
        metricKey: "schedule_rate",
        scope: BASE_SCOPE,
        after: pageOne.next!,
      });
      expect(pageTwo.rows.map((row) => row.objectId)).toEqual(["C", "D"]);
      expect(pageTwo.rows[1]).toMatchObject({
        reason: "missing_field",
        missingFields: ["stock"],
        numerator: null,
      });
    });
  });

  describe("missing roster and strict not_connected / missing_data / verified zero semantics", () => {
    it("marks coverage unknown without an independent roster and separates missing objects from empty samples", async () => {
      const { service } = createDeterministicService();
      const facts = [
        makeOrderFact("A", 120, 4, 450, 130),
        makeOrderFact("B", 80, 2, 160, 80),
        makeOrderFact("C", 50, 4, 220, 45),
      ];

      const withIndependentRoster = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: ["A", "B", "C", "D"].map((id) => makeOrderObject(id)),
        facts,
      });
      expect(findCard(withIndependentRoster.snapshot, "coverage")).toMatchObject({
        status: "ok",
        numerator: 3,
        denominator: 4,
        value: 0.75,
      });

      const withoutRoster = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: null,
        facts,
        compareWithPrevious: false,
      });
      expect(findCard(withoutRoster.snapshot, "coverage")).toMatchObject({
        status: "unknown",
        value: null,
      });
      expect(findCard(withoutRoster.snapshot, "schedule_rate").status).toBe("partial");

      const emptyRoster = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [],
        facts: [],
        compareWithPrevious: false,
      });
      expect(findCard(emptyRoster.snapshot, "coverage")).toMatchObject({
        status: "no_sample",
        value: null,
      });
    });

    it("strictly distinguishes not_connected, missing_data, and verified zero across finance and commitment sources", async () => {
      const { service } = createDeterministicService();
      const voucherRoster = [makeOrderObject("V-1")];
      const baseFinanceFields = {
        posted: true,
        amount: 40,
        reversal: 40,
        currency: "CNY",
        rateVersion: "2026-12",
      };
      const validVoucher: InspectionFact = {
        ...makeOrderObject("V-1"),
        version: 1,
        occurredAt: "2026-12-11T16:00:00+08:00",
        fields: { ...baseFinanceFields, voucherId: "VCH-001" },
      };
      const missingVoucher: InspectionFact = {
        ...makeOrderObject("V-1"),
        version: 1,
        occurredAt: "2026-12-11T16:00:00+08:00",
        fields: baseFinanceFields,
      };

      const disconnected = await service.computeAndStoreSnapshot({
        source: "finance",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        connected: false,
        roster: voucherRoster,
        facts: [validVoucher],
      });
      expect(findCard(disconnected.snapshot, "net_revenue")).toMatchObject({
        status: "not_connected",
        value: null,
      });

      const missingData = await service.computeAndStoreSnapshot({
        source: "finance",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        connected: true,
        roster: voucherRoster,
        facts: [missingVoucher],
      });
      expect(findCard(missingData.snapshot, "net_revenue")).toMatchObject({
        status: "missing_data",
        value: null,
      });

      const verifiedZero = await service.computeAndStoreSnapshot({
        source: "finance",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        connected: true,
        roster: voucherRoster,
        facts: [validVoucher],
      });
      expect(findCard(verifiedZero.snapshot, "net_revenue")).toMatchObject({
        status: "ok",
        value: 0,
        numerator: 0,
        unit: "CNY",
      });

      const missingReceiptCommitment = await service.computeAndStoreSnapshot({
        source: "commitment",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("C-1")],
        facts: [
          {
            ...makeOrderObject("C-1"),
            version: 1,
            occurredAt: "2026-12-12T09:00:00+08:00",
            fields: { action: "sent", approvalRequired: true, approvalValid: true },
          },
        ],
      });
      expect(findCard(missingReceiptCommitment.snapshot, "unapproved_commitments")).toMatchObject({
        status: "missing_data",
        value: null,
      });

      const verifiedZeroCommitment = await service.computeAndStoreSnapshot({
        source: "commitment",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("C-1")],
        facts: [
          {
            ...makeOrderObject("C-1"),
            version: 2,
            occurredAt: "2026-12-12T09:00:00+08:00",
            fields: {
              action: "sent",
              approvalRequired: true,
              approvalValid: true,
              receiptId: "rcpt-ok",
            },
          },
        ],
      });
      expect(findCard(verifiedZeroCommitment.snapshot, "unapproved_commitments")).toMatchObject({
        status: "ok",
        value: 0,
      });
    });
  });

  describe("drill authorization enforcement", () => {
    it("rejects unauthorized drill attempts with FORBIDDEN on org, space, revision, canDrill, or live scope revocation", async () => {
      let authoritativeScope: InspectionScope = { ...BASE_SCOPE };
      const { service } = createDeterministicService({
        resolveScope: () => authoritativeScope,
      });

      const stored = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("A")],
        facts: [makeOrderFact("A", 120, 4, 450, 130)],
      });

      const summaryScope: InspectionScope = { ...BASE_SCOPE, canDrill: false };
      authoritativeScope = summaryScope;
      const summarySnapshot = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: summaryScope,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("A")],
        facts: [makeOrderFact("A", 120, 4, 450, 130)],
      });
      authoritativeScope = { ...BASE_SCOPE };

      const unauthorizedScopes: Array<{
        scope: InspectionScope;
        scopeRevision?: string | number;
      }> = [
        { scope: { ...BASE_SCOPE, organizationId: "org-other" } },
        { scope: { ...BASE_SCOPE, spaceIds: ["plant-b"] } },
        { scope: { ...BASE_SCOPE, spaceIds: ["plant-a", "plant-b"] } },
        { scope: { ...BASE_SCOPE, spaceIds: [] } },
        { scope: { ...BASE_SCOPE, revision: 2 } },
        { scope: BASE_SCOPE, scopeRevision: 2 },
        { scope: { ...BASE_SCOPE, canDrill: false } },
      ];

      for (const attempt of unauthorizedScopes) {
        await expect(
          service.drillSnapshotMetric({
            snapshotId: stored.snapshotId,
            metricKey: "schedule_rate",
            scope: attempt.scope,
            scopeRevision: attempt.scopeRevision,
          }),
        ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });
      }

      await expect(
        service.drillSnapshotMetric({
          snapshotId: summarySnapshot.snapshotId,
          metricKey: "schedule_rate",
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      authoritativeScope = { ...BASE_SCOPE, revision: 2 };
      await expect(
        service.drillSnapshotMetric({
          snapshotId: stored.snapshotId,
          metricKey: "schedule_rate",
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      authoritativeScope = { ...BASE_SCOPE, canDrill: false };
      await expect(
        service.drillSnapshotMetric({
          snapshotId: stored.snapshotId,
          metricKey: "schedule_rate",
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });
    });

    it("returns a sanitized snapshot to same-space non-drill callers while keeping cross-space, cross-org, and drill blocked", async () => {
      const { service } = createDeterministicService();
      const stored = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("A")],
        facts: [makeOrderFact("A", 120, 4, 450, 130)],
      });
      expect(stored.snapshot.contributions.length).toBeGreaterThan(0);
      expect(stored.snapshot.risks.length).toBeGreaterThan(0);

      const memberScope: InspectionScope = { ...BASE_SCOPE, canDrill: false };
      const sanitized = await service.getSnapshot({
        snapshotId: stored.snapshotId,
        scope: memberScope,
      });
      expect(sanitized.id).toBe(stored.snapshotId);
      expect(sanitized.snapshot.cards).toEqual(stored.snapshot.cards);
      expect(sanitized.snapshot.contributions).toEqual([]);
      expect(sanitized.snapshot.risks).toEqual([]);
      expect(sanitized.snapshot.passed).toEqual([]);

      await expect(
        service.drillSnapshotMetric({
          snapshotId: stored.snapshotId,
          metricKey: "schedule_rate",
          scope: memberScope,
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      await expect(
        service.getSnapshot({
          snapshotId: stored.snapshotId,
          scope: { ...memberScope, spaceIds: ["plant-b"] },
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      await expect(
        service.getSnapshot({
          snapshotId: stored.snapshotId,
          scope: { ...memberScope, organizationId: "org-other" },
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });

      const multiSpace = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: { ...BASE_SCOPE, spaceIds: ["plant-a", "plant-b"] },
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("A")],
        facts: [makeOrderFact("A", 120, 4, 450, 130)],
      });
      await expect(
        service.getSnapshot({
          snapshotId: multiSpace.snapshotId,
          scope: memberScope,
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });
    });
  });

  describe("organization inspection deduplication and verification closure", () => {
    it("prevents duplicate findings in the same cycle and requires passing evidence from a newer snapshot to resolve", async () => {
      const { service } = createDeterministicService();
      const roster = ["A", "B", "C", "D"].map((id) => makeOrderObject(id));
      const orderA = makeOrderFact("A", 120, 4, 450, 130);
      const orderB = makeOrderFact("B", 80, 2, 160, 80);
      const orderC = makeOrderFact("C", 50, 4, 220, 45);
      const orderDMissing = makeOrderFact("D", 50, 4, null, 60, { version: 1 });
      const orderDBackfilled = makeOrderFact("D", 50, 4, 200, 60, {
        version: 2,
        importedAt: BACKFILLED_AT,
      });
      const orderAReplenished = makeOrderFact("A", 120, 4, 480, 130, {
        version: 2,
        importedAt: REPLENISHED_AT,
      });
      const orderARecurred = makeOrderFact("A", 120, 4, 420, 130, {
        version: 3,
        importedAt: RECURRENCE_AT,
      });

      const run1 = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderA, orderB, orderC, orderDMissing],
      });
      expect(run1.createdFindings).toHaveLength(3);
      const findingA = run1.findings.find(
        (item) => item.risk.objectId === "A" && item.risk.rule === "material_shortage",
      )!;
      const findingD = run1.findings.find(
        (item) => item.risk.objectId === "D" && item.risk.rule === "missing_data",
      )!;
      expect(findingA.cycle).toBe(1);
      expect(findingA.evidence).toHaveLength(1);

      await service.transitionFindingStatus({
        findingKey: findingD.key,
        scope: BASE_SCOPE,
        status: "pending_review",
      });

      const run2 = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: BACKFILLED_AT,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderDBackfilled],
        incremental: true,
        verifyFindingKeys: [findingD.key],
      });
      expect(run2.createdFindings).toEqual([]);
      expect(run2.verifiedFindings).toHaveLength(1);
      expect(run2.verifiedFindings[0]).toMatchObject({
        key: findingD.key,
        status: "resolved",
      });

      const updatedFindingA = run2.findings.find((item) => item.key === findingA.key)!;
      expect(updatedFindingA.status).toBe("assigned");
      expect(updatedFindingA.evidence).toHaveLength(2);

      await expect(
        service.transitionFindingStatus({
          findingKey: findingA.key,
          scope: BASE_SCOPE,
          status: "resolved" as unknown as "pending_review",
        }),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "RECHECK_REQUIRED" });

      await expect(
        service.verifyFinding({
          findingKey: findingA.key,
          snapshotId: run2.snapshotId,
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "RECHECK_REQUIRED" });

      await service.transitionFindingStatus({
        findingKey: findingA.key,
        scope: BASE_SCOPE,
        status: "pending_review",
      });

      await expect(
        service.verifyFinding({
          findingKey: findingA.key,
          snapshotId: run2.snapshotId,
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "RECHECK_REQUIRED" });

      const disconnectedSnapshot = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: REPLENISHED_AT,
        timeZone: "Asia/Shanghai",
        connected: false,
        roster,
        facts: [orderAReplenished],
      });
      await expect(
        service.verifyFinding({
          findingKey: findingA.key,
          snapshotId: disconnectedSnapshot.snapshotId,
          scope: BASE_SCOPE,
        }),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "RECHECK_REQUIRED" });

      const run3 = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: REPLENISHED_AT,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderAReplenished],
        incremental: true,
      });
      expect(run3.createdFindings).toEqual([]);

      const closedA = await service.verifyFinding({
        findingKey: findingA.key,
        snapshotId: run3.snapshotId,
        scope: BASE_SCOPE,
      });
      expect(closedA.status).toBe("resolved");
      expect(closedA.evidence.at(-1)).toMatchObject({
        revision: run3.snapshot.revision,
        version: 2,
        value: 0,
      });

      const run4 = await service.runOrganizationInspection({
        source: "manufacturing",
        scope: BASE_SCOPE,
        asOf: AS_OF,
        calculatedAt: RECURRENCE_AT,
        timeZone: "Asia/Shanghai",
        roster,
        facts: [orderARecurred],
        incremental: true,
      });
      expect(run4.createdFindings).toHaveLength(1);
      expect(run4.createdFindings[0]).toMatchObject({
        cycle: 2,
        risk: expect.objectContaining({ objectId: "A", rule: "material_shortage", value: 60 }),
      });

      await expect(
        service.runOrganizationInspection({
          source: "manufacturing",
          scope: { ...BASE_SCOPE, canDrill: false },
          asOf: AS_OF,
          timeZone: "Asia/Shanghai",
          roster,
          facts: [orderA],
        }),
      ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "FORBIDDEN" });
    });
  });

  describe("offline synthetic example generator and isolation", () => {
    it("generates offline manufacturing and multi-industry examples tagged exampleOnly without polluting real data", async () => {
      const { service } = createDeterministicService();

      const manufacturingDemo = service.generateSyntheticExample({
        source: "manufacturing",
        scope: BASE_SCOPE,
      });
      expect(manufacturingDemo.exampleOnly).toBe(true);
      expect(manufacturingDemo.before.exampleOnly).toBe(true);
      expect(manufacturingDemo.after.exampleOnly).toBe(true);
      expect(findCard(manufacturingDemo.before, "schedule_rate")).toMatchObject({
        numerator: 237,
        denominator: 250,
      });
      expect(findCard(manufacturingDemo.before, "coverage")).toMatchObject({
        numerator: 3,
        denominator: 4,
        value: 0.75,
      });
      expect(findCard(manufacturingDemo.after, "coverage")).toMatchObject({
        numerator: 4,
        denominator: 4,
        value: 1,
      });
      expect(findCard(manufacturingDemo.after, "net_revenue")).toMatchObject({
        status: "not_connected",
        value: null,
      });
      expect(
        manufacturingDemo.comparison.cards.find((card) => card.key === "limited_order_rate"),
      ).toMatchObject({
        numeratorDelta: 0,
        denominatorDelta: 1,
        causes: ["data_backfill"],
        conclusive: false,
      });
      expect(manufacturingDemo.initialFindings).toHaveLength(3);
      expect(manufacturingDemo.afterFindings).toHaveLength(3);

      const allSources: InspectionSource[] = [
        "manufacturing",
        "ticket",
        "service",
        "commitment",
        "finance",
      ];
      for (const source of allSources) {
        const demo = generateSyntheticInspectionExample({ source });
        expect(demo.exampleOnly).toBe(true);
        expect(demo.before.exampleOnly).toBe(true);
        expect(demo.after.exampleOnly).toBe(true);
        expect(demo.comparison.source).toBe(source);
      }

      const storedDemo = await service.runOrganizationInspection({
        source: "manufacturing",
        exampleOnly: true,
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("A", { exampleOnly: true })],
        facts: [makeOrderFact("A", 120, 4, 450, 130, { exampleOnly: true })],
      });
      expect(storedDemo.snapshot.exampleOnly).toBe(true);
      expect(storedDemo.createdFindings).toHaveLength(1);

      const realSnapshot = await service.computeAndStoreSnapshot({
        source: "manufacturing",
        exampleOnly: false,
        scope: BASE_SCOPE,
        asOf: AS_OF,
        timeZone: "Asia/Shanghai",
        roster: [makeOrderObject("B")],
        facts: [makeOrderFact("B", 80, 2, 160, 80)],
      });
      expect(realSnapshot.snapshot.revision).toBe(1);
      expect(realSnapshot.previousSnapshotId).toBeNull();
      expect(realSnapshot.comparison).toBeNull();
      expect(await service.listSnapshots({ scope: BASE_SCOPE, exampleOnly: false })).toHaveLength(
        1,
      );
      expect(await service.listFindings({ scope: BASE_SCOPE, exampleOnly: false })).toEqual([]);
      expect(await service.listFindings({ scope: BASE_SCOPE, exampleOnly: true })).toHaveLength(1);
    });
  });
});
