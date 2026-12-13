import { createHash } from "node:crypto";
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { importExportRpc } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { createInMemoryBatchRepository, importExportRoutes } from "../import-export/routes.js";
import type { RouterDeps } from "../router.js";
import type { RouterContext } from "../routes/context.js";
import { asTenant } from "../routes/context.js";

const spaceAOwner: Actor = {
  spaceId: "space-src-a",
  userId: "owner-src-a",
  email: "owner-a@rakazo.test",
  isDeploymentOwner: false,
};

const spaceBOwner: Actor = {
  spaceId: "space-dst-b",
  userId: "owner-dst-b",
  email: "owner-b@rakazo.test",
  isDeploymentOwner: false,
};

const SYNTHETIC_OPENAI_KEY = ["sk", "live", "secret1234567890"].join("-");
const SYNTHETIC_GH_TOKEN = ["ghp", "1234567890abcdefghijklmnop"].join("_");
const SYNTHETIC_GL_TOKEN = ["glpat", "secret1234567890"].join("-");
const SYNTHETIC_PEM_HEADER = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const SYNTHETIC_PEM_FOOTER = ["-----END", "PRIVATE KEY-----"].join(" ");
const SYNTHETIC_PEM_MARKER = ["BEGIN", "PRIVATE KEY"].join(" ");

const spaceCOwner: Actor = {
  spaceId: "space-dst-c",
  userId: "owner-dst-c",
  email: "owner-c@rakazo.test",
  isDeploymentOwner: false,
};

interface SpaceRow {
  id: string;
  name: string;
  organizationId: string;
  taskSettings: { identifier: string | null; purpose: string } | null;
}

interface BoardRow {
  id: string;
  spaceId: string;
  name: string;
  ticketPrefix: string;
  nextNumber: number;
}

interface MembershipRow {
  spaceId: string;
  organizationId: string;
  userId: string;
  role: string;
  memberRole: string;
  email: string;
}

interface StatusRow {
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

interface LabelRow {
  id: string;
  organizationId: string;
  spaceId: string | null;
  name: string;
  color: string;
  description: string;
  group: { name: string } | null;
}

interface SkillRow {
  id: string;
  spaceId: string | null;
  organizationId: string | null;
  userId: string | null;
  name: string;
  description: string;
  content: string;
  source: string;
}

interface McpRow {
  id: string;
  spaceId: string;
  organizationId: string;
  userId: string;
  slug: string;
  name: string;
  description: string;
  transport: string;
  endpoint: string | null;
  enabled: boolean;
  secretId: string | null;
}

interface BotRow {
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

interface GroupRow {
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

interface TicketRow {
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

interface AttachmentRow {
  id: string;
  ticketId: string;
  spaceId: string;
  sourceKey: string | null;
  name: string;
  mimeType: string;
  content: Uint8Array;
  size: number;
}

interface LinkRow {
  boardId: string;
  fromTicketId: string;
  toTicketId: string;
  kind: string;
}

function createMultiSpaceAcceptanceDb() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const specBytes = Buffer.from("I2 delivery schedule & material specification v1");
  const specSha256 = createHash("sha256").update(specBytes).digest("hex");
  const bomBytes = Buffer.from("sku,qty\nfootpad-450,4\n");
  const bomSha256 = createHash("sha256").update(bomBytes).digest("hex");

