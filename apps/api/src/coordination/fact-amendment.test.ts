import { createHash, randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { coordinationDrafts } from "./drafts.js";
import type { Progress } from "./execution.js";
import type { FactAmendmentCommand } from "./fact-amendment.js";
import { applyFactAmendment } from "./fact-amendment.js";
import { applyCoordinationCommand } from "./launch.js";

const actor = {
  spaceId: "space",
  userId: "owner",
  email: "owner@example.test",
  isDeploymentOwner: false,
};
const plan = {
  title: "Stock",
  summary: "Prepare report",
  facts: [
    { key: "stock", type: "number", value: null, unit: "pcs", source: "brief" },
    { key: "rush", type: "boolean", value: null, source: "brief" },
  ],
  rules: [],
  nodes: [
    {
      key: "count",
      title: "Count",
      role: "Planner",
      output: "Report",
      inputs: ["stock"],
      needs: [],
    },
    { key: "peer", title: "Check", role: "Planner", output: "Check", needs: [] },
  ],
  deliverables: ["Report"],
};
const retryPolicy = {
  maxRetries: 1,
  allowReassignment: true,
  minutes: 30,
  deadline: "2026-12-12T10:00:00.000Z",
};
const assignment = {
  nodeKey: "count",
  round: 1,
  runId: "run",
  ticketId: "child",
  taskId: "task",
  threadId: "thread",
  botId: "bot",
  ref: "T-2",
};

function fixture(assignments: Progress["assignments"] = []) {
  const progress: Progress = {
    assignments,
    history: [],
    retryPolicy,
    waiting: [{ nodeKey: "peer", reason: "agent", missing: [] }],
  };
  const row = {
    ...actor,
    id: "draft",
    state: "draft",
    phase: "active",
    revision: 1,
    controlRevision: 2,
    rootTicketId: "root",
    startRequestId: randomUUID(),
    updatedAt: new Date(),
    content: JSON.stringify({ business: "Stock", plan, progress }),
  };
  const input: FactAmendmentCommand = {
    id: row.id,
    requestId: randomUUID(),
    revision: 2,
    planVersion: 1,
    factVersion: 0,
    reason: "Count received",
    changes: [{ key: "stock", unit: "pcs", value: 0 }],
  };
  const root = { number: 1, status: "todo", board: { ticketPrefix: "T" }, triagePending: false };
  const membership = { member: { user: { labs: ["board"] } } };
  const receipts = assignments.map((item) => ({
    id: "event",
    actorId: actor.userId,
    metadata: {
      ...item,
      planVersion: 1,
      rootTicketId: row.rootTicketId,
      fingerprint: "digest",
      planHash: createHash("sha256").update(stableJsonValue(plan)).digest("hex"),
    },
  }));
  const tx = {
    $queryRaw: vi.fn(async () => []),
    spaceMember: {
      findUnique: async () => ({ space: {} }),
      findFirst: async () => membership,
    },
    bot: { findMany: vi.fn(async () => []) },
    coordinationDraft: {
      findFirst: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: { content: string; phase?: string } }) => {
        row.content = data.content;
        row.phase = data.phase ?? row.phase;
        row.controlRevision++;
        return { id: row.id };
      }),
    },
    ticket: { findFirst: async () => root },
    ticketEvent: { findMany: async () => receipts },
    run: { findMany: async () => [] },
    message: { findMany: async () => [] },
  };
  const committed = vi.fn();
  const notify = vi.fn(async () => {});
  const enqueue = vi.fn();
  const deps = {
    prisma: {
      ...tx,
      deploymentSettings: { findUnique: async () => null },
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) => {
        const result = await work(tx);
        committed();
        return result;
      },
    },
    env: {},
    jobs: { enqueue },
    boardEvents: { notify },
  } as unknown as RouterDeps;
  const amend = (patch: Partial<FactAmendmentCommand> = {}) =>
    runAsTenant(actor, () => applyFactAmendment(deps, actor, { ...input, ...patch }));
  const resume = (requestId: string = randomUUID()) =>
    runAsTenant(actor, () =>
      applyCoordinationCommand(deps, actor, {
        id: row.id,
        requestId,
        action: "resume",
        reason: "Resume",
        revision: row.controlRevision,
      }),
    );
  const read = () =>
    runAsTenant(actor, () => coordinationDrafts(deps.prisma, deps.artifacts).get(actor, row.id));
  return {
    row,
    root,
    input,
    membership,
    tx,
    notify,
    committed,
    enqueue,
    receipts,
    deps,
    amend,
    resume,
    read,
  };
}

