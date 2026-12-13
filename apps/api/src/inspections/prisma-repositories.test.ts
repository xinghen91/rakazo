import type { Actor } from "@rakazo/contracts";
import type { InspectionFact, InspectionObject, InspectionScope } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { RouterContext } from "../routes/context.js";
import { createInspectionService } from "./inspection-service.js";
import {
  createPrismaInspectionRepository,
  createPrismaRemediationRepository,
} from "./prisma-repositories.js";
import { inspectionRemediationRoutes } from "./remediation-routes.js";
import { createRemediationService } from "./remediation-service.js";
import { inspectionRoutes } from "./routes.js";

type SnapshotTableRow = {
  id: string;
  organizationId: string;
  spaceId: string | null;
  record: unknown;
  createdAt: Date;
};

type FactTableRow = {
  snapshotId: string;
  organizationId: string;
  spaceId: string | null;
  facts: unknown;
};

type FindingTableRow = {
  id: string;
  organizationId: string;
  key: string;
  spaceId: string | null;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
};

type RemediationTableRow = {
  id: string;
  organizationId: string;
  kind: string;
  spaceId: string | null;
  dedupeKey: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
};

function createFakePersistencePrisma() {
  const snapshots = new Map<string, SnapshotTableRow>();
  const facts = new Map<string, FactTableRow>();
  const findings = new Map<string, FindingTableRow>();
  const remediations = new Map<string, RemediationTableRow>();
  let tick = Date.parse("2026-12-13T00:00:00.000Z");
  const nextDate = () => {
    tick += 1000;
    return new Date(tick);
  };

  const findingKey = (organizationId: string, key: string) => JSON.stringify([organizationId, key]);
  const remediationKey = (organizationId: string, kind: string, dedupeKey: string) =>
    JSON.stringify([organizationId, kind, dedupeKey]);

  const prisma = {
    inspectionSnapshot: {
      async findUnique(args: { where: { id: string } }) {
        const row = snapshots.get(args.where.id);
        return row ? structuredClone(row) : null;
      },
      async findMany(args: {
        where: { organizationId: string };
        orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
      }) {
        const rows = [...snapshots.values()].filter(
          (row) => row.organizationId === args.where.organizationId,
        );
        if (args.orderBy?.length) {
          rows.sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.id.localeCompare(right.id),
          );
        }
        return rows.map((row) => structuredClone(row));
      },
      async upsert(args: {
        where: { id: string };
        create: SnapshotTableRow;
        update: Omit<SnapshotTableRow, "id">;
      }) {
        const existing = snapshots.get(args.where.id);
        const row: SnapshotTableRow = existing
          ? { ...existing, ...structuredClone(args.update) }
          : structuredClone(args.create);
        snapshots.set(args.where.id, row);
        return structuredClone(row);
      },
    },
    inspectionFact: {
      async findMany(args: { where: { organizationId: string; snapshotId?: { in: string[] } } }) {
        const allowed = args.where.snapshotId ? new Set(args.where.snapshotId.in) : null;
        return [...facts.values()]
          .filter(
            (row) =>
              row.organizationId === args.where.organizationId &&
              (!allowed || allowed.has(row.snapshotId)),
          )
          .map((row) => structuredClone(row));
      },
      async upsert(args: {
        where: { snapshotId: string };
        create: FactTableRow;
        update: Omit<FactTableRow, "snapshotId">;
      }) {
        if (!snapshots.has(args.where.snapshotId)) {
          throw new Error(
            `FK violation: inspection_facts.snapshotId (${args.where.snapshotId}) must reference inspection_snapshots.id`,
          );
        }
        const existing = facts.get(args.where.snapshotId);
        const row: FactTableRow = existing
          ? { ...existing, ...structuredClone(args.update) }
          : structuredClone(args.create);
        facts.set(args.where.snapshotId, row);
        return structuredClone(row);
      },
    },
    inspectionFinding: {
      async findUnique(args: {
        where: { organizationId_key: { organizationId: string; key: string } };
      }) {
        const { organizationId, key } = args.where.organizationId_key;
        const row = findings.get(findingKey(organizationId, key));
        return row ? structuredClone(row) : null;
      },
      async findMany(args: { where: { organizationId: string; spaceId?: { in: string[] } } }) {
        const allowed = args.where.spaceId ? new Set(args.where.spaceId.in) : null;
        return [...findings.values()]
          .filter(
            (row) =>
              row.organizationId === args.where.organizationId &&
              (!allowed || (row.spaceId !== null && allowed.has(row.spaceId))),
          )
          .map((row) => structuredClone(row));
      },
      async upsert(args: {
        where: { organizationId_key: { organizationId: string; key: string } };
        create: {
          id: string;
          organizationId: string;
          key: string;
          spaceId: string | null;
          record: unknown;
        };
        update: { spaceId: string | null; record: unknown };
      }) {
        const { organizationId, key } = args.where.organizationId_key;
        const composite = findingKey(organizationId, key);
        const existing = findings.get(composite);
        const now = nextDate();
        const row: FindingTableRow = existing
          ? {
              ...existing,
              spaceId: args.update.spaceId,
              record: structuredClone(args.update.record),
              updatedAt: now,
            }
          : {
              ...structuredClone(args.create),
              createdAt: now,
              updatedAt: now,
            };
        findings.set(composite, row);
        return structuredClone(row);
      },
    },
    remediationRecord: {
      async findUnique(args: {
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: string;
            kind: string;
            dedupeKey: string;
          };
        };
      }) {
        const { organizationId, kind, dedupeKey } = args.where.organizationId_kind_dedupeKey;
        const row = remediations.get(remediationKey(organizationId, kind, dedupeKey));
        return row ? structuredClone(row) : null;
      },
      async findFirst(args: { where: { kind: string; dedupeKey: string }; select?: { id: true } }) {
        for (const row of remediations.values()) {
          if (row.kind === args.where.kind && row.dedupeKey === args.where.dedupeKey) {
            return args.select ? { id: row.id } : structuredClone(row);
          }
        }
        return null;
      },
      async findMany(args: {
        where: { organizationId?: string; kind: string; spaceId?: { in: string[] } };
        orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
      }) {
        const allowed = args.where.spaceId ? new Set(args.where.spaceId.in) : null;
        const rows = [...remediations.values()].filter(
          (row) =>
            row.kind === args.where.kind &&
            (!args.where.organizationId || row.organizationId === args.where.organizationId) &&
            (!allowed || (row.spaceId !== null && allowed.has(row.spaceId))),
        );
        if (args.orderBy?.length) {
          rows.sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime() ||
              left.id.localeCompare(right.id),
          );
        }
        return rows.map((row) => structuredClone(row));
      },
      async upsert(args: {
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: string;
            kind: string;
            dedupeKey: string;
          };
        };
        create: {
          id: string;
          organizationId: string;
          kind: string;
          spaceId: string | null;
          dedupeKey: string;
          record: unknown;
        };
        update: { spaceId: string | null; record: unknown };
      }) {
        const { organizationId, kind, dedupeKey } = args.where.organizationId_kind_dedupeKey;
        const composite = remediationKey(organizationId, kind, dedupeKey);
        const existing = remediations.get(composite);
        const now = nextDate();
        const row: RemediationTableRow = existing
          ? {
              ...existing,
              spaceId: args.update.spaceId,
              record: structuredClone(args.update.record),
              updatedAt: now,
            }
          : {
              ...structuredClone(args.create),
              createdAt: now,
              updatedAt: now,
            };
        remediations.set(composite, row);
        return structuredClone(row);
      },
    },
  };

  return { prisma, tables: { snapshots, facts, findings, remediations } };
}

