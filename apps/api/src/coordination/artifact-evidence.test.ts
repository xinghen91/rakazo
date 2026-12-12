import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdapterContext } from "@rakazo/adapter-kit";
import { LocalArtifactStore } from "@rakazo/adapters";
import { MCP_APP_MIME_TYPE, STEP_SCREENSHOT_MIME_TYPES } from "@rakazo/contracts";
import type { Artifact } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { inspectArtifactEvidence } from "./artifact-evidence.js";

const scope = { spaceId: "space", userId: "owner" };
const assignment = {
  runId: "run",
  ticketId: "ticket",
  threadId: "thread",
  taskId: "task",
  botId: "bot",
};
type Reader = Parameters<typeof inspectArtifactEvidence>[0];

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "coordination-evidence-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const store = new LocalArtifactStore(dir);
  const context = createAdapterContext(scope, assignment.botId, "test");
  const bytes = Buffer.from("synthetic data that must stay private");
  const name = "库存清单.csv";
  const mimeType = "text/csv";
  const { id: storageKey } = await store.put({ bytes, name, mimeType }, context);
  const file: Artifact = {
    ...scope,
    id: "report",
    botId: assignment.botId,
    runId: assignment.runId,
    version: 1,
    standalone: false,
    memberUserId: null,
    groupId: null,
    meetingSessionId: null,
    rootArtifactId: null,
    clientNonce: null,
    name,
    mimeType,
    hash: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    storageKey,
    createdAt: new Date(),
    description: "private instructions",
  };
  const files = [file];
  const run = {
    ...scope,
    id: assignment.runId,
    botId: assignment.botId,
    taskId: assignment.taskId,
    threadId: assignment.threadId,
    status: "completed",
    trigger: "tickets",
    task: { ...scope, botId: assignment.botId, threadId: assignment.threadId },
    thread: {
      ...scope,
      ticketId: assignment.ticketId,
      groupId: null,
      helperBotId: assignment.botId,
      memberUserId: null as string | null,
      memberBotId: null,
      externalConversationId: null,
      ticket: { spaceId: scope.spaceId, assigneeBotId: assignment.botId, archivedAt: null },
    },
  };
  // In-memory rows for the three Prisma projections. The byte store is real.
  const lock = vi.fn(async () => []);
  const tx = {
    run: {
      findFirst: async ({ where }: { where: object }) =>
        expect.objectContaining(where).asymmetricMatch(run) ? run : null,
    },
    artifact: {
      findMany: async ({
        where,
      }: {
        where: {
          spaceId: string;
          userId?: string;
          botId: string;
          runId?: string;
          groupId: null;
          memberUserId: null;
          standalone: false;
          meetingSessionId: null;
          mimeType: { notIn: string[] };
          id?: { in: string[] };
          OR?: Partial<Artifact>[];
        };
      }) => {
        const { id, OR, mimeType, ...fields } = where;
        const matching = files.filter(
          (row) =>
            !mimeType.notIn.includes(row.mimeType) &&
            Object.entries(fields).every(([key, value]) => row[key as keyof Artifact] === value),
        );
        if (id)
          return matching
            .filter((row) => id.in.includes(row.id))
            .map((root) => ({
              id: root.id,
              version: root.version,
              versions: files
                .filter((row) => row.rootArtifactId === root.id)
                .sort((a, b) => b.version - a.version),
            }));
        if (OR) return matching.filter((row) => OR.some((candidate) => candidate.id === row.id));
        return matching
          .sort((a, b) => b.version - a.version)
          .map(({ id, version, rootArtifactId }) => ({ id, version, rootArtifactId }));
      },
    },
    $queryRaw: lock,
  } as unknown as Reader;
  const read = vi.spyOn(store, "getBounded");
  const inspect = (lock = false) =>
    runAsTenant(scope, () => inspectArtifactEvidence(tx, store, scope, assignment, lock));
  return { tx, store, context, files, file, run, inspect, read, lock };
}

