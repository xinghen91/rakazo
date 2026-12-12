import { createHash } from "node:crypto";
import type { Prisma } from "@rakazo/db";
import { z } from "zod";
import type { Scope } from "./execution.js";

const receipt = z.object({
  commentId: z.string(),
  runId: z.string(),
  fence: z.number().int(),
  bodyHash: z.string(),
});
type Completed = {
  id: string;
  botId: string;
  leaseFence: number;
  thread: { ticketId: string | null };
};

export async function commentEvidence(
  tx: Prisma.TransactionClient,
  scope: Scope,
  runs: Completed[],
  lock: boolean,
) {
  const evidence = new Map<string, { id: string; text: string; version: string } | null>();
  if (!runs.length) return evidence;
  const events = await tx.ticketEvent.findMany({
    where: {
      spaceId: scope.spaceId,
      ticketId: { in: runs.flatMap((r) => (r.thread.ticketId ? [r.thread.ticketId] : [])) },
      kind: "commented",
      actorType: "bot",
    },
    select: { ticketId: true, actorId: true, metadata: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const latest = new Map<string, z.infer<typeof receipt>>();
  for (const event of events) {
    const parsed = receipt.safeParse(event.metadata);
    if (!parsed.success) continue;
    const { runId, fence } = parsed.data;
    if (latest.has(runId)) continue;
    const run = runs.find((r) => r.id === runId);
    if (
      !run ||
      run.leaseFence !== fence ||
      run.thread.ticketId !== event.ticketId ||
      run.botId !== event.actorId
    )
      continue;
    latest.set(runId, parsed.data);
  }
  if (!latest.size) return evidence;
  const ids = Array.from(latest.values(), (r) => r.commentId);
  if (lock)
    await tx.$queryRaw`SELECT id FROM ticket_comments WHERE "spaceId"=${scope.spaceId} AND id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
  const comments = await tx.ticketComment.findMany({
    where: { spaceId: scope.spaceId, id: { in: ids }, authorUserId: scope.userId },
    select: { id: true, authorBotId: true, ticketId: true, body: true, updatedAt: true },
  });
  for (const [runId, { commentId, bodyHash, fence }] of latest) {
    // A missing or changed final comment must never fall back to a progress update.
    evidence.set(runId, null);
    const run = runs.find((r) => r.id === runId)!;
    const comment = comments.find(
      (c) =>
        c.id === commentId && c.authorBotId === run.botId && c.ticketId === run.thread.ticketId,
    );
    if (
      !comment?.body.trim() ||
      createHash("sha256").update(comment.body).digest("hex") !== bodyHash
    )
      continue;
    const version = createHash("sha256")
      .update(JSON.stringify([runId, fence, commentId, bodyHash, comment.updatedAt]))
      .digest("hex");
    evidence.set(runId, { id: commentId, text: comment.body, version });
  }
  return evidence;
}
