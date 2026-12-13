import { randomBytes } from "node:crypto";
import type { SecretStore } from "@rakazo/adapter-kit";
import type {
  ExternalChannelSyncRepository,
  ExternalSyncReceipt,
  GitLabCredentials,
  GitLabIssueLink,
  StoredExternalChannel,
  WeComCredentials,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { currentDbContext, readJsonColumn } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";

type ChannelSecretStore = Pick<SecretStore, "put" | "load">;

const gitLabStatusMappingSchema = z.object({
  toExternal: z.record(z.string(), z.enum(["opened", "closed"])),
  toInternal: z.object({
    opened: z.string(),
    closed: z.string(),
  }),
});

const gitLabCredentialsSchema = z.object({
  accessToken: z.string().optional(),
  webhookSecret: z.string().optional(),
});

const weComCredentialsSchema = z.object({
  corpSecret: z.string().optional(),
  webhookKey: z.string().optional(),
  callbackToken: z.string().optional(),
});

const storedGitLabChannelSchema = z.object({
  channelId: z.string(),
  spaceId: z.string(),
  provider: z.literal("gitlab_issues"),
  name: z.string(),
  enabled: z.boolean(),
  disabledAt: z.string().nullable(),
  config: z.object({
    baseUrl: z.string(),
    projectId: z.string(),
    statusMapping: gitLabStatusMappingSchema,
    labelMapping: z.record(z.string(), z.string()),
  }),
  credentials: gitLabCredentialsSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const storedWeComChannelSchema = z.object({
  channelId: z.string(),
  spaceId: z.string(),
  provider: z.literal("wecom"),
  name: z.string(),
  enabled: z.boolean(),
  disabledAt: z.string().nullable(),
  config: z.object({
    mode: z.enum(["webhook", "app"]),
    corpId: z.string().optional(),
    agentId: z.string().optional(),
    webhookUrl: z.string().optional(),
    authorizedNoticesEnabled: z.boolean(),
    inboundRouting: z.object({
      ticketRefPattern: z.string().optional(),
      defaultTriageQueue: z.string().optional(),
      autoCreateTriageOnUnmatched: z.boolean(),
    }),
  }),
  credentials: weComCredentialsSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const storedChannelSchema = z.discriminatedUnion("provider", [
  storedGitLabChannelSchema,
  storedWeComChannelSchema,
]);

const storedGitLabLinkSchema = z.object({
  channelId: z.string(),
  spaceId: z.string(),
  ticketId: z.string(),
  externalId: z.string(),
  externalIid: z.number(),
  externalUrl: z.string(),
  localVersion: z.number(),
  remoteVersion: z.number(),
  lastLocalUpdatedAt: z.string(),
  lastRemoteUpdatedAt: z.string(),
  lastSyncedAt: z.string(),
});

const storedConflictDetailSchema = z.object({
  reason: z.enum(["remote_modified", "concurrent_modification"]),
  ticketId: z.string(),
  externalId: z.string(),
  localVersion: z.number(),
  localUpdatedAt: z.string(),
  remoteVersion: z.number(),
  remoteUpdatedAt: z.string(),
  lastSyncedAt: z.string(),
});

const storedReceiptSchema = z.object({
  receiptId: z.string(),
  spaceId: z.string(),
  channelId: z.string(),
  provider: z.enum(["gitlab_issues", "wecom"]),
  direction: z.enum(["outbound", "inbound"]),
  operation: z.enum([
    "gitlab_outbound_sync",
    "gitlab_inbound_sync",
    "wecom_notice",
    "wecom_inbound_ingest",
  ]),
  status: z.enum([
    "succeeded",
    "deduplicated",
    "conflict",
    "failed_retryable",
    "failed_permanent",
    "channel_disabled",
  ]),
  deliveryId: z.string(),
  dedupeKey: z.string(),
  ticketId: z.string().nullable(),
  externalId: z.string().nullable(),
  externalUrl: z.string().nullable(),
  externalMessageId: z.string().nullable(),
  retryable: z.boolean(),
  conflict: storedConflictDetailSchema.nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  summary: z.string(),
  createdAt: z.string(),
});

function channelSecretRecordId(spaceId: string, channelId: string): string {
  return `external-sync-channel:${spaceId}:${channelId}`;
}

function parseTimestamp(iso: string): Date {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function stripChannelCredentials(channel: StoredExternalChannel): StoredExternalChannel {
  const copy = structuredClone(channel);
  copy.credentials = {};
  return copy;
}

function extractNonEmptyCredentials(
  credentials: GitLabCredentials | WeComCredentials,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(credentials)) {
    if (typeof value === "string" && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

function appendReceiptCollisionSuffix(receiptId: string): string {
  const suffix = randomBytes(4).toString("hex");
  const maxPrefix = 200 - suffix.length - 1;
  const prefix = receiptId.length <= maxPrefix ? receiptId : receiptId.slice(0, maxPrefix);
  return `${prefix}-${suffix}`;
}

function readStoredLink(row: { id: string; record: unknown }): GitLabIssueLink {
  const parsed = readJsonColumn(
    storedGitLabLinkSchema,
    row.record,
    { table: "external_sync_links", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

function readStoredReceipt(row: { id: string; record: unknown }): ExternalSyncReceipt {
  const parsed = readJsonColumn(
    storedReceiptSchema,
    row.record,
    { table: "external_sync_receipts", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

export function createPrismaExternalSyncRepository(
  prisma: PrismaClient,
  secrets?: ChannelSecretStore,
): ExternalChannelSyncRepository {
  async function hydrateChannel(row: {
    spaceId: string;
    channelId: string;
    record: unknown;
    ciphertext: string | null;
  }): Promise<StoredExternalChannel> {
    const base = structuredClone(
      readJsonColumn(
        storedChannelSchema,
        row.record,
        {
          table: "external_sync_channels",
          column: "record",
          id: `${row.spaceId}:${row.channelId}`,
        },
        "reject",
      ),
    );
    base.credentials = {};

    if (!row.ciphertext || !secrets) {
      return base;
    }

    const recordId = channelSecretRecordId(row.spaceId, row.channelId);
    try {
      const plaintext = await secrets.load(row.ciphertext, { recordId });
      if (plaintext.trim().length === 0) {
        return base;
      }
      const rawCredentials: unknown = JSON.parse(plaintext);
      if (base.provider === "gitlab_issues") {
        const parsed = gitLabCredentialsSchema.safeParse(rawCredentials);
        if (parsed.success) {
          return { ...base, credentials: parsed.data };
        }
      } else {
        const parsed = weComCredentialsSchema.safeParse(rawCredentials);
        if (parsed.success) {
          return { ...base, credentials: parsed.data };
        }
      }
      getLogger().warn("Stored external sync channel credentials did not match schema", {
        spaceId: row.spaceId,
        channelId: row.channelId,
      });
    } catch (error) {
      getLogger().warn("Stored external sync channel credentials could not be read", {
        spaceId: row.spaceId,
        channelId: row.channelId,
        error,
      });
    }

    return base;
  }

  return {
    async listChannels(spaceId) {
      const rows = await prisma.externalSyncChannel.findMany({
        where: { spaceId },
        orderBy: { channelId: "asc" },
      });
      return Promise.all(rows.map(hydrateChannel));
    },

    async getChannel(spaceId, channelId) {
      const row = await prisma.externalSyncChannel.findUnique({
        where: { spaceId_channelId: { spaceId, channelId } },
      });
      return row ? hydrateChannel(row) : null;
    },

    async saveChannel(channel) {
      const stripped = stripChannelCredentials(channel);
      const recordJson = stripped as unknown as Prisma.InputJsonValue;
      const nonEmptyCredentials = extractNonEmptyCredentials(channel.credentials);
      let ciphertext: string | null = null;

      if (Object.keys(nonEmptyCredentials).length > 0 && secrets) {
        const recordId = channelSecretRecordId(channel.spaceId, channel.channelId);
        const dbContext = currentDbContext();
        const userId = dbContext?.kind === "tenant" ? dbContext.userId : "system";
        const stored = await secrets.put(
          JSON.stringify(nonEmptyCredentials),
          {
            operationId: "external-sync-channel",
            traceId: "external-sync-channel",
            spaceId: channel.spaceId,
            userId,
            signal: new AbortController().signal,
          },
          { recordId, ephemeral: true },
        );
        ciphertext = stored.ciphertext;
      }

      const createdAt = parseTimestamp(channel.createdAt);
      const updatedAt = parseTimestamp(channel.updatedAt);
      await prisma.externalSyncChannel.upsert({
        where: {
          spaceId_channelId: {
            spaceId: channel.spaceId,
            channelId: channel.channelId,
          },
        },
        create: {
          spaceId: channel.spaceId,
          channelId: channel.channelId,
          provider: channel.provider,
          enabled: channel.enabled,
          record: recordJson,
          ciphertext,
          createdAt,
          updatedAt,
        },
        update: {
          provider: channel.provider,
          enabled: channel.enabled,
          record: recordJson,
          ciphertext,
          updatedAt,
        },
      });

      return structuredClone(channel);
    },

    async getGitLabLinkByTicket(spaceId, channelId, ticketId) {
      const row = await prisma.externalSyncLink.findUnique({
        where: {
          spaceId_channelId_ticketId: { spaceId, channelId, ticketId },
        },
      });
      return row ? readStoredLink(row) : null;
    },

    async getGitLabLinkByExternalId(spaceId, channelId, externalId) {
      const row = await prisma.externalSyncLink.findUnique({
        where: {
          spaceId_channelId_externalId: { spaceId, channelId, externalId },
        },
      });
      return row ? readStoredLink(row) : null;
    },

    async saveGitLabLink(link) {
      const copy = structuredClone(link);
      const recordJson = copy as unknown as Prisma.InputJsonValue;
      const syncedAt = parseTimestamp(copy.lastSyncedAt);

      const existing =
        (await prisma.externalSyncLink.findUnique({
          where: {
            spaceId_channelId_ticketId: {
              spaceId: copy.spaceId,
              channelId: copy.channelId,
              ticketId: copy.ticketId,
            },
          },
          select: { id: true },
        })) ??
        (await prisma.externalSyncLink.findUnique({
          where: {
            spaceId_channelId_externalId: {
              spaceId: copy.spaceId,
              channelId: copy.channelId,
              externalId: copy.externalId,
            },
          },
          select: { id: true },
        }));

      if (existing) {
        await prisma.externalSyncLink.update({
          where: { id: existing.id },
          data: {
            ticketId: copy.ticketId,
            externalId: copy.externalId,
            record: recordJson,
            updatedAt: syncedAt,
          },
        });
      } else {
        await prisma.externalSyncLink.create({
          data: {
            spaceId: copy.spaceId,
            channelId: copy.channelId,
            ticketId: copy.ticketId,
            externalId: copy.externalId,
            record: recordJson,
            createdAt: syncedAt,
            updatedAt: syncedAt,
          },
        });
      }

      return structuredClone(copy);
    },

    async findReceiptByDedupeKey(spaceId, dedupeKey) {
      const row = await prisma.externalSyncReceipt.findFirst({
        where: {
          spaceId,
          dedupeKey,
          status: { in: ["succeeded", "conflict"] },
        },
        orderBy: { createdAt: "desc" },
      });
      return row ? readStoredReceipt(row) : null;
    },

    async saveReceipt(receipt) {
      const copy = structuredClone(receipt);
      const createdAt = parseTimestamp(copy.createdAt);
      const persist = async (candidate: ExternalSyncReceipt) => {
        const recordJson = candidate as unknown as Prisma.InputJsonValue;
        await prisma.externalSyncReceipt.create({
          data: {
            id: candidate.receiptId,
            spaceId: candidate.spaceId,
            channelId: candidate.channelId,
            provider: candidate.provider,
            status: candidate.status,
            dedupeKey: candidate.dedupeKey,
            record: recordJson,
            createdAt,
          },
        });
        return structuredClone(candidate);
      };

      try {
        return await persist(copy);
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error;
        }
        const nextCandidate: ExternalSyncReceipt = {
          ...copy,
          receiptId: appendReceiptCollisionSuffix(copy.receiptId),
        };
        return await persist(nextCandidate);
      }
    },

    async listReceipts(spaceId, filter) {
      const rows = await prisma.externalSyncReceipt.findMany({
        where: {
          spaceId,
          ...(filter?.channelId ? { channelId: filter.channelId } : {}),
          ...(filter?.provider ? { provider: filter.provider } : {}),
          ...(filter?.status ? { status: filter.status } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: filter?.limit ?? 50,
      });
      return rows.map(readStoredReceipt);
    },
  };
}
