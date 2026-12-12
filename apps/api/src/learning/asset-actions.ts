import { createHash } from "node:crypto";
import type { Partition } from "@rakazo/adapters/learning";
import { buildLearningEdition, checkLearningLinks } from "@rakazo/adapters/learning";
import type { Actor } from "@rakazo/contracts";
import { Id } from "@rakazo/contracts";
import type { LearningCandidate } from "@rakazo/core";
import { ClientError, parseLearningResponse } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockManagedOrganization,
  TransactionConflictError,
  withTransactionRetry,
} from "@rakazo/db";
import * as z from "zod";

const id = Id.max(256).refine((value) => value.trim() === value);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const submitSchema = z.strictObject({
  revisionId: id,
  expectedVersion: z.int32().positive(),
  expectedManifestVersion: z.int32().nonnegative(),
  contentDigest: digest,
  evidenceDigest: digest,
  permissionDigest: digest,
  audience: z.enum(["space", "organization"]),
  requestId: Id.max(128).refine((value) => value === value.trim()),
  confirmed: z.literal(true),
});
const reviewSchema = submitSchema
  .extend({
    decision: z.enum(["approve", "reject", "request_evidence"]),
    reason: Id.max(2000).refine((text) => !!text.trim()),
    redistributionConfirmed: z.boolean(),
  })
  .refine(
    (input) =>
      input.redistributionConfirmed ===
      (input.decision === "approve" && input.audience === "organization"),
  );
const publishSchema = submitSchema.extend({ reviewId: id });
const withdrawSchema = submitSchema.extend({ publicationId: id });
type Write = z.infer<typeof submitSchema>;

type Tx = Prisma.TransactionClient;
type User = Pick<Actor, "spaceId" | "userId">;
type Scope = { spaceId: string; organizationId: string };

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function conflict(): never {
  throw new ClientError("CONFLICT", "Review the current asset revision and its permissions.");
}

function requireTenant({ spaceId, userId }: User) {
  const current = currentDbContext();
  if (
    !spaceId ||
    !userId ||
    current?.kind !== "tenant" ||
    current.spaceId !== spaceId ||
    current.userId !== userId
  )
    throw new IsolationError();
}

async function manager(tx: Tx, actor: User): Promise<Scope> {
  requireTenant(actor);
  const { spaceId, userId } = actor;
  const organizationId = await lockManagedOrganization(tx, actor);
  if (!organizationId) throw new IsolationError();
  const [active] = await tx.$queryRaw<{ id: string }[]>`
    SELECT sm.id FROM space_members sm JOIN spaces s ON s.id=sm."spaceId"
    JOIN "user" u ON u.id=sm."userId"
    WHERE s.id=${spaceId} AND sm."userId"=${userId} AND s."organizationId"=${organizationId}
      AND sm."organizationId"=${organizationId} AND s."pausedAt" IS NULL
      AND s."deletingAt" IS NULL AND u."deactivatedAt" IS NULL FOR SHARE OF s, sm, u`;
  if (!active) throw new IsolationError();
  return { organizationId, spaceId };
}

function readCandidate(content: string): LearningCandidate {
  let decoded: LearningCandidate;
  try {
    decoded = JSON.parse(content);
  } catch {
    conflict();
  }
  if (!decoded || typeof decoded !== "object") conflict();
  const { independentCases, requiresReview, status, contract, ...proposal } = decoded;
  const { proposals } = parseLearningResponse({ candidates: [proposal] });
  const candidate = proposals[0]?.proposal;
  if (
    !candidate ||
    requiresReview !== true ||
    !Number.isSafeInteger(independentCases) ||
    independentCases < 1 ||
    !["draft", "needs_evidence", "conflict", "requirement"].includes(status) ||
    (candidate.kind === "mcp" && candidate.body.contractId
      ? contract?.approved !== true || contract.id !== candidate.body.contractId
      : contract !== null)
  )
    conflict();
  return { ...candidate, independentCases, requiresReview, status, contract };
}

