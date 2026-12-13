import type { Actor, RpcInput, RpcOutput } from "@rakazo/contracts";
import { InspectionError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { RouterContext } from "../routes/context.js";
import { createInMemoryInspectionRepository } from "./inspection-service.js";
import { inspectionRoutes } from "./routes.js";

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

function mountRoutes(fixture: AuthFixture, options?: Parameters<typeof inspectionRoutes>[1]) {
  const ctx = {
    deps: { prisma: createFakePrisma(fixture) },
    authed: {
      inspections: {
        suggestMetrics: createProcedureStub(),
        run: createProcedureStub(),
        listSnapshots: createProcedureStub(),
        getSnapshot: createProcedureStub(),
        drillMetric: createProcedureStub(),
        listFindings: createProcedureStub(),
        transitionFinding: createProcedureStub(),
        verifyFinding: createProcedureStub(),
      },
    },
  } as unknown as RouterContext;

  const mounted = inspectionRoutes(ctx, options);
  type InspectionProcedure = keyof typeof mounted.inspections;
  type Bound<K extends InspectionProcedure> = (
    actor: Actor,
    input: RpcInput<`inspections/${K}`>,
  ) => Promise<RpcOutput<`inspections/${K}`>>;

  const call = <K extends InspectionProcedure>(name: K) => {
    const fn = mounted.inspections[name] as unknown as HandlerFn<unknown, unknown>;
    return ((actor: Actor, input: unknown) =>
      Promise.resolve(fn({ context: { actor }, input }))) as Bound<K>;
  };

  return {
    suggestMetrics: call("suggestMetrics"),
    run: call("run"),
    listSnapshots: call("listSnapshots"),
    getSnapshot: call("getSnapshot"),
    drillMetric: call("drillMetric"),
    listFindings: call("listFindings"),
    transitionFinding: call("transitionFinding"),
    verifyFinding: call("verifyFinding"),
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
      { organizationId: "org-1", userId: "member-1", role: "member" },
      { organizationId: "org-1", userId: "guest-1", role: "guest" },
      { organizationId: "org-2", userId: "outsider", role: "owner" },
    ],
    spaceMembers: [
      { organizationId: "org-1", spaceId: "space-a", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", spaceId: "space-b", userId: "owner-1", role: "owner" },
      { organizationId: "org-1", spaceId: "space-a", userId: "member-1", role: "member" },
      { organizationId: "org-1", spaceId: "space-a", userId: "guest-1", role: "member" },
      { organizationId: "org-2", spaceId: "space-other-org", userId: "outsider", role: "owner" },
    ],
  };
}

describe("inspectionRoutes", () => {
  it("recommends metrics and flags field mapping conflicts for the authorized space", async () => {
    const api = mountRoutes(baseFixture(), { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");

    const result = await api.suggestMetrics(owner, {
      source: "manufacturing",
      industry: "家具制造",
      goals: ["缺料不能承诺"],
      fields: ["qty", "capacity", "unit", "shared_col"],
      fieldMap: { perUnit: "shared_col", stock: "shared_col" },
    });

    expect(result.scope).toEqual({
      organizationId: "org-1",
      spaceIds: ["space-a"],
      revision: 1,
      canDrill: true,
    });
    expect(result.suggestions.map((item) => item.key)).toEqual([
      "schedule_rate",
      "limited_order_rate",
      "shortage_order_rate",
    ]);
    expect(result.mappingConflicts).toEqual([
      {
        physicalField: "shared_col",
        logicalFields: ["perUnit", "stock"],
        sources: ["manufacturing"],
      },
    ]);
    expect(result.hasBlockingIssues).toBe(true);
    expect(result.readyToSimulate).toBe(false);
  });

  it("runs synthetic demo before/after snapshots, supports drilldown, finding transition and verification", async () => {
    let seq = 0;
    const api = mountRoutes(baseFixture(), {
      repository: createInMemoryInspectionRepository(),
      createId: () => `snap-${++seq}`,
      now: () => `2026-12-12T12:0${seq}:00.000Z`,
    });
    const owner = makeActor("owner-1", "space-a");

    const initial = await api.run(owner, { useSyntheticDemo: true });
    expect(initial.snapshotId).toBe("snap-1");
    expect(initial.snapshot.exampleOnly).toBe(true);
    expect(initial.snapshot.revision).toBe(1);
    const coverageBefore = initial.snapshot.cards.find((card) => card.key === "coverage");
    expect(coverageBefore?.numerator).toBe(3);
    expect(coverageBefore?.denominator).toBe(4);
    expect(initial.findings.length).toBeGreaterThanOrEqual(3);

    const listed = await api.listSnapshots(owner, {});
    expect(listed.items.map((item) => item.id)).toEqual(["snap-1"]);

    const detail = await api.getSnapshot(owner, { snapshotId: "snap-1" });
    expect(detail.id).toBe("snap-1");
    expect(detail.snapshot.cards.length).toBeGreaterThan(0);

    const drill = await api.drillMetric(owner, {
      snapshotId: "snap-1",
      metricKey: "limited_order_rate",
    });
    expect(drill.metricKey).toBe("limited_order_rate");
    expect(drill.rows.map((row) => row.objectId)).toEqual(["A", "B", "C", "D"]);
    expect(drill.rows.every((row) => row.spaceId === "space-a")).toBe(true);

    const findings = await api.listFindings(owner, { exampleOnly: true });
    const missingDataFinding = findings.items.find(
      (item) => item.risk.objectId === "D" && item.risk.rule === "missing_data",
    )!;
    expect(missingDataFinding).toBeTruthy();

    const inProgress = await api.transitionFinding(owner, {
      findingKey: missingDataFinding.key,
      status: "in_progress",
      ownerId: "data-steward",
    });
    expect(inProgress.status).toBe("in_progress");

    const pendingReview = await api.transitionFinding(owner, {
      findingKey: missingDataFinding.key,
      status: "pending_review",
    });
    expect(pendingReview.status).toBe("pending_review");

    const backfilled = await api.run(owner, { useSyntheticDemo: true });
    expect(backfilled.snapshotId).toBe("snap-2");
    expect(backfilled.snapshot.revision).toBe(2);
    expect(backfilled.previousSnapshotId).toBe("snap-1");
    expect(backfilled.comparison?.beforeRevision).toBe(1);
    expect(backfilled.comparison?.afterRevision).toBe(2);
    const coverageAfter = backfilled.snapshot.cards.find((card) => card.key === "coverage");
    expect(coverageAfter?.numerator).toBe(4);
    expect(coverageAfter?.denominator).toBe(4);

    const verified = await api.verifyFinding(owner, {
      findingKey: missingDataFinding.key,
      snapshotId: backfilled.snapshotId,
    });
    expect(verified.status).toBe("resolved");
    expect(verified.evidence.at(-1)?.revision).toBe(2);
  });

  it("seeds synthetic demo snapshots on demand for an empty space while keeping real-only queries isolated", async () => {
    const api = mountRoutes(baseFixture(), { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");

    const realOnly = await api.listSnapshots(owner, {
      exampleOnly: false,
      seedDemoIfEmpty: true,
    });
    expect(realOnly.items).toEqual([]);

    const seeded = await api.listSnapshots(owner, {
      seedDemoIfEmpty: true,
      source: "manufacturing",
    });
    expect(seeded.items).toHaveLength(1);
    expect(seeded.items[0]?.snapshot.exampleOnly).toBe(true);
    expect(seeded.items[0]?.snapshot.scope.spaceIds).toEqual(["space-a"]);

    const outOfRange = await api.listSnapshots(owner, {
      from: "2026-12-13T00:00:00+08:00",
    });
    expect(outOfRange.items).toEqual([]);
  });

  it("enforces space, organization, and drilldown authorization boundaries", async () => {
    const api = mountRoutes(baseFixture(), { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");
    const member = makeActor("member-1", "space-a");
    const guest = makeActor("guest-1", "space-a");
    const outsider = makeActor("outsider", "space-other-org");
    const rogue = makeActor("unknown-user", "space-a");

    const runResult = await api.run(owner, { useSyntheticDemo: true });

    // Summary-only member can list snapshots (without raw detail rows), but cannot drill or mutate findings.
    const memberList = await api.listSnapshots(member, { exampleOnly: true });
    expect(memberList.items).toHaveLength(1);
    expect(memberList.items[0]?.snapshot.cards.length).toBeGreaterThan(0);
    expect(memberList.items[0]?.snapshot.contributions).toEqual([]);
    expect(memberList.items[0]?.snapshot.risks).toEqual([]);
    expect(memberList.items[0]?.snapshot.passed).toEqual([]);

    // Summary-only member in the same space can also read the snapshot via getSnapshot with detail rows stripped.
    const memberSnapshot = await api.getSnapshot(member, { snapshotId: runResult.snapshotId });
    expect(memberSnapshot.id).toBe(runResult.snapshotId);
    expect(memberSnapshot.snapshot.cards).toEqual(runResult.snapshot.cards);
    expect(memberSnapshot.snapshot.contributions).toEqual([]);
    expect(memberSnapshot.snapshot.risks).toEqual([]);
    expect(memberSnapshot.snapshot.passed).toEqual([]);

    await expect(
      api.drillMetric(member, {
        snapshotId: runResult.snapshotId,
        metricKey: "schedule_rate",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      api.drillMetric(guest, {
        snapshotId: runResult.snapshotId,
        metricKey: "schedule_rate",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(api.listFindings(member, {})).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(api.run(member, { useSyntheticDemo: true })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // Cross-space request for an unauthorized space is rejected.
    await expect(
      api.listSnapshots(member, { spaceIds: ["space-a", "space-b"] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Cross-organization access to another org's snapshot is rejected.
    await expect(
      api.getSnapshot(outsider, { snapshotId: runResult.snapshotId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      api.drillMetric(outsider, {
        snapshotId: runResult.snapshotId,
        metricKey: "schedule_rate",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Non-member cannot call any procedure.
    await expect(api.suggestMetrics(rogue, { source: "manufacturing" })).rejects.toBeInstanceOf(
      InspectionError,
    );
    await expect(api.suggestMetrics(rogue, { source: "manufacturing" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      api.getSnapshot(rogue, { snapshotId: runResult.snapshotId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects getSnapshot for same-organization members lacking access to the snapshot's space", async () => {
    const fixture = baseFixture();
    fixture.members.push({ organizationId: "org-1", userId: "member-b", role: "member" });
    fixture.spaceMembers.push({
      organizationId: "org-1",
      spaceId: "space-b",
      userId: "member-b",
      role: "member",
    });
    const api = mountRoutes(fixture, { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");
    const memberA = makeActor("member-1", "space-a");
    const memberB = makeActor("member-b", "space-b");

    const spaceASnapshot = await api.run(owner, { useSyntheticDemo: true });
    const multiSpaceSnapshot = await api.run(owner, {
      source: "manufacturing",
      spaceIds: ["space-a", "space-b"],
      asOf: "2026-12-12T12:00:00+08:00",
      roster: [
        { spaceId: "space-a", objectId: "A" },
        { spaceId: "space-b", objectId: "B" },
      ],
      facts: [
        {
          spaceId: "space-a",
          objectId: "A",
          version: 1,
          occurredAt: "2026-12-12T10:00:00+08:00",
          fields: { qty: 100, perUnit: 2, stock: 200, capacity: 100, unit: "把" },
        },
        {
          spaceId: "space-b",
          objectId: "B",
          version: 1,
          occurredAt: "2026-12-12T10:00:00+08:00",
          fields: { qty: 50, perUnit: 4, stock: 120, capacity: 50, unit: "把" },
        },
      ],
    });

    await expect(
      api.getSnapshot(memberB, { snapshotId: spaceASnapshot.snapshotId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.getSnapshot(memberB, {
        spaceIds: ["space-a"],
        snapshotId: spaceASnapshot.snapshotId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.getSnapshot(memberA, { snapshotId: multiSpaceSnapshot.snapshotId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("supports multi-space real runs and rejects facts targeting unauthorized spaces", async () => {
    const api = mountRoutes(baseFixture(), { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");

    await expect(
      api.run(owner, {
        source: "manufacturing",
        spaceIds: ["space-a"],
        facts: [
          {
            spaceId: "space-b",
            objectId: "A",
            version: 1,
            occurredAt: "2026-12-12T10:00:00+08:00",
            fields: { qty: 100, perUnit: 2, stock: 200, capacity: 100, unit: "把" },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const multi = await api.run(owner, {
      source: "manufacturing",
      spaceIds: ["space-a", "space-b"],
      asOf: "2026-12-12T12:00:00+08:00",
      roster: [
        { spaceId: "space-a", objectId: "A" },
        { spaceId: "space-b", objectId: "B" },
      ],
      facts: [
        {
          spaceId: "space-a",
          objectId: "A",
          version: 1,
          occurredAt: "2026-12-12T10:00:00+08:00",
          fields: { qty: 100, perUnit: 2, stock: 200, capacity: 100, unit: "把" },
        },
        {
          spaceId: "space-b",
          objectId: "B",
          version: 1,
          occurredAt: "2026-12-12T10:00:00+08:00",
          fields: { qty: 50, perUnit: 4, stock: 120, capacity: 50, unit: "把" },
        },
      ],
    });

    expect(multi.snapshot.exampleOnly).toBe(false);
    expect(multi.snapshot.scope.spaceIds).toEqual(["space-a", "space-b"]);
    const drill = await api.drillMetric(owner, {
      snapshotId: multi.snapshotId,
      metricKey: "schedule_rate",
      spaceIds: ["space-a", "space-b"],
    });
    expect(drill.rows.map((row) => [row.spaceId, row.objectId])).toEqual([
      ["space-a", "A"],
      ["space-b", "B"],
    ]);
  });

  it("rejects stale scope revisions and unverified finding closures, and shares persistence across routes using the same prisma client", async () => {
    const fixture = baseFixture();
    const isolated = mountRoutes(fixture, { repository: createInMemoryInspectionRepository() });
    const owner = makeActor("owner-1", "space-a");

    const initial = await isolated.run(owner, { useSyntheticDemo: true });
    const finding = initial.findings[0]!;

    await expect(
      isolated.getSnapshot(owner, { snapshotId: initial.snapshotId, scopeRevision: 99 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      isolated.verifyFinding(owner, {
        findingKey: finding.key,
        snapshotId: initial.snapshotId,
      }),
    ).rejects.toMatchObject({ code: "RECHECK_REQUIRED" });

    const uniqueOrg = "org-singleton-test";
    const uniqueSpace = "space-singleton-test";
    const singletonFixture: AuthFixture = {
      spaces: [{ id: uniqueSpace, organizationId: uniqueOrg, deletingAt: null }],
      members: [{ organizationId: uniqueOrg, userId: "owner-s", role: "owner" }],
      spaceMembers: [
        { organizationId: uniqueOrg, spaceId: uniqueSpace, userId: "owner-s", role: "owner" },
      ],
    };
    const singletonOwner = makeActor("owner-s", uniqueSpace);
    const snapshotRows = new Map<
      string,
      {
        id: string;
        organizationId: string;
        spaceId: string | null;
        record: unknown;
        createdAt: Date;
      }
    >();
    const factRows = new Map<
      string,
      { snapshotId: string; organizationId: string; spaceId: string | null; facts: unknown }
    >();
    const findingRows = new Map<
      string,
      { id: string; organizationId: string; key: string; spaceId: string | null; record: unknown }
    >();
    const sharedPrisma = {
      ...createFakePrisma(singletonFixture),
      inspectionSnapshot: {
        async findUnique(args: { where: { id: string } }) {
          return snapshotRows.get(args.where.id) ?? null;
        },
        async findMany(args: { where: { organizationId: string } }) {
          return [...snapshotRows.values()].filter(
            (row) => row.organizationId === args.where.organizationId,
          );
        },
        async upsert(args: {
          where: { id: string };
          create: {
            id: string;
            organizationId: string;
            spaceId: string | null;
            record: unknown;
            createdAt: Date;
          };
          update: {
            organizationId: string;
            spaceId: string | null;
            record: unknown;
            createdAt: Date;
          };
        }) {
          const row = { ...args.create, ...args.update };
          snapshotRows.set(args.where.id, row);
          return row;
        },
      },
      inspectionFact: {
        async findMany(args: { where: { organizationId: string; snapshotId?: { in: string[] } } }) {
          const allowed = args.where.snapshotId ? new Set(args.where.snapshotId.in) : null;
          return [...factRows.values()].filter(
            (row) =>
              row.organizationId === args.where.organizationId &&
              (!allowed || allowed.has(row.snapshotId)),
          );
        },
        async upsert(args: {
          where: { snapshotId: string };
          create: {
            snapshotId: string;
            organizationId: string;
            spaceId: string | null;
            facts: unknown;
          };
          update: { organizationId: string; spaceId: string | null; facts: unknown };
        }) {
          if (!snapshotRows.has(args.where.snapshotId)) {
            throw new Error(`Missing parent snapshot ${args.where.snapshotId}`);
          }
          const row = { ...args.create, ...args.update };
          factRows.set(args.where.snapshotId, row);
          return row;
        },
      },
      inspectionFinding: {
        async findUnique(args: {
          where: { organizationId_key: { organizationId: string; key: string } };
        }) {
          const { organizationId, key } = args.where.organizationId_key;
          return findingRows.get(`${organizationId}:${key}`) ?? null;
        },
        async findMany(args: { where: { organizationId: string; spaceId?: { in: string[] } } }) {
          const allowed = args.where.spaceId ? new Set(args.where.spaceId.in) : null;
          return [...findingRows.values()].filter(
            (row) =>
              row.organizationId === args.where.organizationId &&
              (!allowed || (row.spaceId !== null && allowed.has(row.spaceId))),
          );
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
          const row = { ...args.create, ...args.update };
          findingRows.set(`${organizationId}:${key}`, row);
          return row;
        },
      },
    };
    const mountWithSharedPrisma = () => {
      const ctx = {
        deps: { prisma: sharedPrisma },
        authed: {
          inspections: {
            suggestMetrics: createProcedureStub(),
            run: createProcedureStub(),
            listSnapshots: createProcedureStub(),
            getSnapshot: createProcedureStub(),
            drillMetric: createProcedureStub(),
            listFindings: createProcedureStub(),
            transitionFinding: createProcedureStub(),
            verifyFinding: createProcedureStub(),
          },
        },
      } as unknown as RouterContext;
      const mounted = inspectionRoutes(ctx);
      return {
        run: (actor: Actor, input: RpcInput<"inspections/run">) =>
          (mounted.inspections.run as unknown as HandlerFn<unknown, RpcOutput<"inspections/run">>)({
            context: { actor },
            input,
          }),
        getSnapshot: (actor: Actor, input: RpcInput<"inspections/getSnapshot">) =>
          (
            mounted.inspections.getSnapshot as unknown as HandlerFn<
              unknown,
              RpcOutput<"inspections/getSnapshot">
            >
          )({
            context: { actor },
            input,
          }),
      };
    };
    const writerApi = mountWithSharedPrisma();
    const readerApi = mountWithSharedPrisma();
    const created = await writerApi.run(singletonOwner, {
      useSyntheticDemo: true,
      source: "ticket",
    });
    const readBack = await readerApi.getSnapshot(singletonOwner, {
      snapshotId: created.snapshotId,
    });
    expect(readBack.id).toBe(created.snapshotId);
    expect(readBack.snapshot.source).toBe("ticket");
  });
});