  const state = {
    spaces: [
      {
        id: "space-src-a",
        name: "Source Operations Space A",
        organizationId: "org-src-a",
        taskSettings: { identifier: "SRC", purpose: "Manufacturing delivery source workspace" },
      },
      {
        id: "space-dst-b",
        name: "Blank Isolated Target Space B",
        organizationId: "org-dst-b",
        taskSettings: { identifier: "DST", purpose: "Clean target workspace B" },
      },
      {
        id: "space-dst-c",
        name: "Blank Isolated Retry Space C",
        organizationId: "org-dst-c",
        taskSettings: { identifier: "RTY", purpose: "Clean target workspace C for retry check" },
      },
    ] as SpaceRow[],
    boards: [
      {
        id: "board-src-a",
        spaceId: "space-src-a",
        name: "Source Board",
        ticketPrefix: "SRC",
        nextNumber: 3,
      },
    ] as BoardRow[],
    memberships: [
      {
        spaceId: "space-src-a",
        organizationId: "org-src-a",
        userId: "owner-src-a",
        role: "owner",
        memberRole: "owner",
        email: "owner-a@rakazo.test",
      },
      {
        spaceId: "space-src-a",
        organizationId: "org-src-a",
        userId: "planner-a",
        role: "member",
        memberRole: "member",
        email: "planner@rakazo.test",
      },
      {
        spaceId: "space-dst-b",
        organizationId: "org-dst-b",
        userId: "owner-dst-b",
        role: "owner",
        memberRole: "owner",
        email: "owner-b@rakazo.test",
      },
      {
        spaceId: "space-dst-c",
        organizationId: "org-dst-c",
        userId: "owner-dst-c",
        role: "owner",
        memberRole: "owner",
        email: "owner-c@rakazo.test",
      },
    ] as MembershipRow[],
    statuses: [
      {
        id: "st-a-doing",
        organizationId: "org-src-a",
        name: "Doing",
        category: "started",
        color: "#2563eb",
        position: 0,
        isDefault: true,
        description: "Active execution",
        archivedAt: null,
      },
      {
        id: "st-a-review",
        organizationId: "org-src-a",
        name: "Review",
        category: "started",
        color: "#f59e0b",
        position: 1,
        isDefault: false,
        description: "Pending manager sign-off",
        archivedAt: null,
      },
    ] as StatusRow[],
    labels: [
      {
        id: "lbl-a-supply",
        organizationId: "org-src-a",
        spaceId: "space-src-a",
        name: "Supply Chain",
        color: "#0ea5e9",
        description: "Inventory and material checks",
        group: null,
      },
      {
        id: "lbl-a-qa",
        organizationId: "org-src-a",
        spaceId: "space-src-a",
        name: "Quality Hold",
        color: "#ef4444",
        description: "Frozen stock inspection",
        group: null,
      },
    ] as LabelRow[],
    skills: [
      {
        id: "sk-a-inv",
        spaceId: "space-src-a",
        organizationId: "org-src-a",
        userId: "owner-src-a",
        name: "Inventory Promise Check",
        description: "Subtract reserved and frozen inventory before promising delivery.",
        content: "Compute available = on_hand - frozen; max_units = floor(available / unit_qty).",
        source: "user",
      },
    ] as SkillRow[],
    mcpServers: [
      {
        id: "mcp-a-erp",
        spaceId: "space-src-a",
        organizationId: "org-src-a",
        userId: "owner-src-a",
        slug: "erp-inventory-ro",
        name: "ERP Inventory Readonly",
        description: "Read-only stock query connector",
        transport: "streamable-http",
        endpoint: "https://erp.rakazo.test/mcp",
        enabled: true,
        secretId: "sec-erp-secret-live-888",
      },
    ] as McpRow[],
    bots: [
      {
        id: "bot-a-planner",
        spaceId: "space-src-a",
        userId: "owner-src-a",
        name: "Delivery Planner Agent",
        description: "Checks inventory and capacity for order commitment",
        instructions: `Always check ERP stock. Do not expose ${SYNTHETIC_OPENAI_KEY} or ${SYNTHETIC_GH_TOKEN}.`,
        color: "#2563eb",
        modelProvider: "openai",
        modelId: "gpt-5",
        spawnKey: "agent:delivery-planner",
        modelCredentialId: "cred-openai-live-777",
        webhookSecretId: "whsec-live-bot-666",
        archivedAt: null,
      },
    ] as BotRow[],
    botSkillBindings: [
      {
        skillId: "sk-a-inv",
        spaceId: "space-src-a",
        userId: "owner-src-a",
        botId: "bot-a-planner",
      },
    ],
    botMcpServers: [
      {
        spaceId: "space-src-a",
        botId: "bot-a-planner",
        serverId: "mcp-a-erp",
        userId: "owner-src-a",
        allowedTools: ["query_inventory"],
      },
    ],
    groups: [
      {
        id: "grp-a-crew",
        spaceId: "space-src-a",
        userId: "owner-src-a",
        name: "Order Commitment Crew",
        description: "Coordinates material and capacity verification",
        instructions: "Draft schedule only until manager approves.",
        sharedTaskDirectory: true,
        leaderBotId: "bot-a-planner",
        leaderConfirmed: true,
        archivedAt: null,
      },
    ] as GroupRow[],
    groupMembers: [{ groupId: "grp-a-crew", botId: "bot-a-planner" }],
    modelConnections: [{ organizationId: "org-src-a", provider: "openai" }],
    tickets: [
      {
        id: "t-a-1",
        boardId: "board-src-a",
        spaceId: "space-src-a",
        number: 1,
        sourceKey: "ticket:SRC-1",
        sourceRef: "SRC-1",
        title: "Verify available footpads after frozen stock deduction",
        description: `480 on-hand minus 60 frozen = 420 available. Strip embedded token ${SYNTHETIC_GL_TOKEN} and key ${SYNTHETIC_PEM_HEADER}\nMIIEvAIBADANBgkqhkiG\n${SYNTHETIC_PEM_FOOTER}`,
        status: "doing",
        priority: "lowest",
        statusId: "st-a-doing",
        labelIds: ["lbl-a-supply", "lbl-a-qa"],
        assigneeBotId: "bot-a-planner",
        assigneeGroupId: "grp-a-crew",
        assigneeUserId: "planner-a",
        estimateHours: 4,
        dueDate: new Date("2026-12-22T00:00:00.000Z"),
        completedAt: null,
        archivedAt: null,
        fieldValues: {},
      },
      {
        id: "t-a-2",
        boardId: "board-src-a",
        spaceId: "space-src-a",
        number: 2,
        sourceKey: "ticket:SRC-2",
        sourceRef: "SRC-2",
        title: "Approve 105-unit batch delivery commitment",
        description: "Review draft output from SRC-1 and confirm shipment.",
        status: "review",
        priority: "high",
        statusId: "st-a-review",
        labelIds: ["lbl-a-supply"],
        assigneeBotId: "bot-a-planner",
        assigneeGroupId: null,
        assigneeUserId: "owner-src-a",
        estimateHours: 1.5,
        dueDate: null,
        completedAt: null,
        archivedAt: null,
        fieldValues: {},
      },
    ] as TicketRow[],
    attachments: [
      {
        id: "att-a-1",
        ticketId: "t-a-1",
        spaceId: "space-src-a",
        sourceKey: "att:delivery-spec-v1",
        name: "delivery-spec.pdf",
        mimeType: "application/pdf",
        content: Uint8Array.from(specBytes),
        size: specBytes.byteLength,
      },
      {
        id: "att-a-2",
        ticketId: "t-a-1",
        spaceId: "space-src-a",
        sourceKey: "att:bom-table-v1",
        name: "bom.csv",
        mimeType: "text/csv",
        content: Uint8Array.from(bomBytes),
        size: bomBytes.byteLength,
      },
    ] as AttachmentRow[],
    links: [
      {
        boardId: "board-src-a",
        fromTicketId: "t-a-1",
        toTicketId: "t-a-2",
        kind: "blocks",
      },
    ] as LinkRow[],
  };

