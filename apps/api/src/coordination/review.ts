import { createHash } from "node:crypto";
import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { ReviewCoordination } from "@rakazo/contracts";
import { MessageBlock, RunStatus } from "@rakazo/contracts";
import type {
  CoordinationDeliveryInput,
  CoordinationEvidence,
  CoordinationNode,
  CoordinationPlan,
  CoordinationState,
  CoordinationValue,
} from "@rakazo/core";
import {
  ClientError,
  coordinationOutputVersion,
  evaluateCoordinationPlan,
  validateCoordinationEvidence,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "@rakazo/db";
import { readMessageBlocks } from "@rakazo/db";
import { inspectArtifactEvidence } from "./artifact-evidence.js";
import { commentEvidence } from "./comment-evidence.js";
import type { Progress, Scope } from "./execution.js";
import { factState } from "./facts.js";
import { assessRunTimeout, currentAssignments } from "./shared-execution.js";

type Assignment = Progress["assignments"][number];
type Source = { id: string; blocks: unknown };
function messageEvidence(row: Source, runId: string) {
  const { intact, blocks } = readMessageBlocks(row);
  if (!intact || !blocks.every((block) => MessageBlock.safeParse(block).success)) return;
  const text = blocks
    .flatMap((block) => (block.kind === "text" && !block.peerInline ? [block.text] : []))
    .join("\n")
    .trim();
  if (!text || text.length > 64000) return;
  const version = createHash("sha256")
    .update(stableJsonValue([runId, row.id, row.blocks]))
    .digest("hex");
  return { version, text };
}

// Quantitative checks consume only the actual output. A reviewer cannot supply a different value.
function fieldsOf(node: CoordinationNode, text: string) {
  if (!node.fields?.length) return;
  const json = text.match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i)?.[1] ?? text;
  let record: unknown;
  try {
    record = JSON.parse(json);
  } catch {
    return;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return;
  const entries = new Map(Object.entries(record));
  const fields: Record<string, CoordinationValue> = {};
  for (const { key, type } of node.fields) {
    const value = entries.get(key);
    if (
      typeof value === type &&
      (typeof value === "number" || typeof value === "string" || typeof value === "boolean")
    )
      fields[key] = value;
  }
  return fields;
}

function verifiedEvidence(
  node: CoordinationNode,
  item: Assignment,
  userId: string,
  ref: string,
  evidence: { version: string; text: string },
) {
  return {
    output: node.output,
    ref,
    version: evidence.version,
    fields: fieldsOf(node, evidence.text),
    authorId: item.botId,
    review: { reviewerId: userId, decision: "accepted", version: evidence.version },
  } satisfies CoordinationEvidence;
}

export async function inspectAssignments(
  tx: Prisma.TransactionClient,
  scope: Scope,
  plan: CoordinationPlan,
  log: Progress,
  rootTicketId: string | null,
  artifacts: ArtifactStore,
  lock = false,
) {
  // Historical rounds remain in the log. A late callback cannot provide evidence for a successor.
  const current = currentAssignments(log);
  const runIds = current.map((a) => a.runId);
  const ticketIds = current.map((a) => a.ticketId);
  if (lock && runIds.length) {
    await tx.$queryRaw`SELECT id FROM tickets WHERE "spaceId"=${scope.spaceId} AND id=ANY(${ticketIds}::text[]) ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM runs WHERE "spaceId"=${scope.spaceId} AND "userId"=${scope.userId}
       AND id=ANY(${runIds}::text[]) ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM messages WHERE "runId"=ANY(${runIds}::text[]) AND role='bot' ORDER BY id FOR SHARE`;
  }
  const runs = await tx.run.findMany({
    where: {
      ...scope,
      id: { in: runIds },
      trigger: "tickets",
      thread: { ...scope, memberUserId: null, groupId: null },
    },
    select: {
      id: true,
      status: true,
      leaseFence: true,
      startedAt: true,
      createdAt: true,
      leaseExpiresAt: true,
      taskId: true,
      threadId: true,
      botId: true,
      bot: { select: { name: true, maxRunMinutes: true, queueTimeoutHours: true } },
      thread: {
        select: {
          ticketId: true,
          ticket: {
            select: {
              spaceId: true,
              assigneeBotId: true,
              archivedAt: true,
              triagePending: true,
              status: true,
              statusRow: { select: { category: true, archivedAt: true } },
              triageSnoozedUntil: true,
              outgoingLinks: { where: { kind: "parent" }, select: { toTicketId: true } },
            },
          },
        },
      },
    },
  });
  const comments = await commentEvidence(
    tx,
    scope,
    runs.filter((r) => r.status === "completed"),
    lock,
  );
  const messages = await tx.message.findMany({
    where: {
      runId: { in: runs.filter((r) => r.status === "completed").map((r) => r.id) },
      role: "bot",
      authorUserId: null,
      thread: { ...scope, memberUserId: null, groupId: null },
    },
    orderBy: [{ seq: "desc" }, { id: "desc" }],
    select: { id: true, threadId: true, botId: true, runId: true, blocks: true },
  });
  const nodes: NonNullable<CoordinationState["nodes"]> = {};
  const evidenceByNode = new Map<string, CoordinationEvidence>();
  // Hash one assignment at a time to bound peak memory for large files.
  const assignments = [];
  const sources = new Map<string, CoordinationDeliveryInput["sources"][number]>();
  const stoppedByNode = new Map<string, NonNullable<Assignment["stopped"]>>();
  const now = Date.now();
  const deadline = log.retryPolicy?.deadline ? new Date(log.retryPolicy.deadline) : undefined;
  for (const item of current) {
    const { nodeKey, round, ticketId, ref } = item;
    const run = runs.find(
      (r) =>
        r.id === item.runId &&
        r.threadId === item.threadId &&
        r.taskId === item.taskId &&
        r.botId === item.botId &&
        r.thread.ticketId === ticketId,
    );
    const rawStatus = run ? RunStatus.parse(run.status) : null;
    // Once this round has been explicitly stopped or canceled, a late completion cannot revive it.
    const status =
      item.stopped && rawStatus && rawStatus !== "failed" ? ("cancelled" as const) : rawStatus;
    if (item.stopped) stoppedByNode.set(nodeKey, item.stopped);
    const timeout =
      !item.stopped && run
        ? assessRunTimeout(
            {
              status: run.status,
              startedAt: run.startedAt,
              createdAt: run.createdAt,
              maxRunMinutes: run.bot?.maxRunMinutes,
              queueTimeoutHours: run.bot?.queueTimeoutHours,
            },
            now,
            { deadline },
          )
        : { timedOut: false as const };
    const node = plan.nodes.find((n) => n.key === nodeKey);
    const eligible =
      !item.stopped &&
      status === "completed" &&
      run?.thread.ticket?.spaceId === scope.spaceId &&
      run.thread.ticket.assigneeBotId === item.botId &&
      !run.thread.ticket.archivedAt &&
      !run.thread.ticket.triagePending &&
      (!run.thread.ticket.triageSnoozedUntil ||
        run.thread.ticket.triageSnoozedUntil <= new Date()) &&
      (!run.thread.ticket.statusRow ||
        (!run.thread.ticket.statusRow.archivedAt &&
          ["backlog", "unstarted", "started", "completed"].includes(
            run.thread.ticket.statusRow.category,
          ))) &&
      run.thread.ticket.outgoingLinks.some((edge) => edge.toTicketId === rootTicketId) &&
      ["todo", "doing", "done"].includes(run.thread.ticket.status);
    const comment = eligible ? comments.get(item.runId) : undefined;
    const message =
      eligible && comment === undefined
        ? messages.find(
            (m) => m.runId === item.runId && m.threadId === item.threadId && m.botId === item.botId,
          )
        : undefined;
    const report = comment
      ? { text: comment.text, version: comment.version }
      : message
        ? messageEvidence(message, item.runId)
        : undefined;
    const files =
      eligible && comment !== null
        ? await inspectArtifactEvidence(tx, artifacts, scope, item, lock)
        : [];
    const messageRef = comment
      ? `comment:${comment.id}`
      : message && report
        ? `message:${message.id}`
        : undefined;
    const source = {
      nodeKey,
      round,
      runId: item.runId,
      files,
      ...(report && messageRef ? { message: { ref: messageRef, version: report.version } } : {}),
    };
    const version = await coordinationOutputVersion(source);
    const sourceRef = messageRef ?? files?.[0]?.ref;
    const evidence =
      !version || !files
        ? undefined
        : {
            text: report?.text ?? files.map((file) => file.summary).join("\n"),
            version,
            ...(files.length
              ? {
                  files: files.map(({ ref, name, fileVersion, size, sha256 }) => ({
                    artifactId: ref.slice("artifact:".length),
                    botId: item.botId,
                    name,
                    fileVersion,
                    size,
                    sha256,
                  })),
                }
              : {}),
          };
    const verified =
      sourceRef && node && evidence
        ? verifiedEvidence(node, item, scope.userId, sourceRef, evidence)
        : undefined;
    if (verified) {
      evidenceByNode.set(nodeKey, verified);
      sources.set(nodeKey, source);
    } else {
      sources.delete(nodeKey);
      evidenceByNode.delete(nodeKey);
    }
    const review =
      item.review &&
      (verified?.version === item.review.version ? item.review.decision : ("stale" as const));
    nodes[nodeKey] = {
      status:
        review === "stale"
          ? "blocked"
          : (review ??
            (!status
              ? "blocked"
              : status === "completed"
                ? "review"
                : status === "cancelled"
                  ? "canceled"
                  : status === "failed"
                    ? "failed"
                    : "running")),
      inputVersions: item.inputVersions,
      ...(review === "accepted" && verified
        ? {
            evidence: verified,
            expectedVersion: item.review?.version,
          }
        : {}),
    };
    assignments.push({
      nodeKey,
      round,
      ticketId,
      ref,
      botId: item.botId,
      runId: item.runId,
      botName: run?.bot.name ?? null,
      status,
      ...(timeout.timedOut ? { timedOut: timeout.reason } : {}),
      ...(item.stopped ? { stopped: { reason: item.stopped.reason, at: item.stopped.at } } : {}),
      evidence,
      ...(files === null ? { filesInvalid: true } : {}),
      review,
    });
  }
  return {
    ...factState(plan, log),
    nodes,
    assignments,
    evidenceByNode,
    sources: [...sources.values()],
    stoppedByNode,
  };
}

export async function recordReview(
  tx: Prisma.TransactionClient,
  scope: Scope,
  plan: CoordinationPlan,
  log: Progress,
  rootTicketId: string,
  input: ReviewCoordination,
  artifacts: ArtifactStore,
) {
  const item = currentAssignments(log).find((a) => a.nodeKey === input.nodeKey);
  const { nodes, facts, evidenceByNode } = await inspectAssignments(
    tx,
    scope,
    plan,
    log,
    rootTicketId,
    artifacts,
    true,
  );
  const evidence = evidenceByNode.get(input.nodeKey);
  if (
    !item ||
    item.stopped ||
    item.review ||
    item.round !== input.round ||
    !evidence ||
    evidence.version !== input.version ||
    nodes[input.nodeKey]?.status !== "review"
  )
    throw new ClientError("CONFLICT", "Reload the current completed output before reviewing it.");
  if (input.decision === "accepted") {
    const issues = validateCoordinationEvidence(plan, input.nodeKey, evidence, { nodes, facts });
    if (issues.length)
      throw new ClientError(
        "UNPROCESSABLE_CONTENT",
        issues[0]!.message,
        "COORDINATION_REVIEW_FAILED",
        { details: { issues } },
      );
    const updated = {
      ...nodes,
      [input.nodeKey]: { ...nodes[input.nodeKey], status: "accepted" as const, evidence },
    };
    if (
      evaluateCoordinationPlan(plan, { nodes: updated, facts }).decisions[input.nodeKey]?.status !==
      "accepted"
    )
      throw new ClientError("CONFLICT", "Review the current dependencies first.");
  }
  item.review = { decision: input.decision, version: input.version };
}
