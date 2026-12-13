import { createHash } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { createTicket, createTicketChangeNotifier, wakeRun } from "@rakazo/adapters";
import type { Actor, LabFeature } from "@rakazo/contracts";
import {
  disabledBuiltinToolSet,
  hasLab,
  isBuiltinToolName,
  resolveLabs,
  ticketRef,
} from "@rakazo/contracts";
import type { CoordinationPlan, CoordinationState } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  ClientError,
  coordinationDueBlock,
  evaluateCoordinationPlan,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { BoardEvents, Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockSpaceForContentCreation,
  readJsonColumn,
  recordTicketEvent,
  resolveTicketWorkflow,
  TransactionConflictError,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import { changeTicketLink } from "../content/ticket-links.js";

type Scope = Pick<Actor, "spaceId" | "userId">;
type Deps = {
  prisma: PrismaClient;
  jobs: JobPublisher;
  boardEvents: BoardEvents;
  deploymentLabs?: readonly LabFeature[];
};

/** The caller supplies the confirmed server snapshot, including verified decisions and evidence. */
export interface CoordinationDispatch {
  rootTicketId: string;
  plan: CoordinationPlan;
  planVersion: number;
  confirmed: true;
  state?: CoordinationState;
  /** Bind acceptance to an exact run when a predecessor has more than one round. */
  predecessorRunIds?: Readonly<Record<string, string>>;
  nodeKey: string;
  round: number;
  botId: string;
  idempotencyKey: string;
  correction?: string;
}

const receipt = z.object({
  ticketId: z.string(),
  botId: z.string(),
  runId: z.string(),
  taskId: z.string(),
  threadId: z.string(),
  fingerprint: z.string(),
  nodeKey: z.string(),
  planHash: z.string(),
  planVersion: z.number(),
  round: z.number(),
});

function digest(value: unknown) {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

function conflict(): never {
  throw new ClientError("CONFLICT", "This dispatch no longer matches its original ticket or run.");
}

// A lock or a later sibling may have taken the transaction past an earlier
// decision's cutoff. Roll back before any wake. The transaction retry will
// evaluate the expired branch as waiting and keep independent branches ready.
export function assertDispatchStillTimely(due: string | undefined) {
  if (coordinationDueBlock(due))
    throw new TransactionConflictError("The node's delivery deadline changed its eligibility.");
}

function prepare(input: CoordinationDispatch) {
  const { plan, state, nodeKey, planVersion, round, idempotencyKey, rootTicketId, botId } = input;
  if (
    input.confirmed !== true ||
    !idempotencyKey?.trim() ||
    !rootTicketId ||
    !botId ||
    !Number.isSafeInteger(planVersion) ||
    planVersion < 1 ||
    !Number.isSafeInteger(round) ||
    round < 1
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Choose a confirmed plan, revision, round, ticket, agent and dispatch key.",
    );
  }
  const evaluation = evaluateCoordinationPlan(plan, state);
  const node = plan.nodes.find((entry) => entry.key === nodeKey);
  if (!node) throw new ClientError("BAD_REQUEST", "Unknown coordination node.");
  const dependencies = new Set(node.needs);
  if (node.joinChildren) {
    for (const child of plan.nodes) {
      if (child.parent === nodeKey && child.required !== false) dependencies.add(child.key);
    }
  }
  const accepted = [...dependencies].filter(
    (key) => evaluation.decisions[key]?.status === "accepted",
  );
  const predecessors = accepted.map((key) => {
    const evidence = state?.nodes?.[key]?.evidence;
    return {
      key,
      ...(input.predecessorRunIds?.[key] && { runId: input.predecessorRunIds[key] }),
      output: plan.nodes.find((entry) => entry.key === key)!.output,
      ...(evidence && {
        ref: evidence.ref,
        version: evidence.version,
        fields: evidence.fields ?? {},
      }),
    };
  });
  const facts = plan.facts
    .filter((fact) => node.inputs?.includes(fact.key))
    .map((fact) => ({
      key: fact.key,
      value: state?.facts?.[fact.key] ?? fact.value,
      unit: fact.unit ?? null,
    }));
  const rules = plan.rules
    .filter(
      ({ id }) => node.checks?.includes(id) || node.guards?.includes(id) || node.condition === id,
    )
    .map(({ id, description, test }) => ({ id, description, test }));
  // Only put this assignment's inputs on the shared board. The private brief stays in its draft.
  const description = stableJsonValue({
    node,
    facts,
    rules,
    predecessors,
    ...(input.correction ? { correction: input.correction } : {}),
  });
  const planHash = digest(plan);
  const fingerprint = digest([
    rootTicketId,
    planVersion,
    planHash,
    nodeKey,
    round,
    botId,
    description,
    idempotencyKey,
  ]);
  return {
    title: node.title,
    due: node.due,
    capabilities: node.capabilities ?? [],
    decision: evaluation.decisions[nodeKey]!,
    description,
    fingerprint,
    planHash,
    predecessors,
  };
}

function isSkillCapability(key: string) {
  return (
    key.startsWith("skill:") ||
    key.startsWith("skill-id:") ||
    (!key.startsWith("mcp:") && !key.startsWith("mcp__") && !key.includes(":"))
  );
}

async function authorize(
  tx: Prisma.TransactionClient,
  scope: Scope,
  botId: string,
  labs: Deps["deploymentLabs"],
) {
  const { userId, spaceId } = scope;
  const context = currentDbContext();
  if (context?.kind !== "tenant" || context.userId !== userId || context.spaceId !== spaceId) {
    throw new IsolationError();
  }
  await lockSpaceForContentCreation(tx, scope);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { labs: true } });
  if (!user || !hasLab(resolveLabs(user.labs, labs), "board")) throw new IsolationError();
  const [bot] = await tx.$queryRaw<
    { disabledBuiltinTools: string[]; maxTaskConcurrency: number }[]
  >`
    SELECT "disabledBuiltinTools", "maxTaskConcurrency" FROM bots WHERE id = ${botId} AND "spaceId" = ${spaceId}
      AND "userId" = ${userId} AND "archivedAt" IS NULL FOR SHARE`;
  if (!bot) throw new IsolationError();
  const disabled = disabledBuiltinToolSet(bot.disabledBuiltinTools);
  if (disabled.has("ticket_get") || disabled.has("ticket_comment")) {
    throw new ClientError("FORBIDDEN", "Choose an agent allowed to read and comment on tickets.");
  }
  return { disabled, maxTaskConcurrency: bot.maxTaskConcurrency };
}

