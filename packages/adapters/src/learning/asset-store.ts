import { createHash } from "node:crypto";
import type { LearningCandidate } from "@rakazo/core";
import { ClientError, decideRevision } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { buildLearningEdition } from "./asset-edition.js";
import type { Partition } from "./capture-fragments.js";
import type { Checked, CompilationDependencies } from "./preview-compilation.js";
import { checkedCompilation } from "./preview-compilation.js";
import { digest } from "./source-fragments.js";

type Tx = Prisma.TransactionClient;
type Audience = "space" | "organization";
const compilerVersion = "learning-v1";

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function scope({ actor: { spaceId, organizationId } }: Checked) {
  return { spaceId, organizationId };
}

// The extractor never sees unrelated draft text. Pin only the head numbers before
// execution, then compare an exact topic match inside the source-locked transaction.
async function heads(tx: Tx, batch: Checked) {
  const rows = await tx.learningAsset.findMany({
    where: scope(batch),
    select: { topicDigest: true, version: true },
  });
  return new Map(rows.map((row) => [row.topicDigest, row.version]));
}

function manifest(batch: Checked, candidate: LearningCandidate) {
  const byFragment = new Map(batch.links.map((link) => [link.fragmentId, link.id]));
  if (byFragment.size !== batch.links.length) throw new IsolationError();
  const rows = new Map<string, { sourceId: string; role: string }>();
  function add(ids: string[], role: string) {
    for (const id of ids) {
      const sourceId = byFragment.get(id);
      if (!sourceId) throw new IsolationError();
      rows.set(`${sourceId}:${role}`, { sourceId, role });
    }
  }
  add(candidate.sourceIds, "support");
  add(candidate.conflictIds, "conflict");
  for (const example of candidate.counterexamples) add(example.sourceIds, "counterexample");
  return { rows: [...rows.values()], evidenceDigest: hash([...rows.keys()].sort().join(",")) };
}

function changed(): never {
  throw new ClientError("CONFLICT", "Recompile against the current learning revision.");
}

