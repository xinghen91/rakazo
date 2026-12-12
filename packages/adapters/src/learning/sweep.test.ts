import type { Prisma, PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { describe, expect, it, vi } from "vitest";
import { backfillLearning } from "./capture.js";
import { learningCaptureSweep } from "./sweep.js";

function policy(spaceId: string) {
  return {
    spaceId,
    organizationId: `org-${spaceId}`,
    recipientOrgId: `org-${spaceId}`,
    revision: 3,
    connectionId: `model-${spaceId}`,
    enabled: true,
    conversations: true,
    documents: false,
    memories: false,
    startsAt: new Date(0),
    retentionDays: 30,
  };
}

const time = new Date("2026-12-10T12:00:00Z");
function checkpoint() {
  return {
    now: time,
    fingerprint: "visible",
    historyScope: null as string | null,
    historyThrough: null as Date | null,
    historyAt: null as Date | null,
    historyObjectId: null as string | null,
    historyCompletedAt: null as Date | null,
    historyRetryAt: null as Date | null,
    historyGeneration: 0n,
  };
}

function reference(objectId: string, missing = true) {
  return { objectId, missing, businessAt: time };
}

// Only the database boundary is synthetic. Execute capture's tenant checks, real
// transaction wrappers and recipient checks, with no eligible bodies in the fixture.
function fixture(rows = [policy("a")]) {
  const warnings = vi.spyOn(getLogger(), "warn").mockImplementation(() => {});
  const progress = vi.spyOn(getLogger(), "info").mockImplementation(() => {});
  const scans = vi.fn(
    async ({ where, take }: { where: { spaceId?: { gt: string } }; take: number }) =>
      rows.filter((row) => row.spaceId > (where.spaceId?.gt ?? "")).slice(0, take),
  );
  const receipts = vi.fn(async ({ where }: { where: { spaceId: string } }) => [
    { id: `audit-${where.spaceId}`, actorId: `manager-${where.spaceId}` },
  ]);
  const membership = vi.fn<() => Promise<{ member: { role: string } } | null>>(async () => ({
    member: { role: "member, admin" },
  }));
  const pages: string[] = [];
  const checkpoints = new Map<string, ReturnType<typeof checkpoint>>();
  const history = vi.fn(
    async (
      _key: string,
      _through: Date,
      _after: unknown[],
    ): Promise<ReturnType<typeof reference>[]> => [],
  );
  const register = vi.fn((ids: string[]) => ids.map(() => ({ added: true })));
  const save = vi.fn(() => 1);
  const cursor = vi.fn(async (_key: string) => [{ issued: 0n, completed: 0n }]);
  const allowed = vi.fn(() => true);
  const recipient = vi.fn(async (): Promise<{ id: string } | null> => ({ id: "recipient" }));
  const metadata = vi.fn(async () => []);
  const transactions = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    const context = currentDbContext();
    if (context?.kind !== "tenant") throw new Error("missing tenant");
    const row = rows.find((item) => item.spaceId === context.spaceId)!;
    let key = "";
    return work({
      space: { findUnique: async () => ({ organizationId: row.organizationId }) },
      member: { findFirst: async () => ({ role: "admin" }) },
      learningPolicy: { findUnique: async () => row },
      organizationModelConnection: { findFirst: recipient },
      message: { findMany: metadata },
      docItem: { findMany: metadata },
      memoryRevision: { findMany: metadata },
      async $queryRaw(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) {
        const sql = ("strings" in query ? query.strings : query).join("?");
        if (sql.includes('SELECT id FROM "spaces"')) return [{ id: row.spaceId }];
        if (sql.includes("SELECT p.revision")) {
          key = `${row.spaceId}/${values.at(-1)}`;
          if (context.userId !== `manager-${row.spaceId}` || !allowed()) return [];
          return [{ revision: row.revision }];
        }
        if (sql.includes("AS fingerprint")) {
          const state = checkpoints.get(key) ?? checkpoint();
          checkpoints.set(key, state);
          return [{ ...state }];
        }
        if (sql.includes("FROM learning_objects")) {
          pages.push(`${key}/history`);
          return history(key, values[2] as Date, (values[3] as Prisma.Sql).values);
        }
        if (sql.includes("SELECT completed, issued")) {
          pages.push(`${key}/changes`);
          return cursor(key);
        }
        if (sql.includes("SELECT learning_register")) return register(values[3] as string[]);
        return [];
      },
      // Invalidated references can be acknowledged without any body reads.
      async $executeRaw(query: TemplateStringsArray, ...values: unknown[]) {
        const sql = query.join("");
        if (sql.includes('UPDATE learning_cursors SET "history')) {
          const state = checkpoints.get(key)!;
          if (state.historyGeneration !== values.at(-1)) return 0;
          if (sql.includes("interval '1 minute'")) {
            state.historyRetryAt = new Date(state.now.getTime() + 60_000);
          } else {
            if (!save()) return 0;
            const [historyThrough, historyScope, historyAt, historyObjectId, finished] = values;
            Object.assign(state, {
              historyThrough,
              historyScope,
              historyAt,
              historyObjectId,
              historyCompletedAt: finished ? state.now : null,
              historyRetryAt: null,
            });
          }
          state.historyGeneration++;
          return 1;
        }
        if (sql.includes("UPDATE learning_changes")) {
          const [first, through] = (values[1] as Prisma.Sql).values as bigint[];
          return Number(through! - first! + 1n);
        }
        return 1;
      },
    });
  });
  const prisma = {
    learningPolicy: { findMany: scans },
    auditEvent: { findMany: receipts },
    spaceMember: { findFirst: membership },
    $transaction: transactions,
  } as unknown as PrismaClient;
  const sweep = learningCaptureSweep(prisma);
  const stop = new AbortController();
  const tick = () => runAsSystem("learning sweep fixture", () => sweep(stop.signal));
  const restart = () =>
    runAsSystem("restarted learning sweep", () => learningCaptureSweep(prisma)(stop.signal));
  const page = () =>
    runAsTenant({ spaceId: "a", userId: "manager-a" }, () =>
      backfillLearning(prisma, { kind: "conversation", connectionId: "model-a", revision: 3 }),
    );
  return {
    restart,
    page,
    checkpoints,
    register,
    save,
    prisma,
    tick,
    sweep,
    stop,
    scans,
    receipts,
    membership,
    transactions,
    pages,
    history,
    cursor,
    allowed,
    recipient,
    metadata,
    warnings,
    progress,
  };
}

