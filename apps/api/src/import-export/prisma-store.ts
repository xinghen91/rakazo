import type { Actor } from "@rakazo/contracts";
import { coerceTicketPriority } from "@rakazo/contracts";
import type {
  ImportBatchRecord,
  ImportEntityKind,
  ImportExportStore,
  TargetSpaceState,
} from "@rakazo/core";
import { exportSpaceBundle } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asRecord,
  buildEntityFingerprints,
  IMPORT_ATTACHMENT_DIGESTS_KEY,
  IMPORT_ATTACHMENT_PREVIEWS_KEY,
  IMPORT_ATTACHMENT_SIZES_KEY,
  isExportedAttachmentSummary,
  loadSpaceSnapshot,
  mcpSlugFromSourceKey,
  mcpSourceKeyFromSlug,
  normalizeTicketStatus,
  parseOptionalDate,
  slugifyKeySegment,
} from "./prisma-store-snapshot.js";

export interface SpaceImportExportAccess {
  spaceId: string;
  organizationId: string;
  isManager: boolean;
}

export interface SaveBatchOptions {
  mode?: "create" | "upsert";
}

export interface SaveBatchResult {
  batch: ImportBatchRecord;
  replayed: boolean;
}

export interface ImportBatchRepository {
  getBatch(spaceId: string, batchId: string): Promise<ImportBatchRecord | null>;
  findBatchByRequestId(spaceId: string, requestId: string): Promise<ImportBatchRecord | null>;
  saveBatch(batch: ImportBatchRecord, options?: SaveBatchOptions): Promise<SaveBatchResult>;
  clear(): Promise<void>;
}

