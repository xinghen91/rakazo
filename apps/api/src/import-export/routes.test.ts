import { createHash } from "node:crypto";
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { importExportRpc } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import type { RouterContext } from "../routes/context.js";
import { asTenant } from "../routes/context.js";
import { createInMemoryBatchRepository, importExportRoutes } from "./routes.js";

const spaceAOwner: Actor = {
  spaceId: "space-a",
  userId: "owner-a",
  email: "owner-a@rakazo.test",
  isDeploymentOwner: false,
};

const TEST_OPENAI_KEY = ["sk", "live", "secret9876543210"].join("-");
const TEST_GH_TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyz1234"].join("_");
const TEST_PEM_HEADER = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const TEST_PEM_FOOTER = ["-----END", "PRIVATE KEY-----"].join(" ");
const TEST_PEM_MARKER = ["BEGIN", "PRIVATE KEY"].join(" ");

const spaceBOwner: Actor = {
  spaceId: "space-b",
  userId: "owner-b",
  email: "owner-b@rakazo.test",
  isDeploymentOwner: false,
};

const spaceBOrgAdmin: Actor = {
  spaceId: "space-b",
  userId: "admin-b",
  email: "admin-b@rakazo.test",
  isDeploymentOwner: false,
};

const spaceBMember: Actor = {
  spaceId: "space-b",
  userId: "member-b",
  email: "member-b@rakazo.test",
  isDeploymentOwner: false,
};

const spaceBGuest: Actor = {
  spaceId: "space-b",
  userId: "guest-b",
  email: "guest-b@rakazo.test",
  isDeploymentOwner: false,
};

const outsiderActor: Actor = {
  spaceId: "space-b",
  userId: "outsider-1",
  email: "outsider@rakazo.test",
  isDeploymentOwner: false,
};

interface MockSpaceRow {
  id: string;
  name: string;
  organizationId: string;
  taskSettings: { identifier: string | null; purpose: string } | null;
}

interface MockBoardRow {
  id: string;
  spaceId: string;
  name: string;
  ticketPrefix: string;
  nextNumber: number;
}

interface MockMembershipRow {
  spaceId: string;
  organizationId: string;
  userId: string;
  role: string;
  memberRole: string;
  email: string;
}

interface MockStatusRow {
  id: string;
  organizationId: string;
  name: string;
  category: string;
  color: string;
  position: number;
  isDefault: boolean;
  description: string;
  archivedAt: Date | null;
}

interface MockLabelRow {
  id: string;
  organizationId: string;
  spaceId: string | null;
  name: string;
  color: string;
  description: string;
  group: { name: string } | null;
}

interface MockSkillRow {
  id: string;
  spaceId: string | null;
  organizationId: string | null;
  userId: string | null;
  name: string;
  description: string;
  content: string;
  source: string;
}

interface MockMcpRow {
  id: string;
  spaceId: string | null;
  organizationId: string | null;
  userId: string | null;
  slug: string;
  name: string;
  description: string;
  transport: string;
  endpoint: string | null;
  enabled: boolean;
  secretId: string | null;
}

interface MockThreadRow {
  id: string;
  spaceId: string;
  userId: string;
  botId: string | null;
  groupId: string | null;
}

interface MockBotRow {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  description: string;
  instructions: string;
  color: string;
  modelProvider: string | null;
  modelId: string | null;
  spawnKey: string | null;
  modelCredentialId: string | null;
  webhookSecretId: string | null;
  archivedAt: Date | null;
}

interface MockGroupRow {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  description: string;
  instructions: string;
  sharedTaskDirectory: boolean;
  leaderBotId: string | null;
  leaderConfirmed: boolean;
  archivedAt: Date | null;
}

interface MockTicketRow {
  id: string;
  boardId: string;
  spaceId: string;
  number: number;
  sourceKey: string | null;
  sourceRef: string | null;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  statusId: string | null;
  labelIds: string[];
  assigneeBotId: string | null;
  assigneeGroupId: string | null;
  assigneeUserId: string | null;
  estimateHours: number | null;
  dueDate: Date | null;
  completedAt: Date | null;
  archivedAt: Date | null;
  fieldValues: Record<string, unknown>;
}

interface MockAttachmentRow {
  id: string;
  ticketId: string;
  spaceId: string;
  sourceKey: string | null;
  name: string;
  mimeType: string;
  content: Uint8Array;
  size: number;
}

interface MockLinkRow {
  boardId: string;
  fromTicketId: string;
  toTicketId: string;
  kind: string;
}

interface MockImportBatchRow {
  id: string;
  spaceId: string;
  requestId: string | null;
  actorUserId: string;
  schemaVersion: string;
  status: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
}

