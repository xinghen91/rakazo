import type { Actor } from "@rakazo/contracts";
import type {
  FindingStatus,
  InspectionFact,
  InspectionFieldMap,
  InspectionFinding,
  InspectionObject,
  InspectionScope,
  InspectionSource,
  MetricDefinition,
} from "@rakazo/core";
import { businessDeadline, InspectionError, ticketInspectionFact } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { GUEST_ROLE, organizationRole } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import type {
  DrillSnapshotMetricResult,
  InspectionRepository,
  OpenFindingStatus,
  RunOrganizationInspectionResult,
  StoredInspectionSnapshot,
  SuggestMetricsForScopeResult,
} from "./inspection-service.js";
import {
  createInMemoryInspectionRepository,
  createInspectionService,
} from "./inspection-service.js";

type ScopedRequest = {
  spaceIds?: readonly string[];
  scopeRevision?: string | number;
};

type InspectionObjectInput = {
  spaceId?: string;
  objectId: string;
  projectId?: string | null;
  ownerId?: string | null;
  exampleOnly?: boolean;
};

type InspectionFactInput = InspectionObjectInput & {
  version: number;
  occurredAt: string;
  importedAt?: string;
  evidenceRef?: string;
  fields: Readonly<Record<string, unknown>>;
  withdrawn?: boolean;
  cancelled?: boolean;
  fromInspection?: boolean;
};

type SuggestMetricsRouteInput = ScopedRequest & {
  source?: InspectionSource;
  industry?: string;
  goals?: readonly string[];
  rules?: readonly (string | { id: string; rule: string })[];
  fields?: readonly string[];
  fieldMap?: InspectionFieldMap;
};

type RunInspectionRouteInput = ScopedRequest & {
  source?: InspectionSource;
  useSyntheticDemo?: boolean;
  syntheticStage?: "initial" | "backfilled";
  asOf?: string;
  calculatedAt?: string;
  timeZone?: string;
  window?: { start: string; end: string };
  revision?: number;
  ruleVersion?: number;
  connected?: boolean;
  exampleOnly?: boolean;
  freshUntil?: string;
  facts?: readonly InspectionFactInput[];
  roster?: readonly InspectionObjectInput[] | null;
  fieldMap?: InspectionFieldMap;
  metrics?: readonly MetricDefinition[];
  fallbackOwnerId?: string;
  compareWithPrevious?: boolean;
  previousSnapshotId?: string;
  incremental?: boolean;
  verifyFindingKeys?: readonly string[];
  requestId?: string;
};

type ListSnapshotsRouteInput = ScopedRequest & {
  source?: InspectionSource;
  exampleOnly?: boolean;
  from?: string;
  to?: string;
  limit?: number;
  seedDemoIfEmpty?: boolean;
};

type GetSnapshotRouteInput = ScopedRequest & {
  snapshotId: string;
};

type DrillMetricRouteInput = ScopedRequest & {
  snapshotId: string;
  metricKey: string;
  after?: string;
  limit?: number;
};

type ListFindingsRouteInput = ScopedRequest & {
  source?: InspectionSource;
  exampleOnly?: boolean;
  status?: FindingStatus;
};

type TransitionFindingRouteInput = ScopedRequest & {
  findingKey: string;
  status: OpenFindingStatus;
  ownerId?: string | null;
  requestId?: string;
};

type VerifyFindingRouteInput = ScopedRequest & {
  findingKey: string;
  snapshotId: string;
  requestId?: string;
};

type AuthedHandlerContext = {
  actor: Actor;
  signal?: AbortSignal;
};

type ProcedureHandler<Input, Output> = (options: {
  context: AuthedHandlerContext;
  input: Input;
}) => Promise<Output> | Output;

type ProcedureBuilder<Input, Output> = {
  handler: (fn: ProcedureHandler<Input, Output>) => ProcedureHandler<Input, Output>;
};