async function storeCandidate(
  tx: Tx,
  batch: Checked,
  initial: Map<string, number>,
  proposal: LearningCandidate,
  audience: Audience,
) {
  const { kind, topicKey, status, validFrom, validUntil } = proposal;
  const policyRevision = batch.revision;
  const tenant = scope(batch);
  const authorUserId = batch.actor.userId;
  const topicDigest = digest(tenant, policyRevision, kind, topicKey);
  const identity = { ...tenant, kind, topicDigest };
  const { rows, evidenceDigest } = manifest(batch, proposal);
  const edition = buildLearningEdition(proposal);
  const contentDigest = hash(edition);
  const permissionDigest = digest(
    tenant,
    policyRevision,
    batch.connectionId,
    audience,
    [...proposal.dependencyIds].sort(),
    proposal.contract,
  );
  const signed = { contentDigest, permissionDigest, evidenceDigest };
  // A second writer can discover the same topic while the model is running.
  // createMany avoids an upsert UPDATE on an immutable, trigger-versioned asset.
  await tx.learningAsset.createMany({
    data: [{ ...identity, ownerUserId: authorUserId }],
    skipDuplicates: true,
  });
  const asset = await tx.learningAsset.findFirstOrThrow({
    where: identity,
    select: { id: true, version: true },
  });
  const assetId = asset.id;
  const version = asset.version + 1;
  const parent = asset.version
    ? await tx.learningAssetRevision.findFirst({
        where: { ...tenant, assetId, version: asset.version, policyRevision },
        select: {
          id: true,
          content: true,
          status: true,
          permissionDigest: true,
          contentDigest: true,
          evidenceDigest: true,
          authorUserId: true,
          review: { select: { decision: true } },
        },
      })
    : null;
  let baseRevisionId = parent?.id ?? null;
  if (asset.version && !parent) {
    // The old source is no longer readable. Start from fresh evidence and
    // preserve the chain without looking up any fields on the hidden revision.
    const [head] = await tx.$queryRaw<{ id: string | null }[]>`
      SELECT public.learning_parent(${assetId}, ${asset.version}::integer, ${policyRevision}::integer) AS id`;
    if (!head?.id) changed();
    baseRevisionId = head.id;
  }
  const candidate = { ...proposal, baseRevisionId };
  if (
    parent &&
    parent.contentDigest === contentDigest &&
    parent.permissionDigest === permissionDigest &&
    parent.evidenceDigest === evidenceDigest &&
    parent.status === status
  )
    return "unchanged";
  if (
    (initial.get(topicDigest) ?? 0) !== asset.version ||
    (proposal.baseRevisionId && proposal.baseRevisionId !== parent?.id)
  )
    changed();
  if (parent && parent.permissionDigest === permissionDigest && parent.status === status) {
    const decision = decideRevision(candidate, {
      revisionId: parent.id,
      candidate: JSON.parse(parent.content),
      state: parent.review && parent.review.decision !== "approve" ? "rejected" : "draft",
    });
    if (decision.action === "skip") return "unchanged";
    if (decision.action === "evidence") {
      if (parent.authorUserId !== authorUserId) changed();
      const additions = batch.links.filter((link) =>
        decision.addedSourceIds.includes(link.fragmentId),
      );
      const attached = await tx.learningAssetEvidence.createMany({
        data: additions.map(({ id: sourceId }) => ({
          ...tenant,
          policyRevision,
          revisionId: parent.id,
          sourceId,
          role: "supplement",
        })),
        skipDuplicates: true,
      });
      return attached.count ? "supplemented" : "unchanged";
    }
  }
  // A replay of a superseded result must never roll the topic back.
  if (
    parent &&
    (await tx.learningAssetRevision.findFirst({
      where: { ...tenant, assetId, policyRevision, compilerVersion, ...signed },
      select: { id: true },
    }))
  )
    return "unchanged";
  const { id: revisionId } = await tx.learningAssetRevision.create({
    data: {
      ...tenant,
      assetId,
      version,
      parentRevisionId: candidate.baseRevisionId,
      authorUserId,
      policyRevision,
      compilerVersion,
      status,
      content: JSON.stringify(candidate),
      ...signed,
      audience,
      validFrom: validFrom ? new Date(validFrom) : null,
      validUntil: validUntil ? new Date(validUntil) : null,
    },
    select: { id: true },
  });
  await tx.learningAssetEvidence.createMany({
    data: rows.map((row) => ({ ...tenant, revisionId, policyRevision, ...row })),
  });
  if (candidate.dependencyIds.length)
    await tx.learningAssetDependency.createMany({
      data: candidate.dependencyIds.map((dependencyId) => ({
        ...tenant,
        revisionId,
        dependencyId,
      })),
    });
  await tx.learningAssetEdition.create({
    data: { ...tenant, revisionId, kind, content: edition, contentDigest },
    select: { id: true },
  });
  return "created";
}

/** Internal execution only. Never accept candidate text, authors or evidence from a client. */
export function compileLearningAssets(
  deps: CompilationDependencies,
  partition: Partition,
  linkIds: readonly string[],
  audience: Audience,
  signal?: AbortSignal,
  acknowledge?: (tx: Tx) => Promise<void>,
) {
  return checkedCompilation(
    deps,
    partition,
    linkIds,
    signal,
    heads,
    async (tx, batch, initial, result, summary) => {
      // A temporary provider failure or an unparseable response is not an empty batch.
      if (acknowledge && (summary.status === "pending_extraction" || summary.status === "invalid"))
        throw new ClientError("SERVICE_UNAVAILABLE", "Learning extraction did not complete.");
      const counts = { created: 0, unchanged: 0, supplemented: 0, restricted: 0 };
      for (const candidate of result.candidates) {
        try {
          const outcome = await storeCandidate(tx, batch, initial, candidate, audience);
          counts[outcome]++;
        } catch (error) {
          if (!(error instanceof ClientError && error.code === "UNSAFE_LEARNING_EDITION"))
            throw error;
          counts.restricted++;
        }
      }
      await acknowledge?.(tx);
      return { status: summary.status, ...counts };
    },
  );
}
