import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  GUEST_ROLE,
  IsolationError,
  isOwnerRole,
  organizationRole,
} from "@rakazo/db";
import type { externalSyncRpc } from "../../../../packages/contracts/src/integrations/external-sync-rpc.js";
import type {
  ExternalChannelSyncEngineOptions,
  ExternalChannelSyncRepository,
  GitLabSyncTransport,
  WeComTransport,
} from "../../../../packages/core/src/integrations/external-channel-sync.js";
import { createExternalChannelSyncEngine } from "../../../../packages/core/src/integrations/external-channel-sync.js";
import type { RouterContext } from "../routes/context.js";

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

export type ExternalSyncRoutesOptions = {
  repository?: ExternalChannelSyncRepository;
  gitlabTransport?: GitLabSyncTransport;
  wecomTransport?: WeComTransport;
  now?: () => string;
};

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
  const engineOptions: ExternalChannelSyncEngineOptions = {
    repository: options.repository,
    gitlabTransport: options.gitlabTransport,
    wecomTransport: options.wecomTransport,
    now: options.now,
  };
  const engine = createExternalChannelSyncEngine(engineOptions);
  const procedures = (authed as RouterContext["authed"] & ExternalSyncAuthed).externalSync;

  return {
    externalSync: {
      listChannels: procedures.listChannels.handler(async ({ context, input }) => {
        const access = await resolveSpaceSyncAccess(deps.prisma, context.actor);
        const channels = engine.listChannels(access.spaceId);
        return input?.provider
          ? channels.filter((channel) => channel.provider === input.provider)
          : channels;
      }),

      upsertChannel: procedures.upsertChannel.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        if (input.provider === "gitlab_issues") {
          return engine.upsertChannel({
            spaceId: access.spaceId,
            channelId: input.channelId,
            provider: "gitlab_issues",
            name: input.name,
            enabled: input.enabled,
            config: input.config,
            credentials: input.credentials,
          });
        }
        return engine.upsertChannel({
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
        return engine.disableChannel(access.spaceId, input.channelId);
      }),

      syncGitLabIssue: procedures.syncGitLabIssue.handler(async ({ context, input }) => {
        const access = await requireSyncManager(deps.prisma, context.actor);
        return engine.syncGitLabOutbound({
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
        return engine.sendWeComNotice({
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
        if (input.provider === "gitlab_issues") {
          const result = engine.syncGitLabInbound({
            spaceId: access.spaceId,
            channelId: input.channelId,
            deliveryId: input.deliveryId,
            webhookToken: input.webhookToken,
            issue: input.issue,
            localTicket: input.localTicket,
          });
          return { provider: "gitlab_issues" as const, ...result };
        }
        const result = engine.ingestWeComInbound({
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
        return engine.listReceipts(access.spaceId, input);
      }),
    },
  };
}