describe("coordination.amendFacts", () => {
  it("returns current answers with the original impact receipt even after another amendment", async () => {
    const { deps, input, tx } = fixture();
    const client = createRouterClient(createRouter(deps), {
      context: { actor, spacePaused: false, userLabs: ["board"] },
    }).coordination;
    const before = await client.get({ id: input.id });
    expect(before.execution?.factVersion).toBe(0);
    const first = await client.amendFacts(input);
    expect(first).toMatchObject({
      revision: 1,
      execution: { revision: 3, factVersion: 1 },
      amendment: {
        revision: 3,
        planVersion: 1,
        factVersion: 1,
        changedKeys: ["stock"],
        direct: ["count"],
        affected: ["count"],
        newlyReady: ["count"],
      },
      plan: { facts: [{ key: "stock", type: "number", unit: "pcs", value: 0 }, { value: null }] },
      decisions: { count: { status: "ready" } },
    });
    await client.amendFacts({
      ...input,
      requestId: randomUUID(),
      revision: 3,
      factVersion: 1,
      changes: [{ key: "rush", value: false }],
    });
    const replay = await client.amendFacts(input);
    expect(replay.amendment).toEqual(first.amendment);
    expect(replay.execution).toMatchObject({ revision: 4, factVersion: 2 });
    expect(replay.plan.facts[1]?.value).toBe(false);
    expect(tx.coordinationDraft.update).toHaveBeenCalledTimes(2);
  });

  it("enforces board access and rejects injected execution data before the transaction", async () => {
    const { deps, input, tx } = fixture();
    const router = createRouter(deps);
    const client = (userLabs: string[]) =>
      createRouterClient(router, { context: { actor, spacePaused: false, userLabs } }).coordination;
    await expect(client([]).amendFacts(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const forged = { ...input, assignments: [] };
    await expect(client(["board"]).amendFacts(forged)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const injected = { ...input, changes: [{ key: "rush", value: true, approval: "approved" }] };
    await expect(client(["board"]).amendFacts(injected)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("applying business facts under the draft lock", () => {
  it("keeps the hashed proposal, checks only newly ready work and exposes effective answers", async () => {
    const { amend, row, read, tx, committed, notify, enqueue } = fixture();
    expect(await amend()).toEqual({
      revision: 3,
      planVersion: 1,
      factVersion: 1,
      changedKeys: ["stock"],
      direct: ["count"],
      affected: ["count"],
      newlyReady: ["count"],
    });
    expect(tx.bot.findMany).toHaveBeenCalledTimes(1);
    expect(tx.coordinationDraft.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: row.id,
          userId: actor.userId,
          spaceId: actor.spaceId,
          state: "draft",
          phase: "active",
          revision: 1,
          controlRevision: 2,
          rootTicketId: "root",
        },
      }),
    );
    expect(JSON.parse(row.content)).toMatchObject({
      plan,
      progress: {
        assignments: [],
        retryPolicy,
        waiting: [
          { nodeKey: "peer", reason: "agent" },
          { nodeKey: "count", reason: "agent" },
        ],
        factAmendments: [
          { userId: actor.userId, changes: [{ key: "stock", value: 0, unit: "pcs" }] },
        ],
      },
    });
    expect(await read()).toMatchObject({
      plan: {
        facts: [
          { key: "stock", value: 0 },
          { key: "rush", value: null },
        ],
      },
      decisions: { count: { status: "ready" } },
      execution: { phase: "active", factVersion: 1, revision: 3 },
    });
    expect(committed).toHaveBeenCalledBefore(notify);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("preserves the pause and absolute budget through resume, including a second fact batch", async () => {
    const { row, tx, amend, resume, input, read } = fixture();
    row.phase = "paused";
    await amend();
    await expect(resume(input.requestId)).rejects.toMatchObject({ kind: "CONFLICT" });
    await amend({
      requestId: randomUUID(),
      revision: 3,
      factVersion: 1,
      changes: [{ key: "rush", value: false }],
    });
    expect(row.phase).toBe("paused");
    expect(tx.bot.findMany).not.toHaveBeenCalled();
    await resume();
    expect(tx.bot.findMany).toHaveBeenCalledTimes(2);
    expect(JSON.parse(row.content).progress.retryPolicy).toEqual(retryPolicy);
    expect(await read()).toMatchObject({
      execution: { phase: "active", factVersion: 2, revision: 5 },
      plan: { facts: [{ value: 0 }, { value: false }] },
    });
  });

  it("replays the original receipt without redispatch and rejects request ID reuse", async () => {
    const { amend, tx, notify } = fixture();
    const result = await amend();
    expect(await amend()).toEqual(result);
    await expect(amend({ reason: "Another count" })).rejects.toMatchObject({
      code: "COORDINATION_CHANGED",
    });
    await expect(amend({ requestId: randomUUID() })).rejects.toMatchObject({
      code: "COORDINATION_CHANGED",
    });
    await expect(amend({ requestId: randomUUID(), revision: 3 })).rejects.toMatchObject({
      code: "COORDINATION_FACT_VERSION",
    });
    expect(tx.coordinationDraft.update).toHaveBeenCalledTimes(1);
    expect(tx.bot.findMany).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("rejects undeclared keys and wrong units atomically against the stored proposal", async () => {
    const { amend, input, tx } = fixture();
    for (const bad of [
      { key: "invented", value: true },
      { key: "stock", value: 0, unit: "kg" },
    ]) {
      await expect(amend({ changes: [{ key: "rush", value: false }, bad] })).rejects.toMatchObject({
        code: "INVALID_COORDINATION_PLAN",
      });
    }
    await expect(amend({ planVersion: 2 })).rejects.toMatchObject({ code: "COORDINATION_CHANGED" });
    const forged = { ...input, assignments: [] };
    await expect(amend(forged)).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    expect(tx.coordinationDraft.update).not.toHaveBeenCalled();
  });

  it("requires the current tenant and live board entitlement even while paused", async () => {
    const { row, input, deps, tx, membership, amend } = fixture();
    row.phase = "paused";
    await expect(
      runAsTenant({ ...actor, userId: "other" }, () => applyFactAmendment(deps, actor, input)),
    ).rejects.toBeInstanceOf(IsolationError);
    membership.member.user.labs = [];
    await expect(amend()).rejects.toBeInstanceOf(IsolationError);
    expect(tx.coordinationDraft.findFirst).not.toHaveBeenCalled();
  });

  it("refuses canceled, unconfirmed, closed or triage-blocked work", async () => {
    const { amend, row, root, tx } = fixture();
    row.phase = "canceled";
    await expect(amend()).rejects.toMatchObject({ kind: "CONFLICT" });
    row.phase = "active";
    root.triagePending = true;
    await expect(amend()).rejects.toMatchObject({ kind: "CONFLICT" });
    root.triagePending = false;
    root.status = "done";
    await expect(amend()).rejects.toMatchObject({ kind: "CONFLICT" });
    root.status = "todo";
    row.rootTicketId = "";
    await expect(amend()).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(tx.coordinationDraft.update).not.toHaveBeenCalled();
  });

  it("keeps inputs locked when a prior Run has disappeared and detects missing or mismatched rounds", async () => {
    const { amend, row, receipts, tx } = fixture([assignment]);
    await expect(amend()).rejects.toMatchObject({ code: "COORDINATION_FACT_LOCKED" });
    receipts[0]!.metadata.round++;
    await expect(amend()).rejects.toMatchObject({ code: "COORDINATION_CHANGED" });
    const content = JSON.parse(row.content);
    content.progress.assignments = [];
    row.content = JSON.stringify(content);
    await expect(amend()).rejects.toMatchObject({ code: "COORDINATION_CHANGED" });
    expect(tx.coordinationDraft.update).not.toHaveBeenCalled();
  });

  it("does not notify or wake on a failed guarded write", async () => {
    const { amend, tx, committed, notify, enqueue } = fixture();
    tx.coordinationDraft.update.mockRejectedValueOnce(new Error("write failed"));
    await expect(amend()).rejects.toThrow("write failed");
    expect(committed).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("accepts old pins on independent work but rejects missing or future versions on affected work", async () => {
    const peer = { ...assignment, nodeKey: "peer" };
    const { row, read, amend } = fixture([peer]);
    await amend();
    const content = JSON.parse(row.content);
    expect(content.progress.assignments).toEqual([peer]);
    expect(await read()).toMatchObject({ execution: { factVersion: 1 } });
    for (const factVersion of [undefined, 2]) {
      content.progress.assignments = [{ ...assignment, factVersion }];
      row.content = JSON.stringify(content);
      await expect(read()).rejects.toMatchObject({ kind: "CONFLICT" });
    }
    content.progress.assignments = [{ ...assignment, factVersion: 1 }];
    row.content = JSON.stringify(content);
    expect(await read()).toMatchObject({ execution: { factVersion: 1 } });
  });

  it.each([
    [{ approval: "manager" }, "approval"],
    [{ due: "2000-01-01T00:00:00Z" }, "due_elapsed"],
  ] as const)("does not bypass %s after the last missing input arrives", async (gate, reason) => {
    const { row, tx, amend, read } = fixture();
    const content = JSON.parse(row.content);
    Object.assign(content.plan.nodes[0], gate);
    row.content = JSON.stringify(content);
    expect(await amend()).toMatchObject({ newlyReady: [], factVersion: 1 });
    expect(await read()).toMatchObject({ decisions: { count: { status: "waiting", reason } } });
    expect(tx.bot.findMany).not.toHaveBeenCalled();
  });
});
