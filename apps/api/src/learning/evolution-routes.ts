import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { FeedbackSourceKind } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  GUEST_ROLE,
  IsolationError,
  isOwnerRole,
  organizationRole,
} from "@rakazo/db";
import type { learningEvolutionRpc } from "../../../../packages/contracts/src/spaces/learning-evolution-rpc.js";
import type { RouterContext } from "../routes/context.js";
import type { FeedbackSubmissionCaller } from "./evolution-service.js";
import { learningEvolutionService } from "./evolution-service.js";

type EvolutionAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<
        typeof learningEvolutionRpc,
        TInitialContext,
        TCurrentContext
      >
    : never;

type SpaceEvolutionAccess = {
  spaceId: string;
  organizationId: string;
  isManager: boolean;
};

const MANAGER_FEEDBACK_SOURCES: readonly FeedbackSourceKind[] = [
  "conversation",
  "acceptance",
  "knowledge",
  "inspection",
];

const MEMBER_FEEDBACK_SOURCES: readonly FeedbackSourceKind[] = ["conversation", "knowledge"];

function requireTenantScope(actor: Pick<Actor, "spaceId" | "userId">): void {
  const current = currentDbContext();
  if (
    !actor.spaceId ||
    !actor.userId ||
    current?.kind !== "tenant" ||
    current.spaceId !== actor.spaceId ||
    current.userId !== actor.userId
  ) {
    throw new IsolationError();
  }
}

async function resolveSpaceEvolutionAccess(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceEvolutionAccess> {
  requireTenantScope(actor);
  const membership = await prisma.spaceMember.findFirst({
    where: {
      spaceId: actor.spaceId,
      userId: actor.userId,
      space: { pausedAt: null, deletingAt: null },
      member: { user: { deactivatedAt: null } },
    },
    select: {
      organizationId: true,
      role: true,
      member: { select: { role: true } },
    },
  });
  if (!membership) {
    throw new ClientError(
      "FORBIDDEN",
      "Active space membership is required for learning evolution.",
      "SPACE_MEMBERSHIP_REQUIRED",
    );
  }
  if (membership.member.role === GUEST_ROLE) {
    throw new ClientError(
      "FORBIDDEN",
      "Guests cannot access learning evolution operations.",
      "LEARNING_EVOLUTION_FORBIDDEN",
    );
  }
  const isManager =
    isOwnerRole(membership.role) || organizationRole(membership.member.role) !== "member";
  return {
    spaceId: actor.spaceId,
    organizationId: membership.organizationId,
    isManager,
  };
}

async function requireEvolutionManager(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceEvolutionAccess> {
  const access = await resolveSpaceEvolutionAccess(prisma, actor);
  if (!access.isManager) {
    throw new ClientError(
      "FORBIDDEN",
      "Only space or organization managers can manage learning evolutions.",
      "LEARNING_EVOLUTION_MANAGER_REQUIRED",
    );
  }
  return access;
}

function resolveFeedbackSubmissionIdentity(
  actor: Pick<Actor, "spaceId" | "userId">,
  access: SpaceEvolutionAccess,
): {
  caller: FeedbackSubmissionCaller;
  authorizedSourceKinds: readonly FeedbackSourceKind[];
} {
  if (access.isManager) {
    return {
      caller: {
        kind: "authorized_service",
        serviceId: `space-manager:${access.spaceId}:${actor.userId}`,
        actorUserId: actor.userId,
      },
      authorizedSourceKinds: MANAGER_FEEDBACK_SOURCES,
    };
  }
  return {
    caller: {
      kind: "self_feedback",
      actorUserId: actor.userId,
      subjectUserId: actor.userId,
    },
    authorizedSourceKinds: MEMBER_FEEDBACK_SOURCES,
  };
}

export function learningEvolutionRoutes({ deps, authed }: RouterContext) {
  const service = learningEvolutionService();
  const procedures = (authed as RouterContext["authed"] & EvolutionAuthed).learningEvolution;
  return {
    learningEvolution: {
      recordOutcome: procedures.recordOutcome.handler(async ({ context, input }) => {
        const access = await resolveSpaceEvolutionAccess(deps.prisma, context.actor);
        const { caller, authorizedSourceKinds } = resolveFeedbackSubmissionIdentity(
          context.actor,
          access,
        );
        return service.recordFeedbackOutcomes({
          caller,
          authorizedSourceKinds,
          events: input.events,
          existingEvents: input.existingEvents,
          targetRevisionIds: input.targetRevisionIds,
        });
      }),
      propose: procedures.propose.handler(async ({ context, input }) => {
        await requireEvolutionManager(deps.prisma, context.actor);
        return service.buildEvolutionProposal(input);
      }),
      evaluateActivation: procedures.evaluateActivation.handler(async ({ context, input }) => {
        await requireEvolutionManager(deps.prisma, context.actor);
        return service.evaluateActivationGate(input);
      }),
      compare: procedures.compare.handler(async ({ context, input }) => {
        await requireEvolutionManager(deps.prisma, context.actor);
        return service.getEvolutionComparison(input);
      }),
    },
  };
}