describe("ticket artifact evidence", () => {
  it("reads the bounded local original and returns only safe, repeatable file evidence", async () => {
    const { inspect, file, lock } = await fixture();
    const result = await inspect();
    expect(result).toEqual([
      {
        ref: "artifact:report",
        name: file.name,
        fileVersion: 1,
        size: file.size,
        sha256: file.hash,
        version: expect.stringMatching(/^[a-f0-9]{64}$/),
        summary: expect.stringContaining(file.name),
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(file.storageKey);
    expect(JSON.stringify(result)).not.toMatch(/private|storageKey/);
    expect(await inspect(true)).toEqual(result);
    expect(lock).toHaveBeenCalledOnce();
    file.name = "最新清单.csv";
    expect((await inspect())?.[0]?.version).not.toBe(result?.[0]?.version);
  });

  it("fails before storage for a missing tenant, mismatched identity or unverified run", async () => {
    const { tx, store, run, read, inspect } = await fixture();
    const call = () => inspectArtifactEvidence(tx, store, scope, assignment);
    await expect(call()).rejects.toThrow(IsolationError);
    await expect(runAsTenant({ ...scope, userId: "peer" }, call)).rejects.toThrow(IsolationError);
    for (const changed of [
      { status: "running" },
      { trigger: "chat" },
      { botId: "other" },
      { taskId: "other" },
      { threadId: "other" },
      { id: "other" },
      { spaceId: "elsewhere" },
      { userId: "peer" },
    ]) {
      const prior = { ...run };
      Object.assign(run, changed);
      expect(await inspect()).toBeNull();
      Object.assign(run, prior);
    }
    run.thread.memberUserId = scope.userId;
    expect(await inspect()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("does not read private, unrelated, standalone, meeting or hidden chat artifacts", async () => {
    const { file, files, inspect, read } = await fixture();
    files.length = 0;
    for (const change of [
      { memberUserId: scope.userId },
      { memberUserId: "other" },
      { groupId: "group" },
      { meetingSessionId: "session" },
      { standalone: true },
      { spaceId: "other" },
      { userId: "other" },
      { botId: "other" },
      { runId: "other" },
      { mimeType: MCP_APP_MIME_TYPE },
      { mimeType: STEP_SCREENSHOT_MIME_TYPES[0]! },
    ])
      files.push({ ...file, ...change });
    expect(await inspect()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("pins the newest family member and rejects a superseding run or author", async () => {
    const { files, file, inspect, read } = await fixture();
    const first = await inspect();
    const next = { ...file, id: "revision", rootArtifactId: file.id, version: 2 };
    files.push(next);
    const current = await inspect();
    expect(current).toMatchObject([{ ref: "artifact:revision", fileVersion: 2 }]);
    expect(current?.[0]?.version).not.toBe(first?.[0]?.version);
    read.mockClear();
    next.runId = "newer-run";
    expect(await inspect()).toBeNull();
    next.runId = assignment.runId;
    next.userId = "other";
    expect(await inspect()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("checks the head again after waiting for locks and refuses unavailable bounded storage", async () => {
    const { lock, files, file, read, inspect, tx } = await fixture();
    await expect(
      runAsTenant(scope, () => inspectArtifactEvidence(tx, {}, scope, assignment)),
    ).resolves.toBeNull();
    lock.mockImplementationOnce(async () => {
      files.push({ ...file, id: "replacement", rootArtifactId: file.id, version: 2 });
      return [];
    });
    expect(await inspect(true)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await inspect()).toMatchObject([{ ref: "artifact:replacement", fileVersion: 2 }]);
  });

  it("blocks an incomplete set when a local file disappears, changes size or fails its hash", async () => {
    const { file, files, inspect, context, store } = await fixture();
    const extra = { ...file, id: "second" };
    files.push(extra);
    expect(await inspect()).toHaveLength(2);
    extra.hash = "0".repeat(64);
    expect(await inspect()).toBeNull();
    extra.hash = file.hash;
    extra.size--;
    expect(await inspect()).toBeNull();
    extra.size = file.size;
    await store.remove(file.storageKey, context);
    expect(await inspect()).toBeNull();
  });

  it("never reads remote or derived objects and rejects unsafe source labels", async () => {
    const { file, inspect, read } = await fixture();
    const key = file.storageKey;
    for (const invalid of [`object:${key}`, "meeting:transcript", "../data"]) {
      file.storageKey = invalid;
      expect(await inspect()).toBeNull();
    }
    file.storageKey = key;
    for (const name of [key, "../private.csv", "a\nb", "report\u202e.pdf"]) {
      file.name = name;
      expect(await inspect()).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
  });
});
