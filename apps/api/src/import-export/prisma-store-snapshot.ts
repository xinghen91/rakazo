import { createHash } from "node:crypto";
import { coerceTicketPriority, TICKET_STATUSES, ticketRef } from "@rakazo/contracts";
import type {
  ExportedAgent,
  ExportedAttachmentSummary,
  ExportedCrew,
  ExportedMcpDeclaration,
  ExportedSkillDeclaration,
  ExportedTaskLabel,
  ExportedTaskStatus,
  ExportedTicket,
  ExportedTicketLink,
  ImportEntityKind,
  SpacePackageBundle,
  SpaceSnapshot,
} from "@rakazo/core";
import { ClientError, canonicalEntityFingerprint, IMPORT_ENTITY_ORDER } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";

const VALID_TICKET_STATUS_SET = new Set<string>(TICKET_STATUSES);
export const IMPORT_ATTACHMENT_DIGESTS_KEY = "_importAttachmentDigests";
export const IMPORT_ATTACHMENT_PREVIEWS_KEY = "_importAttachmentPreviews";
export const IMPORT_ATTACHMENT_SIZES_KEY = "_importAttachmentSizes";

export function slugifyKeySegment(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "item";
}

function sha256Hex(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function mcpSourceKeyFromSlug(slug: string): string {
  return slug.includes(":") ? slug : `mcp:${slug}`;
}

export function mcpSlugFromSourceKey(sourceKey: string): string {
  return sourceKey.startsWith("mcp:") ? sourceKey.slice(4) : sourceKey;
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function isExportedAttachmentSummary(value: unknown): value is ExportedAttachmentSummary {
  const item = asRecord(value);
  return (
    typeof item.sourceKey === "string" &&
    typeof item.filename === "string" &&
    typeof item.mimeType === "string" &&
    typeof item.sizeBytes === "number" &&
    typeof item.sha256 === "string" &&
    (item.contentPreview === undefined || typeof item.contentPreview === "string")
  );
}

function readStringRecord(value: unknown): Record<string, string> {
  const raw = asRecord(value);
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (typeof entry === "string") {
      result[key] = entry;
    }
  }
  return result;
}

function readNumberRecord(value: unknown): Record<string, number> {
  const raw = asRecord(value);
  const result: Record<string, number> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (typeof entry === "number" && Number.isFinite(entry)) {
      result[key] = entry;
    }
  }
  return result;
}

export function normalizeTicketStatus(value: string | null | undefined): ExportedTicket["status"] {
  if (value && VALID_TICKET_STATUS_SET.has(value)) {
    return value as ExportedTicket["status"];
  }
  return "todo";
}

export function parseOptionalDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function buildEntityFingerprints(
  bundle: SpacePackageBundle,
): Record<ImportEntityKind, Record<string, string>> {
  const map = Object.fromEntries(
    IMPORT_ENTITY_ORDER.map((kind) => [kind, {} as Record<string, string>]),
  ) as Record<ImportEntityKind, Record<string, string>>;

  const register = (kind: ImportEntityKind, items: readonly { sourceKey: string }[]) => {
    for (const item of items) {
      map[kind][item.sourceKey] = canonicalEntityFingerprint(
        item as unknown as Record<string, unknown>,
      );
    }
  };

  register("status", bundle.statuses);
  register("label", bundle.labels);
  register("skill", bundle.skills);
  register("mcp", bundle.mcpServers);
  register("agent", bundle.agents);
  register("crew", bundle.crews);
  register("ticket", bundle.tickets);
  register("ticket_link", bundle.ticketLinks);
  return map;
}