async function rootTicket(tx: Prisma.TransactionClient, { spaceId, userId }: Scope, id: string) {
  await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${id} AND "spaceId" = ${spaceId} FOR UPDATE`;
  const root = await tx.ticket.findFirst({
    where: { id, spaceId, createdByUserId: userId, board: { spaceId } },
    include: {
      board: { select: { ticketPrefix: true } },
      statusRow: { select: { category: true, archivedAt: true } },
    },
  });
  if (!root) throw new IsolationError();
  const workflow = await resolveTicketWorkflow(tx, spaceId, {}, root);
  if (workflow.error !== undefined) throw new ClientError("CONFLICT", workflow.error);
  if (
    root.archivedAt ||
    root.completedAt ||
    root.triagePending ||
    workflow.data.triagePending ||
    (root.triageSnoozedUntil && root.triageSnoozedUntil > new Date()) ||
    !["todo", "doing"].includes(root.status) ||
    root.statusRow?.archivedAt ||
    (root.statusRow && !["backlog", "unstarted", "started"].includes(root.statusRow.category))
  ) {
    throw new ClientError("CONFLICT", "The root ticket must be open, unblocked and past triage.");
  }
  return root;
}

// Prisma interactive transactions nest as savepoints. Keep the normal ticket assignment
// path, but deliver its board signal and run wake only after the outer transaction commits.
async function assign(
  tx: Prisma.TransactionClient,
  deps: Deps,
  scope: Scope,
  {
    boardId,
    sourceKey,
    botId,
    title,
    description,
  }: {
    boardId: string;
    sourceKey: string;
    botId: string;
    title: string;
    description: string;
  },
) {
  const prisma = tx as PrismaClient;
  let runId: string | undefined;
  const notify = createTicketChangeNotifier({
    prisma,
    deploymentLabs: deps.deploymentLabs,
    boardEvents: { notify: async () => {} },
    jobs: {
      ...deps.jobs,
      enqueue: async (job) => {
        if (job.name === "run.continue") runId = job.payload.runId;
      },
    },
  });
  const result = await createTicket(
    {
      prisma,
      async onTicketChange(change) {
        if (change.spaceId !== scope.spaceId || change.boardId !== boardId)
          throw new IsolationError();
        // The assignment nonce includes updatedAt. Finish writing before the notifier reads it.
        await tx.ticket.update({
          where: { id: change.ticketId, spaceId: scope.spaceId, boardId },
          data: { sourceKey },
        });
        await notify(change);
      },
    },
    {
      ...scope,
      title,
      description,
      ownerBotId: botId,
    },
  );
  if (result.error !== undefined) throw new ClientError("BAD_REQUEST", result.error);
  const { ticket } = result;
  if (!runId || !["todo", "doing"].includes(ticket.status)) {
    throw new ClientError(
      "CONFLICT",
      "The child ticket needs triage or a runnable workflow stage.",
    );
  }
  const run = await tx.run.findFirstOrThrow({
    where: {
      id: runId,
      ...scope,
      botId,
      trigger: "tickets",
      thread: { ...scope, ticketId: ticket.id },
    },
    select: { taskId: true, threadId: true },
  });
  return { ticketId: ticket.id, ref: ticket.ref, botId, runId, ...run };
}

export async function dispatchCoordinationNode(
  deps: Deps,
  { spaceId, userId }: Scope,
  input: CoordinationDispatch,
) {
  const result = await withTransactionRetry(() =>
    deps.prisma.$transaction((tx) => dispatchInTransaction(tx, deps, { spaceId, userId }, input)),
  );
  if (result.created) {
    await wakeRun(deps.jobs, result.runId);
    await bestEffort("notify coordination board", deps.boardEvents.notify(spaceId));
  }
  return result;
}

/** Read under the root ticket lock. A moved or deleted child must not free its dispatch key. */
export async function dispatchHistory(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: Scope,
  rootTicketId: string,
  planVersion: number,
  planHash: string,
) {
  const events = await tx.ticketEvent.findMany({
    where: {
      spaceId,
      ticketId: rootTicketId,
      kind: "linked",
      metadata: { path: ["rootTicketId"], equals: rootTicketId },
    },
    select: { id: true, metadata: true, actorId: true },
  });
  const history = events.map((event) => ({
    ...readJsonColumn(
      receipt,
      event.metadata,
      { table: "ticket_events", column: "metadata", id: event.id },
      "reject",
    ),
    actorId: event.actorId,
  }));
  const version = history.filter((item) => item.planVersion === planVersion);
  if (version.some((item) => item.planHash !== planHash || item.actorId !== userId)) conflict();
  return { history, version };
}

export async function dispatchInTransaction(
  tx: Prisma.TransactionClient,
  deps: Deps,
  { spaceId, userId }: Scope,
  input: CoordinationDispatch,
) {
  const scope = { spaceId, userId };
  const { rootTicketId, nodeKey, botId, planVersion, round, idempotencyKey } = input;
  const { title, due, capabilities, decision, description, fingerprint, planHash, predecessors } =
    prepare(input);
  const sourceKey = `coordination/${digest([spaceId, idempotencyKey])}`;
  const botAuth = await authorize(tx, scope, botId, deps.deploymentLabs);
  const root = await rootTicket(tx, scope, rootTicketId);
  const { boardId } = root;
  const { history, version } = await dispatchHistory(
    tx,
    scope,
    rootTicketId,
    planVersion,
    planHash,
  );
  const rounds = version.filter((item) => item.nodeKey === nodeKey);
  const prior = rounds.find((item) => item.round === round);
  const child = await tx.ticket.findUnique({
    where: { boardId_sourceKey: { boardId, sourceKey } },
    select: { id: true, number: true, spaceId: true, createdByUserId: true },
  });
  if (child || prior) {
    if (!prior || !child || child.spaceId !== spaceId || child.createdByUserId !== userId)
      conflict();
    if (prior.fingerprint !== fingerprint || prior.ticketId !== child.id || prior.botId !== botId)
      conflict();
    const run = await tx.run.findFirst({
      where: {
        ...scope,
        botId,
        id: prior.runId,
        threadId: prior.threadId,
        taskId: prior.taskId,
        thread: { ...scope, ticketId: child.id },
      },
      select: { id: true },
    });
    if (!run) conflict();
    return {
      created: false,
      ticketId: child.id,
      ref: ticketRef(root.board.ticketPrefix, child.number),
      botId,
      runId: prior.runId,
      taskId: prior.taskId,
      threadId: prior.threadId,
    };
  }
  if (
    history.some((item) => item.planVersion > planVersion) ||
    rounds.some((item) => item.round > round)
  )
    conflict();
  for (const key of capabilities) {
    if (key.startsWith("agent:") && key !== `agent:${botId}`) {
      throw new ClientError(
        "FORBIDDEN",
        "This node requires a different authorized agent.",
        "COORDINATION_CAPABILITY_BLOCKED",
        { details: { nodeKey, reason: "agent", missing: [key] } },
      );
    }
    if (key.startsWith("tool:")) {
      const name = key.slice(5).trim();
      if (!isBuiltinToolName(name) || botAuth.disabled.has(name)) {
        throw new ClientError(
          "FORBIDDEN",
          "A required built-in tool is revoked for this agent.",
          "COORDINATION_CAPABILITY_BLOCKED",
          { details: { nodeKey, reason: "capabilities", missing: [key] } },
        );
      }
    }
    if (isSkillCapability(key) && botAuth.disabled.has("skill_read")) {
      throw new ClientError(
        "FORBIDDEN",
        "Skill access is revoked for this agent.",
        "COORDINATION_CAPABILITY_BLOCKED",
        { details: { nodeKey, reason: "capabilities", missing: [key] } },
      );
    }
  }
  if (
    rounds.length &&
    (await tx.run.count({
      where: {
        ...scope,
        id: { in: rounds.map((item) => item.runId) },
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
    }))
  )
    throw new ClientError("CONFLICT", "The previous round is still active.");
  if (
    typeof botAuth.maxTaskConcurrency === "number" &&
    (await tx.run.count({
      where: {
        ...scope,
        botId,
        trigger: "tickets",
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
    })) >= botAuth.maxTaskConcurrency
  ) {
    throw new ClientError(
      "CONFLICT",
      "The selected agent has reached its task concurrency limit.",
      "COORDINATION_CAPACITY_EXCEEDED",
      { details: { nodeKey, botId, reason: "capacity" } },
    );
  }
  if (decision.status !== "ready") {
    throw new ClientError(
      "CONFLICT",
      "The coordination node is not ready.",
      "COORDINATION_NOT_READY",
      {
        details: { nodeKey, reason: decision.reason },
      },
    );
  }
  const required = predecessors.map(({ key, runId }) => {
    const candidates = version.filter((item) => item.nodeKey === key);
    const latest = candidates.sort((a, b) => b.round - a.round)[0];
    if (!latest || (candidates.length > 1 && !runId) || (runId && latest.runId !== runId))
      conflict();
    return latest;
  });
  if (required.length) {
    const ids = required.map((item) => item.ticketId);
    await tx.$queryRaw`SELECT id FROM tickets WHERE "spaceId" = ${spaceId}
          AND "boardId" = ${boardId} AND id = ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  }
  assertDispatchStillTimely(due);
  const assignment = await assign(tx, deps, scope, {
    boardId,
    sourceKey,
    botId,
    title,
    description,
  });
  const { ticketId } = assignment;
  await changeTicketLink(tx, boardId, spaceId, {
    ticketId,
    targetId: rootTicketId,
    direction: "parent",
  });
  for (const latest of required) {
    const predecessor = await tx.ticket.findFirst({
      where: {
        id: latest.ticketId,
        boardId,
        spaceId,
        createdByUserId: userId,
        assigneeBotId: latest.botId,
        archivedAt: null,
        triagePending: false,
        AND: {
          OR: [{ triageSnoozedUntil: null }, { triageSnoozedUntil: { lte: new Date() } }],
        },
        status: { in: ["todo", "doing", "review", "done"] },
        OR: [
          { statusRow: null },
          {
            statusRow: {
              category: { in: ["unstarted", "backlog", "started", "completed"] },
              archivedAt: null,
            },
          },
        ],
        outgoingLinks: { some: { boardId, kind: "parent", toTicketId: rootTicketId } },
        ticketThreads: {
          some: {
            id: latest.threadId,
            ...scope,
            runs: {
              some: {
                ...scope,
                id: latest.runId,
                taskId: latest.taskId,
                botId: latest.botId,
                status: "completed",
                trigger: "tickets",
              },
            },
          },
        },
      },
      select: { id: true },
    });
    if (!predecessor)
      throw new ClientError(
        "CONFLICT",
        "The accepted predecessor needs a matching completed ticket run.",
      );
    await changeTicketLink(tx, boardId, spaceId, {
      ticketId,
      targetId: predecessor.id,
      direction: "blockedBy",
    });
  }
  const actor = { type: "user", id: userId } as const;
  const metadata = {
    ...assignment,
    rootTicketId,
    nodeKey,
    planVersion,
    round,
    fingerprint,
    planHash,
  };
  await recordTicketEvent(tx, {
    spaceId,
    ticketId,
    actor,
    kind: "linked",
    metadata: {
      direction: "parent",
      targetId: rootTicketId,
      nodeKey,
      planVersion,
      round,
      runId: assignment.runId,
    },
  });
  await recordTicketEvent(tx, {
    spaceId,
    ticketId: rootTicketId,
    actor,
    kind: "linked",
    metadata: { ...metadata, direction: "child", targetId: ticketId },
  });
  assertDispatchStillTimely(due);
  return { created: true, ...assignment };
}