type FallbackInspectionProcedures = {
  suggestMetrics: ProcedureBuilder<SuggestMetricsRouteInput, SuggestMetricsForScopeResult>;
  run: ProcedureBuilder<RunInspectionRouteInput, RunOrganizationInspectionResult>;
  listSnapshots: ProcedureBuilder<ListSnapshotsRouteInput, { items: StoredInspectionSnapshot[] }>;
  getSnapshot: ProcedureBuilder<GetSnapshotRouteInput, StoredInspectionSnapshot>;
  drillMetric: ProcedureBuilder<DrillMetricRouteInput, DrillSnapshotMetricResult>;
  listFindings: ProcedureBuilder<ListFindingsRouteInput, { items: InspectionFinding[] }>;
  transitionFinding: ProcedureBuilder<TransitionFindingRouteInput, InspectionFinding>;
  verifyFinding: ProcedureBuilder<VerifyFindingRouteInput, InspectionFinding>;
};

type InspectionProceduresFor<TAuthed> = TAuthed extends { inspections: infer TInspections }
  ? TInspections
  : FallbackInspectionProcedures;

type InspectionPrisma = Pick<PrismaClient, "space" | "member" | "spaceMember">;

export interface InspectionRoutesOptions {
  repository?: InspectionRepository;
  createId?: () => string;
  now?: () => string;
}

const defaultInspectionRepository = createInMemoryInspectionRepository();

function forbidden(message = "Inspection access is unavailable."): never {
  throw new InspectionError("FORBIDDEN", message);
}

async function resolveAuthorizedScope(
  prisma: InspectionPrisma,
  actor: Actor,
  requestedSpaceIds?: readonly string[],
): Promise<InspectionScope> {
  const currentSpace = await prisma.space.findUnique({
    where: { id: actor.spaceId },
    select: { id: true, organizationId: true, deletingAt: true },
  });
  if (!currentSpace || currentSpace.deletingAt) {
    forbidden();
  }

  const [orgMember, memberships] = await Promise.all([
    prisma.member.findFirst({
      where: {
        organizationId: currentSpace.organizationId,
        userId: actor.userId,
      },
      select: { role: true },
    }),
    prisma.spaceMember.findMany({
      where: {
        organizationId: currentSpace.organizationId,
        userId: actor.userId,
        space: { deletingAt: null },
      },
      select: { spaceId: true, role: true },
    }),
  ]);

  const allowedSpaceRoles = new Map(memberships.map((row) => [row.spaceId, row.role]));
  if (!orgMember || !allowedSpaceRoles.has(actor.spaceId)) {
    forbidden();
  }

  const effectiveSpaceIds = requestedSpaceIds?.length
    ? [...new Set(requestedSpaceIds)].sort()
    : [actor.spaceId];
  if (effectiveSpaceIds.some((spaceId) => !allowedSpaceRoles.has(spaceId))) {
    forbidden("Requested inspection space is outside caller authorization.");
  }

  const isGuest = orgMember.role === GUEST_ROLE;
  const isOrgManager = !isGuest && organizationRole(orgMember.role) !== "member";
  const isSpaceManager =
    !isGuest &&
    effectiveSpaceIds.every((spaceId) => {
      const role = allowedSpaceRoles.get(spaceId);
      return role === "owner" || role === "admin";
    });

  return {
    organizationId: currentSpace.organizationId,
    spaceIds: effectiveSpaceIds,
    revision: 1,
    canDrill: isOrgManager || isSpaceManager,
  };
}

function bindObjectToScope(
  item: InspectionObjectInput,
  scope: InspectionScope,
  exampleOnly: boolean,
): InspectionObject {
  const spaceId = item.spaceId ?? scope.spaceIds[0]!;
  if (!scope.spaceIds.includes(spaceId)) {
    forbidden("Inspection object space is outside caller authorization.");
  }
  return {
    organizationId: scope.organizationId,
    spaceId,
    objectId: item.objectId,
    projectId: item.projectId,
    ownerId: item.ownerId,
    exampleOnly,
  };
}

function bindFactToScope(
  fact: InspectionFactInput,
  scope: InspectionScope,
  exampleOnly: boolean,
): InspectionFact {
  return {
    ...bindObjectToScope(fact, scope, exampleOnly),
    version: fact.version,
    occurredAt: fact.occurredAt,
    importedAt: fact.importedAt,
    evidenceRef: fact.evidenceRef,
    fields: fact.fields,
    withdrawn: fact.withdrawn,
    cancelled: fact.cancelled,
    fromInspection: fact.fromInspection,
  };
}