  const failOnceTicketKeys = new Set<string>();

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
      create: async ({ data }: { data: Omit<BoardRow, "id"> }) => {
        const created: BoardRow = { id: nextId("board"), ...data };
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
      create: async ({ data }: { data: Omit<StatusRow, "id" | "archivedAt"> }) => {
        const row: StatusRow = { id: nextId("st"), archivedAt: null, ...data };
        state.statuses.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<StatusRow> }) => {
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
      create: async ({ data }: { data: Omit<LabelRow, "id" | "group"> }) => {
        const row: LabelRow = { id: nextId("lbl"), group: null, ...data };
        state.labels.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<LabelRow> }) => {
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
      create: async ({ data }: { data: Omit<SkillRow, "id"> }) => {
        const row: SkillRow = { id: nextId("sk"), ...data };
        state.skills.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<SkillRow> }) => {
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
      create: async ({ data }: { data: Omit<McpRow, "id" | "description" | "secretId"> }) => {
        const row: McpRow = { id: nextId("mcp"), description: "", secretId: null, ...data };
        state.mcpServers.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<McpRow> }) => {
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
        if (!exists) state.botMcpServers.push({ ...create, allowedTools: [] });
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
        data: Omit<BotRow, "id" | "modelCredentialId" | "webhookSecretId" | "archivedAt">;
      }) => {
        const row: BotRow = {
          id: nextId("bot"),
          modelCredentialId: null,
          webhookSecretId: null,
          archivedAt: null,
          ...data,
        };
        state.bots.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<BotRow> }) => {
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
      create: async ({ data }: { data: Omit<GroupRow, "id" | "archivedAt"> }) => {
        const row: GroupRow = { id: nextId("grp"), archivedAt: null, ...data };
        state.groups.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<GroupRow> }) => {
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
      create: async ({ data }: { data: Omit<TicketRow, "id"> }) => {
        const faultKey = `${data.spaceId}:${data.sourceKey}`;
        if (failOnceTicketKeys.has(faultKey)) {
          failOnceTicketKeys.delete(faultKey);
          throw new Error(`Simulated transient DB failure on ${data.sourceKey}`);
        }
        const row: TicketRow = { id: nextId("t"), ...data };
        state.tickets.push(row);
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<TicketRow> }) => {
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
        create: Omit<AttachmentRow, "id">;
        update: Partial<AttachmentRow>;
      }) => {
        const existing = state.attachments.find(
          (att) =>
            att.ticketId === where.ticketId_sourceKey.ticketId &&
            att.sourceKey === where.ticketId_sourceKey.sourceKey,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row: AttachmentRow = { id: nextId("att"), ...create };
        state.attachments.push(row);
        return row;
      },
    },
    ticketLink: {
      findMany: async ({ where }: { where: { boardId: string } }) =>
        state.links.filter((l) => l.boardId === where.boardId),
      upsert: async ({ create }: { create: LinkRow }) => {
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
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  } as unknown as PrismaClient;

  return {
    prisma,
    state,
    specSha256,
    bomSha256,
    specSize: specBytes.byteLength,
    bomSize: bomBytes.byteLength,
    failTicketOnce(spaceId: string, sourceKey: string) {
      failOnceTicketKeys.add(`${spaceId}:${sourceKey}`);
    },
    provisionSpaceBPrerequisites() {
      state.modelConnections.push({ organizationId: "org-dst-b", provider: "openai" });
      state.memberships.push(
        {
          spaceId: "space-dst-b",
          organizationId: "org-dst-b",
          userId: "planner-b",
          role: "member",
          memberRole: "member",
          email: "planner@rakazo.test",
        },
        {
          spaceId: "space-dst-b",
          organizationId: "org-dst-b",
          userId: "owner-mapped-b",
          role: "member",
          memberRole: "member",
          email: "owner-a@rakazo.test",
        },
      );
    },
  };
}

function createAcceptanceHarness() {
  const db = createMultiSpaceAcceptanceDb();
  const batchRepository = createInMemoryBatchRepository();
  let clockMs = Date.parse("2026-12-13T11:00:00.000Z");
  const now = () => {
    const iso = new Date(clockMs).toISOString();
    clockMs += 1000;
    return iso;
  };

  const deps = { prisma: db.prisma } as unknown as RouterDeps;
  const os = implement(importExportRpc).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    const actor = context.actor;
    if (!actor) throw new ORPCError("UNAUTHORIZED");
    return asTenant(actor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...importExportRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      { batchRepository, now },
    ),
  });

  return {
    db,
    clientFor: (actor: Actor | null) => createRouterClient(router, { context: { actor } }),
  };
}

