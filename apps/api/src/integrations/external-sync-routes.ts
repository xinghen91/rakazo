import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor, externalSyncRpc } from "@rakazo/contracts";
import type {
  ExternalChannelSyncEngineOptions,
  ExternalChannelSyncRepository,
  GitLabSyncTransport,
  WeComTransport,
} from "@rakazo/core";
import { ClientError, createExternalChannelSyncEngine } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  GUEST_ROLE,
  IsolationError,
  isOwnerRole,
  organizationRole,
} from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";
import { createPrismaExternalSyncRepository } from "./external-sync-prisma-repository.js";

type ExternalSyncAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<typeof externalSyncRpc, TInitialContext, TCurrentContext>
    : never;

type SpaceSyncAccess = {
  spaceId: string;
  organizationId: string;
  isManager: boolean;
};

type ExternalSyncRoutesOptions = {
  repository?: ExternalChannelSyncRepository;
  gitlabTransport?: GitLabSyncTransport;
  wecomTransport?: WeComTransport;
  now?: () => string;
};

function hasExternalSyncChannelDelegate(prisma: PrismaClient | undefined): prisma is PrismaClient {
  return (
    typeof prisma === "object" &&
    prisma !== null &&
    "externalSyncChannel" in prisma &&
    typeof prisma.externalSyncChannel === "object" &&
    prisma.externalSyncChannel !== null
  );
}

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

async function resolveSpaceSyncAccess(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceSyncAccess> {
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
      "Active space membership is required for external integration sync.",
      "SPACE_MEMBERSHIP_REQUIRED",
    );
  }
  if (membership.member.role === GUEST_ROLE) {
    throw new ClientError(
      "FORBIDDEN",
      "Guests cannot access external integration channels.",
      "EXTERNAL_SYNC_FORBIDDEN",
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

async function requireSyncManager(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceSyncAccess> {
  const access = await resolveSpaceSyncAccess(prisma, actor);
  if (!access.isManager) {
    throw new ClientError(
      "FORBIDDEN",
      "Only space owners or organization admins can manage and run external sync channels.",
      "EXTERNAL_SYNC_MANAGER_REQUIRED",
    );
  }
  return access;
}

export function externalSyncRoutes(
  { deps, authed }: RouterContext,
  options: ExternalSyncRoutesOptions = {},
) {
  let cachedEngine: ReturnType<typeof createExternalChannelSyncEngine> | undefined;
  const getEngine = () => {
    if (!cachedEngine) {
      const repository =
        options.repository ??
        (hasExternalSyncChannelDelegate(deps.prisma)
          ? createPrismaExternalSyncRepository(deps.prisma, deps.secrets)
          : undefined);
      const engineOptions: ExternalChannelSyncEngineOptions = {
        repository,
        gitlabTransport: options.gitlabTransport,
        wecomTransport: options.wecomTransport,
        now: options.now,
      };
      cachedEngine = createExternalChannelSyncEngine(engineOptions);
    }
    return cachedEngine;
  };
  const procedures = (authed as RouterContext["authed"] & ExternalSyncAuthed).externalSync;

  return {
    externalSync: {
      listChannels: procedures.listChannels.handler(async ({ context, input }) => {
        const access = await resolveSpaceSyncAccess(deps.prisma, context.actor);
        const channels = await getEngine().listChannels(access.spaceId);
        return input?.provider
          ? channels.filter((channel) => channel.provider === input.provider)
          : channels;
      }),

      upsertChannel: procedures.upsertChannel.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        const engine = getEngine();
        if (input.provider === "gitlab_issues") {
          return await engine.upsertChannel({
            spaceId: access.spaceId,
            channelId: input.channelId,
            provider: "gitlab_issues",
            name: input.name,
            enabled: input.enabled,
            config: input.config,
            credentials: input.credentials,
          });
        }
        return await engine.upsertChannel({
          spaceId: access.spaceId,
          channelId: input.channelId,
          provider: "wecom",
          name: input.name,
          enabled: input.enabled,
          config: input.config,
          credentials: input.credentials,
        });
      }),

      disableChannel: procedures.disableChannel.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        return await getEngine().disableChannel(access.spaceId, input.channelId);
      }),

      syncGitLabIssue: procedures.syncGitLabIssue.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        return await getEngine().syncGitLabOutbound({
          spaceId: access.spaceId,
          channelId: input.channelId,
          deliveryId: input.deliveryId,
          ticket: input.ticket,
          externalId: input.externalId,
          expectedRemoteVersion: input.expectedRemoteVersion,
          expectedRemoteUpdatedAt: input.expectedRemoteUpdatedAt,
        });
      }),

      sendWeComNotice: procedures.sendWeComNotice.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        return await getEngine().sendWeComNotice({
          spaceId: access.spaceId,
          channelId: input.channelId,
          deliveryId: input.deliveryId,
          title: input.title,
          body: input.body,
          linkUrl: input.linkUrl,
          relatedTicketId: input.relatedTicketId,
          relatedInspectionId: input.relatedInspectionId,
          recipientUserIds: input.recipientUserIds,
        });
      }),

      ingestInboundEvent: procedures.ingestInboundEvent.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        const engine = getEngine();
        if (input.provider === "gitlab_issues") {
          const result = await engine.syncGitLabInbound({
            spaceId: access.spaceId,
            channelId: input.channelId,
            deliveryId: input.deliveryId,
            webhookToken: input.webhookToken,
            issue: input.issue,
            localTicket: input.localTicket,
          });
          return { provider: "gitlab_issues" as const, ...result };
        }
        const result = await engine.ingestWeComInbound({
          spaceId: access.spaceId,
          channelId: input.channelId,
          deliveryId: input.deliveryId,
          callbackToken: input.callbackToken,
          externalMessageId: input.externalMessageId,
          senderExternalId: input.senderExternalId,
          text: input.text,
          explicitTicketRef: input.explicitTicketRef,
          knownTickets: input.knownTickets,
        });
        return { provider: "wecom" as const, ...result };
      }),

      listReceipts: procedures.listReceipts.handler(async ({ context, input }) => {
        const access = await resolveSpaceSyncAccess(deps.prisma, context.actor);
        return await getEngine().listReceipts(access.spaceId, input);
      }),
    },
  };
}
