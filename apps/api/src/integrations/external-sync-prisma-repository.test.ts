import type { SecretStore } from "@rakazo/adapter-kit";
import type {
  ExternalSyncReceipt,
  GitLabIssueLink,
  GitLabSyncTransport,
  StoredExternalChannel,
} from "@rakazo/core";
import { createExternalChannelSyncEngine } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createPrismaExternalSyncRepository } from "./external-sync-prisma-repository.js";

interface MockChannelRow {
  spaceId: string;
  channelId: string;
  provider: string;
  enabled: boolean;
  record: unknown;
  ciphertext: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockLinkRow {
  id: string;
  spaceId: string;
  channelId: string;
  ticketId: string;
  externalId: string;
  record: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface MockReceiptRow {
  id: string;
  spaceId: string;
  channelId: string;
  provider: string;
  status: string;
  dedupeKey: string;
  record: unknown;
  createdAt: Date;
}

function createFakeSecretStore() {
  let seq = 0;
  const sealed = new Map<string, { recordId: string; plaintext: string }>();

  const put = vi.fn<SecretStore["put"]>(async (plaintext, _context, options) => {
    seq += 1;
    const recordId = options?.recordId ?? `rec-${seq}`;
    const token = `enc:v2:${seq}:${Buffer.from(`${recordId}:${seq}`).toString("base64url")}`;
    sealed.set(token, { recordId, plaintext });
    return { id: recordId, ref: token, ciphertext: token };
  });

  const load = vi.fn<SecretStore["load"]>(async (ref, context) => {
    const entry = sealed.get(ref);
    const expectedRecordId = typeof context === "string" ? context : context.recordId;
    if (!entry || entry.recordId !== expectedRecordId) {
      throw new Error(`Unable to decrypt secret for recordId=${expectedRecordId}`);
    }
    return entry.plaintext;
  });

  return { put, load, sealed };
}

function createFakeExternalSyncPrisma() {
  let linkSeq = 0;
  const state = {
    channels: [] as MockChannelRow[],
    links: [] as MockLinkRow[],
    receipts: [] as MockReceiptRow[],
  };

  const prisma = {
    externalSyncChannel: {
      findMany: async ({
        where,
        orderBy,
      }: {
        where: { spaceId: string };
        orderBy?: { channelId?: "asc" | "desc" };
      }) => {
        const rows = state.channels.filter((row) => row.spaceId === where.spaceId);
        if (orderBy?.channelId === "asc") {
          rows.sort((left, right) => left.channelId.localeCompare(right.channelId));
        }
        return rows.map((row) => structuredClone(row));
      },
      findUnique: async ({
        where,
      }: {
        where: { spaceId_channelId: { spaceId: string; channelId: string } };
      }) => {
        const match = state.channels.find(
          (row) =>
            row.spaceId === where.spaceId_channelId.spaceId &&
            row.channelId === where.spaceId_channelId.channelId,
        );
        return match ? structuredClone(match) : null;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { spaceId_channelId: { spaceId: string; channelId: string } };
        create: MockChannelRow;
        update: Partial<MockChannelRow>;
      }) => {
        const existing = state.channels.find(
          (row) =>
            row.spaceId === where.spaceId_channelId.spaceId &&
            row.channelId === where.spaceId_channelId.channelId,
        );
        if (existing) {
          Object.assign(existing, structuredClone(update));
          return structuredClone(existing);
        }
        const created = structuredClone(create);
        state.channels.push(created);
        return structuredClone(created);
      },
    },
    externalSyncLink: {
      findUnique: async ({
        where,
      }: {
        where: {
          spaceId_channelId_ticketId?: { spaceId: string; channelId: string; ticketId: string };
          spaceId_channelId_externalId?: {
            spaceId: string;
            channelId: string;
            externalId: string;
          };
        };
      }) => {
        const match = state.links.find((row) => {
          if (where.spaceId_channelId_ticketId) {
            return (
              row.spaceId === where.spaceId_channelId_ticketId.spaceId &&
              row.channelId === where.spaceId_channelId_ticketId.channelId &&
              row.ticketId === where.spaceId_channelId_ticketId.ticketId
            );
          }
          if (where.spaceId_channelId_externalId) {
            return (
              row.spaceId === where.spaceId_channelId_externalId.spaceId &&
              row.channelId === where.spaceId_channelId_externalId.channelId &&
              row.externalId === where.spaceId_channelId_externalId.externalId
            );
          }
          return false;
        });
        return match ? structuredClone(match) : null;
      },
      create: async ({ data }: { data: Omit<MockLinkRow, "id"> }) => {
        if (
          state.links.some(
            (row) =>
              row.spaceId === data.spaceId &&
              row.channelId === data.channelId &&
              (row.ticketId === data.ticketId || row.externalId === data.externalId),
          )
        ) {
          throw Object.assign(new Error("Unique constraint failed on external_sync_links"), {
            code: "P2002",
          });
        }
        linkSeq += 1;
        const row: MockLinkRow = { id: `link-${linkSeq}`, ...structuredClone(data) };
        state.links.push(row);
        return structuredClone(row);
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<MockLinkRow> }) => {
        const row = state.links.find((item) => item.id === where.id);
        if (!row) throw Object.assign(new Error("Not found"), { code: "P2025" });
        Object.assign(row, structuredClone(data));
        return structuredClone(row);
      },
    },
    externalSyncReceipt: {
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: { spaceId: string; dedupeKey: string; status?: { in: string[] } };
        orderBy?: { createdAt?: "asc" | "desc" };
      }) => {
        const matches = state.receipts.filter(
          (row) =>
            row.spaceId === where.spaceId &&
            row.dedupeKey === where.dedupeKey &&
            (!where.status?.in || where.status.in.includes(row.status)),
        );
        if (orderBy?.createdAt === "desc") {
          matches.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        }
        return matches[0] ? structuredClone(matches[0]) : null;
      },
      create: async ({ data }: { data: MockReceiptRow }) => {
        if (state.receipts.some((row) => row.id === data.id)) {
          throw Object.assign(new Error("Unique constraint failed on external_sync_receipts.id"), {
            code: "P2002",
          });
        }
        const row = structuredClone(data);
        state.receipts.push(row);
        return structuredClone(row);
      },
      findMany: async ({
        where,
        orderBy,
        take,
      }: {
        where: { spaceId: string; channelId?: string; provider?: string; status?: string };
        orderBy?: { createdAt?: "asc" | "desc" };
        take?: number;
      }) => {
        const matches = state.receipts.filter(
          (row) =>
            row.spaceId === where.spaceId &&
            (!where.channelId || row.channelId === where.channelId) &&
            (!where.provider || row.provider === where.provider) &&
            (!where.status || row.status === where.status),
        );
        if (orderBy?.createdAt === "desc") {
          matches.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        }
        return matches.slice(0, take ?? 50).map((row) => structuredClone(row));
      },
    },
  } as unknown as PrismaClient;

  return { prisma, state };
}

