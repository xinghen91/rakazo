import type { Prisma, PrismaClient } from "@rakazo/db";
import { currentDbContext, IsolationError, runAsSystem, runAsTenant } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { describe, expect, it, vi } from "vitest";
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
  const history = vi.fn(async (_key: string): Promise<{ objectId: string }[]> => []);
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
        if (sql.includes("FROM learning_objects")) {
          pages.push(`${key}/history`);
          return history(key);
        }
        if (sql.includes("SELECT completed, issued")) {
          pages.push(`${key}/changes`);
          return cursor(key);
        }
        if (sql.includes("SELECT learning_register")) return [{ added: true }];
        return [];
      },
      // A full page of invalidated references can be acknowledged without any body reads.
      async $executeRaw(query: TemplateStringsArray) {
        return query.join("").includes("UPDATE learning_changes") ? 100 : 1;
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
  return {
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
    expect(f.pages).toEqual(["g/conversation/history", "g/conversation/changes"]);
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
      .mockResolvedValueOnce([{ objectId: "private object" }]);
    await f.tick();
    expect(f.pages).toEqual([
      "a/conversation/history",
      "a/conversation/changes",
      "a/document/history",
      "a/memory/history",
      "a/memory/changes",
      "b/conversation/history",
      "b/conversation/changes",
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

  it("rechecks after registration and refuses a missing recipient before history access", async () => {
    const f = fixture([{ ...policy("a"), documents: true }, policy("b")]);
    f.allowed.mockReturnValueOnce(true).mockReturnValueOnce(false);
    f.recipient.mockResolvedValueOnce({ id: "model-a" }).mockResolvedValueOnce(null);
    await f.tick();
    expect(f.pages).toEqual([
      "a/conversation/history",
      "b/conversation/history",
      "b/conversation/changes",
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
    f.history.mockImplementationOnce(async () => {
      f.stop.abort();
      return [];
    });
    await f.tick();
    await f.tick();
    expect(f.pages).toEqual(["a/conversation/history"]);
    expect(f.scans).toHaveBeenCalledOnce();
    expect(f.transactions).toHaveBeenCalledOnce();
    expect(f.warnings).not.toHaveBeenCalled();
  });
});