export function createPrismaImportExportStore(params: {
  prisma: PrismaClient;
  access: SpaceImportExportAccess;
  actor: Pick<Actor, "userId">;
  batchRepository: ImportBatchRepository;
}): ImportExportStore {
  const { prisma, access, actor, batchRepository } = params;
  const { organizationId } = access;

  const sourceKeyByEntityId = new Map<string, string>();
  const rememberSourceKey = (kind: ImportEntityKind, id: string, sourceKey: string) => {
    sourceKeyByEntityId.set(`${kind}:${id}`, sourceKey);
  };
  const resolveKnownSourceKey = (kind: ImportEntityKind, id: string, fallback: string): string =>
    sourceKeyByEntityId.get(`${kind}:${id}`) ?? fallback;

  async function ensureBoardForSpace(spaceId: string) {
    const existing = await prisma.board.findUnique({
      where: { spaceId },
      select: { id: true, name: true, ticketPrefix: true, nextNumber: true },
    });
    if (existing) return existing;
    return prisma.board.create({
      data: {
        spaceId,
        name: "Board",
        ticketPrefix: "RAK",
        nextNumber: 1,
      },
      select: { id: true, name: true, ticketPrefix: true, nextNumber: true },
    });
  }

  async function resolveSpaceEntityLookups(spaceId: string) {
    const [statusRows, labelRows, skillRows, mcpRows, botRows, groupRows, memberRows] =
      await Promise.all([
        prisma.taskStatus.findMany({
          where: { organizationId, archivedAt: null },
          select: { id: true, name: true },
        }),
        prisma.taskLabel.findMany({
          where: { organizationId, OR: [{ spaceId }, { spaceId: null }] },
          select: { id: true, name: true },
        }),
        prisma.agentSkill.findMany({
          where: { OR: [{ spaceId }, { availableIn: { some: { spaceId } } }] },
          select: { id: true, name: true },
        }),
        prisma.mcpServer.findMany({
          where: { spaceId },
          select: { id: true, slug: true, name: true },
        }),
        prisma.bot.findMany({
          where: { spaceId, archivedAt: null },
          select: { id: true, name: true, spawnKey: true },
        }),
        prisma.chatGroup.findMany({
          where: { spaceId, archivedAt: null },
          select: { id: true, name: true },
        }),
        prisma.spaceMember.findMany({
          where: { spaceId, member: { user: { deactivatedAt: null } } },
          select: { userId: true, member: { select: { user: { select: { email: true } } } } },
        }),
      ]);

    const statusIdByKey = new Map<string, string>();
    for (const row of statusRows) {
      statusIdByKey.set(
        resolveKnownSourceKey("status", row.id, `status:${slugifyKeySegment(row.name)}`),
        row.id,
      );
    }

    const labelIdByKey = new Map<string, string>();
    for (const row of labelRows) {
      labelIdByKey.set(
        resolveKnownSourceKey("label", row.id, `label:${slugifyKeySegment(row.name)}`),
        row.id,
      );
    }

    const skillIdByKey = new Map<string, string>();
    for (const row of skillRows) {
      skillIdByKey.set(
        resolveKnownSourceKey("skill", row.id, `skill:${slugifyKeySegment(row.name)}`),
        row.id,
      );
    }

    const mcpIdByKey = new Map<string, string>();
    for (const row of mcpRows) {
      mcpIdByKey.set(resolveKnownSourceKey("mcp", row.id, mcpSourceKeyFromSlug(row.slug)), row.id);
    }

    const botIdByKey = new Map<string, string>();
    for (const row of botRows) {
      const key =
        row.spawnKey?.trim() ||
        resolveKnownSourceKey("agent", row.id, `agent:${slugifyKeySegment(row.name)}`);
      botIdByKey.set(key, row.id);
    }

    const crewIdByKey = new Map<string, string>();
    for (const row of groupRows) {
      crewIdByKey.set(
        resolveKnownSourceKey("crew", row.id, `crew:${slugifyKeySegment(row.name)}`),
        row.id,
      );
    }

    const userIdByEmail = new Map<string, string>();
    for (const row of memberRows) {
      const email = row.member.user.email?.trim().toLowerCase();
      if (email) userIdByEmail.set(email, row.userId);
    }

    return {
      statusIdByKey,
      labelIdByKey,
      skillIdByKey,
      mcpIdByKey,
      botIdByKey,
      crewIdByKey,
      userIdByEmail,
    };
  }

  return {
    getSpaceSnapshot(spaceId, options) {
      return loadSpaceSnapshot({ prisma, resolveKnownSourceKey }, spaceId, options);
    },

    async getTargetState(spaceId): Promise<TargetSpaceState> {
      const [snapshot, modelConnections, memberRows] = await Promise.all([
        loadSpaceSnapshot({ prisma, resolveKnownSourceKey }, spaceId, {
          includeArchivedTickets: true,
        }),
        prisma.organizationModelConnection.findMany({
          where: { organizationId },
          select: { provider: true },
        }),
        prisma.spaceMember.findMany({
          where: { spaceId, member: { user: { deactivatedAt: null } } },
          select: { member: { select: { user: { select: { email: true } } } } },
        }),
      ]);

      const bundle = exportSpaceBundle(snapshot, { includeArchivedTickets: true });
      return {
        spaceId,
        existingEntities: buildEntityFingerprints(bundle),
        installedSkillKeys: bundle.skills.map((skill) => skill.sourceKey),
        configuredMcpKeys: bundle.mcpServers.map((mcp) => mcp.sourceKey),
        connectedModelProviders: [
          ...new Set(modelConnections.map((conn) => conn.provider.trim().toLowerCase())),
        ],
        memberEmails: [
          ...new Set(
            memberRows
              .map((row) => row.member.user.email?.trim().toLowerCase())
              .filter((email): email is string => Boolean(email)),
          ),
        ],
      };
    },

    async applyEntity(spaceId, kind, entity, action) {
      const sourceKey = String(entity.sourceKey);
      const lookups = await resolveSpaceEntityLookups(spaceId);

      if (kind === "status") {
        const existingId = lookups.statusIdByKey.get(sourceKey);
        const data = {
          name: String(entity.name),
          category: String(entity.category),
          color: typeof entity.color === "string" ? entity.color : "#e2e2e2",
          position: typeof entity.position === "number" ? entity.position : 0,
          isDefault: Boolean(entity.isDefault),
          description: typeof entity.description === "string" ? entity.description : "",
        };
        const row =
          action === "update" && existingId
            ? await prisma.taskStatus.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.taskStatus.create({
                data: { organizationId, ...data },
                select: { id: true },
              });
        rememberSourceKey("status", row.id, sourceKey);
        return { targetId: row.id };
      }

      if (kind === "label") {
        const existingId = lookups.labelIdByKey.get(sourceKey);
        const data = {
          name: String(entity.name),
          color: typeof entity.color === "string" ? entity.color : "#3b82f6",
          description: typeof entity.description === "string" ? entity.description : "",
        };
        const row =
          action === "update" && existingId
            ? await prisma.taskLabel.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.taskLabel.create({
                data: { organizationId, spaceId, ...data },
                select: { id: true },
              });
        rememberSourceKey("label", row.id, sourceKey);
        return { targetId: row.id };
      }

      if (kind === "skill") {
        const existingId = lookups.skillIdByKey.get(sourceKey);
        const data = {
          name: String(entity.name),
          description: typeof entity.description === "string" ? entity.description : "",
          content:
            typeof entity.description === "string" && entity.description.trim()
              ? entity.description
              : String(entity.name),
          source: typeof entity.origin === "string" ? entity.origin : "user",
        };
        const row =
          action === "update" && existingId
            ? await prisma.agentSkill.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.agentSkill.create({
                data: { spaceId, organizationId: null, userId: actor.userId, ...data },
                select: { id: true },
              });
        rememberSourceKey("skill", row.id, sourceKey);
        return { targetId: row.id };
      }

      if (kind === "mcp") {
        const existingId = lookups.mcpIdByKey.get(sourceKey);
        const data = {
          slug: mcpSlugFromSourceKey(sourceKey),
          name: String(entity.name),
          transport: typeof entity.transport === "string" ? entity.transport : "streamable_http",
          endpoint: typeof entity.serverUrl === "string" ? entity.serverUrl : null,
          enabled: true,
        };
        const row =
          action === "update" && existingId
            ? await prisma.mcpServer.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.mcpServer.create({
                data: { spaceId, organizationId: null, userId: actor.userId, ...data },
                select: { id: true },
              });
        rememberSourceKey("mcp", row.id, sourceKey);
        return { targetId: row.id };
      }

      if (kind === "agent") {
        const existingId = lookups.botIdByKey.get(sourceKey);
        const data = {
          name: String(entity.name),
          description: typeof entity.description === "string" ? entity.description : "",
          instructions: typeof entity.instructions === "string" ? entity.instructions : "",
          modelProvider: typeof entity.modelProvider === "string" ? entity.modelProvider : null,
          modelId: typeof entity.modelId === "string" ? entity.modelId : null,
          spawnKey: sourceKey,
        };
        const row =
          action === "update" && existingId
            ? await prisma.bot.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.bot.create({
                data: {
                  spaceId,
                  userId: actor.userId,
                  color: "#3b82f6",
                  ...data,
                  thread: { create: { spaceId, userId: actor.userId } },
                },
                select: { id: true },
              });
        rememberSourceKey("agent", row.id, sourceKey);

        const skillKeys = Array.isArray(entity.skillKeys) ? entity.skillKeys.map(String) : [];
        for (const skillKey of skillKeys) {
          const skillId = lookups.skillIdByKey.get(skillKey);
          if (!skillId) continue;
          await prisma.agentSkillPolicy.upsert({
            where: { skillId_spaceId_userId: { skillId, spaceId, userId: actor.userId } },
            create: { skillId, spaceId, userId: actor.userId, mode: "selected" },
            update: {},
          });
          await prisma.botSkillBinding.upsert({
            where: {
              skillId_spaceId_userId_botId: {
                skillId,
                spaceId,
                userId: actor.userId,
                botId: row.id,
              },
            },
            create: { skillId, spaceId, userId: actor.userId, botId: row.id },
            update: {},
          });
        }

        const mcpServerKeys = Array.isArray(entity.mcpServerKeys)
          ? entity.mcpServerKeys.map(String)
          : [];
        for (const mcpKey of mcpServerKeys) {
          const serverId = lookups.mcpIdByKey.get(mcpKey);
          if (!serverId) continue;
          await prisma.botMcpServer.upsert({
            where: {
              botId_serverId_userId: { botId: row.id, serverId, userId: actor.userId },
            },
            create: { spaceId, botId: row.id, serverId, userId: actor.userId },
            update: {},
          });
        }

        return { targetId: row.id };
      }

      if (kind === "crew") {
        const existingId = lookups.crewIdByKey.get(sourceKey);
        const leaderBotId =
          typeof entity.leaderAgentKey === "string"
            ? (lookups.botIdByKey.get(entity.leaderAgentKey) ?? null)
            : null;
        const data = {
          name: String(entity.name),
          description: typeof entity.description === "string" ? entity.description : "",
          instructions: typeof entity.instructions === "string" ? entity.instructions : "",
          sharedTaskDirectory:
            typeof entity.sharedTaskDirectory === "boolean" ? entity.sharedTaskDirectory : true,
          leaderBotId,
          leaderConfirmed: Boolean(leaderBotId),
        };
        const row =
          action === "update" && existingId
            ? await prisma.chatGroup.update({
                where: { id: existingId },
                data,
                select: { id: true },
              })
            : await prisma.chatGroup.create({
                data: {
                  spaceId,
                  userId: actor.userId,
                  ...data,
                  thread: { create: { spaceId, userId: actor.userId } },
                },
                select: { id: true },
              });
        rememberSourceKey("crew", row.id, sourceKey);

        const memberAgentKeys = Array.isArray(entity.memberAgentKeys)
          ? entity.memberAgentKeys.map(String)
          : [];
        for (const agentKey of memberAgentKeys) {
          const botId = lookups.botIdByKey.get(agentKey);
          if (!botId) continue;
          await prisma.chatGroupMember.upsert({
            where: { groupId_botId: { groupId: row.id, botId } },
            create: { groupId: row.id, botId },
            update: {},
          });
        }
        return { targetId: row.id };
      }

      if (kind === "ticket") {
        const board = await ensureBoardForSpace(spaceId);
        const existingTicket = await prisma.ticket.findFirst({
          where: { boardId: board.id, sourceKey },
          select: { id: true, fieldValues: true },
        });

        const statusId =
          typeof entity.statusKey === "string"
            ? (lookups.statusIdByKey.get(entity.statusKey) ?? null)
            : null;
        const labelIds = Array.isArray(entity.labelKeys)
          ? entity.labelKeys
              .map((key) => lookups.labelIdByKey.get(String(key)))
              .filter((id): id is string => Boolean(id))
          : [];
        const assigneeBotId =
          typeof entity.assigneeAgentKey === "string"
            ? (lookups.botIdByKey.get(entity.assigneeAgentKey) ?? null)
            : null;
        const assigneeGroupId =
          typeof entity.assigneeCrewKey === "string"
            ? (lookups.crewIdByKey.get(entity.assigneeCrewKey) ?? null)
            : null;
        const assigneeUserId =
          typeof entity.assigneeMemberEmail === "string"
            ? (lookups.userIdByEmail.get(entity.assigneeMemberEmail.trim().toLowerCase()) ?? null)
            : null;

        const attachments = Array.isArray(entity.attachments)
          ? entity.attachments.filter(isExportedAttachmentSummary)
          : [];
        const digests: Record<string, string> = {};
        const previews: Record<string, string> = {};
        const sizes: Record<string, number> = {};
        for (const att of attachments) {
          if (att.sourceKey && att.sha256) {
            digests[att.sourceKey] = att.sha256;
          }
          if (att.sourceKey && att.contentPreview) {
            previews[att.sourceKey] = att.contentPreview;
          }
          if (att.sourceKey) {
            sizes[att.sourceKey] = att.sizeBytes;
          }
        }
        const nextFieldValues: Record<string, unknown> = {
          ...asRecord(existingTicket?.fieldValues),
          ...(Object.keys(digests).length > 0 ? { [IMPORT_ATTACHMENT_DIGESTS_KEY]: digests } : {}),
          ...(Object.keys(previews).length > 0
            ? { [IMPORT_ATTACHMENT_PREVIEWS_KEY]: previews }
            : {}),
          ...(Object.keys(sizes).length > 0 ? { [IMPORT_ATTACHMENT_SIZES_KEY]: sizes } : {}),
        };

        const commonData = {
          sourceKey,
          sourceRef: typeof entity.sourceRef === "string" ? entity.sourceRef : null,
          title: String(entity.title),
          description: typeof entity.description === "string" ? entity.description : null,
          status: normalizeTicketStatus(typeof entity.status === "string" ? entity.status : "todo"),
          priority: coerceTicketPriority(
            typeof entity.priority === "string" ? entity.priority : undefined,
          ),
          statusId,
          labelIds,
          assigneeBotId,
          assigneeGroupId,
          assigneeUserId,
          estimateHours: typeof entity.estimateHours === "number" ? entity.estimateHours : null,
          dueDate: parseOptionalDate(entity.dueDate),
          completedAt: parseOptionalDate(entity.completedAt),
          archivedAt: parseOptionalDate(entity.archivedAt),
          fieldValues: nextFieldValues as Prisma.InputJsonValue,
        };

        // Write the ticket and its attachments in one transaction. A ticket can already exist while
        // its batch item is still marked failed, for example when an earlier attachment write was
        // rejected. Reuse that row on retry instead of creating a duplicate that would violate the
        // board/sourceKey unique key.
        const ticketId = await prisma.$transaction(async (tx) => {
          let targetId: string;
          if (existingTicket) {
            const updated = await tx.ticket.update({
              where: { id: existingTicket.id },
              data: commonData,
              select: { id: true },
            });
            targetId = updated.id;
          } else {
            const bumped = await tx.board.update({
              where: { id: board.id },
              data: { nextNumber: { increment: 1 } },
              select: { nextNumber: true },
            });
            const number = bumped.nextNumber - 1;
            const created = await tx.ticket.create({
              data: {
                boardId: board.id,
                spaceId,
                number,
                createdByUserId: actor.userId,
                ...commonData,
              },
              select: { id: true },
            });
            targetId = created.id;
          }

          for (const att of attachments) {
            // The bundle carries attachment digests, not file bytes. Store a legal empty payload and
            // keep the original digest in fieldValues, so re-export can still verify the attachment.
            // ticket_attachments_check requires size to equal octet_length(content).
            const content = new Uint8Array(0);
            await tx.ticketAttachment.upsert({
              where: { ticketId_sourceKey: { ticketId: targetId, sourceKey: att.sourceKey } },
              create: {
                ticketId: targetId,
                spaceId,
                sourceKey: att.sourceKey,
                name: att.filename,
                mimeType: att.mimeType,
                size: content.byteLength,
                content,
              },
              update: {
                name: att.filename,
                mimeType: att.mimeType,
                size: content.byteLength,
                content,
              },
            });
          }

          return targetId;
        });

        return { targetId: ticketId };
      }

      if (kind === "ticket_link") {
        const board = await ensureBoardForSpace(spaceId);
        const fromSourceKey = String(entity.fromSourceKey);
        const toSourceKey = String(entity.toSourceKey);
        const linkKind = String(entity.kind);
        const [fromTicket, toTicket] = await Promise.all([
          prisma.ticket.findFirst({
            where: { boardId: board.id, sourceKey: fromSourceKey },
            select: { id: true },
          }),
          prisma.ticket.findFirst({
            where: { boardId: board.id, sourceKey: toSourceKey },
            select: { id: true },
          }),
        ]);
        if (!fromTicket || !toTicket) {
          throw new Error(
            `Cannot resolve ticket link endpoints "${fromSourceKey}" -> "${toSourceKey}".`,
          );
        }
        await prisma.ticketLink.upsert({
          where: {
            boardId_kind_fromTicketId_toTicketId: {
              boardId: board.id,
              kind: linkKind,
              fromTicketId: fromTicket.id,
              toTicketId: toTicket.id,
            },
          },
          create: {
            boardId: board.id,
            kind: linkKind,
            fromTicketId: fromTicket.id,
            toTicketId: toTicket.id,
          },
          update: {},
        });
        return { targetId: `${fromTicket.id}:${toTicket.id}:${linkKind}` };
      }

      throw new Error(`Unsupported import entity kind "${String(kind)}".`);
    },

    async getBatch(spaceId, batchId) {
      return await batchRepository.getBatch(spaceId, batchId);
    },

    async findBatchByRequestId(spaceId, requestId) {
      return await batchRepository.findBatchByRequestId(spaceId, requestId);
    },

    async saveBatch(batch) {
      await batchRepository.saveBatch(batch);
    },
  };
}
