import type { Actor } from "@rakazo/contracts";
import type {
  AuthorizedBusinessSource,
  InspectionFact,
  InspectionFieldMap,
  InspectionObject,
  InspectionScope,
  InspectionSource,
  NotificationPlan,
  OptionalHindsightClient,
  RemediationPolicy,
} from "@rakazo/core";
import { InspectionError, ticketInspectionFact } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { GUEST_ROLE, organizationRole } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import type { InspectionRepository, InspectionService } from "./inspection-service.js";
import {
  createInMemoryInspectionRepository,
  createInspectionService,
} from "./inspection-service.js";
import type { CreateRemediationTicketInput, RemediationRepository } from "./remediation-service.js";
import {
  createInMemoryRemediationRepository,
  createRemediationService,
} from "./remediation-service.js";

type RemediationPrisma = Pick<PrismaClient, "space" | "member" | "spaceMember">;

type AuthorizedContext = {
  scope: InspectionScope;
  isOrgManager: boolean;
  managedSpaceIds: ReadonlySet<string>;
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

export interface InspectionRemediationRoutesOptions {
  repository?: RemediationRepository;
  inspectionRepository?: InspectionRepository;
  inspectionService?: InspectionService;
  createTicket?: (input: CreateRemediationTicketInput) => Promise<{ ticketId: string }>;
  notify?: (notification: NotificationPlan) => Promise<void>;
  hindsight?: OptionalHindsightClient;
  createId?: () => string;
  now?: () => string;
}

const defaultRemediationRepository = createInMemoryRemediationRepository();
const defaultInspectionRepository = createInMemoryInspectionRepository();

function forbidden(message = "Inspection remediation access is unavailable."): never {
  throw new InspectionError("FORBIDDEN", message);
}

function requireManager(scope: InspectionScope, message?: string): void {
  if (!scope.canDrill) {
    forbidden(message ?? "Manager permissions are required for this remediation operation.");
  }
}

async function resolveAuthorizedContext(
  prisma: RemediationPrisma,
  actor: Actor,
  requestedSpaceIds?: readonly string[],
): Promise<AuthorizedContext> {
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
  if (orgMember.role === GUEST_ROLE) {
    forbidden("Guests cannot access inspection remediation operations.");
  }

  const effectiveSpaceIds = requestedSpaceIds?.length
    ? [...new Set(requestedSpaceIds)].sort()
    : [actor.spaceId];
  if (effectiveSpaceIds.some((spaceId) => !allowedSpaceRoles.has(spaceId))) {
    forbidden("Requested inspection space is outside caller authorization.");
  }

  const isOrgManager = organizationRole(orgMember.role) !== "member";
  const managedSpaceIds = new Set(
    memberships
      .filter((row) => isOrgManager || row.role === "owner" || row.role === "admin")
      .map((row) => row.spaceId),
  );
  const isSpaceManager = effectiveSpaceIds.every((spaceId) => managedSpaceIds.has(spaceId));

  return {
    scope: {
      organizationId: currentSpace.organizationId,
      spaceIds: effectiveSpaceIds,
      revision: 1,
      canDrill: isOrgManager || isSpaceManager,
    },
    isOrgManager,
    managedSpaceIds,
  };
}

function bindObjectToScope(item: InspectionObjectInput, scope: InspectionScope): InspectionObject {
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
    exampleOnly: item.exampleOnly ?? false,
  };
}