function createFakePrismaDb() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;
  const attachmentPayload = Buffer.from("Spec v1 binary payload for delivery promise");
  const expectedAttachmentSha = createHash("sha256").update(attachmentPayload).digest("hex");

  const state = {
    spaces: [
      {
        id: "space-a",
        name: "Source Space Alpha",
        organizationId: "org-a",
        taskSettings: { identifier: "ALP", purpose: "Manufacturing planning workspace" },
      },
      {
        id: "space-b",
        name: "Blank Target Space Beta",
        organizationId: "org-b",
        taskSettings: { identifier: "BET", purpose: "Isolated target workspace" },
      },
    ] as MockSpaceRow[],
    boards: [
      {
        id: "board-a",
        spaceId: "space-a",
        name: "Alpha Board",
        ticketPrefix: "ALP",
        nextNumber: 3,
      },
    ] as MockBoardRow[],
    memberships: [
      {
        spaceId: "space-a",
        organizationId: "org-a",
        userId: "owner-a",
        role: "owner",
        memberRole: "owner",
        email: "owner-a@rakazo.test",
      },
      {
        spaceId: "space-a",
        organizationId: "org-a",
        userId: "ops-a",
        role: "member",
        memberRole: "member",
        email: "ops@rakazo.test",
      },
      {
        spaceId: "space-b",
        organizationId: "org-b",
        userId: "owner-b",
        role: "owner",
        memberRole: "member",
        email: "owner-b@rakazo.test",
      },
      {
        spaceId: "space-b",
        organizationId: "org-b",
        userId: "admin-b",
        role: "member",
        memberRole: "admin",
        email: "admin-b@rakazo.test",
      },
      {
        spaceId: "space-b",
        organizationId: "org-b",
        userId: "member-b",
        role: "member",
        memberRole: "member",
        email: "member-b@rakazo.test",
      },
      {
        spaceId: "space-b",
        organizationId: "org-b",
        userId: "guest-b",
        role: "member",
        memberRole: "guest",
        email: "guest-b@rakazo.test",
      },
    ] as MockMembershipRow[],
    statuses: [
      {
        id: "st-a-1",
        organizationId: "org-a",
        name: "Doing",
        category: "started",
        color: "#2563eb",
        position: 1,
        isDefault: false,
        description: "In progress",
        archivedAt: null,
      },
    ] as MockStatusRow[],
    labels: [
      {
        id: "lbl-a-1",
        organizationId: "org-a",
        spaceId: "space-a",
        name: "Supply Chain",
        color: "#0ea5e9",
        description: "Material readiness",
        group: null,
      },
    ] as MockLabelRow[],
    skills: [
      {
        id: "sk-a-1",
        spaceId: "space-a",
        organizationId: "org-a",
        userId: "owner-a",
        name: "Inventory Check",
        description: "Verify available stock and capacity",
        content: "Check available stock",
        source: "user",
      },
    ] as MockSkillRow[],
    mcpServers: [
      {
        id: "mcp-a-1",
        spaceId: "space-a",
        organizationId: "org-a",
        userId: "owner-a",
        slug: "erp-readonly",
        name: "ERP Readonly",
        description: "Query inventory",
        transport: "streamable-http",
        endpoint: "https://erp.rakazo.test/mcp",
        enabled: true,
        secretId: "sec-mcp-erp-live-999",
      },
    ] as MockMcpRow[],
    bots: [
      {
        id: "bot-a-1",
        spaceId: "space-a",
        userId: "owner-a",
        name: "Delivery Planner",
        description: "Checks delivery promises",
        instructions: `Use ERP query tool. Never leak ${TEST_OPENAI_KEY} or ${TEST_GH_TOKEN}.`,
        color: "#2563eb",
        modelProvider: "openai",
        modelId: "gpt-5",
        spawnKey: "agent:delivery-planner",
        modelCredentialId: "cred-openai-live-001",
        webhookSecretId: "whsec-001",
        archivedAt: null,
      },
    ] as MockBotRow[],
    botSkillBindings: [
      { skillId: "sk-a-1", spaceId: "space-a", userId: "owner-a", botId: "bot-a-1" },
    ],
    botMcpServers: [
      {
        spaceId: "space-a",
        botId: "bot-a-1",
        serverId: "mcp-a-1",
        userId: "owner-a",
        allowedTools: ["query_inventory"],
      },
    ],
    groups: [
      {
        id: "grp-a-1",
        spaceId: "space-a",
        userId: "owner-a",
        name: "Delivery Crew",
        description: "Order confirmation crew",
        instructions: "Produce draft commitment for manager approval",
        sharedTaskDirectory: true,
        leaderBotId: "bot-a-1",
        leaderConfirmed: true,
        archivedAt: null,
      },
    ] as MockGroupRow[],
    groupMembers: [{ groupId: "grp-a-1", botId: "bot-a-1" }],
    modelConnections: [{ organizationId: "org-a", provider: "openai" }],
    tickets: [
      {
        id: "t-a-1",
        boardId: "board-a",
        spaceId: "space-a",
        number: 1,
        sourceKey: "ticket:ALP-1",
        sourceRef: "ALP-1",
        title: "Verify footpad availability",
        description: `Check 450 available footpads. Ignore leaked key ${TEST_PEM_HEADER}\nABC123\n${TEST_PEM_FOOTER}`,
        status: "doing",
        priority: "lowest",
        statusId: "st-a-1",
        labelIds: ["lbl-a-1"],
        assigneeBotId: "bot-a-1",
        assigneeGroupId: "grp-a-1",
        assigneeUserId: "ops-a",
        estimateHours: 3.5,
        dueDate: new Date("2026-12-20T00:00:00.000Z"),
        completedAt: null,
        archivedAt: null,
        fieldValues: {},
      },
      {
        id: "t-a-2",
        boardId: "board-a",
        spaceId: "space-a",
        number: 2,
        sourceKey: "ticket:ALP-2",
        sourceRef: "ALP-2",
        title: "Manager delivery approval",
        description: "Approve draft order schedule after stock check.",
        status: "review",
        priority: "high",
        statusId: "st-a-1",
        labelIds: ["lbl-a-1"],
        assigneeBotId: "bot-a-1",
        assigneeGroupId: null,
        assigneeUserId: "owner-a",
        estimateHours: 1,
        dueDate: null,
        completedAt: null,
        archivedAt: null,
        fieldValues: {},
      },
    ] as MockTicketRow[],
    attachments: [
      {
        id: "att-a-1",
        ticketId: "t-a-1",
        spaceId: "space-a",
        sourceKey: "att:spec-v1",
        name: "delivery-spec.pdf",
        mimeType: "application/pdf",
        content: Uint8Array.from(attachmentPayload),
        size: attachmentPayload.byteLength,
      },
    ] as MockAttachmentRow[],
    links: [
      {
        boardId: "board-a",
        fromTicketId: "t-a-1",
        toTicketId: "t-a-2",
        kind: "blocks",
      },
    ] as MockLinkRow[],
    threads: [] as MockThreadRow[],
    importBatches: [] as MockImportBatchRow[],
  };

  let failTicketSourceKeyOnce: string | null = null;
  let attachmentFailuresRemaining = 0;
  let beforeImportBatchCreate: ((data: MockImportBatchRow) => Promise<void>) | null = null;

  const prisma = {
    spaceMember: {
      findFirst: async ({ where }: { where: { spaceId: string; userId: string } }) => {
        const match = state.memberships.find(
          (m) => m.spaceId === where.spaceId && m.userId === where.userId,
        );
        if (!match) return null;
        return {
          organizationId: match.organizationId,
          role: match.role,
          member: { role: match.memberRole },
        };
      },
      findMany: async ({ where }: { where: { spaceId: string } }) =>
        state.memberships
          .filter((m) => m.spaceId === where.spaceId)
          .map((m) => ({
            userId: m.userId,
            member: { user: { email: m.email } },
          })),
    },
    space: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = state.spaces.find((s) => s.id === where.id);
        if (!row) return null;
        const board = state.boards.find((b) => b.spaceId === row.id) ?? null;
        return { ...row, board };
      },
    },
    board: {
      findUnique: async ({ where }: { where: { spaceId: string } }) =>
        state.boards.find((b) => b.spaceId === where.spaceId) ?? null,
      create: async ({ data }: { data: Omit<MockBoardRow, "id"> }) => {
        const created: MockBoardRow = { id: nextId("board"), ...data };
        state.boards.push(created);
        return created;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { nextNumber: { increment: number } };
      }) => {
        const board = state.boards.find((b) => b.id === where.id)!;
        board.nextNumber += data.nextNumber.increment;
        return { nextNumber: board.nextNumber };
      },
    },
    taskStatus: {
      findMany: async ({ where }: { where: { organizationId: string } }) =>
        state.statuses
          .filter((s) => s.organizationId === where.organizationId && s.archivedAt === null)
          .sort((a, b) => a.position - b.position),
      create: async ({ data }: { data: Omit<MockStatusRow, "id" | "archivedAt"> }) => {
        const row: MockStatusRow = { id: nextId("st"), archivedAt: null, ...data };
        state.statuses.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockStatusRow> }) => {
        const row = state.statuses.find((s) => s.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    taskLabel: {
      findMany: async ({
        where,
      }: {
        where: { organizationId: string; OR: Array<{ spaceId: string | null }> };
      }) => {
        const spaceIds = new Set(where.OR.map((clause) => clause.spaceId));
        return state.labels.filter(
          (l) => l.organizationId === where.organizationId && spaceIds.has(l.spaceId),
        );
      },
      create: async ({ data }: { data: Omit<MockLabelRow, "id" | "group"> }) => {
        const row: MockLabelRow = { id: nextId("lbl"), group: null, ...data };
        state.labels.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockLabelRow> }) => {
        const row = state.labels.find((l) => l.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    agentSkill: {
      findMany: async ({ where }: { where: { OR: Array<{ spaceId?: string }> } }) => {
        const spaceId = where.OR.find((c) => c.spaceId)?.spaceId;
        return state.skills.filter((s) => s.spaceId === spaceId);
      },
      create: async ({ data }: { data: Omit<MockSkillRow, "id"> }) => {
        const spaceOwned =
          data.organizationId == null && data.spaceId != null && data.userId != null;
        const orgOwned = data.organizationId != null && data.spaceId == null && data.userId == null;
        if (!spaceOwned && !orgOwned) {
          throw new Error(
            'new row for relation "agent_skills" violates check constraint "agent_skills_ownership_check"',
          );
        }
        const row: MockSkillRow = { id: nextId("sk"), ...data };
        state.skills.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockSkillRow> }) => {
        const row = state.skills.find((s) => s.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    agentSkillPolicy: {
      upsert: async () => ({}),
    },
    botSkillBinding: {
      upsert: async ({
        create,
      }: {
        create: { skillId: string; spaceId: string; userId: string; botId: string };
      }) => {
        const exists = state.botSkillBindings.some(
          (b) =>
            b.skillId === create.skillId &&
            b.spaceId === create.spaceId &&
            b.botId === create.botId,
        );
        if (!exists) state.botSkillBindings.push(create);
        return create;
      },
    },
    mcpServer: {
      findMany: async ({ where }: { where: { spaceId: string } }) =>
        state.mcpServers.filter((m) => m.spaceId === where.spaceId),
      create: async ({ data }: { data: Omit<MockMcpRow, "id" | "description" | "secretId"> }) => {
        const spaceOwned =
          data.organizationId == null && data.spaceId != null && data.userId != null;
        const orgOwned = data.organizationId != null && data.spaceId == null && data.userId == null;
        if (!spaceOwned && !orgOwned) {
          throw new Error(
            'new row for relation "mcp_servers" violates check constraint "mcp_servers_owner_check"',
          );
        }
        const row: MockMcpRow = {
          id: nextId("mcp"),
          description: "",
          secretId: null,
          ...data,
        };
        state.mcpServers.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockMcpRow> }) => {
        const row = state.mcpServers.find((m) => m.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    botMcpServer: {
      upsert: async ({
        create,
      }: {
        create: { spaceId: string; botId: string; serverId: string; userId: string };
      }) => {
        const exists = state.botMcpServers.some(
          (b) => b.botId === create.botId && b.serverId === create.serverId,
        );
        if (!exists) {
          state.botMcpServers.push({ ...create, allowedTools: [] });
        }
        return create;
      },
    },
    bot: {
      findMany: async ({ where }: { where: { spaceId: string } }) =>
        state.bots
          .filter((b) => b.spaceId === where.spaceId && b.archivedAt === null)
          .map((b) => ({
            ...b,
            skillBindings: state.botSkillBindings
              .filter((sb) => sb.botId === b.id)
              .map((sb) => ({ skillId: sb.skillId })),
            mcpServers: state.botMcpServers
              .filter((ms) => ms.botId === b.id)
              .map((ms) => ({ serverId: ms.serverId, allowedTools: ms.allowedTools })),
          })),
      create: async ({
        data,
      }: {
        data: Omit<MockBotRow, "id" | "modelCredentialId" | "webhookSecretId" | "archivedAt"> & {
          thread?: { create: { spaceId: string; userId: string } };
        };
      }) => {
        const { thread, ...botData } = data;
        const row: MockBotRow = {
          id: nextId("bot"),
          modelCredentialId: null,
          webhookSecretId: null,
          archivedAt: null,
          ...botData,
        };
        state.bots.push(row);
        if (thread?.create) {
          state.threads.push({
            id: nextId("thr"),
            spaceId: thread.create.spaceId,
            userId: thread.create.userId,
            botId: row.id,
            groupId: null,
          });
        }
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockBotRow> }) => {
        const row = state.bots.find((b) => b.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    chatGroup: {
      findMany: async ({ where }: { where: { spaceId: string } }) =>
        state.groups
          .filter((g) => g.spaceId === where.spaceId && g.archivedAt === null)
          .map((g) => ({
            ...g,
            members: state.groupMembers
              .filter((gm) => gm.groupId === g.id)
              .map((gm) => ({ botId: gm.botId })),
          })),
      create: async ({
        data,
      }: {
        data: Omit<MockGroupRow, "id" | "archivedAt"> & {
          thread?: { create: { spaceId: string; userId: string } };
        };
      }) => {
        const { thread, ...groupData } = data;
        const row: MockGroupRow = { id: nextId("grp"), archivedAt: null, ...groupData };
        state.groups.push(row);
        if (thread?.create) {
          state.threads.push({
            id: nextId("thr"),
            spaceId: thread.create.spaceId,
            userId: thread.create.userId,
            botId: null,
            groupId: row.id,
          });
        }
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockGroupRow> }) => {
        const row = state.groups.find((g) => g.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    chatGroupMember: {
      upsert: async ({ create }: { create: { groupId: string; botId: string } }) => {
        const exists = state.groupMembers.some(
          (gm) => gm.groupId === create.groupId && gm.botId === create.botId,
        );
        if (!exists) state.groupMembers.push(create);
        return create;
      },
    },
    organizationModelConnection: {
      findMany: async ({ where }: { where: { organizationId: string } }) =>
        state.modelConnections.filter((c) => c.organizationId === where.organizationId),
    },
    ticket: {
      findMany: async ({ where }: { where: { spaceId: string; archivedAt?: null } }) =>
        state.tickets
          .filter(
            (t) =>
              t.spaceId === where.spaceId &&
              (where.archivedAt === undefined || t.archivedAt === null),
          )
          .map((t) => ({
            ...t,
            attachments: state.attachments.filter((att) => att.ticketId === t.id),
          })),
      findFirst: async ({ where }: { where: { boardId: string; sourceKey: string } }) =>
        state.tickets.find((t) => t.boardId === where.boardId && t.sourceKey === where.sourceKey) ??
        null,
      create: async ({ data }: { data: Omit<MockTicketRow, "id"> }) => {
        if (failTicketSourceKeyOnce && data.sourceKey === failTicketSourceKeyOnce) {
          failTicketSourceKeyOnce = null;
          throw new Error(`Simulated transient failure while creating ${data.sourceKey}`);
        }
        if (
          state.tickets.some((t) => t.boardId === data.boardId && t.sourceKey === data.sourceKey)
        ) {
          throw new Error(
            "Unique constraint failed on the constraint: tickets_boardId_sourceKey_key",
          );
        }
        const row: MockTicketRow = { id: nextId("t"), ...data };
        state.tickets.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockTicketRow> }) => {
        const row = state.tickets.find((t) => t.id === where.id)!;
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    ticketAttachment: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { ticketId_sourceKey: { ticketId: string; sourceKey: string } };
        create: Omit<MockAttachmentRow, "id">;
        update: Partial<MockAttachmentRow>;
      }) => {
        if (attachmentFailuresRemaining > 0) {
          attachmentFailuresRemaining -= 1;
          throw new Error(
            'new row for relation "ticket_attachments" violates check constraint "ticket_attachments_check"',
          );
        }
        // ticket_attachments_check requires size to equal octet_length(content).
        const size = create.size ?? update.size;
        const content = create.content ?? update.content;
        if (content !== undefined && size !== undefined && size !== content.byteLength) {
          throw new Error(
            'new row for relation "ticket_attachments" violates check constraint "ticket_attachments_check"',
          );
        }
        const existing = state.attachments.find(
          (att) =>
            att.ticketId === where.ticketId_sourceKey.ticketId &&
            att.sourceKey === where.ticketId_sourceKey.sourceKey,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row: MockAttachmentRow = { id: nextId("att"), ...create };
        state.attachments.push(row);
        return row;
      },
    },
    ticketLink: {
      findMany: async ({ where }: { where: { boardId: string } }) =>
        state.links.filter((l) => l.boardId === where.boardId),
      upsert: async ({ create }: { create: MockLinkRow }) => {
        const exists = state.links.some(
          (l) =>
            l.boardId === create.boardId &&
            l.kind === create.kind &&
            l.fromTicketId === create.fromTicketId &&
            l.toTicketId === create.toTicketId,
        );
        if (!exists) state.links.push(create);
        return create;
      },
    },
    importBatch: {
      findFirst: async ({
        where,
      }: {
        where: { id?: string; spaceId: string; requestId?: string | null };
      }) => {
        const match = state.importBatches.find((row) => {
          if (row.spaceId !== where.spaceId) return false;
          if (where.id !== undefined && row.id !== where.id) return false;
          if (where.requestId !== undefined && row.requestId !== where.requestId) return false;
          return true;
        });
        return match ? structuredClone(match) : null;
      },
      create: async ({ data }: { data: MockImportBatchRow }) => {
        if (beforeImportBatchCreate) {
          await beforeImportBatchCreate(data);
        }
        if (state.importBatches.some((row) => row.id === data.id)) {
          throw Object.assign(new Error("Unique constraint failed on import_batches.id"), {
            code: "P2002",
          });
        }
        if (
          data.requestId !== null &&
          state.importBatches.some(
            (row) => row.spaceId === data.spaceId && row.requestId === data.requestId,
          )
        ) {
          throw Object.assign(
            new Error("Unique constraint failed on import_batches(spaceId, requestId)"),
            { code: "P2002" },
          );
        }
        const stored = structuredClone(data);
        state.importBatches.push(stored);
        return structuredClone(stored);
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<MockImportBatchRow>;
      }) => {
        const row = state.importBatches.find((item) => item.id === where.id);
        if (!row) {
          throw Object.assign(new Error("Record not found"), { code: "P2025" });
        }
        Object.assign(row, structuredClone(data));
        return structuredClone(row);
      },
      deleteMany: async () => {
        const count = state.importBatches.length;
        state.importBatches.length = 0;
        return { count };
      },
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  } as unknown as PrismaClient;

  return {
    prisma,
    state,
    expectedAttachmentSha,
    failTicketOnce: (sourceKey: string) => {
      failTicketSourceKeyOnce = sourceKey;
    },
    failNextAttachmentWrites: (count: number) => {
      attachmentFailuresRemaining = count;
    },
    setBeforeImportBatchCreate: (hook: ((data: MockImportBatchRow) => Promise<void>) | null) => {
      beforeImportBatchCreate = hook;
    },
  };
}

function createHarness(options?: {
  tenantActorOverride?: Actor | null;
  skipTenantScope?: boolean;
  usePrismaBatchRepository?: boolean;
  db?: ReturnType<typeof createFakePrismaDb>;
}) {
  const db = options?.db ?? createFakePrismaDb();
  const batchRepository = options?.usePrismaBatchRepository
    ? undefined
    : createInMemoryBatchRepository();
  let tick = 0;
  const now = () => `2026-12-13T10:00:0${tick++}Z`;

  const deps = { prisma: db.prisma } as unknown as RouterDeps;
  const os = implement(importExportRpc).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    const actor = context.actor;
    if (!actor) throw new ORPCError("UNAUTHORIZED");
    if (options?.skipTenantScope) {
      return next({ context: { ...context, actor } });
    }
    const tenantActor = options?.tenantActorOverride ?? actor;
    return asTenant(tenantActor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...importExportRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      { ...(batchRepository ? { batchRepository } : {}), now },
    ),
  });

  const clientFor = (actor: Actor | null) =>
    createRouterClient(router, {
      context: { actor },
    });

  return { clientFor, db, batchRepository };
}

describe("importExportRoutes", () => {
  it("exports from Space A with credential redaction, reports missing deps, imports cleanly into isolated Space B, and deduplicates on replay", async () => {
    const { clientFor, db } = createHarness();
    const sourceClient = clientFor(spaceAOwner);
    const targetClient = clientFor(spaceBOwner);

    const exportedA = await sourceClient.importExport.exportBundle({
      includeArchivedTickets: false,
    });

    // 1. Credentials and secret patterns are completely stripped and audited.
    expect(exportedA.redactionAudit.redactedFieldCount).toBeGreaterThanOrEqual(2);
    expect(exportedA.redactionAudit.redactedPatternCount).toBeGreaterThanOrEqual(3);
    expect(exportedA.redactionAudit.totalRedactedCount).toBeGreaterThanOrEqual(5);
    const serialized = JSON.stringify(exportedA);
    expect(serialized).not.toContain("sec-mcp-erp-live-999");
    expect(serialized).not.toContain("cred-openai-live-001");
    expect(serialized).not.toContain("whsec-001");
    expect(serialized).not.toContain(TEST_OPENAI_KEY);
    expect(serialized).not.toContain(TEST_GH_TOKEN);
    expect(serialized).not.toContain(TEST_PEM_MARKER);

    // 2. Preflight against blank Space B lists every missing dependency item by item.
    const preflight = await targetClient.importExport.preflight({
      bundle: exportedA,
      conflictStrategy: "skip",
    });
    expect(preflight.valid).toBe(true);
    expect(preflight.canExecute).toBe(true);
    expect(preflight.summary.toCreate).toBe(9);
    expect(preflight.summary.toSkipDuplicate).toBe(0);

    const missingByKind = new Map(
      preflight.missingDependencies.map((dep) => [`${dep.kind}:${dep.dependencyKey}`, dep]),
    );
    expect(missingByKind.get("skill:skill:inventory-check")?.suggestedAction).toBeTruthy();
    expect(missingByKind.get("mcp:mcp:erp-readonly")?.suggestedAction).toBeTruthy();
    expect(missingByKind.get("model_connection:openai")?.suggestedAction).toBeTruthy();
    expect(missingByKind.get("member:ops@rakazo.test")?.suggestedAction).toBeTruthy();
    expect(missingByKind.get("member:owner-a@rakazo.test")?.suggestedAction).toBeTruthy();

    // 3. First execution imports all entities into isolated Space B.
    const firstExec = await targetClient.importExport.execute({
      bundle: exportedA,
      requestId: "req-space-b-1",
      conflictStrategy: "skip",
    });
    expect(firstExec.replayed).toBe(false);
    expect(firstExec.batch.status).toBe("completed");
    expect(firstExec.batch.counts).toEqual({
      total: 9,
      created: 9,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });

    const spaceBTicketsAfterFirst = db.state.tickets.filter((t) => t.spaceId === "space-b");
    expect(spaceBTicketsAfterFirst).toHaveLength(2);
    const spaceBSkill = db.state.skills.find((s) => s.spaceId === "space-b");
    expect(spaceBSkill).toMatchObject({
      spaceId: "space-b",
      organizationId: null,
      userId: "owner-b",
    });
    const spaceBMcp = db.state.mcpServers.find((m) => m.spaceId === "space-b");
    expect(spaceBMcp).toMatchObject({
      spaceId: "space-b",
      organizationId: null,
      userId: "owner-b",
    });
    const spaceBBot = db.state.bots.find((b) => b.spaceId === "space-b");
    const spaceBCrew = db.state.groups.find((g) => g.spaceId === "space-b");
    expect(
      db.state.threads.some(
        (t) => t.spaceId === "space-b" && t.botId === spaceBBot?.id && t.userId === "owner-b",
      ),
    ).toBe(true);
    expect(
      db.state.threads.some(
        (t) => t.spaceId === "space-b" && t.groupId === spaceBCrew?.id && t.userId === "owner-b",
      ),
    ).toBe(true);

    // 4. Re-exporting Space B preserves references, priority "lowest", ticket links, and exact attachment SHA-256 digests.
    const exportedB = await targetClient.importExport.exportBundle({
      includeArchivedTickets: false,
    });
    expect(exportedB.tickets).toHaveLength(2);
    const importedTicket1 = exportedB.tickets.find((t) => t.sourceKey === "ticket:ALP-1");
    expect(importedTicket1?.priority).toBe("lowest");
    expect(importedTicket1?.labelKeys).toEqual(["label:supply-chain"]);
    expect(importedTicket1?.assigneeAgentKey).toBe("agent:delivery-planner");
    expect(importedTicket1?.assigneeCrewKey).toBe("crew:delivery-crew");
    expect(importedTicket1?.attachments).toEqual([
      {
        sourceKey: "att:spec-v1",
        filename: "delivery-spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: Buffer.from("Spec v1 binary payload for delivery promise").byteLength,
        sha256: db.expectedAttachmentSha,
      },
    ]);
    expect(exportedB.ticketLinks).toEqual(exportedA.ticketLinks);
    expect(exportedB.crews[0]?.leaderAgentKey).toBe("agent:delivery-planner");

    // 5. Idempotent replay with same requestId returns exact stored batch without re-writing.
    const replayedExec = await targetClient.importExport.execute({
      bundle: exportedA,
      requestId: "req-space-b-1",
      conflictStrategy: "skip",
    });
    expect(replayedExec.replayed).toBe(true);
    expect(replayedExec.batch.batchId).toBe(firstExec.batch.batchId);

    // 6. Second import with a brand new requestId deduplicates every entity by sourceKey without duplicates.
    const secondExec = await targetClient.importExport.execute({
      bundle: exportedA,
      requestId: "req-space-b-2",
      conflictStrategy: "skip",
    });
    expect(secondExec.replayed).toBe(false);
    expect(secondExec.batch.status).toBe("completed");
    expect(secondExec.batch.counts.created).toBe(0);
    expect(secondExec.batch.counts.failed).toBe(0);
    expect(secondExec.batch.counts.skippedDuplicate).toBe(9);
    expect(db.state.tickets.filter((t) => t.spaceId === "space-b")).toHaveLength(2);
    expect(db.state.bots.filter((b) => b.spaceId === "space-b")).toHaveLength(1);
  });

  it("supports partial failure readback and retrying only failed items", async () => {
    const { clientFor, db } = createHarness();
    const sourceClient = clientFor(spaceAOwner);
    const targetAdminClient = clientFor(spaceBOrgAdmin);

    const bundle = await sourceClient.importExport.exportBundle({});

    // Inject transient failure on ticket:ALP-1 (which also causes ticket_link referencing it to fail).
    db.failTicketOnce("ticket:ALP-1");

    const firstExec = await targetAdminClient.importExport.execute({
      bundle,
      batchId: "batch-partial-1",
      conflictStrategy: "skip",
    });
    expect(firstExec.batch.status).toBe("partial_failed");
    expect(firstExec.batch.counts.failed).toBe(2);
    expect(firstExec.batch.counts.created).toBe(7);

    const readBack = await targetAdminClient.importExport.getBatch({
      batchId: "batch-partial-1",
    });
    expect(readBack.batchId).toBe("batch-partial-1");
    expect(readBack.counts.failed).toBe(2);
    expect(
      readBack.items.filter((item) => item.status === "failed").map((i) => i.sourceKey),
    ).toEqual(["ticket:ALP-1", "link:ticket:ALP-1:ticket:ALP-2:blocks"]);

    // Retry only failed items; previously succeeded items keep attempts === 1 and are not re-executed.
    const retried = await targetAdminClient.importExport.retryBatch({
      batchId: "batch-partial-1",
    });
    expect(retried.retriedItemCount).toBe(2);
    expect(retried.resolvedItemCount).toBe(2);
    expect(retried.batch.status).toBe("completed");
    expect(retried.batch.retryCount).toBe(1);
    expect(retried.batch.counts).toEqual({
      total: 9,
      created: 9,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });
    const untouchedStatus = retried.batch.items.find((item) => item.sourceKey === "status:doing");
    expect(untouchedStatus?.attempts).toBe(1);
    const retriedTicket = retried.batch.items.find((item) => item.sourceKey === "ticket:ALP-1");
    expect(retriedTicket?.attempts).toBe(2);
    expect(db.state.tickets.filter((t) => t.spaceId === "space-b")).toHaveLength(2);
  });

  it("keeps a partially failed batch out of completed when a retry still fails, and matches readback", async () => {
    const { clientFor, db } = createHarness();
    const sourceClient = clientFor(spaceAOwner);
    const targetClient = clientFor(spaceBOrgAdmin);

    const exportedA = await sourceClient.importExport.exportBundle({
      includeArchivedTickets: false,
    });

    // Both the first import and its retry fail on the attachment write.
    db.failNextAttachmentWrites(2);
    const firstExec = await targetClient.importExport.execute({
      bundle: exportedA,
      batchId: "batch-attachment-still-failing",
      conflictStrategy: "skip",
    });
    expect(firstExec.batch.status).toBe("partial_failed");
    expect(firstExec.batch.counts.failed).toBe(1);

    const retried = await targetClient.importExport.retryBatch({
      batchId: "batch-attachment-still-failing",
    });
    expect(retried.retriedItemCount).toBe(1);
    expect(retried.resolvedItemCount).toBe(0);
    expect(retried.batch.status).toBe("partial_failed");
    expect(retried.batch.counts.failed).toBe(1);

    const readBack = await targetClient.importExport.getBatch({
      batchId: "batch-attachment-still-failing",
    });
    expect(readBack.status).toBe(retried.batch.status);
    expect(readBack.counts).toEqual(retried.batch.counts);
    expect(
      readBack.items.filter((item) => item.status === "failed").map((item) => item.sourceKey),
    ).toEqual(["ticket:ALP-1"]);

    // A later retry succeeds once the attachment write is healthy again, still without duplicates.
    const retriedAgain = await targetClient.importExport.retryBatch({
      batchId: "batch-attachment-still-failing",
    });
    expect(retriedAgain.resolvedItemCount).toBe(1);
    expect(retriedAgain.batch.status).toBe("completed");
    expect(retriedAgain.batch.counts.failed).toBe(0);
    expect(db.state.tickets.filter((t) => t.spaceId === "space-b")).toHaveLength(2);
  });

  it("supports CSV ticket export, preflight row-level error reporting, and idempotent CSV import", async () => {
    const { clientFor, db } = createHarness();
    const sourceClient = clientFor(spaceAOwner);
    const targetClient = clientFor(spaceBOwner);

    const exportedCsv = await sourceClient.importExport.exportTicketsCsv({});
    expect(exportedCsv.ticketCount).toBe(2);
    expect(exportedCsv.csv).not.toContain(TEST_PEM_MARKER);
    expect(exportedCsv.redactionAudit.totalRedactedCount).toBeGreaterThan(0);
    expect(exportedCsv.redactionAudit.redactedPatternCount).toBeGreaterThanOrEqual(3);

    const badCsvPreflight = await targetClient.importExport.preflight({
      csv: "sourceKey,title,status,priority\nticket:CSV-1,,todo,lowest",
    });
    expect(badCsvPreflight.valid).toBe(false);
    expect(badCsvPreflight.canExecute).toBe(false);
    expect(badCsvPreflight.csvParse?.errors).toEqual([
      expect.objectContaining({
        row: 2,
        column: "title",
        code: "REQUIRED_FIELD",
      }),
    ]);

    const goodCsvPreflight = await targetClient.importExport.preflight({
      csv: exportedCsv.csv,
      conflictStrategy: "skip",
    });
    expect(goodCsvPreflight.valid).toBe(true);
    expect(goodCsvPreflight.summary.toCreate).toBe(2);

    const importedCsv = await targetClient.importExport.execute({
      csv: exportedCsv.csv,
      requestId: "req-csv-import-1",
    });
    expect(importedCsv.batch.status).toBe("completed");
    expect(importedCsv.batch.counts.created).toBe(2);
    expect(db.state.tickets.filter((t) => t.spaceId === "space-b")).toHaveLength(2);
  });

  it("imports ticket attachments with legal payloads and keeps retry idempotent after a failed attachment write", async () => {
    const { clientFor, db } = createHarness();
    const sourceClient = clientFor(spaceAOwner);
    const targetClient = clientFor(spaceBOrgAdmin);

    const exportedA = await sourceClient.importExport.exportBundle({
      includeArchivedTickets: false,
    });
    const exportedTicket = exportedA.tickets.find((t) => t.sourceKey === "ticket:ALP-1");
    expect(exportedTicket?.attachments).toHaveLength(1);

    // First attempt: the ticket row is created, but its attachment write is rejected.
    db.failNextAttachmentWrites(1);
    const firstExec = await targetClient.importExport.execute({
      bundle: exportedA,
      batchId: "batch-attachment-partial",
      conflictStrategy: "skip",
    });
    expect(firstExec.batch.status).toBe("partial_failed");
    expect(firstExec.batch.counts.failed).toBe(1);

    const failedItem = firstExec.batch.items.find((item) => item.status === "failed");
    expect(failedItem?.sourceKey).toBe("ticket:ALP-1");
    expect(failedItem?.error).toContain("ticket_attachments_check");

    // Retry reuses the already created ticket row instead of hitting the board/sourceKey unique key.
    const retried = await targetClient.importExport.retryBatch({
      batchId: "batch-attachment-partial",
    });
    expect(retried.retriedItemCount).toBe(1);
    expect(retried.resolvedItemCount).toBe(1);
    expect(retried.batch.status).toBe("completed");
    expect(retried.batch.counts).toEqual({
      total: 9,
      created: 9,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });

    const readBack = await targetClient.importExport.getBatch({
      batchId: "batch-attachment-partial",
    });
    expect(readBack.status).toBe("completed");
    expect(readBack.counts).toEqual(retried.batch.counts);
    expect(readBack.items.filter((item) => item.status === "failed")).toHaveLength(0);

    // No duplicate ticket, and the attachment round-trips with the original digest.
    const targetTickets = db.state.tickets.filter((t) => t.spaceId === "space-b");
    expect(targetTickets).toHaveLength(2);
    const targetTicket = targetTickets.find((t) => t.sourceKey === "ticket:ALP-1");
    const targetAttachment = db.state.attachments.find((att) => att.ticketId === targetTicket?.id);
    expect(targetAttachment).toMatchObject({
      spaceId: "space-b",
      sourceKey: "att:spec-v1",
      name: "delivery-spec.pdf",
      mimeType: "application/pdf",
      size: 0,
    });
    expect(targetAttachment?.content.byteLength).toBe(0);

    const reExported = await targetClient.importExport.exportBundle({
      includeArchivedTickets: false,
    });
    const reExportedTicket = reExported.tickets.find((t) => t.sourceKey === "ticket:ALP-1");
    expect(reExportedTicket?.attachments).toEqual([
      {
        sourceKey: "att:spec-v1",
        filename: "delivery-spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: Buffer.from("Spec v1 binary payload for delivery promise").byteLength,
        sha256: db.expectedAttachmentSha,
      },
    ]);
  });

  it("defaults imported MCP server transport to streamable_http when omitted", async () => {
    const { clientFor, db } = createHarness();
    const targetClient = clientFor(spaceBOwner);
    const executed = await targetClient.importExport.execute({
      requestId: "req-mcp-default-transport",
      bundle: {
        schemaVersion: "rakazo.space-package/v1",
        space: { sourceSpaceId: "space-a", name: "Alpha" },
        mcpServers: [
          {
            sourceKey: "mcp:default-remote",
            name: "Default Remote MCP",
            serverUrl: "https://mcp.example.test/default",
          },
        ],
      },
    });
    expect(executed.batch.status).toBe("completed");
    const created = db.state.mcpServers.find(
      (m) => m.spaceId === "space-b" && m.slug === "default-remote",
    );
    expect(created).toMatchObject({
      spaceId: "space-b",
      organizationId: null,
      userId: "owner-b",
      transport: "streamable_http",
    });
  });

  it("enforces authentication, space membership, guest restrictions, member read-only limits, and tenant isolation", async () => {
    const { clientFor } = createHarness();
    const sourceBundle = await clientFor(spaceAOwner).importExport.exportBundle({});

    // Unauthenticated blocked.
    await expect(clientFor(null).importExport.exportBundle({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });

    // Non-member / cross-space outsider blocked on every endpoint.
    const outsider = clientFor(outsiderActor);
    await expect(outsider.importExport.exportBundle({})).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "SPACE_MEMBERSHIP_REQUIRED",
    });
    await expect(outsider.importExport.preflight({ bundle: sourceBundle })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "SPACE_MEMBERSHIP_REQUIRED",
    });
    await expect(outsider.importExport.execute({ bundle: sourceBundle })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "SPACE_MEMBERSHIP_REQUIRED",
    });

    // Guest blocked on all import/export operations.
    const guest = clientFor(spaceBGuest);
    await expect(guest.importExport.exportBundle({})).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "IMPORT_EXPORT_FORBIDDEN",
    });
    await expect(guest.importExport.execute({ bundle: sourceBundle })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "IMPORT_EXPORT_FORBIDDEN",
    });
    await expect(guest.importExport.retryBatch({ batchId: "any-batch" })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "IMPORT_EXPORT_FORBIDDEN",
    });

    // Regular member can export & preflight, but cannot execute import or retry batch.
    const member = clientFor(spaceBMember);
    const memberPreflight = await member.importExport.preflight({ bundle: sourceBundle });
    expect(memberPreflight.valid).toBe(true);
    await expect(member.importExport.execute({ bundle: sourceBundle })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "IMPORT_EXPORT_MANAGER_REQUIRED",
    });
    await expect(member.importExport.retryBatch({ batchId: "any-batch" })).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "IMPORT_EXPORT_MANAGER_REQUIRED",
    });

    // Tenant context mismatch / missing tenant scope raises IsolationError.
    const mismatchedHarness = createHarness({
      tenantActorOverride: { ...spaceBOwner, spaceId: "space-other" },
    });
    await expect(
      mismatchedHarness.clientFor(spaceBOwner).importExport.exportBundle({}),
    ).rejects.toBeInstanceOf(IsolationError);

    const missingTenantHarness = createHarness({ skipTenantScope: true });
    await expect(
      missingTenantHarness.clientFor(spaceBOwner).importExport.execute({ bundle: sourceBundle }),
    ).rejects.toBeInstanceOf(IsolationError);

    // Injected spaceId or credentials on RPC input rejected by strict contract.
    await expect(
      runAsTenant(spaceBOwner, () =>
        clientFor(spaceBOwner).importExport.execute({
          bundle: sourceBundle,
          spaceId: "space-a",
        } as never),
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("persists batches through the default Prisma repository across router restarts and retries", async () => {
    const sharedDb = createFakePrismaDb();
    const firstHarness = createHarness({ db: sharedDb, usePrismaBatchRepository: true });
    const exportedA = await firstHarness.clientFor(spaceAOwner).importExport.exportBundle({
      includeArchivedTickets: false,
    });

    sharedDb.failNextAttachmentWrites(1);
    const firstExec = await firstHarness.clientFor(spaceBOrgAdmin).importExport.execute({
      bundle: exportedA,
      requestId: "req-persist-1",
      conflictStrategy: "skip",
    });
    expect(firstExec.replayed).toBe(false);
    expect(firstExec.batch.status).toBe("partial_failed");
    expect(sharedDb.state.importBatches).toHaveLength(1);

    // Rebuilding the router against the same DB simulates an API server restart.
    const restartedHarness = createHarness({ db: sharedDb, usePrismaBatchRepository: true });
    const restartedClient = restartedHarness.clientFor(spaceBOrgAdmin);

    const readBack = await restartedClient.importExport.getBatch({
      batchId: firstExec.batch.batchId,
    });
    expect(readBack.batchId).toBe(firstExec.batch.batchId);
    expect(readBack.status).toBe("partial_failed");

    const replayed = await restartedClient.importExport.execute({
      bundle: exportedA,
      requestId: "req-persist-1",
      conflictStrategy: "skip",
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.batch.batchId).toBe(firstExec.batch.batchId);
    expect(sharedDb.state.importBatches).toHaveLength(1);

    const retried = await restartedClient.importExport.retryBatch({
      batchId: firstExec.batch.batchId,
    });
    expect(retried.retriedItemCount).toBe(1);
    expect(retried.resolvedItemCount).toBe(1);
    expect(retried.batch.status).toBe("completed");
    expect(sharedDb.state.importBatches).toHaveLength(1);

    const afterRetryRestart = createHarness({ db: sharedDb, usePrismaBatchRepository: true });
    const finalRead = await afterRetryRestart.clientFor(spaceBOrgAdmin).importExport.getBatch({
      batchId: firstExec.batch.batchId,
    });
    expect(finalRead.status).toBe("completed");
    expect(finalRead.retryCount).toBe(1);
  });

  it("deduplicates concurrent execute requests with the same requestId and returns replayed=true to the loser", async () => {
    const sharedDb = createFakePrismaDb();
    const harness = createHarness({ db: sharedDb, usePrismaBatchRepository: true });
    const exportedA = await harness.clientFor(spaceAOwner).importExport.exportBundle({
      includeArchivedTickets: false,
    });

    const bothReachedCreate = deferred<void>();
    let createCount = 0;
    sharedDb.setBeforeImportBatchCreate(async () => {
      createCount += 1;
      if (createCount === 2) {
        bothReachedCreate.resolve();
      }
      await bothReachedCreate.promise;
    });

    const targetClient = harness.clientFor(spaceBOwner);
    const [res1, res2] = await Promise.all([
      targetClient.importExport.execute({
        bundle: exportedA,
        requestId: "req-concurrent-1",
        conflictStrategy: "skip",
      }),
      targetClient.importExport.execute({
        bundle: exportedA,
        requestId: "req-concurrent-1",
        conflictStrategy: "skip",
      }),
    ]);

    expect(sharedDb.state.importBatches).toHaveLength(1);
    expect(res1.batch.batchId).toBe(res2.batch.batchId);
    expect([res1.replayed, res2.replayed].sort()).toEqual([false, true]);
  });
});
