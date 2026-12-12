import { createHash } from "node:crypto";
import type { Partition } from "@rakazo/adapters/learning";
import { checkLearningLinks, digest } from "@rakazo/adapters/learning";
import type { Actor } from "@rakazo/contracts";
import { Id, LearningCompilationPreview } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  lockManagedOrganization,
  withTransactionRetry,
} from "@rakazo/db";
import { z } from "zod";

type User = Pick<Actor, "spaceId" | "userId">;
type Tx = Prisma.TransactionClient;
const { kind, status } = LearningCompilationPreview.shape.candidates.element.shape;
const audience = z.enum(["space", "organization"]);
const decision = z.enum(["approve", "reject", "request_evidence"]);
const role = z.enum(["support", "conflict", "counterexample", "supplement"]);
const sourceKind = z.enum(["conversation", "document", "memory"]);
const id = Id.max(256).refine((value) => value.trim() === value);
const page = { limit: z.int().min(1).max(100).optional(), cursor: Id.max(512).optional() };
const candidates = z.strictObject({
  ...page,
  kind: kind.optional(),
  status: status.optional(),
  topicDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  ticketId: id.optional(),
  projectId: id.optional(),
  productId: id.optional(),
  industryProfileRevisionId: id.optional(),
});
const compare = z
  .strictObject({ revisionId: id, baseRevisionId: id.optional() })
  .refine((input) => input.revisionId !== input.baseRevisionId);
const evidence = z.strictObject({ ...page, revisionId: id });

const select = {
  id: true,
  assetId: true,
  version: true,
  parentRevisionId: true,
  policyRevision: true,
  status: true,
  manifestVersion: true,
  contentDigest: true,
  evidenceDigest: true,
  permissionDigest: true,
  audience: true,
  validFrom: true,
  validUntil: true,
  submittedAt: true,
  asset: { select: { kind: true, topicDigest: true } },
  review: {
    select: { id: true, decision: true, publication: { select: { id: true, withdrawnAt: true } } },
  },
  edition: { select: { id: true } },
  dependencies: { select: { dependencyId: true }, orderBy: { dependencyId: "asc" } },
  evidence: {
    select: {
      sourceId: true,
      role: true,
      source: {
        select: {
          changeId: true,
          fragmentId: true,
          startOffset: true,
          endOffset: true,
          change: { select: { kind: true, businessAt: true } },
        },
      },
    },
    orderBy: [{ sourceId: "asc" }, { role: "asc" }],
  },
} satisfies Prisma.LearningAssetRevisionSelect;
type Row = Prisma.LearningAssetRevisionGetPayload<{ select: typeof select }>;
type Link = Row["evidence"][number];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function invalid(): never {
  throw new ClientError("BAD_REQUEST", "Invalid asset query.");
}