const SCOPE: InspectionScope = {
  organizationId: "org-1",
  spaceIds: ["space-a"],
  revision: 1,
  canDrill: true,
};

function makeOrderObject(objectId: string, spaceId = "space-a"): InspectionObject {
  return {
    organizationId: "org-1",
    spaceId,
    objectId,
    ownerId: "owner-1",
  };
}

function makeOrderFact(
  objectId: string,
  qty: number,
  perUnit: number,
  stock: number | null,
  capacity: number,
  version = 1,
  importedAt?: string,
  spaceId = "space-a",
): InspectionFact {
  return {
    ...makeOrderObject(objectId, spaceId),
    version,
    occurredAt: "2026-12-11T00:00:00+08:00",
    importedAt,
    evidenceRef: `order-${objectId}-v${version}`,
    fields: { qty, perUnit, stock, capacity, unit: "件" },
  };
}

describe("createPrismaInspectionRepository & createPrismaRemediationRepository", () => {
  it("persists snapshots and facts so a rebuilt repository instance can read back and incrementally recompute", async () => {
    const { prisma, tables } = createFakePersistencePrisma();
    const roster = ["A", "B", "C", "D"].map((id) => makeOrderObject(id));

    // Instance 1 writes snapshot v1 + facts (order D missing stock)
    const serviceV1 = createInspectionService({
      repository: createPrismaInspectionRepository(prisma),
      createId: () => "snap-v1",
      now: () => "2026-12-12T12:00:00.000Z",
    });
    const run1 = await serviceV1.runOrganizationInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:00:00+08:00",
      timeZone: "Asia/Shanghai",
      roster,
      facts: [
        makeOrderFact("A", 120, 4, 450, 130, 1),
        makeOrderFact("B", 80, 2, 160, 80, 1),
        makeOrderFact("C", 50, 4, 220, 45, 1),
        makeOrderFact("D", 50, 4, null, 60, 1),
      ],
    });
    expect(run1.snapshotId).toBe("snap-v1");
    expect(run1.snapshot.revision).toBe(1);
    expect(tables.snapshots.size).toBe(1);
    expect(tables.facts.size).toBe(1);

    // Instance 2 (simulating process restart) reads back v1 and runs incremental v2 recomputation
    const rebuiltRepo = createPrismaInspectionRepository(prisma);
    const serviceV2 = createInspectionService({
      repository: rebuiltRepo,
      createId: () => "snap-v2",
      now: () => "2026-12-12T13:00:00.000Z",
    });
    const readV1 = await serviceV2.getSnapshot({ snapshotId: "snap-v1", scope: SCOPE });
    expect(readV1.snapshot.revision).toBe(1);
    expect(readV1.snapshot.cards.find((c) => c.key === "coverage")?.value).toBe(0.75);

    const run2 = await serviceV2.runOrganizationInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:00:00+08:00",
      calculatedAt: "2026-12-12T13:00:00+08:00",
      timeZone: "Asia/Shanghai",
      roster,
      facts: [makeOrderFact("D", 50, 4, 200, 60, 2, "2026-12-12T13:00:00+08:00")],
      incremental: true,
      compareWithPrevious: true,
    });
    expect(run2.snapshotId).toBe("snap-v2");
    expect(run2.snapshot.revision).toBe(2);
    expect(run2.previousSnapshotId).toBe("snap-v1");
    expect(run2.snapshot.cards.find((c) => c.key === "coverage")?.value).toBe(1);
    expect(run2.snapshot.cards.find((c) => c.key === "limited_order_rate")?.numerator).toBe(2);
    expect(run2.comparison?.beforeRevision).toBe(1);
    expect(run2.comparison?.afterRevision).toBe(2);

    const listed = await serviceV2.listSnapshots({
      scope: SCOPE,
      source: "manufacturing",
      exampleOnly: false,
    });
    expect(listed.map((item) => item.id)).toEqual(["snap-v2", "snap-v1"]);
    // Each snapshot has its own FK-linked fact row, and repeated saveFacts for the same snapshotId is idempotent
    expect(tables.facts.size).toBe(2);
    await rebuiltRepo.saveFacts(
      {
        organizationId: "org-1",
        source: "manufacturing",
        exampleOnly: false,
        spaceIds: ["space-a"],
        snapshotId: "snap-v2",
      },
      [makeOrderFact("D", 50, 4, 200, 60, 2, "2026-12-12T13:00:00+08:00")],
    );
    expect(tables.facts.size).toBe(2);
  });

  it("keeps findings idempotent by (organizationId, key) and filters cleanly across spaces", async () => {
    const { prisma, tables } = createFakePersistencePrisma();
    const repo = createPrismaInspectionRepository(prisma);
    const service = createInspectionService({
      repository: repo,
      now: () => "2026-12-12T12:00:00.000Z",
    });

    const first = await service.runOrganizationInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:00:00+08:00",
      timeZone: "Asia/Shanghai",
      roster: [makeOrderObject("A")],
      facts: [makeOrderFact("A", 120, 4, 450, 130, 1)],
    });
    expect(first.findings).toHaveLength(1);
    const countAfterFirst = tables.findings.size;

    // Running again with the same shortage upserts the exact same finding key without duplicating rows
    const second = await service.runOrganizationInspection({
      source: "manufacturing",
      scope: SCOPE,
      asOf: "2026-12-12T12:30:00+08:00",
      timeZone: "Asia/Shanghai",
      roster: [makeOrderObject("A")],
      facts: [makeOrderFact("A", 120, 4, 450, 130, 2, "2026-12-12T12:30:00+08:00")],
    });
    expect(second.createdFindings).toHaveLength(0);
    expect(tables.findings.size).toBe(countAfterFirst);

    // Fresh repository instance reads back the updated finding with 2 evidence points
    const reloaded = await createPrismaInspectionRepository(prisma).getFindingByKey({
      organizationId: "org-1",
      key: first.findings[0]!.key,
    });
    expect(reloaded?.evidence).toHaveLength(2);

    const spaceBFindings = await createPrismaInspectionRepository(prisma).listFindings({
      organizationId: "org-1",
      exampleOnly: false,
      spaceIds: ["space-b"],
    });
    expect(spaceBFindings).toEqual([]);
  });

  it("keeps remediation cases idempotent and deduplicates notifications across repository restarts", async () => {
    const { prisma, tables } = createFakePersistencePrisma();
    const notifySpy = vi.fn(async () => {});
    let seq = 0;
    const createTicket = vi.fn(async () => ({ ticketId: `tkt-${++seq}` }));

    const buildServices = () => {
      const inspectionRepo = createPrismaInspectionRepository(prisma);
      const remediationRepo = createPrismaRemediationRepository(prisma);
      const inspectionService = createInspectionService({
        repository: inspectionRepo,
        now: () => "2026-12-12T12:00:00.000Z",
      });
      const remediationService = createRemediationService({
        repository: remediationRepo,
        inspectionService,
        createTicket,
        notify: notifySpy,
        now: () => "2026-12-12T12:00:00.000Z",
      });
      return { remediationRepo, remediationService };
    };

    const firstRuntime = buildServices();
    const source = await firstRuntime.remediationService.registerBusinessSource({
      id: "src-mfg-1",
      organizationId: "org-1",
      spaceIds: ["space-a"],
      source: "manufacturing",
      name: "ERP 齐套只读源",
      connectorKind: "erp_ledger",
      credentialRef: "vault-ref:erp-mfg-ro",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      ownerId: "owner-1",
    });

    const trigger1 = await firstRuntime.remediationService.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "event",
      asOf: "2026-12-12T12:00:00+08:00",
      rawFacts: [makeOrderFact("A", 120, 4, 450, 130, 1)],
      roster: [makeOrderObject("A")],
      policy: { fallbackOwnerId: "owner-1", escalationOwnerId: "owner-1", slaMinutes: 240 },
    });
    expect(trigger1.createdCases).toHaveLength(1);
    expect(trigger1.notificationsSent).toHaveLength(1);
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledTimes(1);

    // Rebuild repository & service instances to simulate process restart, then trigger again for the same risk
    const restartedRuntime = buildServices();
    const trigger2 = await restartedRuntime.remediationService.triggerInspection({
      sourceId: source.id,
      scope: SCOPE,
      trigger: "calendar",
      asOf: "2026-12-12T12:30:00+08:00",
      rawFacts: [makeOrderFact("A", 120, 4, 450, 130, 2, "2026-12-12T12:30:00+08:00")],
      roster: [makeOrderObject("A")],
      policy: { fallbackOwnerId: "owner-1", escalationOwnerId: "owner-1", slaMinutes: 240 },
    });
    expect(trigger2.createdCases).toHaveLength(0);
    expect(trigger2.updatedCases).toHaveLength(1);
    expect(trigger2.updatedCases[0]?.id).toBe(trigger1.createdCases[0]?.id);
    expect(trigger2.updatedCases[0]?.rechecks).toHaveLength(2);
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledTimes(1);

    // Direct dedupeKey check on notification records
    const notificationKey = trigger1.notificationsSent[0]!.dedupeKey;
    expect(await restartedRuntime.remediationRepo.hasNotification(notificationKey)).toBe(true);
    await restartedRuntime.remediationRepo.recordNotification(
      notificationKey,
      trigger1.notificationsSent[0]!,
    );
    const allNotifications = await restartedRuntime.remediationRepo.listNotifications();
    expect(allNotifications).toHaveLength(1);

    // Verify persisted rows in remediation_records: 1 source + 1 case + 1 notification = 3 rows
    expect(tables.remediations.size).toBe(3);
  });

  it("shares the same prisma persistence between inspectionRoutes and inspectionRemediationRoutes", async () => {
    const { prisma: persistence } = createFakePersistencePrisma();
    const fullPrisma = {
      ...persistence,
      space: {
        async findUnique(args: { where: { id: string } }) {
          return args.where.id === "space-a"
            ? { id: "space-a", organizationId: "org-1", deletingAt: null }
            : null;
        },
      },
      member: {
        async findFirst() {
          return { role: "owner" };
        },
      },
      spaceMember: {
        async findMany() {
          return [{ spaceId: "space-a", role: "owner" }];
        },
      },
    };

    const stub = () => ({
      handler: <I, O>(fn: (args: { context: { actor: Actor }; input: I }) => Promise<O> | O) => fn,
    });
    const ctx = {
      deps: { prisma: fullPrisma },
      authed: {
        inspections: {
          suggestMetrics: stub(),
          run: stub(),
          listSnapshots: stub(),
          getSnapshot: stub(),
          drillMetric: stub(),
          listFindings: stub(),
          transitionFinding: stub(),
          verifyFinding: stub(),
        },
        inspectionRemediation: {
          registerSource: stub(),
          revokeSource: stub(),
          listSources: stub(),
          triggerInspection: stub(),
          backfillSource: stub(),
          checkEscalations: stub(),
          listCases: stub(),
          handoffCase: stub(),
          submitRemediation: stub(),
          verifyAndCloseCase: stub(),
          listProposals: stub(),
          generateProposals: stub(),
        },
      },
    } as unknown as RouterContext;

    const o1 = inspectionRoutes(ctx);
    const o2 = inspectionRemediationRoutes(ctx);
    const owner: Actor = {
      userId: "owner-1",
      spaceId: "space-a",
      email: "owner@example.test",
      isDeploymentOwner: false,
    };

    const source = await (
      o2.inspectionRemediation.registerSource as unknown as (args: {
        context: { actor: Actor };
        input: unknown;
      }) => Promise<{ id: string }>
    )({
      context: { actor: owner },
      input: {
        spaceIds: ["space-a"],
        source: "manufacturing",
        name: "共享 ERP 源",
        connectorKind: "erp_ledger",
        credentialRef: "vault-ref:shared-erp",
        allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      },
    });

    const triggered = await (
      o2.inspectionRemediation.triggerInspection as unknown as (args: {
        context: { actor: Actor };
        input: unknown;
      }) => Promise<{ snapshotId: string }>
    )({
      context: { actor: owner },
      input: {
        sourceId: source.id,
        spaceIds: ["space-a"],
        trigger: "event",
        useSyntheticDemo: true,
      },
    });

    // O1 routes read back the snapshot produced by O2 routes via the shared prisma instance
    const fetched = await (
      o1.inspections.getSnapshot as unknown as (args: {
        context: { actor: Actor };
        input: unknown;
      }) => Promise<{ id: string; snapshot: { source: string } }>
    )({
      context: { actor: owner },
      input: { spaceIds: ["space-a"], snapshotId: triggered.snapshotId },
    });
    expect(fetched.id).toBe(triggered.snapshotId);
    expect(fetched.snapshot.source).toBe("manufacturing");
  });

  it("resolves Prisma delegates lazily and throws clearly when persistence delegates are absent", async () => {
    const inspectionRepo = createPrismaInspectionRepository({});
    const remediationRepo = createPrismaRemediationRepository({});

    await expect(inspectionRepo.getSnapshotById("snap-1")).rejects.toThrow(
      /missing inspection persistence delegates/i,
    );
    await expect(remediationRepo.hasNotification("notify:1")).rejects.toThrow(
      /missing remediation persistence delegate/i,
    );
  });
});