function sanitizeSnapshotForViewer(
  record: StoredInspectionSnapshot,
  canDrill: boolean,
): StoredInspectionSnapshot {
  if (canDrill) return record;
  return {
    ...record,
    snapshot: {
      ...record.snapshot,
      contributions: [],
      risks: [],
      passed: [],
    },
  };
}

function buildSyntheticDemoPayload(
  source: InspectionSource,
  scope: InspectionScope,
  stage: "initial" | "backfilled",
): {
  source: InspectionSource;
  asOf: string;
  calculatedAt: string;
  timeZone: string;
  roster: InspectionObject[];
  facts: InspectionFact[];
} {
  const spaceId = scope.spaceIds[0]!;
  const timeZone = "Asia/Shanghai";
  const asOf = source === "service" ? "2026-12-12T10:30:00+08:00" : "2026-12-12T12:00:00+08:00";
  const backfilledAt =
    source === "service" ? "2026-12-12T11:00:00+08:00" : "2026-12-12T13:00:00+08:00";
  const calculatedAt = stage === "backfilled" ? backfilledAt : asOf;

  if (source === "manufacturing") {
    const makeObject = (objectId: string, ownerId: string): InspectionObject => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      ownerId,
      exampleOnly: true,
    });
    const makeOrder = (
      objectId: string,
      ownerId: string,
      qty: number,
      perUnit: number,
      stock: number | null,
      capacity: number,
      version = 1,
      importedAt?: string,
    ): InspectionFact => ({
      ...makeObject(objectId, ownerId),
      version,
      occurredAt: "2026-12-11T00:00:00+08:00",
      importedAt,
      evidenceRef: `example-allocation-${objectId}-v${version}`,
      fields: { qty, perUnit, stock, capacity, unit: "把" },
    });
    const roster = [
      makeObject("A", "material-planner"),
      makeObject("B", "production-lead"),
      makeObject("C", "schedule-planner"),
      makeObject("D", "data-steward"),
    ];
    const baseFacts = [
      makeOrder("A", "material-planner", 120, 4, 450, 130),
      makeOrder("B", "production-lead", 80, 2, 160, 80),
      makeOrder("C", "schedule-planner", 50, 4, 220, 45),
      makeOrder("D", "data-steward", 50, 4, null, 60, 1),
    ];
    const facts =
      stage === "backfilled"
        ? [...baseFacts, makeOrder("D", "data-steward", 50, 4, 200, 60, 2, backfilledAt)]
        : baseFacts;
    return { source, asOf, calculatedAt, timeZone, roster, facts };
  }

  if (source === "ticket") {
    const createdAt = "2026-12-11T09:00:00+08:00";
    const roster = ["T-01", "T-02", "T-03"].map((objectId) => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      exampleOnly: true,
    }));
    const baseFacts = [
      ticketInspectionFact(
        {
          id: "T-01",
          spaceId,
          assigneeUserId: "delivery-lead",
          createdAt,
          updatedAt: createdAt,
          dueDate: "2026-12-12T09:00:00+08:00",
        },
        {
          organizationId: scope.organizationId,
          parentId: null,
          acceptedAt: null,
          version: 1,
          exampleOnly: true,
        },
      ),
      ticketInspectionFact(
        {
          id: "T-02",
          spaceId,
          assigneeUserId: "delivery-lead",
          createdAt,
          updatedAt: createdAt,
          dueDate: "2026-12-12T10:00:00+08:00",
        },
        {
          organizationId: scope.organizationId,
          parentId: null,
          acceptedAt: "2026-12-12T09:30:00+08:00",
          version: 1,
          exampleOnly: true,
        },
      ),
      ticketInspectionFact(
        {
          id: "T-03",
          spaceId,
          assigneeUserId: "ops-owner",
          createdAt,
          updatedAt: createdAt,
          dueDate: null,
        },
        {
          organizationId: scope.organizationId,
          parentId: null,
          acceptedAt: null,
          version: 1,
          exampleOnly: true,
        },
      ),
    ];
    const facts =
      stage === "backfilled"
        ? [
            ...baseFacts,
            ticketInspectionFact(
              {
                id: "T-03",
                spaceId,
                assigneeUserId: "ops-owner",
                createdAt,
                updatedAt: backfilledAt,
                dueDate: "2026-12-13T18:00:00+08:00",
              },
              {
                organizationId: scope.organizationId,
                parentId: null,
                acceptedAt: null,
                version: 2,
                importedAt: backfilledAt,
                exampleOnly: true,
              },
            ),
          ]
        : baseFacts;
    return { source, asOf, calculatedAt, timeZone, roster, facts };
  }

  if (source === "service") {
    const occurredAt = "2026-12-12T09:00:00+08:00";
    const intervals = [
      { start: "2026-12-11T09:00", end: "2026-12-11T18:00" },
      { start: "2026-12-12T09:00", end: "2026-12-12T18:00" },
    ];
    const dueAt = businessDeadline("2026-12-12T09:00", 60, intervals, timeZone)!;
    const makeCase = (
      objectId: string,
      fields: InspectionFact["fields"],
      version = 1,
      importedAt?: string,
    ): InspectionFact => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      ownerId: "service-lead",
      exampleOnly: true,
      version,
      occurredAt,
      importedAt,
      evidenceRef: `example-service-${objectId}-v${version}`,
      fields,
    });
    const roster = ["S-01", "S-02", "S-03"].map((objectId) => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      exampleOnly: true,
    }));
    const baseFacts = [
      makeCase("S-01", {
        firstResponseDueAt: dueAt,
        receiptsComplete: true,
        firstResponseAt: "2026-12-12T09:40:00+08:00",
        responseKind: "sent",
      }),
      makeCase("S-02", {
        firstResponseDueAt: dueAt,
        receiptsComplete: true,
        firstResponseAt: null,
      }),
      makeCase("S-03", {
        firstResponseDueAt: dueAt,
        receiptsComplete: false,
        firstResponseAt: null,
      }),
    ];
    const facts =
      stage === "backfilled"
        ? [
            ...baseFacts,
            makeCase(
              "S-03",
              {
                firstResponseDueAt: dueAt,
                receiptsComplete: true,
                firstResponseAt: "2026-12-12T09:50:00+08:00",
                responseKind: "sent",
              },
              2,
              backfilledAt,
            ),
          ]
        : baseFacts;
    return { source, asOf, calculatedAt, timeZone, roster, facts };
  }

  if (source === "commitment") {
    const occurredAt = "2026-12-12T09:00:00+08:00";
    const makeEvent = (
      objectId: string,
      fields: InspectionFact["fields"],
      version = 1,
      importedAt?: string,
    ): InspectionFact => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      ownerId: "compliance-lead",
      exampleOnly: true,
      version,
      occurredAt,
      importedAt,
      evidenceRef: `example-commitment-${objectId}-v${version}`,
      fields,
    });
    const roster = ["CM-01", "CM-02", "CM-03"].map((objectId) => ({
      organizationId: scope.organizationId,
      spaceId,
      objectId,
      exampleOnly: true,
    }));
    const baseFacts = [
      makeEvent("CM-01", {
        action: "sent",
        approvalRequired: true,
        approvalValid: false,
        receiptId: "rcpt-01",
      }),
      makeEvent("CM-02", { action: "blocked" }),
      makeEvent("CM-03", {
        action: "sent",
        approvalRequired: true,
        approvalValid: true,
      }),
    ];
    const facts =
      stage === "backfilled"
        ? [
            ...baseFacts,
            makeEvent(
              "CM-03",
              {
                action: "sent",
                approvalRequired: true,
                approvalValid: true,
                receiptId: "rcpt-03",
              },
              2,
              backfilledAt,
            ),
          ]
        : baseFacts;
    return { source, asOf, calculatedAt, timeZone, roster, facts };
  }

  const occurredAt = "2026-12-11T16:00:00+08:00";
  const makeLine = (
    objectId: string,
    fields: InspectionFact["fields"],
    version = 1,
    importedAt?: string,
  ): InspectionFact => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    ownerId: "finance-lead",
    exampleOnly: true,
    version,
    occurredAt,
    importedAt,
    evidenceRef: `example-voucher-${objectId}-v${version}`,
    fields,
  });
  const roster = ["V-01", "V-02"].map((objectId) => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    exampleOnly: true,
  }));
  const baseFacts = [
    makeLine("V-01", {
      posted: true,
      voucherId: "VCH-1001",
      amount: 120000,
      reversal: 20000,
      currency: "CNY",
      rateVersion: "2026-12",
    }),
    makeLine("V-02", {
      posted: true,
      amount: 50000,
      reversal: 50000,
      currency: "CNY",
      rateVersion: "2026-12",
    }),
  ];
  const facts =
    stage === "backfilled"
      ? [
          ...baseFacts,
          makeLine(
            "V-02",
            {
              posted: true,
              voucherId: "VCH-1002",
              amount: 50000,
              reversal: 50000,
              currency: "CNY",
              rateVersion: "2026-12",
            },
            2,
            backfilledAt,
          ),
        ]
      : baseFacts;
  return { source, asOf, calculatedAt, timeZone, roster, facts };
}