export async function loadSpaceSnapshot(
  deps: {
    prisma: PrismaClient;
    resolveKnownSourceKey: (kind: ImportEntityKind, id: string, fallback: string) => string;
  },
  spaceId: string,
  options?: { includeArchivedTickets?: boolean },
): Promise<SpaceSnapshot> {
  const { prisma, resolveKnownSourceKey } = deps;
  const includeArchived = options?.includeArchivedTickets ?? false;
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: {
      id: true,
      name: true,
      organizationId: true,
      board: { select: { id: true, name: true, ticketPrefix: true, nextNumber: true } },
      taskSettings: { select: { identifier: true, purpose: true } },
    },
  });
  if (!space) {
    throw new ClientError("NOT_FOUND", `Space "${spaceId}" was not found.`);
  }

  const [statusRows, labelRows, skillRows, mcpRows, botRows, groupRows, memberRows, ticketRows] =
    await Promise.all([
      prisma.taskStatus.findMany({
        where: { organizationId: space.organizationId, archivedAt: null },
        orderBy: { position: "asc" },
        select: {
          id: true,
          name: true,
          category: true,
          color: true,
          position: true,
          isDefault: true,
          description: true,
        },
      }),
      prisma.taskLabel.findMany({
        where: { organizationId: space.organizationId, OR: [{ spaceId }, { spaceId: null }] },
        select: {
          id: true,
          name: true,
          color: true,
          description: true,
          group: { select: { name: true } },
        },
      }),
      prisma.agentSkill.findMany({
        where: { OR: [{ spaceId }, { availableIn: { some: { spaceId } } }] },
        select: { id: true, name: true, description: true, source: true },
      }),
      prisma.mcpServer.findMany({
        where: { spaceId },
        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
          transport: true,
          endpoint: true,
          enabled: true,
          secretId: true,
        },
      }),
      prisma.bot.findMany({
        where: { spaceId, archivedAt: null },
        select: {
          id: true,
          name: true,
          description: true,
          instructions: true,
          modelProvider: true,
          modelId: true,
          spawnKey: true,
          modelCredentialId: true,
          webhookSecretId: true,
          skillBindings: { select: { skillId: true } },
          mcpServers: { select: { serverId: true, allowedTools: true } },
        },
      }),
      prisma.chatGroup.findMany({
        where: { spaceId, archivedAt: null },
        select: {
          id: true,
          name: true,
          description: true,
          instructions: true,
          sharedTaskDirectory: true,
          leaderBotId: true,
          members: { select: { botId: true } },
        },
      }),
      prisma.spaceMember.findMany({
        where: { spaceId, member: { user: { deactivatedAt: null } } },
        select: {
          userId: true,
          member: { select: { user: { select: { email: true } } } },
        },
      }),
      prisma.ticket.findMany({
        where: { spaceId, ...(includeArchived ? {} : { archivedAt: null }) },
        select: {
          id: true,
          number: true,
          sourceKey: true,
          sourceRef: true,
          title: true,
          description: true,
          status: true,
          priority: true,
          statusId: true,
          labelIds: true,
          assigneeBotId: true,
          assigneeGroupId: true,
          assigneeUserId: true,
          estimateHours: true,
          dueDate: true,
          completedAt: true,
          archivedAt: true,
          fieldValues: true,
          attachments: {
            select: {
              id: true,
              sourceKey: true,
              name: true,
              mimeType: true,
              content: true,
              size: true,
            },
          },
        },
      }),
    ]);

  const statusKeyById = new Map<string, string>();
  const statuses: Array<ExportedTaskStatus & Record<string, unknown>> = statusRows.map((row) => {
    const sourceKey = resolveKnownSourceKey(
      "status",
      row.id,
      `status:${slugifyKeySegment(row.name)}`,
    );
    statusKeyById.set(row.id, sourceKey);
    return {
      sourceKey,
      name: row.name,
      category: row.category,
      color: row.color,
      position: row.position,
      isDefault: row.isDefault,
      ...(row.description ? { description: row.description } : {}),
    };
  });

  const labelKeyById = new Map<string, string>();
  const labels: Array<ExportedTaskLabel & Record<string, unknown>> = labelRows.map((row) => {
    const sourceKey = resolveKnownSourceKey(
      "label",
      row.id,
      `label:${slugifyKeySegment(row.name)}`,
    );
    labelKeyById.set(row.id, sourceKey);
    return {
      sourceKey,
      name: row.name,
      color: row.color,
      ...(row.description ? { description: row.description } : {}),
      ...(row.group?.name ? { groupName: row.group.name } : {}),
    };
  });

  const skillKeyById = new Map<string, string>();
  const skills: Array<ExportedSkillDeclaration & Record<string, unknown>> = skillRows.map((row) => {
    const sourceKey = resolveKnownSourceKey(
      "skill",
      row.id,
      `skill:${slugifyKeySegment(row.name)}`,
    );
    skillKeyById.set(row.id, sourceKey);
    return {
      sourceKey,
      name: row.name,
      origin: row.source,
      ...(row.description ? { description: row.description } : {}),
    };
  });

  const mcpAllowedToolsByServerId = new Map<string, Set<string>>();
  for (const bot of botRows) {
    for (const assignment of bot.mcpServers) {
      if (!Array.isArray(assignment.allowedTools)) continue;
      const bucket = mcpAllowedToolsByServerId.get(assignment.serverId) ?? new Set<string>();
      for (const tool of assignment.allowedTools) {
        if (typeof tool === "string" && tool.trim()) {
          bucket.add(tool.trim());
        }
      }
      mcpAllowedToolsByServerId.set(assignment.serverId, bucket);
    }
  }

  const mcpKeyById = new Map<string, string>();
  const mcpServers: Array<ExportedMcpDeclaration & Record<string, unknown>> = mcpRows.map((row) => {
    const sourceKey = resolveKnownSourceKey("mcp", row.id, mcpSourceKeyFromSlug(row.slug));
    mcpKeyById.set(row.id, sourceKey);
    const allowedTools = [...(mcpAllowedToolsByServerId.get(row.id) ?? [])].sort();
    return {
      sourceKey,
      name: row.name,
      ...(row.endpoint ? { serverUrl: row.endpoint } : {}),
      ...(row.transport ? { transport: row.transport } : {}),
      ...(allowedTools.length > 0 ? { allowedTools } : {}),
      // Pass secretId marker only so the redaction engine strips it and records audit counts.
      ...(row.secretId ? { secretId: row.secretId } : {}),
    };
  });

  const agentKeyById = new Map<string, string>();
  const agents: Array<ExportedAgent & Record<string, unknown>> = botRows.map((row) => {
    const sourceKey =
      row.spawnKey?.trim() ||
      resolveKnownSourceKey("agent", row.id, `agent:${slugifyKeySegment(row.name)}`);
    agentKeyById.set(row.id, sourceKey);
    const skillKeys = row.skillBindings
      .map((binding) => skillKeyById.get(binding.skillId))
      .filter((key): key is string => Boolean(key));
    const mcpServerKeys = row.mcpServers
      .map((assignment) => mcpKeyById.get(assignment.serverId))
      .filter((key): key is string => Boolean(key));
    const credentialMarkers: Record<string, string> = {};
    if (row.modelCredentialId) credentialMarkers.modelCredentialId = row.modelCredentialId;
    if (row.webhookSecretId) credentialMarkers.webhookSecretId = row.webhookSecretId;
    return {
      sourceKey,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      ...(row.instructions ? { instructions: row.instructions } : {}),
      ...(row.modelProvider !== null ? { modelProvider: row.modelProvider } : {}),
      ...(row.modelId !== null ? { modelId: row.modelId } : {}),
      ...(skillKeys.length > 0 ? { skillKeys } : {}),
      ...(mcpServerKeys.length > 0 ? { mcpServerKeys } : {}),
      ...(Object.keys(credentialMarkers).length > 0 ? { credentials: credentialMarkers } : {}),
    };
  });

  const crewKeyById = new Map<string, string>();
  const crews: Array<ExportedCrew & Record<string, unknown>> = groupRows.map((row) => {
    const sourceKey = resolveKnownSourceKey("crew", row.id, `crew:${slugifyKeySegment(row.name)}`);
    crewKeyById.set(row.id, sourceKey);
    const memberAgentKeys = row.members
      .map((member) => agentKeyById.get(member.botId))
      .filter((key): key is string => Boolean(key));
    return {
      sourceKey,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      ...(row.instructions ? { instructions: row.instructions } : {}),
      ...(row.leaderBotId && agentKeyById.has(row.leaderBotId)
        ? { leaderAgentKey: agentKeyById.get(row.leaderBotId) ?? null }
        : {}),
      ...(memberAgentKeys.length > 0 ? { memberAgentKeys } : {}),
      sharedTaskDirectory: row.sharedTaskDirectory,
    };
  });

  const emailByUserId = new Map<string, string>();
  for (const member of memberRows) {
    const email = member.member.user.email?.trim();
    if (email) {
      emailByUserId.set(member.userId, email);
    }
  }

  const ticketPrefix = space.board?.ticketPrefix ?? "RAK";
  const ticketKeyById = new Map<string, string>();
  const tickets: Array<ExportedTicket & Record<string, unknown>> = ticketRows.map((row) => {
    const computedRef = ticketRef(ticketPrefix, row.number);
    const sourceKey = row.sourceKey?.trim() || `ticket:${computedRef}`;
    ticketKeyById.set(row.id, sourceKey);

    const fieldValues = asRecord(row.fieldValues);
    const storedDigests = readStringRecord(fieldValues[IMPORT_ATTACHMENT_DIGESTS_KEY]);
    const storedPreviews = readStringRecord(fieldValues[IMPORT_ATTACHMENT_PREVIEWS_KEY]);
    const storedSizes = readNumberRecord(fieldValues[IMPORT_ATTACHMENT_SIZES_KEY]);

    const attachments: ExportedAttachmentSummary[] = row.attachments.map((att) => {
      const digest =
        att.content.byteLength > 0
          ? sha256Hex(att.content)
          : (storedDigests[att.sourceKey ?? ""] ?? sha256Hex(att.content));
      const attSourceKey =
        att.sourceKey?.trim() || `att:${slugifyKeySegment(att.name)}:${digest.slice(0, 12)}`;
      const preview = storedPreviews[attSourceKey];
      return {
        sourceKey: attSourceKey,
        filename: att.name,
        mimeType: att.mimeType,
        sizeBytes: storedSizes[attSourceKey] ?? att.size,
        sha256: digest,
        ...(preview ? { contentPreview: preview } : {}),
      };
    });

    const labelKeys = row.labelIds
      .map((id) => labelKeyById.get(id))
      .filter((key): key is string => Boolean(key));

    return {
      sourceKey,
      sourceRef: row.sourceRef ?? computedRef,
      title: row.title,
      ...(row.description !== null ? { description: row.description } : {}),
      status: normalizeTicketStatus(row.status),
      priority: coerceTicketPriority(row.priority),
      ...(row.statusId && statusKeyById.has(row.statusId)
        ? { statusKey: statusKeyById.get(row.statusId) ?? null }
        : {}),
      ...(labelKeys.length > 0 ? { labelKeys } : {}),
      ...(row.assigneeBotId && agentKeyById.has(row.assigneeBotId)
        ? { assigneeAgentKey: agentKeyById.get(row.assigneeBotId) ?? null }
        : {}),
      ...(row.assigneeGroupId && crewKeyById.has(row.assigneeGroupId)
        ? { assigneeCrewKey: crewKeyById.get(row.assigneeGroupId) ?? null }
        : {}),
      ...(row.assigneeUserId && emailByUserId.has(row.assigneeUserId)
        ? { assigneeMemberEmail: emailByUserId.get(row.assigneeUserId) ?? null }
        : {}),
      ...(row.estimateHours !== null ? { estimateHours: row.estimateHours } : {}),
      ...(row.dueDate ? { dueDate: row.dueDate.toISOString() } : {}),
      ...(row.completedAt ? { completedAt: row.completedAt.toISOString() } : {}),
      ...(row.archivedAt ? { archivedAt: row.archivedAt.toISOString() } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  });

  const linkRows = space.board
    ? await prisma.ticketLink.findMany({
        where: { boardId: space.board.id },
        select: { fromTicketId: true, toTicketId: true, kind: true },
      })
    : [];

  const ticketLinks: Array<ExportedTicketLink & Record<string, unknown>> = [];
  for (const link of linkRows) {
    const fromSourceKey = ticketKeyById.get(link.fromTicketId);
    const toSourceKey = ticketKeyById.get(link.toTicketId);
    if (!fromSourceKey || !toSourceKey) continue;
    ticketLinks.push({
      sourceKey: `link:${fromSourceKey}:${toSourceKey}:${link.kind}`,
      fromSourceKey,
      toSourceKey,
      kind: link.kind,
    });
  }

  return {
    space: {
      sourceSpaceId: space.id,
      name: space.name,
      ...(space.taskSettings?.identifier ? { identifier: space.taskSettings.identifier } : {}),
      ...(space.taskSettings?.purpose ? { description: space.taskSettings.purpose } : {}),
    },
    statuses,
    labels,
    skills,
    mcpServers,
    agents,
    crews,
    tickets,
    ticketLinks,
  };
}