async function session(tx: Tx, actor: User) {
  const { spaceId, userId } = actor;
  const organizationId = await lockManagedOrganization(tx, actor);
  if (!organizationId) throw new IsolationError();
  const policy = await tx.learningPolicy.findFirst({
    where: {
      spaceId,
      organizationId,
      enabled: true,
      recipientOrgId: organizationId,
      space: {
        pausedAt: null,
        deletingAt: null,
        memberships: { some: { userId, member: { user: { deactivatedAt: null } } } },
      },
    },
    select: { revision: true, connectionId: true },
  });
  if (!policy?.connectionId) throw new IsolationError();
  const { connectionId, revision } = policy;
  const scope = { spaceId, organizationId, policyRevision: revision };
  // Cache only in this tenant transaction. A citation can cover one fragment of
  // a change, while checkLearningLinks reconstructs the entire source event.
  const checked = new Map<string, Map<string, string>>();
  async function authorized({ sourceId, source }: Link) {
    const { changeId, fragmentId } = source;
    const kind: Partition["kind"] = sourceKind.parse(source.change.kind);
    const key = `${kind}:${changeId}`;
    let fragments = checked.get(key);
    if (!fragments) {
      const siblings = await tx.learningSource.findMany({
        where: {
          ...scope,
          changeId,
          change: {
            kind,
            processedAt: { not: null },
            invalidatedAt: null,
            expiresAt: { gt: new Date() },
          },
        },
        select: { id: true },
        orderBy: [{ startOffset: "asc" }, { id: "asc" }],
      });
      fragments = new Map();
      if (siblings.length) {
        try {
          const { links } = await checkLearningLinks(
            tx,
            { kind, revision, connectionId },
            siblings.map((link) => link.id),
          );
          for (const link of links) {
            if (link.changeId !== changeId) throw new IsolationError();
            fragments.set(link.id, link.fragmentId);
          }
        } catch (error) {
          if (!(error instanceof IsolationError)) throw error;
          fragments.clear();
        }
      }
      checked.set(key, fragments);
    }
    return fragments.get(sourceId) === fragmentId;
  }
  const allowed = new Map<string, boolean>();
  async function visible(row: Row): Promise<boolean> {
    const cached = allowed.get(row.id);
    if (cached !== undefined) return cached;
    // A repeated node on the active path fails closed. Successful checks can
    // be reused for shared dependencies within this snapshot only.
    allowed.set(row.id, false);
    const required = row.evidence.filter((link) => link.role !== "supplement");
    // Match learning_evidence_live, including its C sort order. RLS can hide
    // individual evidence or dependency rows without hiding the parent.
    if (
      !required.some((link) => link.role === "support") ||
      row.manifestVersion !== required.length + row.dependencies.length + Number(!!row.edition) ||
      hash(
        required
          .map((link) => `${link.sourceId}:${link.role}`)
          .sort()
          .join(","),
      ) !== row.evidenceDigest
    )
      return false;
    for (const link of required) if (!(await authorized(link))) return false;
    for (const { dependencyId } of row.dependencies) {
      if (allowed.get(dependencyId)) continue;
      const dependency = await tx.learningAssetRevision.findFirst({
        where: { ...scope, id: dependencyId, submittedAt: { not: null } },
        select,
      });
      if (!dependency || !(await visible(dependency))) return false;
    }
    allowed.set(row.id, true);
    return true;
  }
  async function findVisible(revisionId: string, assetId?: string) {
    const row = await tx.learningAssetRevision.findFirst({
      where: { ...scope, id: revisionId, ...(assetId ? { assetId } : {}) },
      select,
    });
    return row && (await visible(row)) ? row : null;
  }
  async function read(revisionId: string) {
    const row = await findVisible(revisionId);
    if (!row) throw new IsolationError();
    return row;
  }
  return {
    tx,
    scope,
    read,
    findVisible,
    authorized,
    visible,
    key: digest("assets-v1", scope, userId, connectionId),
  };
}
type Session = Awaited<ReturnType<typeof session>>;

function candidate(row: Row) {
  const publication = row.review?.publication;
  return {
    assetId: row.assetId,
    revisionId: row.id,
    parentRevisionId: row.parentRevisionId,
    kind: kind.parse(row.asset.kind),
    status: status.parse(row.status),
    topicDigest: row.asset.topicDigest,
    version: row.version,
    manifestVersion: row.manifestVersion,
    policyRevision: row.policyRevision,
    contentDigest: row.contentDigest,
    evidenceDigest: row.evidenceDigest,
    permissionDigest: row.permissionDigest,
    audience: audience.parse(row.audience),
    validFrom: row.validFrom?.toISOString() ?? null,
    validUntil: row.validUntil?.toISOString() ?? null,
    dependencyIds: row.dependencies.map((dep) => dep.dependencyId),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    reviewId: row.review?.id ?? null,
    decision: row.review ? decision.parse(row.review.decision) : null,
    publicationId: publication?.id ?? null,
    withdrawnAt: publication?.withdrawnAt?.toISOString() ?? null,
  };
}

// Only an already returned key is encoded. Never expose a skipped row or use
// a cursor as evidence of prior authorization.
function paging(key: string, cursor?: string) {
  const encode = (value: string) =>
    `${Buffer.from(value).toString("base64url")}.${digest(key, value)}`;
  const after = cursor ? Buffer.from(cursor.split(".")[0]!, "base64url").toString() : "";
  if (cursor && (!id.safeParse(after).success || cursor !== encode(after))) invalid();
  return { after, encode };
}

async function list(s: Session, input: z.infer<typeof candidates>) {
  const { limit = 20, cursor, ...filters } = input;
  const { after, encode } = paging(digest(s.key, "candidates", filters), cursor);
  const items: ReturnType<typeof candidate>[] = [];
  // No dimension links exist in the current ledger. Never silently drop a filter.
  if (
    filters.ticketId ||
    filters.projectId ||
    filters.productId ||
    filters.industryProfileRevisionId
  )
    return { items, nextCursor: null };
  let last = after;
  const take = 32;
  for (;;) {
    const rows = await s.tx.learningAssetRevision.findMany({
      where: {
        ...s.scope,
        ...(last ? { id: { gt: last } } : {}),
        status: filters.status,
        asset: { kind: filters.kind, topicDigest: filters.topicDigest },
      },
      orderBy: { id: "asc" },
      select,
      take,
    });
    for (const row of rows) {
      last = row.id;
      if (!(await s.visible(row))) continue;
      if (items.length === limit)
        return { items, nextCursor: encode(items[limit - 1]!.revisionId) };
      items.push(candidate(row));
    }
    if (rows.length < take) return { items, nextCursor: null };
  }
}