describe("background learning capture", () => {
  it("shares a single processing budget across the live page and newly registered work", async () => {
    const f = fixture();
    f.cursor
      .mockResolvedValueOnce([{ issued: 87n, completed: 0n }])
      .mockResolvedValueOnce([{ issued: 107n, completed: 87n }]);
    f.history.mockResolvedValueOnce(Array.from({ length: 20 }, (_, i) => reference(String(i))));
    await f.tick();
    expect(f.pages).toEqual([
      "a/conversation/changes",
      "a/conversation/history",
      "a/conversation/changes",
    ]);
    expect(f.progress).toHaveBeenLastCalledWith(
      "learning capture advanced",
      expect.objectContaining({ processed: 13 }),
    );
    expect(f.warnings).not.toHaveBeenCalled();
  });

  it("keeps empty partitions idle for 120 ticks and catches late commits on the safety pass", async () => {
    const f = fixture();
    await f.tick();
    const state = f.checkpoints.get("a/conversation")!;
    for (let tick = 1; tick <= 120; tick++) {
      state.now = new Date(time.getTime() + tick * 30_000);
      await f.tick();
    }
    expect(f.cursor).toHaveBeenCalledTimes(121);
    expect(f.history).toHaveBeenCalledOnce();
    expect(f.save).toHaveBeenCalledOnce();
    state.now = new Date(time.getTime() + 86_400_000);
    f.history.mockResolvedValueOnce([reference("late")]);
    await f.restart();
    expect(f.register).toHaveBeenCalledWith(["late"]);
    expect(f.history).toHaveBeenCalledTimes(2);
  });

  it("resumes a duplicate-only page by time and id across restarts, then leaves history idle", async () => {
    const f = fixture();
    const seen = Array.from({ length: 100 }, (_, i) =>
      reference(String(i).padStart(3, "0"), false),
    );
    const last = reference("100");
    f.history.mockResolvedValueOnce([...seen, last]).mockResolvedValueOnce([last]);
    expect(await f.page()).toEqual({ registered: 0, more: true });
    const state = f.checkpoints.get("a/conversation")!;
    expect(state).toMatchObject({
      historyThrough: time,
      historyAt: time,
      historyObjectId: "099",
      historyCompletedAt: null,
    });
    expect(f.register).not.toHaveBeenCalled();
    state.now = new Date(time.getTime() + 30_000);
    await f.restart();
    expect(f.history).toHaveBeenLastCalledWith("a/conversation", time, [time, "099"]);
    expect(f.register).toHaveBeenCalledWith(["100"]);
    expect(state.historyCompletedAt).toEqual(state.now);
    expect(state.historyAt).toBeNull();
    expect(state.historyObjectId).toBeNull();
    await f.restart();
    await f.tick();
    expect(f.history).toHaveBeenCalledTimes(2);
    expect(f.cursor).toHaveBeenCalledTimes(4);
    expect(f.warnings).not.toHaveBeenCalled();
  });

  it("reopens completed windows for restored visibility only after reauthorizing each source", async () => {
    const f = fixture([{ ...policy("a"), documents: true, memories: true }]);
    await f.tick();
    await f.restart();
    expect(f.history).toHaveBeenCalledTimes(3);
    const chat = f.checkpoints.get("a/conversation")!;
    chat.fingerprint = "shared-again";
    f.allowed.mockReturnValue(false);
    await f.tick();
    expect(f.history).toHaveBeenCalledTimes(3);
    expect(chat.historyScope).toBe("visible");
    f.allowed.mockReturnValue(true);
    f.history.mockResolvedValueOnce([reference("edited-before-pause")]);
    await f.restart();
    expect(f.history).toHaveBeenCalledTimes(4);
    expect(f.register).toHaveBeenCalledWith(["edited-before-pause"]);
    for (const state of f.checkpoints.values()) state.fingerprint = "resumed-space";
    await f.tick();
    expect(f.history).toHaveBeenCalledTimes(7);
    await f.tick();
    expect(f.history).toHaveBeenCalledTimes(7);
  });

  it("holds the old scope until pagination finishes and then covers earlier newly visible keys", async () => {
    const f = fixture();
    f.history.mockResolvedValueOnce(
      Array.from({ length: 101 }, (_, i) => reference(String(100 + i), false)),
    );
    await f.page();
    const state = f.checkpoints.get("a/conversation")!;
    state.fingerprint = "new";
    state.now = new Date(time.getTime() + 1000);
    await f.page();
    expect(f.history).toHaveBeenLastCalledWith("a/conversation", time, [time, "199"]);
    f.history.mockResolvedValueOnce([reference("001")]);
    expect(await f.page()).toEqual({ registered: 1, more: false });
    expect(f.history).toHaveBeenLastCalledWith("a/conversation", state.now, []);
    expect(state.historyScope).toBe("new");
  });

  it("persists a failed history retry independently of the live cursor and retries the same page", async () => {
    const f = fixture();
    f.history
      .mockResolvedValueOnce(
        Array.from({ length: 101 }, (_, i) => reference(String(100 + i), false)),
      )
      .mockRejectedValueOnce(new Error("private failure"))
      .mockResolvedValueOnce([reference("200")]);
    await f.tick();
    const state = f.checkpoints.get("a/conversation")!;
    await f.tick();
    expect(state.historyObjectId).toBe("199");
    expect(state.historyRetryAt).not.toBeNull();
    f.cursor.mockResolvedValueOnce([{ issued: 100n, completed: 0n }]);
    await f.restart();
    expect(f.history).toHaveBeenCalledTimes(2);
    expect(f.progress).toHaveBeenCalledWith(
      "learning capture advanced",
      expect.objectContaining({ processed: 100 }),
    );
    state.now = state.historyRetryAt!;
    await f.restart();
    expect(f.history).toHaveBeenLastCalledWith("a/conversation", time, [time, "199"]);
    expect(state.historyRetryAt).toBeNull();
    expect(state.historyCompletedAt).toEqual(state.now);
    expect(f.warnings).toHaveBeenCalledOnce();
  });

  it("does not replace a newer completion with a stale retry or accept a lost checkpoint", async () => {
    const f = fixture();
    f.history.mockImplementationOnce(async () => {
      await f.page();
      throw new Error("late failure");
    });
    await expect(f.page()).rejects.toThrow("late failure");
    const state = f.checkpoints.get("a/conversation")!;
    expect(state.historyCompletedAt).toEqual(time);
    expect(state.historyRetryAt).toBeNull();
    expect(state.historyGeneration).toBe(1n);
    state.fingerprint = "changed";
    f.save.mockReturnValueOnce(0);
    await expect(f.page()).rejects.toThrow(IsolationError);
    expect(state.historyScope).toBe("visible");
    expect(state.historyGeneration).toBe(1n);
  });

  it("rejects unscoped or tenant invocations before enumerating policies", async () => {
    const { sweep, stop, scans } = fixture();
    await expect(sweep(stop.signal)).rejects.toThrow(IsolationError);
    await expect(runAsSystem(" ", () => sweep(stop.signal))).rejects.toThrow(IsolationError);
    await expect(
      runAsTenant({ spaceId: "a", userId: "manager-a" }, () => sweep(stop.signal)),
    ).rejects.toThrow(IsolationError);
    expect(scans).not.toHaveBeenCalled();
  });

  it("requires the unique signer of this revision to remain an active manager in this space", async () => {
    const rows = Array.from("abcdefg", policy);
    rows[5]!.recipientOrgId = "foreign";
    const f = fixture(rows);
    f.receipts.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "duplicate", actorId: "manager-b" },
      { id: "ambiguous", actorId: "other" },
    ]);
    f.membership
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ member: { role: "member" } })
      .mockResolvedValueOnce({ member: { role: "guest" } })
      .mockResolvedValueOnce({ member: { role: "owner" } });
    await f.tick();
    expect(f.pages).toEqual(["g/conversation/changes", "g/conversation/history"]);
    expect(f.transactions).toHaveBeenCalledTimes(2);
    expect(f.warnings).toHaveBeenCalledTimes(6);
    expect(f.scans).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          enabled: true,
          connection: { isNot: null },
          space: expect.objectContaining({ pausedAt: null, deletingAt: null }),
        }),
      }),
    );
    expect(f.receipts).toHaveBeenLastCalledWith({
      where: {
        organizationId: "org-g",
        spaceId: "g",
        actorType: "user",
        action: "learning.enabled",
        targetId: "g",
        targetType: "space",
        outcome: "success",
        metadata: { path: ["revision"], equals: 3 },
      },
      select: { id: true, actorId: true },
      take: 2,
    });
    expect(f.membership).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          spaceId: "g",
          organizationId: "org-g",
          userId: "manager-g",
          member: { user: { deactivatedAt: null } },
        },
      }),
    );
    expect(f.metadata).toHaveBeenCalledWith(
      expect.objectContaining({ select: { threadId: true, seq: true } }),
    );
    expect(currentDbContext()).toBeUndefined();
  });

  it("rotates past a full page, a failed lookup and a deleted cursor, then wraps", async () => {
    const rows = Array.from("abcdefghij", policy);
    const f = fixture(rows);
    f.receipts.mockRejectedValueOnce(new Error("private detail"));
    f.cursor.mockResolvedValue([{ issued: 101n, completed: 0n }]);
    await f.tick();
    expect(f.receipts).toHaveBeenCalledTimes(8);
    expect(f.cursor).toHaveBeenCalledTimes(7);
    expect(f.progress).toHaveBeenCalledWith(
      "learning capture advanced",
      expect.objectContaining({
        "audit.id": "audit-b",
        "learning.kind": "conversation",
        processed: 100,
      }),
    );
    rows.splice(7, 1);
    await f.tick();
    expect(f.cursor.mock.calls.slice(7)).toEqual([["i/conversation"], ["j/conversation"]]);
    await f.tick();
    expect(f.cursor.mock.calls[9]).toEqual(["a/conversation"]);
    expect(JSON.stringify(f.warnings.mock.calls)).not.toContain("private detail");
  });

  it("isolates failures by source and space and never forwards the exception or source ids", async () => {
    const f = fixture([{ ...policy("a"), documents: true, memories: true }, policy("b")]);
    f.cursor.mockRejectedValueOnce(new Error("private capture"));
    f.history
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("private history"))
      .mockResolvedValueOnce([reference("private object")]);
    await f.tick();
    expect(f.pages).toEqual([
      "a/conversation/changes",
      "a/document/changes",
      "a/memory/changes",
      "b/conversation/changes",
      "a/conversation/history",
      "a/document/history",
      "a/memory/history",
      "a/memory/changes",
      "b/conversation/history",
    ]);
    expect(f.warnings).toHaveBeenCalledTimes(2);
    expect(f.progress).toHaveBeenCalledWith(
      "learning capture advanced",
      expect.objectContaining({
        "audit.id": "audit-a",
        "learning.kind": "memory",
        registered: 1,
      }),
    );
    expect(JSON.stringify([f.warnings.mock.calls, f.progress.mock.calls])).not.toContain("private");
  });

  it("rechecks after the live page and refuses a missing recipient before history access", async () => {
    const f = fixture([{ ...policy("a"), documents: true }, policy("b")]);
    f.allowed
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    f.recipient.mockResolvedValueOnce(null);
    await f.tick();
    expect(f.pages).toEqual([
      "a/conversation/changes",
      "a/document/changes",
      "b/conversation/changes",
      "b/conversation/history",
    ]);
    expect(f.warnings).toHaveBeenCalledTimes(2);
    expect(f.warnings).toHaveBeenCalledWith(
      "learning capture skipped source",
      expect.objectContaining({
        "learning.kind": "conversation",
        reason: "denied",
      }),
    );
  });

  it("stops between transactions and does not start another scan after shutdown", async () => {
    const f = fixture([{ ...policy("a"), documents: true }, policy("b")]);
    f.cursor.mockImplementationOnce(async () => {
      f.stop.abort();
      return [];
    });
    await f.tick();
    await f.tick();
    expect(f.pages).toEqual(["a/conversation/changes"]);
    expect(f.scans).toHaveBeenCalledOnce();
    expect(f.transactions).toHaveBeenCalledOnce();
    expect(f.warnings).not.toHaveBeenCalled();
  });
});
