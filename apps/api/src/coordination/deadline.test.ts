import { evaluateCoordinationPlan } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { runAsTenant, withTransactionRetry } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { assertDispatchStillTimely } from "./dispatch.js";
import type { Progress } from "./execution.js";
import { applyCoordinationCommand } from "./launch.js";
import { planReworkInTransaction } from "./rework.js";

const due = "2026-12-13T09:30:00+08:00";
const cutoff = Date.parse(due);
const node = { key: "first", title: "Reply", role: "Support", output: "Reply", needs: [], due };
const plan = {
  title: "Support",
  summary: "Prepare a reply",
  facts: [],
  rules: [],
  nodes: [node],
  deliverables: ["Reply"],
};

describe("coordination dispatch cutoff", () => {
  it.each([
    ["running", "running"],
    ["failed", "due_elapsed"],
  ])(
    "does not reassign a %s round even with time left for manual rework",
    async (status, reason) => {
      vi.useFakeTimers({ now: cutoff });
      const scope = { spaceId: "space", userId: "user" };
      const assignment = {
        nodeKey: node.key,
        round: 1,
        runId: "run",
        ticketId: "ticket",
        ref: "T-2",
        taskId: "task",
        threadId: "thread",
        botId: "original",
      };
      const progress: Progress = { assignments: [assignment], waiting: [], history: [] };
      const row = {
        ...scope,
        id: "draft",
        revision: 1,
        controlRevision: 2,
        phase: "active",
        rootTicketId: "root",
        startRequestId: "initial",
        updatedAt: new Date(),
        content: JSON.stringify({ business: "Support", plan, progress }),
      };
      const tx = {
        $queryRaw: async () => [],
        spaceMember: { findUnique: async () => ({ space: {} }) },
        coordinationDraft: { findFirst: async () => row },
        ticket: {
          findFirst: async () => ({ number: 1, status: "todo", board: { ticketPrefix: "T" } }),
        },
        run: {
          findMany: async () => [
            {
              ...assignment,
              id: assignment.runId,
              status,
              bot: { name: "Support" },
              thread: { ticketId: assignment.ticketId },
            },
          ],
        },
        message: { findMany: async () => [] },
      } as unknown as Prisma.TransactionClient;
      const result = await runAsTenant(scope, () =>
        planReworkInTransaction(
          tx,
          {} as Parameters<typeof planReworkInTransaction>[1],
          scope,
          {
            id: row.id,
            requestId: "3f38d2a6-8960-4033-9227-9830c49359df",
            revision: 2,
            planVersion: 1,
            nodeKey: node.key,
            round: 1,
            runId: assignment.runId,
            action: "reassign",
            cause: "failed",
            reason: "Review the reply",
            confirmed: true,
            botId: "replacement",
            version: null,
          },
          {
            maxRetries: 2,
            deadline: new Date(cutoff + 60000),
            allowReassignment: true,
            allowedCauses: ["failed"],
          },
        ),
      );
      expect(result).toMatchObject({ status: "blocked", reason });
    },
  );

  it("resumes against the stored plan without extending either deadline or waking expired work", async () => {
    vi.useFakeTimers({ now: cutoff - 1000 });
    const actor = {
      userId: "owner",
      spaceId: "space",
      email: "user@example.test",
      isDeploymentOwner: false,
    };
    const retryPolicy = {
      maxRetries: 1,
      minutes: 30,
      allowReassignment: true,
      deadline: new Date(cutoff + 60000).toISOString(),
    };
    const progress: Progress = { assignments: [], waiting: [], history: [], retryPolicy };
    const storedPlan = {
      ...plan,
      nodes: [
        node,
        { ...node, key: "other", output: "Schedule", due: "2026-12-13T09:40:00+08:00" },
      ],
    };
    const row = {
      ...actor,
      id: "draft",
      phase: "active",
      revision: 1,
      controlRevision: 1,
      rootTicketId: "root",
      updatedAt: new Date(),
      content: JSON.stringify({ business: "Support", plan: storedPlan, progress }),
    };
    const enqueue = vi.fn();
    const tx = {
      $queryRaw: async () => [],
      spaceMember: {
        findUnique: async () => ({ space: {} }),
        findFirst: async () => ({ member: { user: { labs: ["board"] } } }),
      },
      bot: { findMany: vi.fn(async () => []) },
      coordinationDraft: {
        findFirst: async () => row,
        update: async ({ data }: { data: { content: string; phase: string } }) => {
          row.content = data.content;
          row.phase = data.phase;
          row.controlRevision++;
        },
      },
      ticket: {
        findFirst: async () => ({ number: 1, status: "todo", board: { ticketPrefix: "T" } }),
      },
      run: { findMany: async () => [] },
      message: { findMany: async () => [] },
    };
    const deps = {
      prisma: {
        deploymentSettings: { findUnique: async () => null },
        $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
      },
      env: {},
      jobs: { enqueue },
      boardEvents: { notify: async () => {} },
    } as unknown as RouterDeps;
    const command = (action: "pause" | "resume" | "dispatch", revision: number) =>
      runAsTenant(actor, () =>
        applyCoordinationCommand(deps, actor, {
          id: row.id,
          action,
          revision,
          requestId: action,
          reason: action,
        }),
      );
    await command("pause", 1);
    vi.setSystemTime(cutoff);
    await command("resume", 2);
    await command("resume", 2);
    vi.setSystemTime(cutoff + 120000);
    await command("dispatch", 3);
    expect(row.controlRevision).toBe(4);
    // Even after the rework window closes, only the independent branch
    // reaches capability matching on each non-replayed command.
    expect(tx.bot.findMany).toHaveBeenCalledTimes(2);
    expect(JSON.parse(row.content)).toMatchObject({
      plan: storedPlan,
      progress: {
        retryPolicy,
        assignments: [],
        waiting: [
          { nodeKey: node.key, reason: "due_elapsed", missing: [] },
          { nodeKey: "other", reason: "agent", missing: [] },
        ],
      },
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("rechecks a deadline crossed during the transaction and retains independent work", async () => {
    vi.useFakeTimers({ now: cutoff - 1000 });
    const parallel = {
      ...plan,
      nodes: [
        node,
        { ...node, key: "other", output: "Schedule", due: "2026-12-13T09:31:00+08:00" },
      ],
    };
    const attempts: string[][] = [];
    const ready = await withTransactionRetry(async () => {
      const { ready } = evaluateCoordinationPlan(parallel);
      attempts.push(ready);
      vi.setSystemTime(cutoff);
      for (const item of parallel.nodes)
        if (ready.includes(item.key)) assertDispatchStillTimely(item.due);
      return ready;
    });
    expect(attempts).toEqual([["first", "other"], ["other"]]);
    expect(ready).toEqual(["other"]);
  });
});
