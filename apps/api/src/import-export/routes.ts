import { createHash } from "node:crypto";
import type { ImplementerInternalWithMiddlewares, ProcedureImplementer } from "@orpc/server";
import type { Actor, importExportRpc } from "@rakazo/contracts";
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
  ImportBatchRecord,
  ImportConflictStrategy,
  ImportEntityKind,
  ImportExportStore,
  SpacePackageBundle,
  SpaceSnapshot,
  TargetSpaceState,
} from "@rakazo/core";
import {
  ClientError,
  canonicalEntityFingerprint,
  executeImport,
  exportSpaceBundle,
  exportTicketsToCsv,
  getImportBatch,
  IMPORT_ENTITY_ORDER,
  parseTicketsCsv,
  preflightImport,
  retryImportBatch,
  SPACE_PACKAGE_SCHEMA_VERSION,
  ticketsCsvToBundle,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  GUEST_ROLE,
  IsolationError,
  isOwnerRole,
  organizationRole,
} from "@rakazo/db";
import type { RouterContext } from "../routes/context.js";

type ImportExportAuthed =
  RouterContext["authed"]["learning"]["get"] extends ProcedureImplementer<
    infer TInitialContext,
    infer TCurrentContext,
    infer _TInput,
    infer _TOutput,
    infer _TErrorMap,
    infer _TMeta
  >
    ? ImplementerInternalWithMiddlewares<typeof importExportRpc, TInitialContext, TCurrentContext>
    : never;

export interface SpaceImportExportAccess {
  spaceId: string;
  organizationId: string;
  isManager: boolean;
}

export interface ImportBatchRepository {
  getBatch(spaceId: string, batchId: string): ImportBatchRecord | null;
  findBatchByRequestId(spaceId: string, requestId: string): ImportBatchRecord | null;
  saveBatch(batch: ImportBatchRecord): void;
  clear(): void;
}

export interface ImportExportRoutesOptions {
  batchRepository?: ImportBatchRepository;
  createStore?: (params: {
    prisma: PrismaClient;
    access: SpaceImportExportAccess;
    actor: Actor;
    batchRepository: ImportBatchRepository;
  }) => ImportExportStore;
  now?: () => string;
}

const VALID_TICKET_STATUS_SET = new Set<string>(TICKET_STATUSES);
const IMPORT_ATTACHMENT_DIGESTS_KEY = "_importAttachmentDigests";
const IMPORT_ATTACHMENT_PREVIEWS_KEY = "_importAttachmentPreviews";

function cloneBatch(batch: ImportBatchRecord): ImportBatchRecord {
  return structuredClone(batch);
}

export function createInMemoryBatchRepository(): ImportBatchRepository {
  const byId = new Map<string, ImportBatchRecord>();
  const byRequestId = new Map<string, string>();

  const batchKey = (spaceId: string, batchId: string) => `${spaceId}:${batchId}`;
  const reqKey = (spaceId: string, requestId: string) => `${spaceId}:${requestId}`;

  return {
    getBatch(spaceId, batchId) {
      const record = byId.get(batchKey(spaceId, batchId));
      return record ? cloneBatch(record) : null;
    },
    findBatchByRequestId(spaceId, requestId) {
      const id = byRequestId.get(reqKey(spaceId, requestId));
      if (!id) return null;
      const record = byId.get(batchKey(spaceId, id));
      return record ? cloneBatch(record) : null;
    },
    saveBatch(batch) {
      const copy = cloneBatch(batch);
      byId.set(batchKey(copy.spaceId, copy.batchId), copy);
      if (copy.requestId) {
        byRequestId.set(reqKey(copy.spaceId, copy.requestId), copy.batchId);
      }
    },
    clear() {
      byId.clear();
      byRequestId.clear();
    },
  };
}

const defaultBatchRepository = createInMemoryBatchRepository();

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