type Evidence = {
  sourceId: string;
  role: string;
  source: { changeId: string; fragmentId: string; change: { kind: string } };
};

async function verifyEvidence(
  tx: Tx,
  scope: Scope,
  candidate: LearningCandidate,
  revision: { policyRevision: number; evidenceDigest: string; evidence: Evidence[] },
) {
  const { policyRevision, evidenceDigest, evidence } = revision;
  const policy = await tx.learningPolicy.findFirst({
    where: {
      ...scope,
      revision: policyRevision,
      enabled: true,
      recipientOrgId: scope.organizationId,
    },
    select: { connectionId: true },
  });
  if (!policy?.connectionId) throw new IsolationError();
  // Same byte order and encoding as learning_evidence_live. Missing RLS rows invalidate the set.
  const keys = evidence.map(({ sourceId, role }) => `${sourceId}:${role}`);
  if (!keys.length || hash(keys.sort().join(",")) !== evidenceDigest) throw new IsolationError();
  const required = new Set([
    ...candidate.sourceIds.map((id) => `${id}:support`),
    ...candidate.conflictIds.map((id) => `${id}:conflict`),
    ...candidate.counterexamples.flatMap((example) =>
      example.sourceIds.map((id) => `${id}:counterexample`),
    ),
  ]);
  const groups = new Map<Partition["kind"], Set<string>>();
  for (const { role, source } of evidence) {
    const { kind } = source.change;
    if (kind !== "conversation" && kind !== "document" && kind !== "memory")
      throw new IsolationError();
    if (!required.delete(`${source.fragmentId}:${role}`)) throw new IsolationError();
    const group = groups.get(kind) ?? new Set<string>();
    group.add(source.changeId);
    groups.set(kind, group);
  }
  if (required.size) throw new IsolationError();
  const privateIds = new Set<string>();
  const checkedLinks = new Map<string, string>();
  for (const [kind, changes] of groups) {
    // An edition can cite one paragraph. Reauthorize all siblings of that occurrence,
    // but do not add the uncited paragraphs to the frozen evidence digest.
    const changeIds = [...changes].sort();
    for (let offset = 0; offset < changeIds.length; offset += 100) {
      const batch = changeIds.slice(offset, offset + 100);
      const siblings = await tx.learningSource.findMany({
        where: {
          ...scope,
          policyRevision,
          changeId: { in: batch },
          change: {
            kind,
            processedAt: { not: null },
            invalidatedAt: null,
            expiresAt: { gt: new Date() },
          },
        },
        select: { id: true },
        orderBy: [{ changeId: "asc" }, { startOffset: "asc" }],
      });
      const checked = await checkLearningLinks(
        tx,
        { kind, revision: policyRevision, connectionId: policy.connectionId },
        siblings.map((link) => link.id),
      );
      for (const link of checked.links) {
        if (!changes.has(link.changeId)) throw new IsolationError();
        checkedLinks.set(link.id, link.fragmentId);
        privateIds.add(link.id);
        privateIds.add(link.changeId);
        privateIds.add(link.fragmentId);
      }
      for (const event of checked.events) {
        privateIds.add(
          event.kind === "conversation"
            ? event.messageId
            : event.kind === "document"
              ? event.itemId
              : event.documentId,
        );
      }
    }
  }
  if (evidence.some((row) => checkedLinks.get(row.sourceId) !== row.source.fragmentId))
    throw new IsolationError();
  return privateIds;
}

