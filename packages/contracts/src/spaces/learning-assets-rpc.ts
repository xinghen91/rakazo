import { oc } from "@orpc/contract";
import { z } from "zod";
import { Id, IsoDate } from "../ids.js";

const id = Id.max(256).refine((value) => value.trim() === value);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const version = z.int32().positive();
const manifestVersion = z.int32().nonnegative();
const kind = z.enum(["skill", "agent", "mcp", "knowledge", "experience", "memory"]);
const status = z.enum(["draft", "needs_evidence", "conflict", "requirement"]);
const audience = z.enum(["space", "organization"]);
const decision = z.enum(["approve", "reject", "request_evidence"]);
const cursor = z.string().regex(/^[A-Za-z0-9._-]{1,512}$/);
const pagination = { cursor: cursor.optional(), limit: z.int().min(1).max(100).optional() };
function page<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item).max(100), nextCursor: cursor.nullable() });
}
const digests = { contentDigest: digest, evidenceDigest: digest, permissionDigest: digest };
const validity = { validFrom: IsoDate.nullable(), validUntil: IsoDate.nullable() };
const validWindow = ({
  validFrom,
  validUntil,
}: {
  validFrom: string | null;
  validUntil: string | null;
}) => !validFrom || !validUntil || Date.parse(validFrom) < Date.parse(validUntil);

// Management queries must apply learning_manager and current source access before
// filtering, pagination or aggregation. IDs and cursors never grant access.
const candidate = z
  .strictObject({
    assetId: id,
    revisionId: id,
    parentRevisionId: id.nullable(),
    kind,
    status,
    topicDigest: digest,
    version,
    manifestVersion,
    policyRevision: version,
    ...digests,
    audience,
    ...validity,
    dependencyIds: z.array(id),
    submittedAt: IsoDate.nullable(),
    reviewId: id.nullable(),
    decision: decision.nullable(),
    publicationId: id.nullable(),
    withdrawnAt: IsoDate.nullable(),
  })
  .refine(validWindow)
  .refine(
    (item) =>
      (item.version === 1) === (item.parentRevisionId === null) &&
      (item.reviewId === null) === (item.decision === null) &&
      (!item.reviewId || item.submittedAt !== null) &&
      (item.decision !== "approve" || item.status === "draft") &&
      (!item.publicationId || item.decision === "approve") &&
      (!item.withdrawnAt || item.publicationId !== null),
  );
const comparison = z.strictObject({
  candidate,
  baseRevisionId: id.nullable(),
  redactedEdition: Id.nullable(),
  changes: z.array(
    z.enum(["content", "evidence", "permissions", "audience", "dependencies", "validity"]),
  ),
  applicability: Id.nullable(),
  affectedBindings: z.int().nonnegative(),
});
const evidence = z
  .strictObject({
    revisionId: id,
    sourceId: z.uuid(),
    role: z.enum(["support", "conflict", "counterexample", "supplement"]),
    kind: z.enum(["conversation", "document", "memory"]),
    businessAt: IsoDate,
    startOffset: z.int32().nonnegative(),
    endOffset: z.int32().positive(),
  })
  .refine((item) => item.endOffset > item.startOffset);

// Compare these preconditions to the server's frozen edition, dependency set
// and permissions. Confirmation does not establish a human or independent reviewer.
const write = {
  revisionId: id,
  expectedVersion: version,
  expectedManifestVersion: manifestVersion,
  ...digests,
  audience,
  requestId: Id.max(128).refine((value) => value.trim() === value),
  confirmed: z.literal(true),
};
const review = z
  .strictObject({
    ...write,
    decision,
    reason: Id.max(2000).refine((value) => !!value.trim()),
    redistributionConfirmed: z.boolean(),
  })
  .refine(
    (input) =>
      input.redistributionConfirmed ===
      (input.decision === "approve" && input.audience === "organization"),
  );
const receipt = { revisionId: id, version, manifestVersion };
const publication = { ...receipt, publicationId: id, reviewId: id, audience, publishedAt: IsoDate };

// Project only the redacted edition after learning_catalog_visible succeeds.
// Never return the compiler result, raw evidence, private review notes or counts.
const published = z
  .strictObject({
    publicationId: id,
    editionId: id,
    revisionId: id,
    kind,
    version,
    audience,
    decision: z.literal("approve"),
    status: z.literal("published"),
    publishedAt: IsoDate,
    withdrawnAt: z.null(),
    ...validity,
    contentDigest: digest,
    redactedEdition: Id,
  })
  .refine(validWindow);

// Both modes pin the reviewed edition. A null botId is a personal bookmark,
// never a grant to all agents. Subscribing does not change the pinned version.
const pin = z.strictObject({
  publicationId: id,
  revisionId: id,
  editionId: id,
  version,
  contentDigest: digest,
});
const referenceTarget = z.strictObject({
  pin,
  mode: z.enum(["reference", "subscribe"]),
  botId: id.nullable(),
});
const previewKey = Id.refine((value) => value.trim() === value);
const referenceDetails = referenceTarget.extend({
  kind: kind.extract(["knowledge", "experience", "memory"]),
  title: Id,
});
const referenceReceipt = referenceDetails.extend({ bindingId: id, createdAt: IsoDate });

export const learningAssetsRpc = {
  assets: {
    candidates: oc
      .input(
        z.strictObject({
          ...pagination,
          kind: kind.optional(),
          status: status.optional(),
          topicDigest: digest.optional(),
          ticketId: id.optional(),
          projectId: id.optional(),
          productId: id.optional(),
          industryProfileRevisionId: id.optional(),
        }),
      )
      .output(page(candidate)),
    compare: oc
      .input(
        z
          .strictObject({ revisionId: id, baseRevisionId: id.optional() })
          .refine((input) => input.revisionId !== input.baseRevisionId),
      )
      .output(comparison),
    evidence: oc.input(z.strictObject({ revisionId: id, ...pagination })).output(page(evidence)),
    submit: oc
      .input(z.strictObject(write))
      .output(z.strictObject({ ...receipt, submittedAt: IsoDate })),
    review: oc
      .input(review)
      .output(z.strictObject({ ...receipt, reviewId: id, decision, decidedAt: IsoDate })),
    publish: oc
      .input(z.strictObject({ ...write, reviewId: id }))
      .output(z.strictObject(publication)),
    withdraw: oc.input(z.strictObject({ ...write, publicationId: id })).output(
      z
        .strictObject({
          ...publication,
          withdrawnAt: IsoDate,
          affectedBindings: z.int().nonnegative(),
        })
        .refine((item) => Date.parse(item.withdrawnAt) >= Date.parse(item.publishedAt)),
    ),
    catalog: oc
      .input(z.strictObject({ ...pagination, kind: kind.optional() }))
      .output(page(published)),
    previewReference: oc.input(referenceTarget).output(
      referenceDetails.extend({
        previewKey,
        expiresAt: IsoDate,
        dependencyCount: z.int().nonnegative(),
      }),
    ),
    reference: oc
      .input(
        referenceTarget.extend({
          previewKey,
          confirmed: z.literal(true),
          requestId: write.requestId,
        }),
      )
      .output(referenceReceipt),
    references: oc
      .input(z.strictObject({ ...pagination, botId: id.optional() }))
      .output(page(referenceReceipt)),
    unbind: oc
      .input(z.strictObject({ bindingId: id, confirmed: z.literal(true) }))
      .output(z.strictObject({ removed: z.literal(true) })),
  },
};
