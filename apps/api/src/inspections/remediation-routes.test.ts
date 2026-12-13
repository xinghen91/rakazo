import type { Actor, RpcInput, RpcOutput } from "@rakazo/contracts";
import { InspectionError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterContext } from "../routes/context.js";
import { createInMemoryInspectionRepository } from "./inspection-service.js";
import {
  createPrismaRemediationTicketFactory,
  inspectionRemediationRoutes,
} from "./remediation-routes.js";
import { createInMemoryRemediationRepository } from "./remediation-service.js";

type SpaceRow = { id: string; organizationId: string; deletingAt: Date | null };
type OrgMemberRow = { organizationId: string; userId: string; role: string };
type SpaceMemberRow = { organizationId: string; spaceId: string; userId: string; role: string };

interface AuthFixture {
  spaces: SpaceRow[];
  members: OrgMemberRow[];
  spaceMembers: SpaceMemberRow[];
}

function makeActor(userId: string, spaceId: string): Actor {
  return {
    userId,
    spaceId,
    email: `${userId}@example.com`,
    isDeploymentOwner: false,
  };
}

function createFakePrisma(fixture: AuthFixture) {
  return {
    space: {
      async findUnique(args: { where: { id: string } }) {
        return fixture.spaces.find((row) => row.id === args.where.id) ?? null;
      },
    },
    member: {
      async findFirst(args: { where: { organizationId: string; userId: string } }) {
        const hit = fixture.members.find(
          (row) =>
            row.organizationId === args.where.organizationId && row.userId === args.where.userId,
        );
        return hit ? { role: hit.role } : null;
      },
    },
    spaceMember: {
      async findMany(args: {
        where: { organizationId: string; userId: string; space?: { deletingAt: null } };
      }) {
        const liveSpaces = new Set(
          fixture.spaces.filter((space) => space.deletingAt === null).map((space) => space.id),
        );
        return fixture.spaceMembers
          .filter(
            (row) =>
              row.organizationId === args.where.organizationId &&
              row.userId === args.where.userId &&
              (!args.where.space || liveSpaces.has(row.spaceId)),
          )
          .map((row) => ({ spaceId: row.spaceId, role: row.role }));
      },
    },
  };
}

type HandlerFn<Input, Output> = (options: {
  context: { actor: Actor };
  input: Input;
}) => Promise<Output> | Output;

function createProcedureStub() {
  return {
    handler: <Input, Output>(fn: HandlerFn<Input, Output>) => fn,
  };
}

function mountRoutes(
  fixture: AuthFixture,
  options?: Parameters<typeof inspectionRemediationRoutes>[1],
) {
  const ctx = {
    deps: { prisma: createFakePrisma(fixture) },
    authed: {
      inspectionRemediation: {
        registerSource: createProcedureStub(),
        revokeSource: createProcedureStub(),
        listSources: createProcedureStub(),
        triggerInspection: createProcedureStub(),
        backfillSource: createProcedureStub(),
        checkEscalations: createProcedureStub(),
        listCases: createProcedureStub(),
        handoffCase: createProcedureStub(),
        submitRemediation: createProcedureStub(),
        verifyAndCloseCase: createProcedureStub(),
        listProposals: createProcedureStub(),
        generateProposals: createProcedureStub(),
      },
    },
  } as unknown as RouterContext;

  const mounted = inspectionRemediationRoutes(ctx, {
    repository: createInMemoryRemediationRepository(),
    inspectionRepository: createInMemoryInspectionRepository(),
    ...options,
  });

  type ProcedureName = keyof typeof mounted.inspectionRemediation;
  type Bound<K extends ProcedureName> = (
    actor: Actor,
    input: RpcInput<`inspectionRemediation/${K}`>,
  ) => Promise<RpcOutput<`inspectionRemediation/${K}`>>;

  const call = <K extends ProcedureName>(name: K) => {
    const fn = mounted.inspectionRemediation[name] as unknown as HandlerFn<unknown, unknown>;
    return ((actor: Actor, input: unknown) =>
      Promise.resolve(fn({ context: { actor }, input }))) as Bound<K>;
  };

  return {
    registerSource: call("registerSource"),
    revokeSource: call("revokeSource"),
    listSources: call("listSources"),
    triggerInspection: call("triggerInspection"),
    backfillSource: call("backfillSource"),
    checkEscalations: call("checkEscalations"),
    listCases: call("listCases"),
    handoffCase: call("handoffCase"),
    submitRemediation: call("submitRemediation"),
    verifyAndCloseCase: call("verifyAndCloseCase"),
    listProposals: call("listProposals"),
    generateProposals: call("generateProposals"),
  };
}

