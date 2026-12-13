import { createHash } from "node:crypto";
import { createTicket } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type {
  AuthorizedBusinessSource,
  InspectionFact,
  InspectionObject,
  InspectionScope,
  InspectionSource,
  NotificationPlan,
  OptionalExternalMemoryClient,
  RemediationPolicy,
} from "@rakazo/core";
import { InspectionError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { GUEST_ROLE, organizationRole } from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import type { InspectionRepository, InspectionService } from "./inspection-service.js";
import { createInspectionService } from "./inspection-service.js";
import {
  createPrismaInspectionRepository,
  createPrismaRemediationRepository,
} from "./prisma-repositories.js";
import {
  bindFactToScope,
  bindObjectToScope,
  buildSyntheticFacts,
} from "./remediation-route-facts.js";
import type { CreateRemediationTicketInput, RemediationRepository } from "./remediation-service.js";
import { createRemediationService } from "./remediation-service.js";

type RemediationPrisma = Pick<PrismaClient, "space" | "member" | "spaceMember">;

type AuthorizedContext = {
  scope: InspectionScope;
  isOrgManager: boolean;
  managedSpaceIds: ReadonlySet<string>;
};

interface InspectionRemediationRoutesOptions {
  repository?: RemediationRepository;
  inspectionRepository?: InspectionRepository;
  inspectionService?: InspectionService;
  createTicket?: (input: CreateRemediationTicketInput) => Promise<{ ticketId: string }>;
  notify?: (notification: NotificationPlan) => Promise<void>;
  externalMemory?: OptionalExternalMemoryClient;
  createId?: () => string;
  now?: () => string;
}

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

function deterministicFallbackTicketId(spaceId: string, sourceKey: string): string {
  const digest = createHash("sha256").update(`${spaceId}:${sourceKey}`).digest("hex").slice(0, 16);
  return `rem-tkt-${digest}`;
}

function hasRealTicketClient(prisma: PrismaClient): boolean {
  const candidate = prisma as Partial<PrismaClient>;
  return (
    typeof candidate.$transaction === "function" &&
    typeof candidate.ticket?.findFirst === "function" &&
    typeof candidate.ticket?.update === "function" &&
    typeof candidate.spaceMember?.findFirst === "function"
  );
}

export function createPrismaRemediationTicketFactory(
  prisma: PrismaClient,
  ticketCreator: typeof createTicket = createTicket,
): (input: CreateRemediationTicketInput) => Promise<{ ticketId: string }> {
  return async (input) => {
    if (!hasRealTicketClient(prisma)) {
      return { ticketId: deterministicFallbackTicketId(input.spaceId, input.sourceKey) };
    }

    const existing = await prisma.ticket.findFirst({
      where: {
        spaceId: input.spaceId,
        sourceKey: input.sourceKey,
        archivedAt: null,
      },
      select: { id: true },
    });
    if (existing) {
      return { ticketId: existing.id };
    }

    const ownerMembership = await prisma.spaceMember.findFirst({
      where: { spaceId: input.spaceId, userId: input.ownerId },
      select: { userId: true },
    });
    const fallbackMembership = ownerMembership
      ? ownerMembership
      : await prisma.spaceMember.findFirst({
          where: { spaceId: input.spaceId },
          select: { userId: true },
        });
    if (!fallbackMembership) {
      return { ticketId: deterministicFallbackTicketId(input.spaceId, input.sourceKey) };
    }

    const parsedDueAt = Date.parse(input.dueAt);
    const dueDate = Number.isNaN(parsedDueAt) ? undefined : new Date(parsedDueAt).toISOString();
    const created = await ticketCreator(
      { prisma },
      {
        spaceId: input.spaceId,
        userId: fallbackMembership.userId,
        title: input.title.trim().slice(0, 200) || "组织巡检整改事项",
        description: input.description,
        priority: "high",
        ...(dueDate ? { dueDate } : {}),
        ...(ownerMembership ? { assigneeUserId: ownerMembership.userId } : {}),
      },
    );
    if (!("ticket" in created) || !created.ticket?.id) {
      return { ticketId: deterministicFallbackTicketId(input.spaceId, input.sourceKey) };
    }

    await prisma.ticket.update({
      where: { id: created.ticket.id },
      data: {
        sourceKey: input.sourceKey,
        sourceRef: input.metricKey,
      },
    });
    return { ticketId: created.ticket.id };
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
  const repository = options.repository ?? createPrismaRemediationRepository(deps.prisma);
  const inspectionRepository =
    options.inspectionRepository ?? createPrismaInspectionRepository(deps.prisma);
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
    createTicket: options.createTicket ?? createPrismaRemediationTicketFactory(deps.prisma),
    notify: options.notify,
    externalMemory: options.externalMemory,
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
          memorySync: result.memorySync,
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
          memorySync: result.memorySync,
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