function bindFactToScope(fact: InspectionFactInput, scope: InspectionScope): InspectionFact {
  return {
    ...bindObjectToScope(fact, scope),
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

function mapFieldsForSource(
  fields: Readonly<Record<string, unknown>>,
  fieldMap?: InspectionFieldMap,
): Record<string, unknown> {
  if (!fieldMap) return { ...fields };
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    const physicalKey = fieldMap[key] ?? key;
    mapped[physicalKey] = value;
  }
  return mapped;
}

function buildSyntheticFacts(options: {
  source: InspectionSource;
  organizationId: string;
  spaceId: string;
  asOf: string;
  mode: "demo_initial" | "demo_backfill" | "recompute_passing";
  version: number;
  window?: { start: string; end: string };
  fieldMap?: InspectionFieldMap;
}): { facts: InspectionFact[]; roster: InspectionObject[] } {
  const { source, organizationId, spaceId, asOf, mode, version, window, fieldMap } = options;
  const asOfMs = Date.parse(asOf);
  const inWindowMs = window
    ? Math.floor((Date.parse(window.start) + Date.parse(window.end)) / 2)
    : asOfMs - 3_600_000;
  const occurredAt = new Date(inWindowMs).toISOString();
  const outOfWindowAt = window
    ? new Date(Date.parse(window.start) - 3_600_000).toISOString()
    : new Date(asOfMs - 86_400_000).toISOString();

  const makeObj = (objectId: string, ownerId?: string): InspectionObject => ({
    organizationId,
    spaceId,
    objectId,
    ...(ownerId ? { ownerId } : {}),
    exampleOnly: false,
  });

  const makeFact = (
    objectId: string,
    ownerId: string,
    fields: Record<string, unknown>,
    at = occurredAt,
    factVersion = version,
  ): InspectionFact => ({
    ...makeObj(objectId, ownerId),
    version: factVersion,
    occurredAt: at,
    importedAt: asOf,
    evidenceRef: `synthetic-${source}-${objectId}-v${factVersion}`,
    fields: mapFieldsForSource(fields, fieldMap),
  });

  const passing = mode === "recompute_passing";

  if (source === "manufacturing") {
    const roster = [
      makeObj("A", "material-planner"),
      makeObj("B", "production-lead"),
      makeObj("C", "schedule-planner"),
      makeObj("D", "data-steward"),
      makeObj("E", "material-planner"),
    ];
    const facts = passing
      ? [
          makeFact("A", "material-planner", {
            qty: 120,
            perUnit: 4,
            stock: 500,
            capacity: 130,
            unit: "把",
          }),
          makeFact("B", "production-lead", {
            qty: 80,
            perUnit: 2,
            stock: 160,
            capacity: 80,
            unit: "把",
          }),
          makeFact("C", "schedule-planner", {
            qty: 50,
            perUnit: 4,
            stock: 220,
            capacity: 60,
            unit: "把",
          }),
          makeFact("D", "data-steward", {
            qty: 50,
            perUnit: 4,
            stock: 200,
            capacity: 60,
            unit: "把",
          }),
          makeFact("E", "material-planner", {
            qty: 100,
            perUnit: 3,
            stock: 320,
            capacity: 110,
            unit: "把",
          }),
        ]
      : [
          makeFact("A", "material-planner", {
            qty: 120,
            perUnit: 4,
            stock: 450,
            capacity: 130,
            unit: "把",
          }),
          makeFact("B", "production-lead", {
            qty: 80,
            perUnit: 2,
            stock: 160,
            capacity: 80,
            unit: "把",
          }),
          makeFact("C", "schedule-planner", {
            qty: 50,
            perUnit: 4,
            stock: 220,
            capacity: 45,
            unit: "把",
          }),
          makeFact("D", "data-steward", {
            qty: 50,
            perUnit: 4,
            stock: null,
            capacity: 60,
            unit: "把",
          }),
          makeFact("E", "material-planner", {
            qty: 100,
            perUnit: 3,
            stock: 240,
            capacity: 110,
            unit: "把",
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(
        makeFact(
          "HIST-0",
          "material-planner",
          { qty: 40, perUnit: 2, stock: 100, capacity: 50, unit: "把" },
          outOfWindowAt,
        ),
      );
    }
    return { facts, roster };
  }

  if (source === "ticket") {
    const duePast = new Date(asOfMs - 1_800_000).toISOString();
    const dueFuture = new Date(asOfMs + 7_200_000).toISOString();
    const acceptedEarly = new Date(asOfMs - 2_400_000).toISOString();
    const roster = [
      makeObj("T-01", "delivery-lead"),
      makeObj("T-02", "delivery-lead"),
      makeObj("T-03", "ops-owner"),
    ];
    const buildTicket = (
      id: string,
      assigneeUserId: string,
      dueDate: string | null,
      acceptedAt: string | null,
      createdAt = occurredAt,
    ): InspectionFact => {
      const base = ticketInspectionFact(
        { id, spaceId, assigneeUserId, createdAt, updatedAt: asOf, dueDate },
        { organizationId, parentId: null, acceptedAt, version, importedAt: asOf },
      );
      return {
        ...base,
        fields: mapFieldsForSource(base.fields, fieldMap),
      };
    };
    const facts = passing
      ? [
          buildTicket("T-01", "delivery-lead", dueFuture, acceptedEarly),
          buildTicket("T-02", "delivery-lead", dueFuture, acceptedEarly),
          buildTicket("T-03", "ops-owner", dueFuture, acceptedEarly),
        ]
      : [
          buildTicket("T-01", "delivery-lead", duePast, null),
          buildTicket("T-02", "delivery-lead", duePast, null),
          buildTicket("T-03", "ops-owner", null, null),
        ];
    if (mode === "demo_backfill") {
      facts.push(buildTicket("T-HIST", "delivery-lead", dueFuture, acceptedEarly, outOfWindowAt));
    }
    return { facts, roster };
  }

  if (source === "service") {
    const dueAt = new Date(asOfMs - 900_000).toISOString();
    const onTimeResponse = new Date(asOfMs - 1_800_000).toISOString();
    const roster = [
      makeObj("S-01", "service-lead"),
      makeObj("S-02", "service-lead"),
      makeObj("S-03", "service-lead"),
    ];
    const facts = passing
      ? [
          makeFact("S-01", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
          makeFact("S-02", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
          makeFact("S-03", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
        ]
      : [
          makeFact("S-01", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: null,
          }),
          makeFact("S-02", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: null,
          }),
          makeFact("S-03", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: false,
            firstResponseAt: null,
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(
        makeFact(
          "S-HIST",
          "service-lead",
          {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          },
          outOfWindowAt,
        ),
      );
    }
    return { facts, roster };
  }

  if (source === "commitment") {
    const roster = [
      makeObj("CM-01", "compliance-lead"),
      makeObj("CM-02", "compliance-lead"),
      makeObj("CM-03", "compliance-lead"),
    ];
    const facts = passing
      ? [
          makeFact("CM-01", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
            receiptId: "rcpt-01",
          }),
          makeFact("CM-02", "compliance-lead", {
            action: "blocked",
          }),
          makeFact("CM-03", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
            receiptId: "rcpt-03",
          }),
        ]
      : [
          makeFact("CM-01", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: false,
            receiptId: "rcpt-01",
          }),
          makeFact("CM-02", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: false,
            receiptId: "rcpt-02",
          }),
          makeFact("CM-03", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(makeFact("CM-HIST", "compliance-lead", { action: "blocked" }, outOfWindowAt));
    }
    return { facts, roster };
  }

  const roster = [makeObj("V-01", "finance-lead"), makeObj("V-02", "finance-lead")];
  const facts = passing
    ? [
        makeFact("V-01", "finance-lead", {
          posted: true,
          voucherId: "VCH-1001",
          amount: 120000,
          reversal: 20000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
        makeFact("V-02", "finance-lead", {
          posted: true,
          voucherId: "VCH-1002",
          amount: 50000,
          reversal: 50000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
      ]
    : [
        makeFact("V-01", "finance-lead", {
          posted: true,
          amount: 120000,
          reversal: 20000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
        makeFact("V-02", "finance-lead", {
          posted: true,
          amount: 50000,
          reversal: 50000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
      ];
  if (mode === "demo_backfill") {
    facts.push(
      makeFact(
        "V-HIST",
        "finance-lead",
        {
          posted: true,
          voucherId: "VCH-0999",
          amount: 10000,
          reversal: 0,
          currency: "CNY",
          rateVersion: "2026-11",
        },
        outOfWindowAt,
      ),
    );
  }
  return { facts, roster };
}

function createDefaultTicketFactory(): (
  input: CreateRemediationTicketInput,
) => Promise<{ ticketId: string }> {
  let seq = 0;
  const ticketBySourceKey = new Map<string, string>();
  return async (input) => {
    const existing = ticketBySourceKey.get(input.sourceKey);
    if (existing) {
      return { ticketId: existing };
    }
    const ticketId = `rem-tkt-${++seq}`;
    ticketBySourceKey.set(input.sourceKey, ticketId);
    return { ticketId };
  };
}

function resolvePolicy(
  inputPolicy:
    | {
        fallbackOwnerId?: string;
        escalationOwnerId?: string;
        escalationStepMinutes?: number;
        slaHours?: number;
        maxMetricThreshold?: number;
      }
    | undefined,
  defaultOwnerId: string,
): RemediationPolicy {
  const slaMinutes =
    inputPolicy?.slaHours !== undefined ? Math.max(1, Math.round(inputPolicy.slaHours * 60)) : 1440;
  return {
    slaMinutes,
    escalationStepMinutes: inputPolicy?.escalationStepMinutes,
    fallbackOwnerId: inputPolicy?.fallbackOwnerId ?? defaultOwnerId,
    escalationOwnerId: inputPolicy?.escalationOwnerId ?? defaultOwnerId,
  };
}

export function inspectionRemediationRoutes(
  { deps, authed }: RouterContext,
  options: InspectionRemediationRoutesOptions = {},
) {
  const repository = options.repository ?? defaultRemediationRepository;
  const inspectionRepository = options.inspectionRepository ?? defaultInspectionRepository;
  const inspectionService =
    options.inspectionService ??
    createInspectionService({
      repository: inspectionRepository,
      createId: options.createId,
      now: options.now,
    });
  const now = options.now ?? (() => new Date().toISOString());
  const service = createRemediationService({
    repository,
    inspectionService,
    createTicket: options.createTicket ?? createDefaultTicketFactory(),
    notify: options.notify,
    hindsight: options.hindsight,
    createId: options.createId,
    now,
  });

  const procedures = authed.inspectionRemediation;

  async function nextSyntheticVersion(
    scope: InspectionScope,
    source: InspectionSource,
    minVersion = 1,
  ): Promise<number> {
    const latest = await inspectionRepository.findLatestSnapshot({
      organizationId: scope.organizationId,
      source,
      exampleOnly: false,
      spaceIds: scope.spaceIds,
    });
    return Math.max(minVersion, (latest?.snapshot.revision ?? 0) + 1);
  }

  async function loadAuthorizedSource(
    auth: AuthorizedContext,
    sourceId: string,
  ): Promise<AuthorizedBusinessSource> {
    const source = await repository.getSourceById({
      organizationId: auth.scope.organizationId,
      sourceId,
    });
    if (!source) {
      throw new InspectionError("NOT_FOUND", "Authorized business source was not found.");
    }
    if (
      !auth.isOrgManager &&
      !source.spaceIds.every((spaceId) => auth.managedSpaceIds.has(spaceId))
    ) {
      forbidden("Business data source spans spaces outside caller manager authorization.");
    }
    return source;
  }

  return {
    inspectionRemediation: {
      registerSource: procedures.registerSource.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        return service.registerBusinessSource({
          organizationId: auth.scope.organizationId,
          spaceIds: auth.scope.spaceIds,
          source: input.source,
          name: input.name,
          connectorKind: input.connectorKind,
          credentialRef: input.credentialRef,
          allowedFields: input.allowedFields,
          fieldMap: input.fieldMap,
          timeZone: input.timeZone,
          ownerId: context.actor.userId,
          backfillSupported: input.backfillSupported,
        });
      }),

      revokeSource: procedures.revokeSource.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor);
        requireManager(auth.scope);
        await loadAuthorizedSource(auth, input.sourceId);
        return service.revokeBusinessSource({
          organizationId: auth.scope.organizationId,
          sourceId: input.sourceId,
          revokedBy: context.actor.userId,
          reason: input.reason,
        });
      }),

      listSources: procedures.listSources.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        const items = await service.listSources({
          organizationId: auth.scope.organizationId,
          spaceIds: auth.scope.spaceIds,
          source: input.source,
        });
        return { items };
      }),

      triggerInspection: procedures.triggerInspection.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        const source = await loadAuthorizedSource(auth, input.sourceId);
        const asOf = input.asOf ?? now();
        const policy = resolvePolicy(input.policy, source.ownerId || context.actor.userId);

        let rawFacts: InspectionFact[];
        let roster: InspectionObject[] | null;
        let strictFields = true;

        if (input.useSyntheticDemo) {
          const version = await nextSyntheticVersion(auth.scope, source.source, 1);
          const synthetic = buildSyntheticFacts({
            source: source.source,
            organizationId: auth.scope.organizationId,
            spaceId: auth.scope.spaceIds[0]!,
            asOf,
            mode: "demo_initial",
            version,
            window: input.window,
            fieldMap: source.fieldMap,
          });
          rawFacts = synthetic.facts;
          roster = synthetic.roster;
          strictFields = false;
        } else {
          rawFacts = (input.facts ?? []).map((fact) => bindFactToScope(fact, auth.scope));
          roster =
            input.roster === undefined
              ? null
              : input.roster === null
                ? null
                : input.roster.map((item) => bindObjectToScope(item, auth.scope));
        }

        const result = await service.triggerInspection({
          sourceId: input.sourceId,
          scope: auth.scope,
          scopeRevision: input.scopeRevision,
          trigger: input.trigger,
          asOf,
          window: input.window,
          freshUntil: input.freshUntil,
          rawFacts,
          roster,
          policy,
          extractionOptions: { strictFields },
          incremental: input.incremental,
        });

        return {
          snapshotId: result.snapshotId,
          findingsCount: result.findings.length,
          createdCases: result.createdCases,
          updatedCases: result.updatedCases,
          notificationsSent: result.notificationsSent,
          generatedProposals: result.generatedProposals,
          strippedFields: result.strippedFields,
          skippedFromInspection: result.skippedFromInspection,
          hindsight: result.hindsight,
        };
      }),

      backfillSource: procedures.backfillSource.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        const source = await loadAuthorizedSource(auth, input.sourceId);
        const asOf = input.asOf ?? now();
        const policy = resolvePolicy(input.policy, source.ownerId || context.actor.userId);

        let rawFacts: InspectionFact[];
        let roster: InspectionObject[] | null;
        let strictFields = true;

        if (input.useSyntheticDemo) {
          const version = await nextSyntheticVersion(auth.scope, source.source, 1);
          const synthetic = buildSyntheticFacts({
            source: source.source,
            organizationId: auth.scope.organizationId,
            spaceId: auth.scope.spaceIds[0]!,
            asOf,
            mode: "demo_backfill",
            version,
            window: input.window,
            fieldMap: source.fieldMap,
          });
          rawFacts = synthetic.facts;
          roster = synthetic.roster;
          strictFields = false;
        } else {
          rawFacts = (input.facts ?? []).map((fact) => bindFactToScope(fact, auth.scope));
          roster =
            input.roster === undefined
              ? null
              : input.roster === null
                ? null
                : input.roster.map((item) => bindObjectToScope(item, auth.scope));
        }

        const result = await service.backfillSourceWindow({
          sourceId: input.sourceId,
          scope: auth.scope,
          scopeRevision: input.scopeRevision,
          window: input.window,
          asOf,
          rawFacts,
          roster,
          policy,
          extractionOptions: { strictFields },
          incremental: input.incremental,
        });

        return {
          snapshotId: result.snapshotId,
          findingsCount: result.findings.length,
          createdCases: result.createdCases,
          updatedCases: result.updatedCases,
          notificationsSent: result.notificationsSent,
          generatedProposals: result.generatedProposals,
          strippedFields: result.strippedFields,
          skippedFromInspection: result.skippedFromInspection,
          filteredOutOfWindow: result.filteredOutOfWindow,
          hindsight: result.hindsight,
        };
      }),

      checkEscalations: procedures.checkEscalations.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        return service.checkEscalations({
          scope: auth.scope,
          policy: {
            escalationOwnerId: input.escalationOwnerId ?? context.actor.userId,
            escalationStepMinutes: input.escalationStepMinutes,
          },
          now: input.now,
        });
      }),

      listCases: procedures.listCases.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        const items = await service.listCases({
          organizationId: auth.scope.organizationId,
          spaceIds: auth.scope.spaceIds,
          source: input.source,
          status: input.status,
        });
        return { items };
      }),

      handoffCase: procedures.handoffCase.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        return service.handoffCase({
          caseId: input.caseId,
          scope: auth.scope,
          scopeRevision: input.scopeRevision,
          toOwnerId: input.toOwnerId,
          handedOffBy: context.actor.userId,
          reason: input.reason,
        });
      }),

      submitRemediation: procedures.submitRemediation.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        let effectiveScope = auth.scope;
        if (!auth.scope.canDrill) {
          const existing = await repository.getCaseById({
            organizationId: auth.scope.organizationId,
            caseId: input.caseId,
          });
          if (
            !existing ||
            !auth.scope.spaceIds.includes(existing.spaceId) ||
            existing.ownerId !== context.actor.userId
          ) {
            forbidden("Only the assigned remediation owner or a manager can submit evidence.");
          }
          effectiveScope = { ...auth.scope, canDrill: true };
        }
        return service.submitRemediation({
          caseId: input.caseId,
          scope: effectiveScope,
          scopeRevision: input.scopeRevision,
          submittedBy: context.actor.userId,
          summary: input.summary,
          evidenceRefs: input.evidenceRefs,
          acceptanceNotes: input.acceptanceNotes,
        });
      }),

      verifyAndCloseCase: procedures.verifyAndCloseCase.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);

        const existingCase = await repository.getCaseById({
          organizationId: auth.scope.organizationId,
          caseId: input.caseId,
        });
        if (!existingCase) {
          throw new InspectionError("NOT_FOUND", "Remediation case was not found.");
        }
        if (!auth.scope.spaceIds.includes(existingCase.spaceId)) {
          forbidden("Remediation case is outside authorized scope.");
        }

        if (input.useSyntheticRecompute) {
          const sourceId = input.sourceId ?? existingCase.sourceId;
          if (!sourceId) {
            throw new InspectionError(
              "BAD_REQUEST",
              "Synthetic recomputation requires a sourceId.",
            );
          }
          const source = await loadAuthorizedSource(auth, sourceId);
          const findings = await inspectionService.listFindings({
            scope: auth.scope,
            scopeRevision: input.scopeRevision,
            source: existingCase.source,
          });
          const targetFinding = findings.find((item) => item.key === existingCase.findingKey);
          const nextVersion = await nextSyntheticVersion(
            auth.scope,
            source.source,
            (targetFinding?.risk.version ?? 1) + 1,
          );
          const latestAsOfMs = Math.max(
            ...existingCase.rechecks.map((entry) => Date.parse(entry.asOf)),
            0,
          );
          const candidateAsOf = input.asOf ?? now();
          const asOf =
            Date.parse(candidateAsOf) > latestAsOfMs
              ? candidateAsOf
              : new Date(latestAsOfMs + 60_000).toISOString();
          const synthetic = buildSyntheticFacts({
            source: source.source,
            organizationId: auth.scope.organizationId,
            spaceId: existingCase.spaceId,
            asOf,
            mode: "recompute_passing",
            version: nextVersion,
            fieldMap: source.fieldMap,
          });
          return service.verifyAndCloseCase({
            caseId: input.caseId,
            scope: auth.scope,
            scopeRevision: input.scopeRevision,
            verifiedBy: context.actor.userId,
            maxMetricThreshold: input.maxMetricThreshold,
            requireIndependentReviewer: input.requireIndependentReviewer,
            recompute: {
              sourceId,
              asOf,
              rawFacts: synthetic.facts,
              roster: synthetic.roster,
              extractionOptions: { strictFields: false },
              incremental: true,
            },
          });
        }

        if (input.facts) {
          const sourceId = input.sourceId ?? existingCase.sourceId;
          if (!sourceId) {
            throw new InspectionError("BAD_REQUEST", "Recomputation requires a sourceId.");
          }
          await loadAuthorizedSource(auth, sourceId);
          const rawFacts = input.facts.map((fact) => bindFactToScope(fact, auth.scope));
          const roster =
            input.roster === undefined
              ? null
              : input.roster === null
                ? null
                : input.roster.map((item) => bindObjectToScope(item, auth.scope));
          return service.verifyAndCloseCase({
            caseId: input.caseId,
            scope: auth.scope,
            scopeRevision: input.scopeRevision,
            verifiedBy: context.actor.userId,
            maxMetricThreshold: input.maxMetricThreshold,
            requireIndependentReviewer: input.requireIndependentReviewer,
            recompute: {
              sourceId,
              asOf: input.asOf ?? now(),
              rawFacts,
              roster,
              incremental: true,
            },
          });
        }

        return service.verifyAndCloseCase({
          caseId: input.caseId,
          scope: auth.scope,
          scopeRevision: input.scopeRevision,
          verifiedBy: context.actor.userId,
          verificationSnapshotId: input.verificationSnapshotId,
          maxMetricThreshold: input.maxMetricThreshold,
          requireIndependentReviewer: input.requireIndependentReviewer,
        });
      }),

      listProposals: procedures.listProposals.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        const all = await service.listProposals({ organizationId: auth.scope.organizationId });
        const allowed = new Set(auth.scope.spaceIds);
        const items = all.filter((proposal) =>
          proposal.affectedSpaceIds.some((spaceId) => allowed.has(spaceId)),
        );
        return { items };
      }),

      generateProposals: procedures.generateProposals.handler(async ({ context, input }) => {
        const auth = await resolveAuthorizedContext(deps.prisma, context.actor, input.spaceIds);
        requireManager(auth.scope);
        const generated = await service.generateProposals({
          organizationId: auth.scope.organizationId,
          recurrenceThreshold: input.recurrenceThreshold,
        });
        const allowed = new Set(auth.scope.spaceIds);
        const items = generated.filter((proposal) =>
          proposal.affectedSpaceIds.some((spaceId) => allowed.has(spaceId)),
        );
        return { items };
      }),
    },
  };
}