describe("I2 blank isolated space export/import acceptance suite", () => {
  it("exports Space A without secrets, preflights missing dependencies in blank Space B, imports with full reference/attachment fidelity, deduplicates second import, and closes partial-failure retry", async () => {
    const { db, clientFor } = createAcceptanceHarness();
    const clientA = clientFor(spaceAOwner);
    const clientB = clientFor(spaceBOwner);
    const clientC = clientFor(spaceCOwner);

    // 1. Export versioned JSON bundle and CSV from Space A; verify complete credential stripping.
    const bundleA = await clientA.importExport.exportBundle({ includeArchivedTickets: false });
    expect(bundleA.schemaVersion).toBe("rakazo.space-package/v1");
    expect(bundleA.statuses).toHaveLength(2);
    expect(bundleA.labels).toHaveLength(2);
    expect(bundleA.skills).toHaveLength(1);
    expect(bundleA.mcpServers).toHaveLength(1);
    expect(bundleA.agents).toHaveLength(1);
    expect(bundleA.crews).toHaveLength(1);
    expect(bundleA.tickets).toHaveLength(2);
    expect(bundleA.ticketLinks).toHaveLength(1);
    expect(bundleA.redactionAudit.redactedFieldCount).toBeGreaterThanOrEqual(2);
    expect(bundleA.redactionAudit.redactedPatternCount).toBeGreaterThanOrEqual(4);
    expect(bundleA.redactionAudit.totalRedactedCount).toBeGreaterThanOrEqual(6);

    const serializedBundle = JSON.stringify(bundleA);
    for (const secretFragment of [
      "sec-erp-secret-live-888",
      "cred-openai-live-777",
      "whsec-live-bot-666",
      SYNTHETIC_OPENAI_KEY,
      SYNTHETIC_GH_TOKEN,
      SYNTHETIC_GL_TOKEN,
      SYNTHETIC_PEM_MARKER,
    ]) {
      expect(serializedBundle).not.toContain(secretFragment);
    }

    const csvExportA = await clientA.importExport.exportTicketsCsv({
      includeArchivedTickets: false,
    });
    expect(csvExportA.ticketCount).toBe(2);
    expect(csvExportA.csv).toContain("ticket:SRC-1");
    expect(csvExportA.csv).toContain(db.specSha256);
    expect(csvExportA.csv).not.toContain(SYNTHETIC_GL_TOKEN);
    expect(csvExportA.csv).not.toContain(SYNTHETIC_PEM_MARKER);

    // 2. Preflight in completely blank isolated Space B lists every missing dependency item by item.
    const preflightBeforeMapping = await clientB.importExport.preflight({
      bundle: bundleA,
      conflictStrategy: "skip",
    });
    expect(preflightBeforeMapping.valid).toBe(true);
    expect(preflightBeforeMapping.canExecute).toBe(true);
    expect(preflightBeforeMapping.summary.totalItems).toBe(11); // 2 statuses + 2 labels + 1 skill + 1 mcp + 1 agent + 1 crew + 2 tickets + 1 link
    expect(preflightBeforeMapping.summary.toCreate).toBe(11);
    expect(preflightBeforeMapping.summary.toSkipDuplicate).toBe(0);

    const missingBefore = new Map(
      preflightBeforeMapping.missingDependencies.map((dep) => [
        `${dep.kind}:${dep.dependencyKey}`,
        dep,
      ]),
    );
    expect(missingBefore.get("skill:skill:inventory-promise-check")?.suggestedAction).toBeTruthy();
    expect(missingBefore.get("mcp:mcp:erp-inventory-ro")?.suggestedAction).toBeTruthy();
    expect(missingBefore.get("model_connection:openai")?.suggestedAction).toBeTruthy();
    expect(missingBefore.get("member:planner@rakazo.test")?.suggestedAction).toBeTruthy();
    expect(missingBefore.get("member:owner-a@rakazo.test")?.suggestedAction).toBeTruthy();

    // 3. Provision member mappings & model connection in Space B, re-verify preflight clears them.
    db.provisionSpaceBPrerequisites();
    const preflightAfterMapping = await clientB.importExport.preflight({
      bundle: bundleA,
      conflictStrategy: "skip",
    });
    const missingAfterKeys = new Set(
      preflightAfterMapping.missingDependencies.map((dep) => `${dep.kind}:${dep.dependencyKey}`),
    );
    expect(missingAfterKeys.has("model_connection:openai")).toBe(false);
    expect(missingAfterKeys.has("member:planner@rakazo.test")).toBe(false);
    expect(missingAfterKeys.has("member:owner-a@rakazo.test")).toBe(false);

    // 4. Execute formal import into Space B and read back batch record.
    const firstImport = await clientB.importExport.execute({
      bundle: bundleA,
      requestId: "i2-req-space-b-1",
      batchId: "i2-batch-space-b-1",
      conflictStrategy: "skip",
    });
    expect(firstImport.replayed).toBe(false);
    expect(firstImport.batch.status).toBe("completed");
    expect(firstImport.batch.counts).toEqual({
      total: 11,
      created: 11,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });

    const batchReadback = await clientB.importExport.getBatch({
      batchId: "i2-batch-space-b-1",
    });
    expect(batchReadback).toEqual(firstImport.batch);

    // 5. Re-export Space B and verify complete reference, priority, crew, link, and attachment fidelity.
    const bundleB = await clientB.importExport.exportBundle({ includeArchivedTickets: false });
    expect(bundleB.statuses).toHaveLength(2);
    expect(bundleB.labels).toHaveLength(2);
    expect(bundleB.agents[0]?.skillKeys).toEqual(["skill:inventory-promise-check"]);
    expect(bundleB.agents[0]?.mcpServerKeys).toEqual(["mcp:erp-inventory-ro"]);
    expect(bundleB.crews[0]?.leaderAgentKey).toBe("agent:delivery-planner");
    expect(bundleB.crews[0]?.memberAgentKeys).toEqual(["agent:delivery-planner"]);
    expect(bundleB.ticketLinks).toEqual(bundleA.ticketLinks);

    const ticketB1 = bundleB.tickets.find((t) => t.sourceKey === "ticket:SRC-1");
    expect(ticketB1).toMatchObject({
      sourceKey: "ticket:SRC-1",
      sourceRef: "SRC-1",
      status: "doing",
      priority: "lowest",
      statusKey: "status:doing",
      labelKeys: ["label:quality-hold", "label:supply-chain"],
      assigneeAgentKey: "agent:delivery-planner",
      assigneeCrewKey: "crew:order-commitment-crew",
      assigneeMemberEmail: "planner@rakazo.test",
      estimateHours: 4,
    });
    expect(ticketB1?.attachments).toEqual([
      {
        sourceKey: "att:bom-table-v1",
        filename: "bom.csv",
        mimeType: "text/csv",
        sizeBytes: db.bomSize,
        sha256: db.bomSha256,
      },
      {
        sourceKey: "att:delivery-spec-v1",
        filename: "delivery-spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: db.specSize,
        sha256: db.specSha256,
      },
    ]);

    // 6. Second duplicate import (both same requestId replay and new requestId sourceKey dedup).
    const replayedImport = await clientB.importExport.execute({
      bundle: bundleA,
      requestId: "i2-req-space-b-1",
      conflictStrategy: "skip",
    });
    expect(replayedImport.replayed).toBe(true);
    expect(replayedImport.batch.batchId).toBe("i2-batch-space-b-1");

    const secondImportNewReq = await clientB.importExport.execute({
      bundle: bundleA,
      requestId: "i2-req-space-b-2",
      conflictStrategy: "skip",
    });
    expect(secondImportNewReq.replayed).toBe(false);
    expect(secondImportNewReq.batch.status).toBe("completed");
    expect(secondImportNewReq.batch.counts).toEqual({
      total: 11,
      created: 0,
      updated: 0,
      skippedDuplicate: 11,
      failed: 0,
    });
    expect(db.state.tickets.filter((t) => t.spaceId === "space-dst-b")).toHaveLength(2);
    expect(db.state.bots.filter((b) => b.spaceId === "space-dst-b")).toHaveLength(1);
    expect(db.state.groups.filter((g) => g.spaceId === "space-dst-b")).toHaveLength(1);

    // 7. Partial failure in isolated Space C -> readback failed items -> retry only failed items -> closed loop.
    db.failTicketOnce("space-dst-c", "ticket:SRC-1");
    const partialImport = await clientC.importExport.execute({
      bundle: bundleA,
      batchId: "i2-batch-space-c-partial",
      conflictStrategy: "skip",
    });
    expect(partialImport.batch.status).toBe("partial_failed");
    expect(partialImport.batch.counts).toEqual({
      total: 11,
      created: 9,
      updated: 0,
      skippedDuplicate: 0,
      failed: 2, // ticket:SRC-1 + dependent ticket_link
    });

    const partialReadback = await clientC.importExport.getBatch({
      batchId: "i2-batch-space-c-partial",
    });
    expect(
      partialReadback.items.filter((i) => i.status === "failed").map((i) => i.sourceKey),
    ).toEqual(["ticket:SRC-1", "link:ticket:SRC-1:ticket:SRC-2:blocks"]);

    const retryResult = await clientC.importExport.retryBatch({
      batchId: "i2-batch-space-c-partial",
    });
    expect(retryResult.retriedItemCount).toBe(2);
    expect(retryResult.resolvedItemCount).toBe(2);
    expect(retryResult.batch.status).toBe("completed");
    expect(retryResult.batch.retryCount).toBe(1);
    expect(retryResult.batch.counts).toEqual({
      total: 11,
      created: 11,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });
    // Previously succeeded items were NOT re-executed during retry.
    expect(retryResult.batch.items.find((i) => i.sourceKey === "status:doing")?.attempts).toBe(1);
    expect(retryResult.batch.items.find((i) => i.sourceKey === "ticket:SRC-1")?.attempts).toBe(2);
    expect(db.state.tickets.filter((t) => t.spaceId === "space-dst-c")).toHaveLength(2);
    expect(
      db.state.links.filter(
        (l) => l.boardId === db.state.boards.find((b) => b.spaceId === "space-dst-c")?.id,
      ),
    ).toHaveLength(1);
  });
});
