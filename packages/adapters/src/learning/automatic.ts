import type { PrismaClient } from "@rakazo/db";
import { withTransactionRetry } from "@rakazo/db";
import { compileLearningAssets } from "./asset-store.js";
import type { Partition } from "./capture-fragments.js";
import { withLearningCompilationClaim } from "./compilation-queue.js";
import type { CompilationDependencies } from "./preview-compilation.js";

/** Process one ordered prefix. Never hold a database transaction across a model request. */
export function runAutomaticCompilation(
  { prisma, execute }: CompilationDependencies & { prisma: PrismaClient },
  expected: Partition,
  signal: AbortSignal,
) {
  const partition = { ...expected };
  return withLearningCompilationClaim(prisma, partition, { limit: 20, signal }, async (claim) => {
    if (!claim.linkIds.length) {
      // Tombstones and expired changes have no payload to send.
      await withTransactionRetry(() =>
        prisma.$transaction(claim.finish, { isolationLevel: "RepeatableRead" }),
      );
      return { status: "empty" as const, created: 0, unchanged: 0, supplemented: 0, restricted: 0 };
    }
    return compileLearningAssets(
      { prisma, execute, beforeDispatch: claim.check },
      partition,
      claim.linkIds,
      "space",
      claim.signal,
      claim.finish,
    );
  });
}