const select = {
  id: true,
  assetId: true,
  parentRevisionId: true,
  authorUserId: true,
  policyRevision: true,
  version: true,
  status: true,
  manifestVersion: true,
  content: true,
  contentDigest: true,
  evidenceDigest: true,
  permissionDigest: true,
  audience: true,
  validFrom: true,
  validUntil: true,
  submittedAt: true,
  asset: { select: { kind: true, version: true, ownerUserId: true } },
  edition: { select: { kind: true, content: true, contentDigest: true } },
  evidence: {
    where: { role: { not: "supplement" } },
    select: {
      role: true,
      sourceId: true,
      source: {
        select: {
          changeId: true,
          fragmentId: true,
          change: { select: { kind: true } },
        },
      },
    },
  },
  dependencies: { select: { dependencyId: true } },
  review: {
    select: {
      id: true,
      reviewerUserId: true,
      decision: true,
      decidedAt: true,
      requestId: true,
      redistributionConfirmed: true,
      contentDigest: true,
      evidenceDigest: true,
      permissionDigest: true,
      audience: true,
      publication: true,
    },
  },
} satisfies Prisma.LearningAssetRevisionSelect;
type Revision = Prisma.LearningAssetRevisionGetPayload<{ select: typeof select }>;
type Publication = Prisma.LearningPublicationGetPayload<object>;

function matches(
  row: Pick<Write, "contentDigest" | "evidenceDigest" | "permissionDigest"> & { audience: string },
  input: Write,
) {
  return (
    row.contentDigest === input.contentDigest &&
    row.evidenceDigest === input.evidenceDigest &&
    row.permissionDigest === input.permissionDigest &&
    row.audience === input.audience
  );
}
function checkVersion(
  row: Pick<
    Revision,
    | "version"
    | "manifestVersion"
    | "contentDigest"
    | "evidenceDigest"
    | "permissionDigest"
    | "audience"
  >,
  input: Write,
) {
  if (
    row.version !== input.expectedVersion ||
    row.manifestVersion !== input.expectedManifestVersion ||
    !matches(row, input)
  )
    conflict();
}

async function verifyRevision(tx: Tx, scope: Scope, revision: Revision, approve: boolean) {
  const { asset, edition, validFrom, validUntil, dependencies } = revision;
  if (
    !edition ||
    asset.kind !== edition.kind ||
    edition.contentDigest !== revision.contentDigest ||
    hash(edition.content) !== revision.contentDigest ||
    (validUntil && validUntil.getTime() <= Date.now())
  )
    conflict();
  const candidate = readCandidate(revision.content);
  if (
    candidate.kind !== asset.kind ||
    candidate.status !== revision.status ||
    candidate.baseRevisionId !== revision.parentRevisionId ||
    (candidate.validFrom ? Date.parse(candidate.validFrom) : undefined) !== validFrom?.getTime() ||
    (candidate.validUntil ? Date.parse(candidate.validUntil) : undefined) !==
      validUntil?.getTime() ||
    buildLearningEdition(candidate) !== edition.content
  )
    conflict();
  const required = new Set(candidate.dependencyIds);
  if (
    required.size !== dependencies.length ||
    dependencies.some((dep) => !required.delete(dep.dependencyId))
  )
    conflict();
  if (
    approve &&
    (candidate.status !== "draft" ||
      candidate.conflictIds.length ||
      (candidate.kind === "mcp" && !candidate.body.contractId))
  )
    conflict();
  const privateIds = await verifyEvidence(tx, scope, candidate, revision);
  for (const value of [
    scope.spaceId,
    scope.organizationId,
    revision.id,
    revision.assetId,
    revision.authorUserId,
    asset.ownerUserId,
    ...privateIds,
  ]) {
    if (
      edition.content.includes(JSON.stringify(value)) ||
      (value.length >= 8 && edition.content.includes(value))
    )
      conflict();
  }
}

function approved(revision: Revision) {
  const { review } = revision;
  if (
    !revision.submittedAt ||
    !review ||
    review.decision !== "approve" ||
    review.reviewerUserId === revision.authorUserId ||
    review.contentDigest !== revision.contentDigest ||
    review.evidenceDigest !== revision.evidenceDigest ||
    review.permissionDigest !== revision.permissionDigest ||
    review.audience !== revision.audience ||
    (revision.audience === "organization" && !review.redistributionConfirmed)
  )
    conflict();
  return review;
}