async function resolveSpaceImportExportAccess(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceImportExportAccess> {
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
      "Active space membership is required for space import/export.",
      "SPACE_MEMBERSHIP_REQUIRED",
    );
  }
  if (membership.member.role === GUEST_ROLE) {
    throw new ClientError(
      "FORBIDDEN",
      "Guests cannot access space import/export operations.",
      "IMPORT_EXPORT_FORBIDDEN",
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

async function requireImportExportManager(
  prisma: Pick<PrismaClient, "spaceMember">,
  actor: Pick<Actor, "spaceId" | "userId">,
): Promise<SpaceImportExportAccess> {
  const access = await resolveSpaceImportExportAccess(prisma, actor);
  if (!access.isManager) {
    throw new ClientError(
      "FORBIDDEN",
      "Only space or organization managers can execute or retry space imports.",
      "IMPORT_EXPORT_MANAGER_REQUIRED",
    );
  }
  return access;
}

function slugifyKeySegment(value: string): string {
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

function mcpSourceKeyFromSlug(slug: string): string {
  return slug.includes(":") ? slug : `mcp:${slug}`;
}

function mcpSlugFromSourceKey(sourceKey: string): string {
  return sourceKey.startsWith("mcp:") ? sourceKey.slice(4) : sourceKey;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function isExportedAttachmentSummary(value: unknown): value is ExportedAttachmentSummary {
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

function normalizeTicketStatus(value: string | null | undefined): ExportedTicket["status"] {
  if (value && VALID_TICKET_STATUS_SET.has(value)) {
    return value as ExportedTicket["status"];
  }
  return "todo";
}

function parseOptionalDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildEntityFingerprints(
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

  async function loadSpaceSnapshot(
    spaceId: string,
    options?: { includeArchivedTickets?: boolean },
  ): Promise<SpaceSnapshot> {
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
    const skills: Array<ExportedSkillDeclaration & Record<string, unknown>> = skillRows.map(
      (row) => {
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
      },
    );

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
    const mcpServers: Array<ExportedMcpDeclaration & Record<string, unknown>> = mcpRows.map(
      (row) => {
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
      },
    );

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
      const sourceKey = resolveKnownSourceKey(
        "crew",
        row.id,
        `crew:${slugifyKeySegment(row.name)}`,
      );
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
          sizeBytes: att.size,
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
      return loadSpaceSnapshot(spaceId, options);
    },

    async getTargetState(spaceId): Promise<TargetSpaceState> {
      const [snapshot, modelConnections, memberRows] = await Promise.all([
        loadSpaceSnapshot(spaceId, { includeArchivedTickets: true }),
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
                data: { spaceId, organizationId, userId: actor.userId, ...data },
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
          transport: typeof entity.transport === "string" ? entity.transport : "streamable-http",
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
                data: { spaceId, organizationId, userId: actor.userId, ...data },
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
                data: { spaceId, userId: actor.userId, ...data },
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
        for (const att of attachments) {
          if (att.sourceKey && att.sha256) {
            digests[att.sourceKey] = att.sha256;
          }
          if (att.sourceKey && att.contentPreview) {
            previews[att.sourceKey] = att.contentPreview;
          }
        }
        const nextFieldValues: Record<string, unknown> = {
          ...asRecord(existingTicket?.fieldValues),
          ...(Object.keys(digests).length > 0 ? { [IMPORT_ATTACHMENT_DIGESTS_KEY]: digests } : {}),
          ...(Object.keys(previews).length > 0
            ? { [IMPORT_ATTACHMENT_PREVIEWS_KEY]: previews }
            : {}),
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

        let ticketId: string;
        if (action === "update" && existingTicket) {
          const updated = await prisma.ticket.update({
            where: { id: existingTicket.id },
            data: commonData,
            select: { id: true },
          });
          ticketId = updated.id;
        } else {
          const bumped = await prisma.board.update({
            where: { id: board.id },
            data: { nextNumber: { increment: 1 } },
            select: { nextNumber: true },
          });
          const number = bumped.nextNumber - 1;
          const created = await prisma.ticket.create({
            data: {
              boardId: board.id,
              spaceId,
              number,
              createdByUserId: actor.userId,
              ...commonData,
            },
            select: { id: true },
          });
          ticketId = created.id;
        }

        for (const att of attachments) {
          await prisma.ticketAttachment.upsert({
            where: { ticketId_sourceKey: { ticketId, sourceKey: att.sourceKey } },
            create: {
              ticketId,
              spaceId,
              sourceKey: att.sourceKey,
              name: att.filename,
              mimeType: att.mimeType,
              size: att.sizeBytes,
              content: Uint8Array.from([]),
            },
            update: {
              name: att.filename,
              mimeType: att.mimeType,
              size: att.sizeBytes,
            },
          });
        }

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
      return batchRepository.getBatch(spaceId, batchId);
    },

    async findBatchByRequestId(spaceId, requestId) {
      return batchRepository.findBatchByRequestId(spaceId, requestId);
    },

    async saveBatch(batch) {
      batchRepository.saveBatch(batch);
    },
  };
}

export function importExportRoutes(
  { deps, authed }: RouterContext,
  options: ImportExportRoutesOptions = {},
) {
  const batchRepository = options.batchRepository ?? defaultBatchRepository;
  const buildStore = (access: SpaceImportExportAccess, actor: Actor): ImportExportStore =>
    options.createStore
      ? options.createStore({ prisma: deps.prisma, access, actor, batchRepository })
      : createPrismaImportExportStore({
          prisma: deps.prisma,
          access,
          actor,
          batchRepository,
        });
  const nowIso = () => options.now?.() ?? new Date().toISOString();

  const procedures = (authed as RouterContext["authed"] & ImportExportAuthed).importExport;

  return {
    importExport: {
      exportBundle: procedures.exportBundle.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const includeArchivedTickets = input.includeArchivedTickets ?? false;
        const snapshot = await store.getSpaceSnapshot(access.spaceId, { includeArchivedTickets });
        return exportSpaceBundle(snapshot, {
          exportedAt: nowIso(),
          includeArchivedTickets,
        });
      }),

      exportTicketsCsv: procedures.exportTicketsCsv.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const includeArchivedTickets = input.includeArchivedTickets ?? false;
        const snapshot = await store.getSpaceSnapshot(access.spaceId, { includeArchivedTickets });
        const bundle = exportSpaceBundle(snapshot, {
          exportedAt: nowIso(),
          includeArchivedTickets,
        });
        return exportTicketsToCsv(bundle.tickets);
      }),

      preflight: procedures.preflight.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        const conflictStrategy: ImportConflictStrategy = input.conflictStrategy ?? "skip";

        if (input.csv !== undefined) {
          const csvParse = parseTicketsCsv(input.csv, {
            columnMapping: input.columnMapping,
            defaultStatus: input.defaultStatus,
            defaultPriority: input.defaultPriority,
          });
          if (csvParse.errors.length > 0) {
            return {
              valid: false,
              canExecute: false,
              schemaVersion: SPACE_PACKAGE_SCHEMA_VERSION,
              conflictStrategy,
              formatErrors: csvParse.errors.map((err) => ({
                path: err.column ? `row:${err.row}.${err.column}` : `row:${err.row}`,
                code: err.code,
                message: err.message,
              })),
              items: [],
              missingDependencies: [],
              redactionAudit: {
                redactedFieldCount: 0,
                redactedPatternCount: 0,
                totalRedactedCount: 0,
                redactedPaths: [],
              },
              summary: {
                totalItems: 0,
                toCreate: 0,
                toUpdate: 0,
                toSkipDuplicate: 0,
                formatErrorCount: csvParse.errors.length,
                missingDependencyCount: 0,
              },
              csvParse,
            };
          }
          const snapshot = await store.getSpaceSnapshot(access.spaceId, {
            includeArchivedTickets: false,
          });
          const bundle = ticketsCsvToBundle(
            csvParse,
            { sourceSpaceId: access.spaceId, name: snapshot.space.name },
            nowIso(),
          );
          const targetState = await store.getTargetState(access.spaceId);
          return {
            ...preflightImport(bundle, targetState, { conflictStrategy }),
            csvParse,
          };
        }

        const targetState = await store.getTargetState(access.spaceId);
        return {
          ...preflightImport(input.bundle, targetState, { conflictStrategy }),
          csvParse: null,
        };
      }),

      execute: procedures.execute.handler(async ({ context, input }) => {
        const access = await requireImportExportManager(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);

        let bundlePayload: unknown = input.bundle;
        if (input.csv !== undefined) {
          const csvParse = parseTicketsCsv(input.csv, {
            columnMapping: input.columnMapping,
            defaultStatus: input.defaultStatus,
            defaultPriority: input.defaultPriority,
          });
          if (csvParse.errors.length > 0) {
            const detail = csvParse.errors
              .map((err) => `row ${err.row}${err.column ? ` (${err.column})` : ""}: ${err.message}`)
              .join("; ");
            throw new ClientError("BAD_REQUEST", `CSV import failed validation: ${detail}`);
          }
          const snapshot = await store.getSpaceSnapshot(access.spaceId, {
            includeArchivedTickets: false,
          });
          bundlePayload = ticketsCsvToBundle(
            csvParse,
            { sourceSpaceId: access.spaceId, name: snapshot.space.name },
            nowIso(),
          );
        }

        return executeImport(store, {
          spaceId: access.spaceId,
          actorUserId: context.actor.userId,
          bundle: bundlePayload,
          requestId: input.requestId,
          batchId: input.batchId,
          conflictStrategy: input.conflictStrategy,
          now: nowIso(),
        });
      }),

      getBatch: procedures.getBatch.handler(async ({ context, input }) => {
        const access = await resolveSpaceImportExportAccess(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        return getImportBatch(store, {
          spaceId: access.spaceId,
          batchId: input.batchId,
        });
      }),

      retryBatch: procedures.retryBatch.handler(async ({ context, input }) => {
        const access = await requireImportExportManager(deps.prisma, context.actor);
        const store = buildStore(access, context.actor);
        return retryImportBatch(store, {
          spaceId: access.spaceId,
          batchId: input.batchId,
          actorUserId: context.actor.userId,
          itemSourceKeys: input.itemSourceKeys,
          now: nowIso(),
        });
      }),
    },
  };
}
