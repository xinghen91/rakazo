import {
  computeTwoWaySyncPlan,
  fetchGitLabIssues,
  mapGitLabIssueToTicketPatch,
  pushGitLabIssue,
  testCnImChannel,
  testGitLabConnection,
  verifyCnImChannelConfig,
} from "@rakazo/adapters";
import {
  CURATED_MARKETPLACE_AGENTS,
  CURATED_MARKETPLACE_SKILLS,
  findMarketplaceAgent,
  findMarketplaceSkill,
  normalizeBoundSkillNames,
} from "@rakazo/contracts";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./context.js";

function toIso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function integrationsSyncRoutes(ctx: RouterContext) {
  const { deps, authed, repos, agentSkills } = ctx;

  async function ensureSpaceSkillFromCatalog(
    actor: Parameters<typeof agentSkills.create>[0],
    skillId: string,
  ): Promise<{ entityId: string; name: string; alreadyInstalled: boolean }> {
    const pack = findMarketplaceSkill(skillId);
    if (!pack) {
      throw new ORPCError("NOT_FOUND", { message: "未找到对应的市场技能包。" });
    }
    const existingInstall = await deps.prisma.marketplaceInstall.findUnique({
      where: {
        spaceId_kind_catalogItemId: {
          spaceId: actor.spaceId,
          kind: "skill",
          catalogItemId: pack.id,
        },
      },
    });
    if (existingInstall) {
      return { entityId: existingInstall.installedEntityId, name: pack.name, alreadyInstalled: true };
    }

    let skillEntityId: string;
    const existingSkill = await deps.prisma.agentSkill.findFirst({
      where: {
        spaceId: actor.spaceId,
        name: { equals: pack.name, mode: "insensitive" },
      },
      select: { id: true },
    });
    if (existingSkill) {
      skillEntityId = existingSkill.id;
    } else {
      const created = await agentSkills.create(actor, {
        name: pack.name,
        description: pack.summary,
        body: pack.instructions,
      });
      skillEntityId = created.id;
    }

    await deps.prisma.marketplaceInstall.create({
      data: {
        spaceId: actor.spaceId,
        kind: "skill",
        catalogItemId: pack.id,
        installedEntityId: skillEntityId,
        installedByUserId: actor.userId,
      },
    });
    return { entityId: skillEntityId, name: pack.name, alreadyInstalled: false };
  }

  return {
    marketplace: {
      catalog: authed.marketplace.catalog.handler(async ({ context }) => {
        const installs = await deps.prisma.marketplaceInstall.findMany({
          where: { spaceId: context.actor.spaceId },
        });
        const agentMap = new Map(
          installs.filter((row) => row.kind === "agent").map((row) => [row.catalogItemId, row.installedEntityId]),
        );
        const skillMap = new Map(
          installs.filter((row) => row.kind === "skill").map((row) => [row.catalogItemId, row.installedEntityId]),
        );
        return {
          agents: CURATED_MARKETPLACE_AGENTS.map((item) => ({
            ...item,
            recommendedSkills: [...item.recommendedSkills],
            installed: agentMap.has(item.id),
            installedBotId: agentMap.get(item.id) ?? null,
          })),
          skills: CURATED_MARKETPLACE_SKILLS.map((item) => ({
            ...item,
            requiredTools: [...item.requiredTools],
            installed: skillMap.has(item.id),
            installedSkillId: skillMap.get(item.id) ?? null,
          })),
        };
      }),

      installAgent: authed.marketplace.installAgent.handler(async ({ context, input }) => {
        const tpl = findMarketplaceAgent(input.templateId);
        if (!tpl) {
          throw new ORPCError("NOT_FOUND", { message: "未找到对应的市场 Agent 模板。" });
        }
        const existing = await deps.prisma.marketplaceInstall.findUnique({
          where: {
            spaceId_kind_catalogItemId: {
              spaceId: context.actor.spaceId,
              kind: "agent",
              catalogItemId: tpl.id,
            },
          },
        });
        if (existing) {
          return {
            ok: true as const,
            kind: "agent" as const,
            itemId: tpl.id,
            installedEntityId: existing.installedEntityId,
            alreadyInstalled: true,
          };
        }

        const boundSkillNames: string[] = [];
        if (input.installRecommendedSkills) {
          for (const skillId of tpl.recommendedSkills) {
            const pack = findMarketplaceSkill(skillId);
            if (!pack) continue;
            await ensureSpaceSkillFromCatalog(context.actor, pack.id);
            boundSkillNames.push(pack.name);
          }
        }

        const createdBot = await repos.createBot(context.actor, {
          name: input.customName?.trim() || tpl.name,
          description: tpl.summary,
          instructions: tpl.systemPrompt,
          boundSkillNames,
        });

        await deps.prisma.bot.update({
          where: { id: createdBot.id },
          data: {
            maxTaskConcurrency: tpl.defaultConcurrency,
            maxRunMinutes: tpl.defaultMaxRunMinutes,
          },
        });

        await deps.prisma.marketplaceInstall.create({
          data: {
            spaceId: context.actor.spaceId,
            kind: "agent",
            catalogItemId: tpl.id,
            installedEntityId: createdBot.id,
            installedByUserId: context.actor.userId,
          },
        });

        return {
          ok: true as const,
          kind: "agent" as const,
          itemId: tpl.id,
          installedEntityId: createdBot.id,
          alreadyInstalled: false,
        };
      }),

      installSkill: authed.marketplace.installSkill.handler(async ({ context, input }) => {
        const installed = await ensureSpaceSkillFromCatalog(context.actor, input.skillId);
        if (input.targetBotIds && input.targetBotIds.length > 0) {
          const bots = await deps.prisma.bot.findMany({
            where: {
              spaceId: context.actor.spaceId,
              id: { in: input.targetBotIds },
            },
            select: { id: true, boundSkillNames: true },
          });
          for (const bot of bots) {
            const nextSkills = normalizeBoundSkillNames([...bot.boundSkillNames, installed.name]);
            await deps.prisma.bot.update({
              where: { id: bot.id },
              data: { boundSkillNames: nextSkills },
            });
          }
        }
        return {
          ok: true as const,
          kind: "skill" as const,
          itemId: input.skillId,
          installedEntityId: installed.entityId,
          alreadyInstalled: installed.alreadyInstalled,
        };
      }),

      uninstallSkill: authed.marketplace.uninstallSkill.handler(async ({ context, input }) => {
        const pack = findMarketplaceSkill(input.skillId);
        if (!pack) {
          throw new ORPCError("NOT_FOUND", { message: "未找到对应的市场技能包。" });
        }
        const existing = await deps.prisma.marketplaceInstall.findUnique({
          where: {
            spaceId_kind_catalogItemId: {
              spaceId: context.actor.spaceId,
              kind: "skill",
              catalogItemId: pack.id,
            },
          },
        });
        if (existing) {
          await deps.prisma.marketplaceInstall.delete({ where: { id: existing.id } });
          await agentSkills.remove(context.actor, existing.installedEntityId).catch(() => undefined);
        }
        const dropSet = new Set([pack.id.toLowerCase(), pack.slug.toLowerCase(), pack.name.toLowerCase()]);
        const spaceBots = await deps.prisma.bot.findMany({
          where: { spaceId: context.actor.spaceId },
          select: { id: true, boundSkillNames: true },
        });
        for (const bot of spaceBots) {
          const filtered = bot.boundSkillNames.filter((s) => !dropSet.has(s.toLowerCase()));
          if (filtered.length !== bot.boundSkillNames.length) {
            await deps.prisma.bot.update({
              where: { id: bot.id },
              data: { boundSkillNames: filtered },
            });
          }
        }
        return { ok: true as const };
      }),
    },

    gitlabSync: {
      list: authed.gitlabSync.list.handler(async ({ context }) => {
        const connections = await deps.prisma.gitLabSyncConnection.findMany({
          where: { spaceId: context.actor.spaceId },
          orderBy: { updatedAt: "desc" },
          include: { issueLinks: { orderBy: { lastSyncedAt: "desc" }, take: 50 } },
        });
        return {
          connections: connections.map((row) => ({
            id: row.id,
            spaceId: row.spaceId,
            name: row.name,
            baseUrl: row.baseUrl,
            projectPath: row.projectPath,
            direction: row.direction as "bidirectional" | "pull_only" | "push_only",
            enabled: row.enabled,
            syncComments: row.syncComments,
            syncLabels: row.syncLabels,
            hasAccessToken: Boolean(row.accessTokenEnc),
            webhookUrl: `${deps.env.webOrigin.replace(/\/+$/, "")}/api/webhooks/gitlab/${row.id}`,
            lastSyncedAt: toIso(row.lastSyncedAt),
            lastSyncSummary: row.lastSyncSummary,
            updatedAt: row.updatedAt.toISOString(),
          })),
          links: connections.flatMap((conn) =>
            conn.issueLinks.map((link) => ({
              id: link.id,
              connectionId: link.connectionId,
              ticketId: link.ticketId,
              gitlabIssueIid: link.gitlabIssueIid,
              gitlabIssueUrl: link.gitlabIssueUrl,
              gitlabState: link.gitlabState === "closed" ? ("closed" as const) : ("opened" as const),
              lastSyncedAt: link.lastSyncedAt.toISOString(),
            })),
          ),
        };
      }),

      save: authed.gitlabSync.save.handler(async ({ context, input }) => {
        const spaceId = context.actor.spaceId;
        const row = input.id
          ? await deps.prisma.gitLabSyncConnection.update({
              where: { id: input.id, spaceId },
              data: {
                name: input.name,
                baseUrl: input.baseUrl,
                projectPath: input.projectPath,
                ...(input.accessToken ? { accessTokenEnc: input.accessToken } : {}),
                ...(input.webhookSecret !== undefined ? { webhookSecret: input.webhookSecret } : {}),
                direction: input.direction,
                enabled: input.enabled,
                syncComments: input.syncComments,
                syncLabels: input.syncLabels,
              },
            })
          : await deps.prisma.gitLabSyncConnection.upsert({
              where: { spaceId_projectPath: { spaceId, projectPath: input.projectPath } },
              update: {
                name: input.name,
                baseUrl: input.baseUrl,
                ...(input.accessToken ? { accessTokenEnc: input.accessToken } : {}),
                ...(input.webhookSecret !== undefined ? { webhookSecret: input.webhookSecret } : {}),
                direction: input.direction,
                enabled: input.enabled,
                syncComments: input.syncComments,
                syncLabels: input.syncLabels,
              },
              create: {
                spaceId,
                name: input.name,
                baseUrl: input.baseUrl,
                projectPath: input.projectPath,
                accessTokenEnc: input.accessToken ?? null,
                webhookSecret: input.webhookSecret ?? null,
                direction: input.direction,
                enabled: input.enabled,
                syncComments: input.syncComments,
                syncLabels: input.syncLabels,
              },
            });

        return {
          id: row.id,
          spaceId: row.spaceId,
          name: row.name,
          baseUrl: row.baseUrl,
          projectPath: row.projectPath,
          direction: row.direction as "bidirectional" | "pull_only" | "push_only",
          enabled: row.enabled,
          syncComments: row.syncComments,
          syncLabels: row.syncLabels,
          hasAccessToken: Boolean(row.accessTokenEnc),
          webhookUrl: `${deps.env.webOrigin.replace(/\/+$/, "")}/api/webhooks/gitlab/${row.id}`,
          lastSyncedAt: toIso(row.lastSyncedAt),
          lastSyncSummary: row.lastSyncSummary,
          updatedAt: row.updatedAt.toISOString(),
        };
      }),

      remove: authed.gitlabSync.remove.handler(async ({ context, input }) => {
        await deps.prisma.gitLabSyncConnection.deleteMany({
          where: { id: input.id, spaceId: context.actor.spaceId },
        });
        return { ok: true as const };
      }),

      test: authed.gitlabSync.test.handler(async ({ context, input }) => {
        const conn = await deps.prisma.gitLabSyncConnection.findFirst({
          where: { id: input.id, spaceId: context.actor.spaceId },
        });
        if (!conn) {
          throw new ORPCError("NOT_FOUND", { message: "未找到 GitLab 同步配置。" });
        }
        return testGitLabConnection({
          baseUrl: conn.baseUrl,
          projectPath: conn.projectPath,
          accessToken: conn.accessTokenEnc ?? "",
        });
      }),

      syncNow: authed.gitlabSync.syncNow.handler(async ({ context, input }) => {
        const conn = await deps.prisma.gitLabSyncConnection.findFirst({
          where: { id: input.id, spaceId: context.actor.spaceId },
          include: { issueLinks: true },
        });
        if (!conn) {
          throw new ORPCError("NOT_FOUND", { message: "未找到 GitLab 同步配置。" });
        }
        if (!conn.accessTokenEnc) {
          throw new ORPCError("BAD_REQUEST", { message: "请先填写 GitLab Access Token 再执行双向同步。" });
        }

        const board = await deps.prisma.board.findFirst({
          where: { spaceId: context.actor.spaceId },
          orderBy: { createdAt: "asc" },
        });
        if (!board) {
          throw new ORPCError("NOT_FOUND", { message: "当前空间尚未初始化任务看板。" });
        }

        const remoteIssues = await fetchGitLabIssues(
          { baseUrl: conn.baseUrl, projectPath: conn.projectPath, accessToken: conn.accessTokenEnc },
          input.limit,
        );
        const localTickets = await deps.prisma.ticket.findMany({
          where: { spaceId: context.actor.spaceId, archivedAt: null },
          orderBy: { updatedAt: "desc" },
          take: input.limit,
        });

        const plan = computeTwoWaySyncPlan({
          direction: conn.direction as "bidirectional" | "pull_only" | "push_only",
          remoteIssues,
          localTickets: localTickets.map((t) => ({
            id: t.id,
            title: t.title,
            description: t.description,
            status: t.status,
            priority: (t.priority as "low" | "normal" | "high" | "urgent") ?? "normal",
            updatedAt: t.updatedAt.toISOString(),
          })),
          links: conn.issueLinks.map((l) => ({ ticketId: l.ticketId, gitlabIssueIid: l.gitlabIssueIid })),
        });

        let pulledCount = 0;
        let pushedCount = 0;
        let updatedCount = 0;

        let nextNumber =
          (await deps.prisma.ticket.aggregate({ where: { boardId: board.id }, _max: { number: true } }))._max.number ??
          0;

        for (const issue of plan.toPullCreate) {
          const patch = mapGitLabIssueToTicketPatch(issue);
          nextNumber += 1;
          const created = await deps.prisma.ticket.create({
            data: {
              boardId: board.id,
              spaceId: context.actor.spaceId,
              number: nextNumber,
              title: patch.title,
              description: patch.description,
              status: patch.status,
              priority: patch.priority,
              sourceKey: `gitlab:${conn.id}:${issue.iid}`,
              sourceRef: `GitLab #${issue.iid}`,
              externalIssueUrl: patch.externalIssueUrl,
              createdByUserId: context.actor.userId,
            },
          });
          await deps.prisma.gitLabIssueLink.create({
            data: {
              connectionId: conn.id,
              ticketId: created.id,
              gitlabIssueIid: issue.iid,
              gitlabIssueUrl: issue.web_url,
              gitlabState: issue.state,
            },
          });
          pulledCount += 1;
        }

        for (const item of plan.toPullUpdate) {
          const patch = mapGitLabIssueToTicketPatch(item.issue);
          await deps.prisma.ticket.update({
            where: { id: item.ticketId },
            data: {
              title: patch.title,
              description: patch.description,
              status: patch.status,
              priority: patch.priority,
              externalIssueUrl: patch.externalIssueUrl,
            },
          });
          updatedCount += 1;
        }

        for (const ticket of plan.toPushCreate) {
          const createdRemote = await pushGitLabIssue(
            { baseUrl: conn.baseUrl, projectPath: conn.projectPath, accessToken: conn.accessTokenEnc },
            ticket,
          );
          await deps.prisma.gitLabIssueLink.create({
            data: {
              connectionId: conn.id,
              ticketId: ticket.id,
              gitlabIssueIid: createdRemote.iid,
              gitlabIssueUrl: createdRemote.web_url,
              gitlabState: createdRemote.state,
            },
          });
          await deps.prisma.ticket.update({
            where: { id: ticket.id },
            data: { externalIssueUrl: createdRemote.web_url, sourceRef: `GitLab #${createdRemote.iid}` },
          });
          pushedCount += 1;
        }

        for (const item of plan.toPushUpdate) {
          await pushGitLabIssue(
            { baseUrl: conn.baseUrl, projectPath: conn.projectPath, accessToken: conn.accessTokenEnc },
            item.ticket,
            item.gitlabIssueIid,
          );
          updatedCount += 1;
        }

        const syncedAt = new Date();
        const summary = `拉取 ${pulledCount} 条，推送 ${pushedCount} 条，双向更新 ${updatedCount} 条`;
        await deps.prisma.gitLabSyncConnection.update({
          where: { id: conn.id },
          data: { lastSyncedAt: syncedAt, lastSyncSummary: summary },
        });

        return {
          ok: true,
          connectionId: conn.id,
          pulledCount,
          pushedCount,
          updatedCount,
          skippedCount: plan.skipped,
          message: summary,
          syncedAt: syncedAt.toISOString(),
        };
      }),
    },

    cnImChannels: {
      list: authed.cnImChannels.list.handler(async ({ context }) => {
        const rows = await deps.prisma.externalImChannel.findMany({
          where: { spaceId: context.actor.spaceId },
          orderBy: [{ provider: "asc" }, { updatedAt: "desc" }],
        });
        return rows.map((row) => ({
          id: row.id,
          spaceId: row.spaceId,
          provider: row.provider as "wecom" | "dingtalk" | "wechat" | "qq",
          name: row.name,
          enabled: row.enabled,
          webhookUrl: row.webhookUrl,
          appId: row.appId,
          corpId: row.corpId,
          agentId: row.agentId,
          hasSecret: Boolean(row.secretEnc),
          receiveInbound: row.receiveInbound,
          notifyEvents: row.notifyEvents,
          lastTestedAt: toIso(row.lastTestedAt),
          lastStatus: (row.lastStatus as "connected" | "untested" | "error") ?? "untested",
          lastError: row.lastError,
          updatedAt: row.updatedAt.toISOString(),
        }));
      }),

      save: authed.cnImChannels.save.handler(async ({ context, input }) => {
        const validation = verifyCnImChannelConfig({
          provider: input.provider,
          name: input.name,
          webhookUrl: input.webhookUrl,
          appId: input.appId,
          corpId: input.corpId,
          agentId: input.agentId,
          secret: input.secret,
        });
        if (!validation.valid && !input.id) {
          throw new ORPCError("BAD_REQUEST", { message: validation.error ?? "IM 渠道配置无效。" });
        }

        const data = {
          provider: input.provider,
          name: input.name,
          enabled: input.enabled,
          webhookUrl: input.webhookUrl ?? null,
          appId: input.appId ?? null,
          corpId: input.corpId ?? null,
          agentId: input.agentId ?? null,
          ...(input.secret ? { secretEnc: input.secret } : {}),
          receiveInbound: input.receiveInbound,
          notifyEvents: input.notifyEvents,
        };

        const row = input.id
          ? await deps.prisma.externalImChannel.update({
              where: { id: input.id, spaceId: context.actor.spaceId },
              data,
            })
          : await deps.prisma.externalImChannel.create({
              data: { ...data, spaceId: context.actor.spaceId },
            });

        return {
          id: row.id,
          spaceId: row.spaceId,
          provider: row.provider as "wecom" | "dingtalk" | "wechat" | "qq",
          name: row.name,
          enabled: row.enabled,
          webhookUrl: row.webhookUrl,
          appId: row.appId,
          corpId: row.corpId,
          agentId: row.agentId,
          hasSecret: Boolean(row.secretEnc),
          receiveInbound: row.receiveInbound,
          notifyEvents: row.notifyEvents,
          lastTestedAt: toIso(row.lastTestedAt),
          lastStatus: (row.lastStatus as "connected" | "untested" | "error") ?? "untested",
          lastError: row.lastError,
          updatedAt: row.updatedAt.toISOString(),
        };
      }),

      remove: authed.cnImChannels.remove.handler(async ({ context, input }) => {
        await deps.prisma.externalImChannel.deleteMany({
          where: { id: input.id, spaceId: context.actor.spaceId },
        });
        return { ok: true as const };
      }),

      test: authed.cnImChannels.test.handler(async ({ context, input }) => {
        const row = await deps.prisma.externalImChannel.findFirst({
          where: { id: input.id, spaceId: context.actor.spaceId },
        });
        if (!row) {
          throw new ORPCError("NOT_FOUND", { message: "未找到对应的 IM 渠道配置。" });
        }
        const provider = row.provider as "wecom" | "dingtalk" | "wechat" | "qq";
        const result = await testCnImChannel(
          {
            provider,
            name: row.name,
            webhookUrl: row.webhookUrl,
            appId: row.appId,
            corpId: row.corpId,
            agentId: row.agentId,
            secret: row.secretEnc,
          },
          input.sampleText,
        );
        const testedAt = new Date();
        await deps.prisma.externalImChannel.update({
          where: { id: row.id },
          data: {
            lastTestedAt: testedAt,
            lastStatus: result.ok ? "connected" : "error",
            lastError: result.ok ? null : result.message,
          },
        });
        return {
          ok: result.ok,
          provider,
          message: result.message,
          testedAt: testedAt.toISOString(),
        };
      }),
    },
  };
}