function baseFixture(): AuthFixture {
  return {
    spaces: [
      { id: "space-a", organizationId: "org-1", deletingAt: null },
      { id: "space-b", organizationId: "org-1", deletingAt: null },
      { id: "space-other-org", organizationId: "org-2", deletingAt: null },
    ],
    members: [
      { organizationId: "org-1", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", userId: "reviewer-2", role: "admin" },
      { organizationId: "org-1", userId: "member-1", role: "member" },
      { organizationId: "org-1", userId: "member-2", role: "member" },
      { organizationId: "org-1", userId: "guest-1", role: "guest" },
      { organizationId: "org-2", userId: "outsider", role: "owner" },
    ],
    spaceMembers: [
      { organizationId: "org-1", spaceId: "space-a", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", spaceId: "space-b", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", spaceId: "space-a", userId: "reviewer-2", role: "admin" },
      { organizationId: "org-1", spaceId: "space-a", userId: "member-1", role: "member" },
      { organizationId: "org-1", spaceId: "space-a", userId: "member-2", role: "member" },
      { organizationId: "org-1", spaceId: "space-a", userId: "guest-1", role: "member" },
      { organizationId: "org-2", spaceId: "space-other-org", userId: "outsider", role: "owner" },
    ],
  };
}

describe("inspectionRemediationRoutes", () => {
  it("supports end-to-end synthetic demo: register -> deduped inspections -> backfill -> escalate -> handoff -> submit -> verify & close -> proposals", async () => {
    let tick = 0;
    const api = mountRoutes(baseFixture(), {
      now: () => `2026-12-13T08:${String(++tick).padStart(2, "0")}:00.000Z`,
    });
    const owner = makeActor("owner-1", "space-a");
    const member = makeActor("member-1", "space-a");
    const reviewer = makeActor("reviewer-2", "space-a");

    const registered = await api.registerSource(owner, {
      source: "manufacturing",
      name: "ERP Allocation ReadOnly",
      connectorKind: "erp_ledger",
      credentialRef: "vault://org-1/erp-ro",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
      timeZone: "Asia/Shanghai",
      backfillSupported: true,
    });
    expect(registered.status).toBe("active");
    expect(registered.organizationId).toBe("org-1");
    expect(registered.spaceIds).toEqual(["space-a"]);

    const listedSources = await api.listSources(member, { source: "manufacturing" });
    expect(listedSources.items.map((item) => item.id)).toEqual([registered.id]);

    // First event-triggered inspection creates deduplicated remediation cases & draft proposal for recurring shortage.
    const firstRun = await api.triggerInspection(owner, {
      sourceId: registered.id,
      trigger: "event",
      useSyntheticDemo: true,
      asOf: "2026-12-13T08:10:00.000Z",
      policy: {
        fallbackOwnerId: "owner-1",
        escalationOwnerId: "reviewer-2",
        escalationStepMinutes: 30,
        slaHours: 1,
      },
    });
    expect(firstRun.findingsCount).toBeGreaterThanOrEqual(4);
    expect(firstRun.createdCases.length).toBe(firstRun.findingsCount);
    expect(firstRun.updatedCases).toEqual([]);
    expect(firstRun.memorySync.status).toBe("disabled");
    expect(firstRun.generatedProposals.length).toBeGreaterThanOrEqual(1);
    expect(firstRun.generatedProposals[0]).toMatchObject({
      status: "draft",
      autoActivated: false,
      requiresHumanReview: true,
      findingKind: "material_shortage",
    });

    // Second calendar-triggered inspection for the same open risks must not create duplicate tickets.
    const secondRun = await api.triggerInspection(owner, {
      sourceId: registered.id,
      trigger: "calendar",
      useSyntheticDemo: true,
      asOf: "2026-12-13T08:20:00.000Z",
      policy: {
        fallbackOwnerId: "owner-1",
        escalationOwnerId: "reviewer-2",
        slaHours: 1,
      },
    });
    expect(secondRun.createdCases).toEqual([]);
    expect(secondRun.updatedCases.length).toBe(firstRun.createdCases.length);
    expect(secondRun.updatedCases[0]?.rechecks.length).toBe(2);

    // Historical window backfill filters out-of-window synthetic facts and keeps tickets deduplicated.
    const backfilled = await api.backfillSource(owner, {
      sourceId: registered.id,
      window: {
        start: "2026-12-13T06:00:00.000Z",
        end: "2026-12-13T08:30:00.000Z",
      },
      useSyntheticDemo: true,
      asOf: "2026-12-13T08:30:00.000Z",
    });
    expect(backfilled.filteredOutOfWindow).toBe(1);
    expect(backfilled.createdCases).toEqual([]);

    // Escalate overdue cases once SLA (1h) passes.
    const escalated = await api.checkEscalations(owner, {
      escalationOwnerId: "reviewer-2",
      escalationStepMinutes: 30,
      now: "2026-12-13T10:30:00.000Z",
    });
    expect(escalated.escalatedCases.length).toBe(firstRun.createdCases.length);
    expect(escalated.notificationsSent[0]?.kind).toBe("remediation_escalated");

    const targetCase = firstRun.createdCases.find(
      (item) =>
        item.fingerprintParts.entityKey === "A" &&
        item.fingerprintParts.findingKind === "material_shortage",
    )!;
    expect(targetCase).toBeTruthy();

    // Handoff case to regular member with audit trail.
    const handedOff = await api.handoffCase(owner, {
      caseId: targetCase.id,
      toOwnerId: "member-1",
      reason: "Assigned to warehouse lead for material replenishment",
    });
    expect(handedOff.updatedCase.ownerId).toBe("member-1");
    expect(handedOff.updatedCase.handoffs).toHaveLength(1);
    expect(handedOff.notificationSent?.kind).toBe("remediation_handoff");

    // Assigned regular member submits remediation evidence.
    const submitted = await api.submitRemediation(member, {
      caseId: targetCase.id,
      summary: "Transferred 50 footpads to line A and updated ERP stock.",
      evidenceRefs: ["erp-transfer-8801"],
      acceptanceNotes: "Stock now exceeds required quantity.",
    });
    expect(submitted.status).toBe("pending_review");
    expect(submitted.submissions).toHaveLength(1);

    // Independent reviewer verifies with synthetic recompute and closes the case.
    const closed = await api.verifyAndCloseCase(reviewer, {
      caseId: targetCase.id,
      useSyntheticRecompute: true,
      maxMetricThreshold: 0,
      requireIndependentReviewer: true,
    });
    expect(closed.closedCase.status).toBe("closed");
    expect(closed.closedCase.closedBy).toBe("reviewer-2");
    expect(closed.resolvedFinding.status).toBe("resolved");
    expect(closed.verificationSnapshotId).toBeTruthy();
    expect(closed.notificationSent?.kind).toBe("remediation_closed");

    // Proposals can be listed and regenerated cleanly as drafts.
    const listedProposals = await api.listProposals(member, {});
    expect(listedProposals.items.length).toBeGreaterThanOrEqual(1);

    const regenerated = await api.generateProposals(owner, { recurrenceThreshold: 2 });
    expect(regenerated.items.every((item) => item.status === "draft" && !item.autoActivated)).toBe(
      true,
    );

    const closedCases = await api.listCases(owner, { status: "closed" });
    expect(closedCases.items.map((item) => item.id)).toEqual([targetCase.id]);
  });

  it("degrades safely when external memory is disconnected and blocks extraction after source revocation", async () => {
    const api = mountRoutes(baseFixture(), {
      externalMemory: {
        async recordInspectionContext() {
          throw new Error("ECONNREFUSED memory-service:8888");
        },
      },
      now: () => "2026-12-13T09:00:00.000Z",
    });
    const owner = makeActor("owner-1", "space-a");
    const reviewer = makeActor("reviewer-2", "space-a");

    const source = await api.registerSource(owner, {
      source: "manufacturing",
      name: "ERP Direct",
      connectorKind: "readonly_db",
      credentialRef: "vault://org-1/erp-db",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
    });

    // Trigger succeeds even when external memory throws ECONNREFUSED.
    const run = await api.triggerInspection(owner, {
      sourceId: source.id,
      trigger: "manual",
      useSyntheticDemo: true,
    });
    expect(run.createdCases.length).toBeGreaterThan(0);
    expect(run.memorySync).toEqual({
      status: "degraded",
      reason: "ECONNREFUSED memory-service:8888",
    });

    // Real non-demo extraction rejects unauthorized fields outside allowedFields.
    await expect(
      api.triggerInspection(owner, {
        sourceId: source.id,
        trigger: "manual",
        useSyntheticDemo: false,
        facts: [
          {
            objectId: "ORD-X",
            version: 1,
            occurredAt: "2026-12-13T08:00:00.000Z",
            evidenceRef: "erp-ord-x",
            fields: {
              qty: 10,
              perUnit: 2,
              stock: 20,
              capacity: 20,
              unit: "把",
              secretSalary: 99999,
            },
          },
        ],
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "FIELD_NOT_AUTHORIZED",
    });

    // Submit & verify/close also succeeds while external memory stays degraded.
    const target = run.createdCases[0]!;
    await api.submitRemediation(owner, {
      caseId: target.id,
      summary: "Fixed shortage.",
      evidenceRefs: ["ev-1"],
    });
    const closed = await api.verifyAndCloseCase(reviewer, {
      caseId: target.id,
      useSyntheticRecompute: true,
    });
    expect(closed.closedCase.status).toBe("closed");
    expect(closed.memorySync.status).toBe("degraded");

    // Revoking source blocks subsequent inspections while keeping historical cases readable.
    const revoked = await api.revokeSource(owner, {
      sourceId: source.id,
      reason: "Decommissioned credentials",
    });
    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedBy).toBe("owner-1");

    await expect(
      api.triggerInspection(owner, {
        sourceId: source.id,
        trigger: "event",
        useSyntheticDemo: true,
      }),
    ).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "SOURCE_REVOKED",
    });

    const historicalCases = await api.listCases(owner, {});
    expect(historicalCases.items.length).toBe(run.createdCases.length);
  });

  it("enforces guest rejection, non-member rejection, space scope checks, and cross-organization isolation", async () => {
    const api = mountRoutes(baseFixture());
    const owner = makeActor("owner-1", "space-a");
    const member1 = makeActor("member-1", "space-a");
    const member2 = makeActor("member-2", "space-a");
    const guest = makeActor("guest-1", "space-a");
    const outsider = makeActor("outsider", "space-other-org");
    const unknown = makeActor("unknown-user", "space-a");

    const sourcePayload = {
      source: "manufacturing" as const,
      name: "ERP ReadOnly",
      connectorKind: "erp_ledger" as const,
      credentialRef: "vault://org-1/erp",
      allowedFields: ["qty", "perUnit", "stock", "capacity", "unit"],
    };

    // Guest is rejected from both reads and writes.
    await expect(api.registerSource(guest, sourcePayload)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(api.listSources(guest, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.listCases(guest, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api.listProposals(guest, {})).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Non-member is rejected.
    await expect(api.listSources(unknown, {})).rejects.toBeInstanceOf(InspectionError);
    await expect(api.listSources(unknown, {})).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Regular member cannot register sources or access unauthorized space-b.
    await expect(api.registerSource(member1, sourcePayload)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(api.listSources(member1, { spaceIds: ["space-b"] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const source = await api.registerSource(owner, sourcePayload);
    const run = await api.triggerInspection(owner, {
      sourceId: source.id,
      trigger: "event",
      useSyntheticDemo: true,
    });
    const firstCase = run.createdCases[0]!;

    // Regular member who is not assigned cannot submit remediation or verify/close.
    await expect(
      api.submitRemediation(member2, {
        caseId: firstCase.id,
        summary: "Unauthorized submit",
        evidenceRefs: ["ev-bad"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      api.verifyAndCloseCase(member1, {
        caseId: firstCase.id,
        useSyntheticRecompute: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Organization 2 cannot see or act on Organization 1 sources, cases, or proposals.
    const org2Sources = await api.listSources(outsider, {});
    expect(org2Sources.items).toEqual([]);
    const org2Cases = await api.listCases(outsider, {});
    expect(org2Cases.items).toEqual([]);
    const org2Proposals = await api.listProposals(outsider, {});
    expect(org2Proposals.items).toEqual([]);

    await expect(
      api.revokeSource(outsider, { sourceId: source.id, reason: "Cross-org attack" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      api.handoffCase(outsider, {
        caseId: firstCase.id,
        toOwnerId: "outsider",
        reason: "Cross-org hijack",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("creates real PostgreSQL tickets with sourceKey stamping and reuses existing tickets across restarts", async () => {
    const tickets = new Map<
      string,
      {
        id: string;
        spaceId: string;
        sourceKey: string | null;
        sourceRef: string | null;
        archivedAt: Date | null;
      }
    >();
    let createdCount = 0;
    const prisma = {
      $transaction: vi.fn(),
      ticket: {
        findFirst: vi.fn(
          async (args: { where: { spaceId: string; sourceKey: string; archivedAt: null } }) => {
            for (const row of tickets.values()) {
              if (
                row.spaceId === args.where.spaceId &&
                row.sourceKey === args.where.sourceKey &&
                row.archivedAt === null
              ) {
                return { id: row.id };
              }
            }
            return null;
          },
        ),
        update: vi.fn(
          async (args: {
            where: { id: string };
            data: { sourceKey: string; sourceRef: string };
          }) => {
            const row = tickets.get(args.where.id);
            if (row) {
              row.sourceKey = args.data.sourceKey;
              row.sourceRef = args.data.sourceRef;
            }
            return row;
          },
        ),
      },
      spaceMember: {
        findFirst: vi.fn(async (args: { where: { spaceId: string; userId?: string } }) => {
          if (args.where.userId === "owner-1") return { userId: "owner-1" };
          if (!args.where.userId) return { userId: "fallback-1" };
          return null;
        }),
      },
    } as unknown as PrismaClient;

    const ticketCreator = vi.fn(async (_deps, input) => {
      createdCount += 1;
      const id = `tkt-real-${createdCount}`;
      tickets.set(id, {
        id,
        spaceId: input.spaceId,
        sourceKey: null,
        sourceRef: null,
        archivedAt: null,
      });
      return { ticket: { id } } as unknown as Awaited<
        ReturnType<typeof import("@rakazo/adapters").createTicket>
      >;
    });

    const factoryA = createPrismaRemediationTicketFactory(prisma, ticketCreator);
    const factoryB = createPrismaRemediationTicketFactory(prisma, ticketCreator);
    const ticketInput = {
      organizationId: "org-1",
      spaceId: "space-a",
      sourceKey: "inspection:remediation:fp-1",
      ownerId: "owner-1",
      title: "逾期交付工单整改",
      description: "请核查并提交整改证据",
      dueAt: "2026-12-14T12:00:00.000Z",
      fingerprint: "fp-1",
      metricKey: "overdue_tickets",
      metricVersion: 1,
      credentialRef: "vault-ref:ticket",
    };

    const first = await factoryA(ticketInput);
    expect(first.ticketId).toBe("tkt-real-1");
    expect(ticketCreator).toHaveBeenCalledTimes(1);
    expect(tickets.get("tkt-real-1")?.sourceKey).toBe("inspection:remediation:fp-1");
    expect(tickets.get("tkt-real-1")?.sourceRef).toBe("overdue_tickets");

    // Fresh factory instance (simulating API restart) reuses the persisted DB ticket by sourceKey.
    const second = await factoryB(ticketInput);
    expect(second.ticketId).toBe("tkt-real-1");
    expect(ticketCreator).toHaveBeenCalledTimes(1);
  });
});