// Published dependencies are pinned versions. A newer draft does not invalidate a
// published dependency, but a withdrawal or a narrower audience does.
async function verifyDependencies(tx: Tx, scope: Scope, root: Revision) {
  const pending = new Set(root.dependencies.map((dep) => dep.dependencyId));
  for (const id of pending) {
    const row = await tx.learningAssetRevision.findFirst({ where: { ...scope, id }, select });
    if (!row || id === root.id || row.assetId === root.assetId) conflict();
    const { publication } = approved(row);
    if (
      !publication ||
      publication.withdrawnAt ||
      publication.audience !== row.audience ||
      (root.audience === "organization" && publication.audience !== "organization") ||
      (row.validFrom && row.validFrom.getTime() > Date.now())
    )
      conflict();
    await verifyRevision(tx, scope, row, true);
    for (const dependency of row.dependencies) pending.add(dependency.dependencyId);
  }
}

async function currentRevision(
  tx: Tx,
  scope: Scope,
  input: Write,
  approve: boolean,
  compareReason = false,
) {
  const row = await tx.learningAssetRevision.findFirst({
    where: { ...scope, id: input.revisionId },
    select: {
      ...select,
      review: { select: { ...select.review.select, reason: compareReason } },
    },
  });
  if (!row) throw new IsolationError();
  checkVersion(row, input);
  if (row.asset.version !== row.version) conflict();
  await verifyRevision(tx, scope, row, approve);
  if (approve) await verifyDependencies(tx, scope, row);
  return row;
}

function receipt(input: Write) {
  return {
    revisionId: input.revisionId,
    version: input.expectedVersion,
    manifestVersion: input.expectedManifestVersion,
  };
}
function published(input: Write, row: Publication) {
  return {
    ...receipt(input),
    publicationId: row.id,
    reviewId: row.reviewId,
    audience: input.audience,
    publishedAt: row.publishedAt.toISOString(),
  };
}

async function submit(tx: Tx, scope: Scope, userId: string, input: Write) {
  const row = await currentRevision(tx, scope, input, false);
  if (row.authorUserId !== userId) throw new IsolationError();
  // Submission is a single immutable transition. The schema stores no submit request key.
  const { submittedAt } = row.submittedAt
    ? row
    : await tx.learningAssetRevision.update({
        where: {
          ...scope,
          id: row.id,
          manifestVersion: row.manifestVersion,
          submittedAt: null,
          authorUserId: userId,
        },
        data: { submittedAt: new Date() },
        select: { submittedAt: true },
      });
  if (!submittedAt) conflict();
  return { ...receipt(input), submittedAt: submittedAt.toISOString() };
}

async function review(tx: Tx, scope: Scope, userId: string, input: z.infer<typeof reviewSchema>) {
  const row = await currentRevision(tx, scope, input, input.decision === "approve", true);
  if (!row.submittedAt) conflict();
  if (row.authorUserId === userId) throw new IsolationError();
  const {
    revisionId,
    decision,
    reason,
    redistributionConfirmed,
    requestId,
    contentDigest,
    evidenceDigest,
    permissionDigest,
    audience,
  } = input;
  const existing = row.review;
  if (
    existing &&
    (existing.requestId !== requestId ||
      existing.reviewerUserId !== userId ||
      existing.decision !== decision ||
      existing.reason !== reason ||
      existing.redistributionConfirmed !== redistributionConfirmed ||
      !matches(existing, input))
  )
    conflict();
  const saved =
    existing ??
    (await tx.learningAssetReview.create({
      data: {
        ...scope,
        revisionId,
        decision,
        reason,
        redistributionConfirmed,
        requestId,
        contentDigest,
        evidenceDigest,
        permissionDigest,
        audience,
        reviewerUserId: userId,
      },
      select: { id: true, decidedAt: true },
    }));
  return {
    ...receipt(input),
    reviewId: saved.id,
    decision,
    decidedAt: saved.decidedAt.toISOString(),
  };
}