describe("createPrismaExternalSyncRepository", () => {
  it("strips plaintext credentials from JSONB record, encrypts them into ciphertext, and decrypts on read", async () => {
    const { prisma, state } = createFakeExternalSyncPrisma();
    const secrets = createFakeSecretStore();
    const repo = createPrismaExternalSyncRepository(prisma, secrets);

    const gitlabChannel: StoredExternalChannel = {
      channelId: "ch-gl-1",
      spaceId: "space-a",
      provider: "gitlab_issues",
      name: "GitLab Ops",
      enabled: true,
      disabledAt: null,
      config: {
        baseUrl: "https://gitlab.example.test",
        projectId: "ops/core",
        statusMapping: {
          toExternal: { todo: "opened", done: "closed" },
          toInternal: { opened: "todo", closed: "done" },
        },
        labelMapping: { sev1: "priority::critical" },
      },
      credentials: {
        accessToken: "glpat-live-token-xyz",
        webhookSecret: "whsec-gitlab-live-999",
      },
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-13T10:00:00.000Z",
    };

    await repo.saveChannel(gitlabChannel);

    expect(state.channels).toHaveLength(1);
    const storedRow = state.channels[0]!;
    expect(storedRow.ciphertext).toBeTruthy();
    expect(JSON.stringify(storedRow.record)).not.toContain("glpat-live-token-xyz");
    expect(JSON.stringify(storedRow.record)).not.toContain("whsec-gitlab-live-999");
    expect(storedRow.ciphertext).not.toContain("glpat-live-token-xyz");
    expect(storedRow.ciphertext).not.toContain("whsec-gitlab-live-999");
    expect(secrets.put).toHaveBeenCalledWith(
      JSON.stringify({
        accessToken: "glpat-live-token-xyz",
        webhookSecret: "whsec-gitlab-live-999",
      }),
      expect.objectContaining({
        operationId: "external-sync-channel",
        traceId: "external-sync-channel",
        spaceId: "space-a",
      }),
      { recordId: "external-sync-channel:space-a:ch-gl-1", ephemeral: true },
    );

    // Fresh repository instance decrypts credentials via ciphertext and recordId.
    const restartedRepo = createPrismaExternalSyncRepository(prisma, secrets);
    const loaded = await restartedRepo.getChannel("space-a", "ch-gl-1");
    expect(loaded).toEqual(gitlabChannel);
    expect(await restartedRepo.listChannels("space-a")).toEqual([gitlabChannel]);
    expect(await restartedRepo.getChannel("space-b", "ch-gl-1")).toBeNull();

    // Reading without a secret store safely falls back to empty credentials.
    const repoWithoutSecrets = createPrismaExternalSyncRepository(prisma);
    const strippedRead = await repoWithoutSecrets.getChannel("space-a", "ch-gl-1");
    expect(strippedRead?.credentials).toEqual({});
  });

  it("supports bidirectional GitLab link lookup and updates existing rows by ticketId or externalId", async () => {
    const { prisma, state } = createFakeExternalSyncPrisma();
    const repo = createPrismaExternalSyncRepository(prisma);

    const link1: GitLabIssueLink = {
      channelId: "ch-gl-1",
      spaceId: "space-a",
      ticketId: "t-100",
      externalId: "gl-501",
      externalIid: 501,
      externalUrl: "https://gitlab.example.test/ops/core/-/issues/501",
      localVersion: 1,
      remoteVersion: 1,
      lastLocalUpdatedAt: "2026-12-13T10:00:00.000Z",
      lastRemoteUpdatedAt: "2026-12-13T10:00:10.000Z",
      lastSyncedAt: "2026-12-13T10:00:15.000Z",
    };
    await repo.saveGitLabLink(link1);

    expect(await repo.getGitLabLinkByTicket("space-a", "ch-gl-1", "t-100")).toEqual(link1);
    expect(await repo.getGitLabLinkByExternalId("space-a", "ch-gl-1", "gl-501")).toEqual(link1);
    expect(await repo.getGitLabLinkByTicket("space-b", "ch-gl-1", "t-100")).toBeNull();

    // Update existing link by same ticketId.
    const updatedByTicket: GitLabIssueLink = {
      ...link1,
      localVersion: 2,
      remoteVersion: 2,
      lastSyncedAt: "2026-12-13T10:05:00.000Z",
    };
    await repo.saveGitLabLink(updatedByTicket);
    expect(state.links).toHaveLength(1);
    expect(await repo.getGitLabLinkByExternalId("space-a", "ch-gl-1", "gl-501")).toEqual(
      updatedByTicket,
    );

    // Update existing link matched by externalId when re-associating ticketId.
    const updatedByExternal: GitLabIssueLink = {
      ...updatedByTicket,
      ticketId: "t-101",
      lastSyncedAt: "2026-12-13T10:06:00.000Z",
    };
    await repo.saveGitLabLink(updatedByExternal);
    expect(state.links).toHaveLength(1);
    expect(await repo.getGitLabLinkByTicket("space-a", "ch-gl-1", "t-101")).toEqual(
      updatedByExternal,
    );
  });

  it("deduplicates receipts by dedupeKey, avoids PK collisions, and filters/sorts listReceipts", async () => {
    const { prisma, state } = createFakeExternalSyncPrisma();
    const repo = createPrismaExternalSyncRepository(prisma);

    const baseReceipt: ExternalSyncReceipt = {
      receiptId: "rcpt-fixed-1",
      spaceId: "space-a",
      channelId: "ch-gl-1",
      provider: "gitlab_issues",
      direction: "outbound",
      operation: "gitlab_outbound_sync",
      status: "failed_retryable",
      deliveryId: "deliv-1",
      dedupeKey: "gitlab:outbound:ch-gl-1:t-1:deliv-1",
      ticketId: "t-1",
      externalId: null,
      externalUrl: null,
      externalMessageId: null,
      retryable: true,
      conflict: null,
      errorCode: "ECONNRESET",
      errorMessage: "temporary failure",
      summary: "Transient outage",
      createdAt: "2026-12-13T10:00:00.000Z",
    };

    // Failed receipts do not satisfy dedupeKey lookup.
    await repo.saveReceipt(baseReceipt);
    expect(await repo.findReceiptByDedupeKey("space-a", baseReceipt.dedupeKey)).toBeNull();

    // Saving with a colliding receiptId succeeds by appending a random suffix.
    const succeeded = await repo.saveReceipt({
      ...baseReceipt,
      status: "succeeded",
      retryable: false,
      errorCode: null,
      errorMessage: null,
      externalId: "gl-501",
      summary: "Succeeded on retry",
      createdAt: "2026-12-13T10:01:00.000Z",
    });
    expect(succeeded.receiptId).not.toBe("rcpt-fixed-1");
    expect(state.receipts).toHaveLength(2);

    const newerConflict = await repo.saveReceipt({
      ...baseReceipt,
      receiptId: "rcpt-conflict-2",
      status: "conflict",
      retryable: false,
      errorCode: "SYNC_CONFLICT",
      summary: "Conflict recorded",
      createdAt: "2026-12-13T10:02:00.000Z",
    });

    // findReceiptByDedupeKey returns the newest succeeded/conflict receipt.
    const foundDedupe = await repo.findReceiptByDedupeKey("space-a", baseReceipt.dedupeKey);
    expect(foundDedupe?.receiptId).toBe(newerConflict.receiptId);
    expect(foundDedupe?.status).toBe("conflict");

    // listReceipts sorts descending by createdAt and honors filter + limit.
    const all = await repo.listReceipts("space-a");
    expect(all.map((r) => r.status)).toEqual(["conflict", "succeeded", "failed_retryable"]);

    const limited = await repo.listReceipts("space-a", {
      channelId: "ch-gl-1",
      provider: "gitlab_issues",
      limit: 2,
    });
    expect(limited).toHaveLength(2);
    expect(limited[0]?.status).toBe("conflict");

    const onlySucceeded = await repo.listReceipts("space-a", { status: "succeeded" });
    expect(onlySucceeded).toHaveLength(1);
    expect(onlySucceeded[0]?.receiptId).toBe(succeeded.receiptId);
  });

  it("supports full sync engine restart persistence without receiptId collisions", async () => {
    const { prisma } = createFakeExternalSyncPrisma();
    const secrets = createFakeSecretStore();
    const createIssue = vi.fn(
      async ({ payload }: Parameters<GitLabSyncTransport["createIssue"]>[0]) => ({
        externalId: "gl-777",
        iid: 777,
        webUrl: "https://gitlab.example.test/ops/core/-/issues/777",
        title: payload.title,
        description: payload.description,
        state: payload.state,
        labels: payload.labels,
        updatedAt: "2026-12-13T10:01:00.000Z",
        version: 1,
      }),
    );
    const transport: GitLabSyncTransport = {
      createIssue,
      updateIssue: vi.fn(),
    };

    const engineBeforeRestart = createExternalChannelSyncEngine({
      repository: createPrismaExternalSyncRepository(prisma, secrets),
      gitlabTransport: transport,
      now: () => "2026-12-13T10:00:00.000Z",
    });

    await engineBeforeRestart.upsertChannel({
      spaceId: "space-a",
      channelId: "ch-gl-restart",
      provider: "gitlab_issues",
      name: "Restart Safe GitLab",
      config: { baseUrl: "https://gitlab.example.test", projectId: "ops/core" },
      credentials: { accessToken: "glpat-restart-secret", webhookSecret: "whsec-restart-secret" },
    });

    const first = await engineBeforeRestart.syncGitLabOutbound({
      spaceId: "space-a",
      channelId: "ch-gl-restart",
      deliveryId: "deliv-restart-1",
      ticket: {
        ticketId: "t-777",
        title: "Persist across restart",
        description: "Body",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T10:00:00.000Z",
      },
    });
    expect(first.status).toBe("succeeded");
    expect(createIssue).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "glpat-restart-secret" }),
    );

    // Cold restart: fresh engine instance with receiptSequence reset to 0.
    const engineAfterRestart = createExternalChannelSyncEngine({
      repository: createPrismaExternalSyncRepository(prisma, secrets),
      gitlabTransport: transport,
      now: () => "2026-12-13T10:02:00.000Z",
    });

    const replay = await engineAfterRestart.syncGitLabOutbound({
      spaceId: "space-a",
      channelId: "ch-gl-restart",
      deliveryId: "deliv-restart-1",
      ticket: {
        ticketId: "t-777",
        title: "Persist across restart",
        description: "Body",
        status: "todo",
        labels: [],
        version: 1,
        updatedAt: "2026-12-13T10:00:00.000Z",
      },
    });
    expect(replay.status).toBe("deduplicated");
    expect(replay.deduplicated).toBe(true);
    expect(replay.receipt.receiptId).not.toBe(first.receipt.receiptId);
    expect(createIssue).toHaveBeenCalledTimes(1);

    const inbound = await engineAfterRestart.syncGitLabInbound({
      spaceId: "space-a",
      channelId: "ch-gl-restart",
      deliveryId: "deliv-in-restart-1",
      webhookToken: "whsec-restart-secret",
      issue: {
        externalId: "gl-777",
        iid: 777,
        webUrl: "https://gitlab.example.test/ops/core/-/issues/777",
        title: "Updated remotely",
        description: "After restart",
        state: "closed",
        labels: [],
        version: 2,
        updatedAt: "2026-12-13T10:02:00.000Z",
      },
    });
    expect(inbound.status).toBe("succeeded");
    expect(inbound.patch?.ticketId).toBe("t-777");
  });
});
