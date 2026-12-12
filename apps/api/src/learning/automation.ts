import { configureLearningCompilation } from "@rakazo/adapters/learning";
import type { Actor, RpcInput, RpcOutput } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  managedOrganizationId,
  OrganizationAdminRequiredError,
} from "@rakazo/db";
import type { RouterDeps } from "../router.js";

type Manager = Pick<Actor, "spaceId" | "userId">;
type Read = RpcInput<"learning/automation">;
type Configure = RpcInput<"learning/configureAutomation">;
const sources = [
  ["conversation", "conversations"],
  ["document", "documents"],
  ["memory", "memories"],
] as const;

async function authorization(tx: Prisma.TransactionClient, actor: Manager, revision: number) {
  const { spaceId, userId } = actor;
  const tenant = currentDbContext();
  if (tenant?.kind !== "tenant" || tenant.spaceId !== spaceId || tenant.userId !== userId)
    throw new IsolationError();
  const organizationId = await managedOrganizationId(tx, actor);
  if (!organizationId) throw new OrganizationAdminRequiredError();
  const member = await tx.spaceMember.findFirst({
    where: {
      spaceId,
      organizationId,
      userId,
      space: { pausedAt: null, deletingAt: null },
      member: { user: { deactivatedAt: null } },
    },
    select: { id: true },
  });
  if (!member) throw new IsolationError();
  const policy = await tx.learningPolicy.findFirst({
    where: { spaceId, organizationId, revision, enabled: true, recipientOrgId: organizationId },
    select: { connectionId: true, conversations: true, documents: true, memories: true },
  });
  if (!policy?.connectionId)
    throw new ClientError("CONFLICT", "Review the current learning authorization.");
  const kinds = sources.flatMap(([kind, flag]) => (policy[flag] ? [kind] : []));
  return { organizationId, connectionId: policy.connectionId, kinds };
}

export function learningAutomation(deps: Pick<RouterDeps, "prisma" | "learningModel" | "events">) {
  const { prisma } = deps;
  return {
    read(
      actor: Manager,
      { expectedRevision: revision }: Read,
    ): Promise<RpcOutput<"learning/automation">> {
      return prisma.$transaction(
        async (tx) => {
          const { organizationId, kinds } = await authorization(tx, actor, revision);
          const cursors = await tx.learningCursor.findMany({
            where: {
              spaceId: actor.spaceId,
              organizationId,
              policyRevision: revision,
              kind: { in: kinds },
            },
            select: {
              kind: true,
              completed: true,
              compilationQueue: { select: { enabled: true, enabledAt: true, completed: true } },
            },
          });
          return {
            revision,
            sources: kinds.map((kind) => {
              const cursor = cursors.find((item) => item.kind === kind);
              const queue = cursor?.compilationQueue;
              // Only the contiguous captured prefix can enter compilation. Issued
              // events may still await capture, even when a queue already exists.
              const captured = cursor?.completed ?? 0n;
              const completed = queue?.completed ?? 0n;
              if (completed > captured) throw new IsolationError();
              return {
                kind,
                enabled: queue?.enabled ?? false,
                completed: completed.toString(),
                captured: captured.toString(),
                enabledAt: queue?.enabledAt?.toISOString() ?? null,
              };
            }),
          };
        },
        { isolationLevel: "RepeatableRead" },
      );
    },
    async configure(actor: Manager, input: Configure) {
      const { expectedRevision: revision, kind, enabled, confirmed } = input;
      if (confirmed !== true)
        throw new ClientError("BAD_REQUEST", "Confirm the automation change.");
      const { organizationId, connectionId, kinds } = await prisma.$transaction((tx) =>
        authorization(tx, actor, revision),
      );
      if (!kinds.includes(kind))
        throw new ClientError("FORBIDDEN", "This source is outside the learning authorization.");
      if (enabled && !deps.learningModel)
        throw new ClientError("SERVICE_UNAVAILABLE", "Learning model unavailable.");
      // The adapter rechecks the manager, exact recipient and policy revision
      // under the write lock. Consent alone never runs a model or publishes.
      const saved = await configureLearningCompilation(
        prisma,
        { revision, kind, connectionId },
        enabled,
      );
      await deps.events?.publishOrganizationChange?.(organizationId);
      return { enabled: saved };
    },
  };
}
