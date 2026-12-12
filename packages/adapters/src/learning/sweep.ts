import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  LIVE_ORGANIZATION,
  organizationRole,
  runAsTenant,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { backfillLearning, captureLearningChanges, learningPageSize } from "./capture.js";
import type { Partition } from "./capture-fragments.js";

const batch = 8;
const sources = [
  ["conversations", "conversation"],
  ["documents", "document"],
  ["memories", "memory"],
] as const;

// policy.enable writes this receipt in the policy transaction. Losing the receipt or
// its signer's authority must never silently delegate the job to a different manager.
async function scheduler(
  prisma: PrismaClient,
  {
    spaceId,
    organizationId,
    revision,
  }: { spaceId: string; organizationId: string; revision: number },
) {
  const receipts = await prisma.auditEvent.findMany({
    where: {
      spaceId,
      organizationId,
      action: "learning.enabled",
      outcome: "success",
      targetType: "space",
      targetId: spaceId,
      actorType: "user",
      metadata: { path: ["revision"], equals: revision },
    },
    select: { id: true, actorId: true },
    take: 2,
  });
  const receipt = receipts[0];
  if (receipts.length !== 1 || !receipt?.actorId) throw new IsolationError();
  const userId = receipt.actorId;
  const membership = await prisma.spaceMember.findFirst({
    where: { spaceId, organizationId, userId, member: { user: { deactivatedAt: null } } },
    select: { member: { select: { role: true } } },
  });
  if (!membership || organizationRole(membership.member.role) === "member")
    throw new IsolationError();
  return { userId, auditId: receipt.id };
}

/** Construct once per scheduler. The scan position is a fairness hint only. Durable
 * per-source progress and concurrent claim checks belong to capture.ts. */
export function learningCaptureSweep(prisma: PrismaClient) {
  let after: string | undefined;
  return async (signal: AbortSignal): Promise<void> => {
    const context = currentDbContext();
    if (context?.kind !== "system" || !context.reason.trim()) throw new IsolationError();
    if (signal.aborted) return;
    const policies = await prisma.learningPolicy.findMany({
      where: {
        enabled: true,
        ...(after ? { spaceId: { gt: after } } : {}),
        space: { pausedAt: null, deletingAt: null, organization: LIVE_ORGANIZATION },
        connection: { isNot: null },
        OR: [{ conversations: true }, { documents: true }, { memories: true }],
      },
      select: {
        spaceId: true,
        organizationId: true,
        revision: true,
        connectionId: true,
        recipientOrgId: true,
        conversations: true,
        documents: true,
        memories: true,
      },
      orderBy: { spaceId: "asc" },
      take: batch + 1,
    });
    // Give every selected partition its live page before starting any history scan.
    const history: (() => Promise<void>)[] = [];
    for (const policy of policies.slice(0, batch)) {
      if (signal.aborted) return;
      const { spaceId, revision, connectionId } = policy;
      const trace = { "space.id": spaceId, "learning.revision": revision };
      let actor: Awaited<ReturnType<typeof scheduler>>;
      try {
        if (!connectionId || policy.recipientOrgId !== policy.organizationId)
          throw new IsolationError();
        actor = await scheduler(prisma, policy);
      } catch (error) {
        getLogger().warn("learning sweep skipped policy", {
          ...trace,
          reason: error instanceof IsolationError ? "no_authorized_actor" : "lookup_failed",
        });
        after = spaceId;
        continue;
      }
      for (const [flag, kind] of sources) {
        if (signal.aborted) return;
        if (!policy[flag]) continue;
        const partition: Partition = { revision, connectionId, kind };
        const source = { ...trace, "audit.id": actor.auditId, "learning.kind": kind };
        const tenant = { spaceId, userId: actor.userId };
        const report = (stage: string, error: unknown) =>
          getLogger().warn("learning capture skipped source", {
            ...source,
            stage,
            reason: error instanceof IsolationError ? "denied" : "capture_failed",
          });
        let remaining = learningPageSize;
        try {
          const { processed } = await runAsTenant(tenant, () =>
            captureLearningChanges(prisma, partition),
          );
          remaining -= processed;
          if (processed) getLogger().info("learning capture advanced", { ...source, processed });
        } catch (error) {
          report("changes", error);
          if (error instanceof IsolationError) continue;
          remaining = 0;
        }

        history.push(async () => {
          try {
            const { registered } = await runAsTenant(tenant, () =>
              backfillLearning(prisma, partition),
            );
            if (!registered) return;
            getLogger().info("learning capture advanced", { ...source, registered });
          } catch (error) {
            report("history", error);
            return;
          }
          // Newly registered work can use the remaining page budget in this pass.
          if (signal.aborted || !remaining) return;
          try {
            const { processed } = await runAsTenant(tenant, () =>
              captureLearningChanges(prisma, partition, remaining),
            );
            if (processed) getLogger().info("learning capture advanced", { ...source, processed });
          } catch (error) {
            report("changes", error);
          }
        });
      }
      after = spaceId;
    }
    if (policies.length <= batch) after = undefined;
    for (const resume of history) {
      if (signal.aborted) return;
      await resume();
    }
  };
}