async function publish(tx: Tx, scope: Scope, userId: string, input: z.infer<typeof publishSchema>) {
  const row = await currentRevision(tx, scope, input, true);
  const approval = approved(row);
  const { revisionId, reviewId, requestId, audience } = input;
  if (approval.id !== reviewId || (row.validFrom && row.validFrom.getTime() > Date.now()))
    conflict();
  const existing = approval.publication;
  if (
    existing &&
    (existing.withdrawnAt ||
      existing.requestId !== requestId ||
      existing.publisherUserId !== userId ||
      existing.audience !== audience)
  )
    conflict();
  const saved =
    existing ??
    (await tx.learningPublication.create({
      data: { ...scope, revisionId, reviewId, requestId, audience, publisherUserId: userId },
    }));
  return published(input, saved);
}

async function withdraw(
  tx: Tx,
  scope: Scope,
  userId: string,
  input: z.infer<typeof withdrawSchema>,
) {
  // The catalog must remain revocable after RLS has already hidden a deleted source.
  // Do not read sealed candidate material or require a live source to narrow access.
  const { revisionId, publicationId: id, audience, requestId } = input;
  const row = await tx.learningPublication.findFirst({
    where: { ...scope, id, revisionId, audience },
  });
  if (!row) throw new IsolationError();
  const snapshot = await tx.learningAssetRevision.findFirst({
    where: { ...scope, id: revisionId },
    select: {
      version: true,
      manifestVersion: true,
      contentDigest: true,
      evidenceDigest: true,
      permissionDigest: true,
      audience: true,
    },
  });
  if (snapshot) checkVersion(snapshot, input);
  if (row.withdrawnAt && (row.withdrawnByUserId !== userId || row.withdrawRequestId !== requestId))
    conflict();
  const saved = row.withdrawnAt
    ? row
    : await tx.learningPublication.update({
        where: { ...scope, id, revisionId, withdrawnAt: null },
        data: { withdrawnAt: new Date(), withdrawnByUserId: userId, withdrawRequestId: requestId },
      });
  if (!saved.withdrawnAt) conflict();
  const [impact] = await tx.$queryRaw<
    { total: number }[]
  >`SELECT public.learning_binding_count(${id}) AS total`;
  if (!impact) throw new IsolationError();
  return {
    ...published(input, saved),
    withdrawnAt: saved.withdrawnAt.toISOString(),
    affectedBindings: impact.total,
  };
}

export function learningAssetActions(prisma: Pick<PrismaClient, "$transaction">) {
  function action<I extends Write, O>(
    schema: z.ZodType<I>,
    apply: (tx: Tx, scope: Scope, userId: string, input: I) => Promise<O>,
  ) {
    return async ({ spaceId, userId }: User, request: I): Promise<O> => {
      const actor = { spaceId, userId };
      requireTenant(actor);
      const input = schema.safeParse(request);
      if (!input.success) throw new ClientError("BAD_REQUEST", "Invalid asset action.");
      try {
        return await withTransactionRetry(async () => {
          try {
            return await prisma.$transaction(
              async (tx) => {
                const scope = await manager(tx, actor);
                return apply(tx, scope, userId, input.data);
              },
              { isolationLevel: "RepeatableRead" },
            );
          } catch (error) {
            // RepeatableRead can predate another manager's commit while waiting on
            // the organization lock. Re-read and compare the winner in a fresh snapshot.
            if (
              error instanceof Error &&
              "code" in error &&
              (error.code === "P2002" || error.code === "P2025")
            )
              throw new TransactionConflictError("Concurrent asset action.");
            throw error;
          }
        });
      } catch (error) {
        if (
          error instanceof IsolationError ||
          (error instanceof ClientError &&
            ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(error.kind))
        )
          throw new IsolationError();
        if (
          error instanceof ClientError ||
          (error instanceof Error &&
            "code" in error &&
            ["P2004", "P2034"].includes(String(error.code)))
        )
          conflict();
        throw new ClientError("SERVICE_UNAVAILABLE", "Asset action unavailable.");
      }
    };
  }
  return {
    submit: action(submitSchema, submit),
    review: action(reviewSchema, review),
    publish: action(publishSchema, publish),
    withdraw: action(withdrawSchema, withdraw),
  };
}