export function inspectionRoutes(
  { deps, authed }: RouterContext,
  options: InspectionRoutesOptions = {},
) {
  const repository = options.repository ?? defaultInspectionRepository;
  const service = createInspectionService({
    repository,
    createId: options.createId,
    now: options.now,
  });
  const procedures = (
    authed as unknown as { inspections?: InspectionProceduresFor<RouterContext["authed"]> }
  ).inspections;
  if (!procedures) {
    throw new Error("inspectionsRpc must be mounted on appContract before registering routes.");
  }

  async function runSyntheticDemo(
    scope: InspectionScope,
    input: {
      source?: InspectionSource;
      syntheticStage?: "initial" | "backfilled";
      scopeRevision?: string | number;
      compareWithPrevious?: boolean;
      previousSnapshotId?: string;
      verifyFindingKeys?: readonly string[];
    },
  ) {
    const source = input.source ?? "manufacturing";
    const existing = await repository.findLatestSnapshot({
      organizationId: scope.organizationId,
      source,
      exampleOnly: true,
      spaceIds: scope.spaceIds,
    });
    const stage = input.syntheticStage ?? (existing ? "backfilled" : "initial");
    const payload = buildSyntheticDemoPayload(source, scope, stage);
    return service.runOrganizationInspection({
      ...payload,
      scope,
      scopeRevision: input.scopeRevision,
      exampleOnly: true,
      compareWithPrevious: input.compareWithPrevious ?? true,
      previousSnapshotId: input.previousSnapshotId,
      verifyFindingKeys: input.verifyFindingKeys,
    });
  }

  return {
    inspections: {
      suggestMetrics: procedures.suggestMetrics.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        return service.suggestMetricsForScope({
          scope,
          scopeRevision: input.scopeRevision,
          source: input.source,
          industry: input.industry,
          goals: input.goals,
          rules: input.rules,
          fields: input.fields,
          fieldMap: input.fieldMap,
        });
      }),

      run: procedures.run.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        if (input.useSyntheticDemo) {
          return runSyntheticDemo(scope, input);
        }
        if (!input.source) {
          throw new InspectionError(
            "BAD_REQUEST",
            "Inspection source is required unless useSyntheticDemo is true.",
          );
        }
        const exampleOnly = input.exampleOnly === true;
        const asOf = input.asOf ?? (options.now ? options.now() : new Date().toISOString());
        const facts = (input.facts ?? []).map((fact) => bindFactToScope(fact, scope, exampleOnly));
        const roster =
          input.roster === undefined
            ? null
            : input.roster === null
              ? null
              : input.roster.map((item) => bindObjectToScope(item, scope, exampleOnly));
        return service.runOrganizationInspection({
          source: input.source,
          scope,
          scopeRevision: input.scopeRevision,
          asOf,
          calculatedAt: input.calculatedAt,
          timeZone: input.timeZone,
          window: input.window,
          revision: input.revision,
          ruleVersion: input.ruleVersion,
          connected: input.connected,
          exampleOnly,
          freshUntil: input.freshUntil,
          facts,
          roster,
          fieldMap: input.fieldMap,
          metrics: input.metrics,
          fallbackOwnerId: input.fallbackOwnerId,
          compareWithPrevious: input.compareWithPrevious,
          previousSnapshotId: input.previousSnapshotId,
          incremental: input.incremental,
          verifyFindingKeys: input.verifyFindingKeys,
        });
      }),

      listSnapshots: procedures.listSnapshots.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        const readSeries = async () => {
          if (input.exampleOnly !== undefined) {
            return service.listSnapshots({
              scope,
              scopeRevision: input.scopeRevision,
              source: input.source,
              exampleOnly: input.exampleOnly,
            });
          }
          const [real, synthetic] = await Promise.all([
            service.listSnapshots({
              scope,
              scopeRevision: input.scopeRevision,
              source: input.source,
              exampleOnly: false,
            }),
            service.listSnapshots({
              scope,
              scopeRevision: input.scopeRevision,
              source: input.source,
              exampleOnly: true,
            }),
          ]);
          return [...real, ...synthetic].sort(
            (left, right) =>
              right.createdAt.localeCompare(left.createdAt) ||
              right.snapshot.revision - left.snapshot.revision,
          );
        };

        let records = await readSeries();
        if (
          records.length === 0 &&
          input.seedDemoIfEmpty === true &&
          input.exampleOnly !== false &&
          scope.canDrill
        ) {
          await runSyntheticDemo(scope, {
            source: input.source,
            syntheticStage: "initial",
            scopeRevision: input.scopeRevision,
          });
          records = await readSeries();
        }

        const fromMs = input.from ? Date.parse(input.from) : null;
        const toMs = input.to ? Date.parse(input.to) : null;
        const filtered = records.filter((record) => {
          const pointMs = Date.parse(record.snapshot.asOf);
          if (fromMs !== null && pointMs < fromMs) return false;
          if (toMs !== null && pointMs > toMs) return false;
          return true;
        });
        const limited = input.limit !== undefined ? filtered.slice(0, input.limit) : filtered;
        return {
          items: limited.map((record) => sanitizeSnapshotForViewer(record, scope.canDrill)),
        };
      }),

      getSnapshot: procedures.getSnapshot.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        const record = await service.getSnapshot({
          snapshotId: input.snapshotId,
          scope,
          scopeRevision: input.scopeRevision,
        });
        return sanitizeSnapshotForViewer(record, scope.canDrill);
      }),

      drillMetric: procedures.drillMetric.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        return service.drillSnapshotMetric({
          snapshotId: input.snapshotId,
          metricKey: input.metricKey,
          scope,
          scopeRevision: input.scopeRevision,
          after: input.after,
          limit: input.limit,
        });
      }),

      listFindings: procedures.listFindings.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        if (input.exampleOnly !== undefined) {
          const items = await service.listFindings({
            scope,
            scopeRevision: input.scopeRevision,
            source: input.source,
            exampleOnly: input.exampleOnly,
            status: input.status,
          });
          return { items };
        }
        const [real, synthetic] = await Promise.all([
          service.listFindings({
            scope,
            scopeRevision: input.scopeRevision,
            source: input.source,
            exampleOnly: false,
            status: input.status,
          }),
          service.listFindings({
            scope,
            scopeRevision: input.scopeRevision,
            source: input.source,
            exampleOnly: true,
            status: input.status,
          }),
        ]);
        return { items: [...real, ...synthetic] };
      }),

      transitionFinding: procedures.transitionFinding.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        return service.transitionFindingStatus({
          findingKey: input.findingKey,
          scope,
          scopeRevision: input.scopeRevision,
          status: input.status,
          ownerId: input.ownerId,
        });
      }),

      verifyFinding: procedures.verifyFinding.handler(async ({ context, input }) => {
        const scope = await resolveAuthorizedScope(deps.prisma, context.actor, input.spaceIds);
        return service.verifyFinding({
          findingKey: input.findingKey,
          snapshotId: input.snapshotId,
          scope,
          scopeRevision: input.scopeRevision,
        });
      }),
    },
  };
}