async function locate(s: Session, { revisionId, limit = 20, cursor }: z.infer<typeof evidence>) {
  const row = await s.read(revisionId);
  const { after, encode } = paging(digest(s.key, "evidence", revisionId), cursor);
  const items = [];
  let last = "";
  for (const link of row.evidence) {
    const position = `${link.sourceId}:${link.role}`;
    if (position <= after || (link.role === "supplement" && !(await s.authorized(link)))) continue;
    if (items.length === limit) return { items, nextCursor: encode(last) };
    const { change, startOffset, endOffset } = link.source;
    items.push({
      revisionId,
      sourceId: link.sourceId,
      role: role.parse(link.role),
      kind: sourceKind.parse(change.kind),
      businessAt: change.businessAt.toISOString(),
      startOffset,
      endOffset,
    });
    last = position;
  }
  return { items, nextCursor: null };
}

async function diff(s: Session, { revisionId, baseRevisionId }: z.infer<typeof compare>) {
  const row = await s.read(revisionId);
  const target = candidate(row);
  const baseId = baseRevisionId ?? row.parentRevisionId;
  // A missing implicit parent must not hide an independently authorized revision.
  // An explicit request must never silently compare to another version.
  const baseline = baseId ? await s.findVisible(baseId, row.assetId) : null;
  if (baseRevisionId && !baseline) throw new IsolationError();
  const base = baseline ? candidate(baseline) : null;
  const changes: (
    | "content"
    | "evidence"
    | "permissions"
    | "audience"
    | "dependencies"
    | "validity"
  )[] = [];
  if (base) {
    if (base.contentDigest !== target.contentDigest) changes.push("content");
    if (base.evidenceDigest !== target.evidenceDigest) changes.push("evidence");
    if (base.permissionDigest !== target.permissionDigest) changes.push("permissions");
    if (base.audience !== target.audience) changes.push("audience");
    if (JSON.stringify(base.dependencyIds) !== JSON.stringify(target.dependencyIds))
      changes.push("dependencies");
    if (base.validFrom !== target.validFrom || base.validUntil !== target.validUntil)
      changes.push("validity");
  }
  let redactedEdition: string | null = null;
  let applicability: string | null = null;
  if (row.edition) {
    const { spaceId, organizationId } = s.scope;
    const edition = await s.tx.learningAssetEdition.findFirst({
      where: {
        spaceId,
        organizationId,
        id: row.edition.id,
        revisionId,
        kind: target.kind,
        contentDigest: row.contentDigest,
      },
      select: { content: true },
    });
    if (!edition || hash(edition.content) !== row.contentDigest) throw new IsolationError();
    redactedEdition = edition.content;
    applicability = z.object({ scope: Id }).parse(JSON.parse(edition.content)).scope;
  }
  // Before publishing an update, show how many bindings still use the previous edition.
  const publicationId = target.publicationId ?? base?.publicationId;
  const [impact] = publicationId
    ? await s.tx.$queryRaw<
        { total: number }[]
      >`SELECT public.learning_binding_count(${publicationId}) AS total`
    : [{ total: 0 }];
  if (!impact) throw new IsolationError();
  return {
    candidate: target,
    baseRevisionId: base?.revisionId ?? null,
    redactedEdition,
    changes,
    applicability,
    affectedBindings: impact.total,
  };
}

export function createAssetQueries(prisma: Pick<PrismaClient, "$transaction">) {
  function query<I, O>(schema: z.ZodType<I>, read: (s: Session, input: I) => Promise<O>) {
    return async ({ spaceId, userId }: User, request: I) => {
      const bound = currentDbContext();
      if (
        !spaceId ||
        !userId ||
        bound?.kind !== "tenant" ||
        bound.spaceId !== spaceId ||
        bound.userId !== userId
      )
        throw new IsolationError();
      const input = schema.safeParse(request);
      if (!input.success) invalid();
      try {
        return await withTransactionRetry(() =>
          prisma.$transaction(
            async (tx) => read(await session(tx, { spaceId, userId }), input.data),
            { isolationLevel: "RepeatableRead" },
          ),
        );
      } catch (error) {
        if (
          error instanceof IsolationError ||
          (error instanceof ClientError &&
            ["NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED"].includes(error.kind))
        )
          throw new IsolationError();
        if (error instanceof ClientError && error.kind === "BAD_REQUEST") throw error;
        throw new ClientError("SERVICE_UNAVAILABLE", "Asset query unavailable.");
      }
    };
  }
  return {
    candidates: query(candidates, list),
    compare: query(compare, diff),
    evidence: query(evidence, locate),
  };
}
