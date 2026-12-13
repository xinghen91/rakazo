import { createHash } from "node:crypto";
import {
  authorizeLearningEvents,
  buildLearningEdition,
  captureLearningSources,
  sourceFragments,
} from "@rakazo/adapters/learning";
import type {
  ApprovedMcpContract,
  ApprovedRevisionEntry,
  LearningCandidate,
  LearningKind,
  LearningRevision,
  LearningSource,
  RevisionReviewRecord,
  RolloutTargetBinding,
  RolloutWindowMetrics,
} from "@rakazo/core";
import {
  advanceRolloutStage,
  buildInventoryCounterexampleCases,
  canActivateRevision,
  compileLearning,
  createRolloutPlan,
  decideRevision,
  deduplicateSources,
  evaluateRolloutWindow,
  isRevisionInRollbackCooldown,
  reevaluateRolloutTarget,
  startCanaryRollout,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { learningAssetActions } from "./asset-actions.js";
import { learningAssetCatalog } from "./asset-catalog.js";
import { learningEvolutionService } from "./evolution-service.js";
import { learningReferences } from "./references.js";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const previewKeySecret = "k3-dialogue-reuse-preview-secret";
const timestamp = new Date("2026-12-12T08:00:00.000Z");

const inventoryContractV1: ApprovedMcpContract = {
  id: "inventory-query-v1",
  version: "1",
  approved: true,
  tool: "query_inventory",
  inputs: ["sku"],
  outputs: ["available_qty"],
  access: "read",
  permissions: ["inventory.read"],
  healthCheck: "Query public sample SKU availability",
  failures: ["unknown sku"],
};

function buildSixAssetCandidates(): LearningCandidate[] {
  const projectAlpha: LearningSource = {
    id: "proj-alpha",
    kind: "project",
    caseKey: "project-alpha",
    signal: "accepted",
    text: "Project Alpha checked 450 available footpads at unit consumption 4, demand 120, capacity 130, yielding shortage 30 and max 112 units as draft pending approval.",
  };
  const projectBeta: LearningSource = {
    id: "proj-beta",
    kind: "project",
    caseKey: "project-beta",
    signal: "accepted",
    text: "Project Beta reused the same inventory and capacity check sequence and kept commitments as draft pending manager signoff.",
  };
  const policyDoc: LearningSource = {
    id: "policy-doc-v1",
    kind: "knowledge",
    caseKey: "policy-doc-v1",
    signal: "authoritative",
    text: "Delivery promises require checking available inventory and effective capacity first; output draft only without manager approval.",
  };
  const shared = {
    topicKey: "inventory.promise",
    scope: "Manufacturing order delivery promise check",
    exclusions: ["Never commit delivery without manager approval"],
    sourceIds: ["proj-alpha", "proj-beta"],
    reason: "Inducted from two independent projects and authoritative policy",
  };

  const compiled = compileLearning(
    {
      sources: [projectAlpha, projectBeta, policyDoc],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
    },
    {
      candidates: [
        {
          ...shared,
          kind: "knowledge",
          title: "Inventory availability rule",
          sourceIds: ["policy-doc-v1"],
          body: {
            rule: "Calculate shortage and max units from available inventory before promising.",
            exceptions: ["Draft only without manager approval"],
          },
        },
        {
          ...shared,
          kind: "mcp",
          title: "Read-only inventory lookup",
          body: {
            intent: "Read inventory quantities for promise check",
            contractId: inventoryContractV1.id,
          },
        },
        {
          ...shared,
          kind: "skill",
          title: "Order material and capacity check",
          dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1"],
          body: {
            inputs: ["available_qty", "unit_consumption", "demand", "capacity"],
            steps: [
              "Read inventory quantity",
              "Compute shortage and max units against demand and capacity",
              "Emit draft promise awaiting manager approval",
            ],
            outputs: ["draft_plan"],
            onMissing: "Pause material conclusion and ask for inventory quantity",
            tests: ["450 available yields shortage 30 and max 112 units"],
          },
        },
        {
          ...shared,
          kind: "agent",
          title: "Delivery promise planner",
          dependencyIds: ["rev-skill-v1"],
          body: {
            role: "Order delivery promise planner",
            trigger: "When checking whether an order can be promised",
            responsibilities: ["Check inventory availability", "Check effective capacity"],
            handoff: "Submit draft promise to manager for formal approval",
            deliverables: ["Draft material and capacity conclusion"],
          },
        },
        {
          ...shared,
          kind: "experience",
          title: "Available stock mismatch review",
          body: {
            situation: "Orders with partial stock risk over-promising when capacity is sufficient.",
            action: "Check material shortage separately from production line capacity.",
            outcome: "Prevented over-commitment and produced split batch plan.",
            lesson: "Always verify material availability alongside line capacity.",
          },
        },
        {
          ...shared,
          kind: "memory",
          title: "Draft-only delivery agreement",
          body: {
            agreement: "Delivery promises remain draft until manager approval.",
            audience: "Planning team",
            trigger: "Order delivery promise evaluation",
            invalidation: "Superseded by revised delivery authorization policy",
          },
        },
      ],
    },
  );

  expect(compiled.issues).toEqual([]);
  expect(compiled.candidates).toHaveLength(6);
  return compiled.candidates;
}

describe("K1/K2/K3 ordinary dialogue, policy revision, review publication and cross-space reuse", () => {
  it("Scenario 1 (K1): captures ticketless dialogue and policy revisions, excludes private chats, deduplicates same-lineage inputs, and blocks replay after revocation", async () => {
    const principal = { userId: "member-a", spaceId: "space-a", organizationId: "org-1" };
    const state = { policyEnabled: true };
    const messageFindMany = vi.fn(async ({ where }: { where: Prisma.MessageWhereInput }) => {
      // Verify K1 capture enforces shared, non-private, ticketless conversation scope.
      expect(where.thread).toMatchObject({
        spaceId: principal.spaceId,
        memberUserId: null,
        ticketId: null,
        externalConversationId: null,
      });
      const rows = [
        {
          id: "msg-shared-1",
          threadId: "thread-shared",
          seq: 1,
          replyToMessageId: null,
          createdAt: timestamp,
          memberUserId: null,
          conversationMode: "shared",
          blocks: [{ kind: "text", text: "交期承诺前必须先核对可用库存，不能只看产线产能。" }],
        },
        {
          id: "msg-private-dm",
          threadId: "thread-private",
          seq: 2,
          replyToMessageId: null,
          createdAt: timestamp,
          memberUserId: "member-a",
          conversationMode: "private",
          blocks: [{ kind: "text", text: "私聊内容绝不能进入公共提炼。" }],
        },
      ];
      // Apply the exact eligibility predicate: private chats are excluded.
      const allowedIds =
        where.id && typeof where.id === "object" && "in" in where.id && Array.isArray(where.id.in)
          ? new Set(where.id.in)
          : null;
      return rows.filter(
        (row) =>
          row.memberUserId === null &&
          row.conversationMode === "shared" &&
          (!allowedIds || allowedIds.has(row.id)),
      );
    });

    const docFindMany = vi.fn(async ({ where }: { where: Prisma.DocItemWhereInput }) => {
      expect(where.library).toMatchObject({ spaceId: principal.spaceId, privateOwnerId: null });
      if (Array.isArray(where.OR) && where.OR.length === 0) return [];
      const rows = [
        {
          id: "policy-rev-1",
          libraryId: "lib-ops",
          updatedAt: timestamp,
          body: "制度修订：未获主管审批前，所有交期承诺仅允许输出草稿方案。",
        },
      ];
      if (Array.isArray(where.OR)) {
        const allowed = new Set(
          where.OR.map((clause) => (typeof clause.id === "string" ? clause.id : null)).filter(
            (id): id is string => id !== null,
          ),
        );
        return rows.filter((row) => allowed.has(row.id));
      }
      return rows;
    });

    const tx = {
      $queryRaw: async () => [],
      learningPolicy: {
        findUnique: async () =>
          state.policyEnabled
            ? {
                enabled: true,
                revision: 2,
                organizationId: principal.organizationId,
                connectionId: "conn-1",
                conversations: true,
                documents: true,
                memories: false,
                startsAt: new Date(0),
                retentionDays: 3650,
              }
            : {
                enabled: false,
                revision: 2,
                organizationId: principal.organizationId,
                connectionId: "conn-1",
                conversations: false,
                documents: false,
                memories: false,
                startsAt: new Date(0),
                retentionDays: 3650,
              },
      },
      organizationModelConnection: { findFirst: async () => ({ id: "conn-1" }) },
      spaceMember: {
        findFirst: async () => ({ organizationId: principal.organizationId, id: "sm-1" }),
      },
      message: { findMany: messageFindMany },
      docItem: { findMany: docFindMany },
    };
    const prisma = {
      $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as PrismaClient;

    // 1. Capture ticketless ordinary conversation (no ticket, no project).
    const chatBatch = await runAsTenant(principal, () =>
      captureLearningSources(
        prisma,
        authorizeLearningEvents({ revision: 2, connectionId: "conn-1" }, [
          { kind: "conversation", messageId: "msg-shared-1" },
          { kind: "conversation", messageId: "msg-private-dm" },
        ]),
      ),
    );
    expect(chatBatch.input.sources).toHaveLength(1);
    expect(chatBatch.input.sources[0]?.kind).toBe("conversation");
    expect(chatBatch.input.sources[0]?.text).not.toContain("私聊");

    // 2. Capture authoritative business policy document revision (no ticket, no project).
    const docBatch = await runAsTenant(principal, () =>
      captureLearningSources(
        prisma,
        authorizeLearningEvents({ revision: 2, connectionId: "conn-1" }, [
          {
            kind: "document",
            itemId: "policy-rev-1",
            updatedAt: timestamp,
          },
        ]),
      ),
    );
    expect(docBatch.input.sources).toHaveLength(1);
    const policySource = {
      ...docBatch.input.sources[0]!,
      signal: "authoritative" as const,
    };

    // Both ticketless dialogue and policy revision compile into review-gated candidates.
    const fromDialogueAndPolicy = compileLearning(
      { sources: [...chatBatch.input.sources, policySource] },
      {
        candidates: [
          {
            kind: "knowledge",
            topicKey: "delivery.draft_policy",
            title: "交期承诺草稿规范",
            scope: "订单交期评估",
            exclusions: ["不适用于已签发正式合同"],
            sourceIds: [policySource.id, chatBatch.input.sources[0]!.id],
            reason: "由普通对话与制度修订主动提炼",
            body: {
              rule: "未获主管审批前仅输出草稿方案，并核对可用库存。",
              exceptions: ["主管审批通过后可转为正式承诺"],
            },
          },
        ],
      },
    );
    expect(fromDialogueAndPolicy.issues).toEqual([]);
    expect(fromDialogueAndPolicy.candidates).toHaveLength(1);
    expect(fromDialogueAndPolicy.candidates[0]).toMatchObject({
      kind: "knowledge",
      status: "draft",
      requiresReview: true,
    });

    // 3. Same-lineage duplicate submissions do NOT inflate independent case count.
    const sameLineageSources: LearningSource[] = [
      {
        id: "dup-1",
        kind: "conversation",
        caseKey: "case-dup-a",
        lineageKey: "lineage-shared-1",
        signal: "accepted",
        text: "核对可用库存后再排产。",
      },
      {
        id: "dup-2",
        kind: "conversation",
        caseKey: "case-dup-b",
        lineageKey: "lineage-shared-1",
        signal: "accepted",
        text: "转发同一条库存核对建议。",
      },
      {
        id: "dup-3",
        kind: "conversation",
        caseKey: "case-dup-c",
        origin: "derived",
        signal: "accepted",
        text: "派生摘要不计入独立案例。",
      },
    ];
    expect(deduplicateSources(sameLineageSources)).toHaveLength(1);

    // 4. After revocation, replaying capture is strictly rejected.
    state.policyEnabled = false;
    await expect(
      runAsTenant(principal, () =>
        captureLearningSources(
          prisma,
          authorizeLearningEvents({ revision: 2, connectionId: "conn-1" }, [
            {
              kind: "conversation",
              messageId: "msg-shared-1",
            },
          ]),
        ),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it("Scenario 2 (K2): inducts all six asset kinds from two independent projects, blocks single-case over-generalization, and turns contractless MCP clues into requirements only", () => {
    // 1. Two independent projects produce all 6 asset kinds with evidence and review gate.
    const candidates = buildSixAssetCandidates();
    const kinds = new Set<LearningKind>(candidates.map((item) => item.kind));
    expect(kinds).toEqual(
      new Set<LearningKind>(["skill", "agent", "mcp", "knowledge", "experience", "memory"]),
    );
    for (const candidate of candidates) {
      expect(candidate.requiresReview).toBe(true);
      expect(candidate.status).toBe("draft");
      expect(candidate.sourceIds.length).toBeGreaterThan(0);
    }

    // 2. Single isolated case (or two same-lineage copies) must NOT promote skill/agent or draft experience/memory.
    const singleCaseSources: LearningSource[] = [
      {
        id: "solo-1",
        kind: "project",
        caseKey: "solo-case",
        lineageKey: "solo-lineage",
        signal: "accepted",
        text: "Single project checked footpad inventory once.",
      },
      {
        id: "solo-copy",
        kind: "project",
        caseKey: "solo-case-repost",
        lineageKey: "solo-lineage",
        signal: "accepted",
        text: "Duplicate copy of the exact same single project.",
      },
    ];
    const soloResult = compileLearning(
      { sources: singleCaseSources },
      {
        candidates: [
          {
            kind: "skill",
            topicKey: "solo.skill",
            title: "Premature skill",
            scope: "Orders",
            exclusions: ["None"],
            sourceIds: ["solo-1", "solo-copy"],
            reason: "Attempting promotion from one lineage",
            body: {
              inputs: ["stock"],
              steps: ["Check stock"],
              outputs: ["plan"],
              onMissing: "Ask stock",
              tests: ["Check 450"],
            },
          },
          {
            kind: "agent",
            topicKey: "solo.agent",
            title: "Premature agent",
            scope: "Orders",
            exclusions: ["None"],
            sourceIds: ["solo-1"],
            reason: "Attempting agent promotion from one case",
            body: {
              role: "Planner",
              trigger: "Order check",
              responsibilities: ["Check stock"],
              handoff: "Manager",
              deliverables: ["Draft"],
            },
          },
          {
            kind: "experience",
            topicKey: "solo.exp",
            title: "Single case observation",
            scope: "Orders",
            exclusions: ["None"],
            sourceIds: ["solo-1", "solo-copy"],
            reason: "Observed once",
            body: {
              situation: "Single stock check",
              action: "Computed shortage",
              outcome: "Draft created",
              lesson: "Wait for second independent case",
            },
          },
        ],
      },
    );
    expect(soloResult.issues).toEqual(
      expect.arrayContaining([
        { index: 0, code: "insufficient_evidence" },
        { index: 1, code: "insufficient_evidence" },
      ]),
    );
    expect(soloResult.candidates.find((item) => item.kind === "skill")).toBeUndefined();
    expect(soloResult.candidates.find((item) => item.kind === "agent")).toBeUndefined();
    expect(soloResult.candidates.find((item) => item.kind === "experience")).toMatchObject({
      independentCases: 1,
      status: "needs_evidence",
    });

    // 3. MCP clue without an approved contract yields requirement only (never fabricates executable MCP tool).
    const mcpWithoutContract = compileLearning(
      {
        sources: [
          {
            id: "p1",
            kind: "project",
            caseKey: "c1",
            signal: "accepted",
            text: "Need ERP lookup.",
          },
          {
            id: "p2",
            kind: "project",
            caseKey: "c2",
            signal: "accepted",
            text: "Need ERP lookup.",
          },
        ],
        approvedContracts: [],
      },
      {
        candidates: [
          {
            kind: "mcp",
            topicKey: "erp.lookup.unapproved",
            title: "Unapproved ERP inventory connector",
            scope: "Orders",
            exclusions: ["No write operations"],
            sourceIds: ["p1", "p2"],
            reason: "Observed need for ERP read connector",
            body: {
              intent: "Query ERP inventory",
              contractId: "unapproved-erp-tool",
            },
          },
        ],
      },
    );
    expect(mcpWithoutContract.issues).toEqual([{ index: 0, code: "unapproved_contract" }]);
    expect(mcpWithoutContract.candidates).toHaveLength(1);
    expect(mcpWithoutContract.candidates[0]).toMatchObject({
      kind: "mcp",
      status: "requirement",
      contract: null,
      body: { contractId: null },
    });
  });

  it("Scenario 3 (K3): blocks publication without independent reviewer, limits cross-space catalog/reuse to published items, requires re-review on edits, and isolates revoked/unauthorized spaces", async () => {
    const candidates = buildSixAssetCandidates();
    const knowledge = candidates.find((c) => c.kind === "knowledge")!;
    const experience = candidates.find((c) => c.kind === "experience")!;
    const skill = candidates.find((c) => c.kind === "skill")!;

    // 1. No reviewer and self-review are both blocked at activation gate.
    const knowledgeRevV1: LearningRevision = {
      revisionId: "rev-knowledge-v1",
      state: "draft",
      candidate: knowledge,
    };
    expect(
      canActivateRevision({
        revision: knowledgeRevV1,
        review: {
          revisionId: "rev-knowledge-v1",
          authorUserId: "author-a",
          reviewerUserId: null,
          decision: "pending",
          publishedAt: null,
        },
      }),
    ).toEqual({ allowed: false, reasons: ["unreviewed", "unpublished"] });

    expect(
      canActivateRevision({
        revision: { ...knowledgeRevV1, state: "published" },
        review: {
          revisionId: "rev-knowledge-v1",
          authorUserId: "author-a",
          reviewerUserId: "author-a",
          decision: "approved",
          publishedAt: timestamp.toISOString(),
        },
      }),
    ).toEqual({ allowed: false, reasons: ["self_review_forbidden"] });

    // 2. Real learningAssetActions enforces self-review rejection and blocks publishing after content digest tampering.
    const scopeA = { organizationId: "org-1", spaceId: "space-a" };
    const authorA = { spaceId: "space-a", userId: "author-a" };
    const reviewerA = { spaceId: "space-a", userId: "reviewer-a" };
    const docBody = "制度原文：交期承诺前核对可用库存。";
    const [fragment] = sourceFragments(
      scopeA,
      { libraryId: "lib-1", itemId: "doc-1", updatedAt: timestamp.toISOString() },
      docBody,
    );
    const cited = {
      id: "00000000-0000-4000-8000-000000000001",
      changeId: "change-1",
      fragmentId: fragment!.source.id,
      change: {
        id: "change-1",
        kind: "document",
        objectId: "doc-1",
        parentId: "lib-1",
        businessAt: timestamp,
      },
    };
    const knowledgeWithRealSource: LearningCandidate = {
      ...knowledge,
      sourceIds: [cited.fragmentId],
      counterexamples: [],
    };
    const editionContent = buildLearningEdition(knowledgeWithRealSource);
    const editionDigest = sha(editionContent);
    const evidenceDigest = sha(`${cited.id}:support`);
    const permissionDigest = sha("perm-v1");

    const actionRow = {
      ...scopeA,
      id: "rev-knowledge-v1",
      assetId: "asset-knowledge",
      asset: { kind: "knowledge", version: 1, ownerUserId: authorA.userId },
      parentRevisionId: null,
      authorUserId: authorA.userId,
      version: 1,
      manifestVersion: 1,
      policyRevision: 1,
      content: JSON.stringify(knowledgeWithRealSource),
      status: "draft",
      contentDigest: editionDigest,
      evidenceDigest,
      permissionDigest,
      audience: "organization",
      validFrom: null as Date | null,
      validUntil: null as Date | null,
      submittedAt: timestamp as Date | null,
      review: null as
        | (Prisma.LearningAssetReviewGetPayload<object> & {
            publication: Prisma.LearningPublicationGetPayload<object> | null;
          })
        | null,
      edition: { kind: "knowledge", content: editionContent, contentDigest: editionDigest },
      dependencies: [] as { dependencyId: string }[],
      evidence: [{ role: "support", sourceId: cited.id, source: cited }],
    };
    const actionTx = {
      space: { findUnique: async () => scopeA },
      member: { findFirst: async () => ({ role: "admin" }) },
      learningPolicy: {
        findFirst: async () => ({
          ...scopeA,
          revision: 1,
          connectionId: "conn-1",
          enabled: true,
          documents: true,
          startsAt: new Date(0),
          retentionDays: 3650,
        }),
        findUnique: async () => ({
          ...scopeA,
          revision: 1,
          connectionId: "conn-1",
          enabled: true,
          documents: true,
          startsAt: new Date(0),
          retentionDays: 3650,
        }),
      },
      organizationModelConnection: { findFirst: async () => ({ id: "conn-1" }) },
      spaceMember: {
        findFirst: async () => ({ id: "sm-1", organizationId: scopeA.organizationId }),
      },
      learningAssetRevision: {
        findFirst: async () => actionRow,
        update: async ({ data }: { data: Record<string, unknown> }) =>
          Object.assign(actionRow, data),
      },
      learningAssetReview: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          actionRow.review = {
            id: "review-1",
            ...data,
            decidedAt: timestamp,
            publication: null,
          } as unknown as NonNullable<typeof actionRow.review>;
          return actionRow.review;
        },
      },
      learningPublication: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const pub = { id: "pub-1", ...data, publishedAt: timestamp, withdrawnAt: null };
          if (actionRow.review) {
            actionRow.review.publication =
              pub as unknown as Prisma.LearningPublicationGetPayload<object>;
          }
          return pub;
        },
      },
      learningSource: {
        findMany: async () => [
          {
            id: cited.id,
            changeId: cited.changeId,
            fragmentId: cited.fragmentId,
            change: cited.change,
          },
        ],
      },
      docItem: {
        findMany: async () => [
          { id: "doc-1", libraryId: "lib-1", updatedAt: timestamp, body: docBody },
        ],
      },
      $queryRaw: async (sql: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
        const query = "sql" in sql ? sql.sql : sql.join(" ");
        if (query.includes('FROM "spaces"')) return [{ id: scopeA.spaceId }];
        if (query.includes("SELECT sm.id")) return [{ id: "membership" }];
        if (query.includes("FROM learning_sources")) {
          const ids = (values.find(Array.isArray) as string[] | undefined) ?? [];
          return ids.includes(cited.id) ? [cited] : [];
        }
        if (query.includes("ORDER BY sequence")) return [cited.change];
        return [];
      },
    };
    const actions = learningAssetActions({
      $transaction: (fn: (client: typeof actionTx) => Promise<unknown>) => fn(actionTx),
    } as unknown as PrismaClient);

    const commonWrite = {
      revisionId: "rev-knowledge-v1",
      expectedVersion: 1,
      expectedManifestVersion: 1,
      contentDigest: editionDigest,
      evidenceDigest,
      permissionDigest,
      audience: "organization" as const,
      requestId: "req-review-1",
      confirmed: true as const,
    };

    // Publishing without an independent review is rejected.
    await expect(
      runAsTenant(reviewerA, () =>
        actions.publish(reviewerA, {
          ...commonWrite,
          requestId: "req-pub-unreviewed",
          reviewId: "review-missing",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    // Author cannot self-review.
    await expect(
      runAsTenant(authorA, () =>
        actions.review(authorA, {
          ...commonWrite,
          decision: "approve",
          reason: "Self approval attempt",
          redistributionConfirmed: true,
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);

    // Independent reviewer approves.
    const reviewed = await runAsTenant(reviewerA, () =>
      actions.review(reviewerA, {
        ...commonWrite,
        decision: "approve",
        reason: "Verified redacted edition and scope",
        redistributionConfirmed: true,
      }),
    );
    expect(reviewed.decision).toBe("approve");

    // Post-review content modification forces re-review (decideRevision -> revise, publish -> CONFLICT).
    const editedKnowledge: LearningCandidate = {
      ...knowledgeWithRealSource,
      baseRevisionId: "rev-knowledge-v1",
      body: {
        rule: "Edited rule after review without re-approval.",
        exceptions: ["None"],
      },
    };
    expect(
      decideRevision(editedKnowledge, {
        revisionId: "rev-knowledge-v1",
        state: "published",
        candidate: knowledgeWithRealSource,
      }).action,
    ).toBe("revise");
    await expect(
      runAsTenant(reviewerA, () =>
        actions.publish(reviewerA, {
          ...commonWrite,
          requestId: "req-pub-tampered",
          contentDigest: sha(buildLearningEdition(editedKnowledge)),
          reviewId: reviewed.reviewId,
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT" });

    // 3. Only 2 of 6 assets (knowledge & experience) are published; Space B sees & references ONLY those 2.
    const spaceBUser = { spaceId: "space-b", userId: "member-b" };
    const unauthorizedSpaceUser = { spaceId: "space-outside-org", userId: "outsider-1" };

    const publishedEntries = [
      { id: "knowledge", candidate: knowledge },
      { id: "experience", candidate: experience },
    ].map(({ id, candidate }) => {
      const content = buildLearningEdition(candidate);
      const contentDigest = sha(content);
      return {
        publicationId: `pub-${id}`,
        editionId: `ed-${id}`,
        revisionId: `rev-${id}-v1`,
        kind: candidate.kind,
        version: 1,
        audience: "organization" as const,
        publishedAt: timestamp,
        validFrom: null as Date | null,
        validUntil: null as Date | null,
        contentDigest,
        content,
        withdrawn: false,
      };
    });
    const unpublishedSkillContent = buildLearningEdition(skill);
    const unpublishedSkillDigest = sha(unpublishedSkillContent);
    const savedBindings: {
      id: string;
      spaceId: string;
      userId: string;
      organizationId: string;
      requestId: string;
      publicationId: string;
      revisionId: string;
      editionId: string;
      version: number;
      contentDigest: string;
      kind: string;
      botId: string | null;
      mode: string;
      createdAt: Date;
      edition: { content: string };
    }[] = [];

    const catalogTx = {
      spaceMember: {
        findFirst: async ({ where }: { where: { spaceId: string; userId: string } }) =>
          where.spaceId === "space-b" && where.userId === "member-b"
            ? { organizationId: "org-1" }
            : null,
      },
      $queryRaw: async (sql: TemplateStringsArray, ...params: unknown[]) => {
        const queryText = sql.join("?");
        if (queryText.includes("learning_reference_dependencies")) {
          const [pubId, edId, revId, ver, digest] = params;
          const match = publishedEntries.find(
            (entry) =>
              !entry.withdrawn &&
              entry.publicationId === pubId &&
              entry.editionId === edId &&
              entry.revisionId === revId &&
              entry.version === ver &&
              entry.contentDigest === digest,
          );
          return match ? [{ kind: match.kind, dependencies: 0 }] : [];
        }
        const [spaceId] = params;
        if (spaceId !== "space-b") return [];
        return publishedEntries
          .filter((entry) => !entry.withdrawn)
          .map((entry) => ({
            publicationId: entry.publicationId,
            editionId: entry.editionId,
            revisionId: entry.revisionId,
            kind: entry.kind,
            version: entry.version,
            audience: entry.audience,
            publishedAt: entry.publishedAt,
            validFrom: entry.validFrom,
            validUntil: entry.validUntil,
            contentDigest: entry.contentDigest,
          }));
      },
      learningAssetEdition: {
        findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
          publishedEntries
            .filter((entry) => where.id.in.includes(entry.editionId))
            .map((entry) => ({
              id: entry.editionId,
              revisionId: entry.revisionId,
              kind: entry.kind,
              contentDigest: entry.contentDigest,
              content: entry.content,
            })),
        findFirst: async ({ where }: { where: { id: string } }) => {
          const match = publishedEntries.find((entry) => entry.editionId === where.id);
          return match ? { content: match.content } : null;
        },
      },
      learningAssetBinding: {
        createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
          for (const item of data) {
            const match = publishedEntries.find((e) => e.editionId === item.editionId)!;
            savedBindings.push({
              id: `binding-${savedBindings.length + 1}`,
              spaceId: String(item.spaceId),
              userId: String(item.userId),
              organizationId: String(item.organizationId),
              requestId: String(item.requestId),
              publicationId: String(item.publicationId),
              revisionId: String(item.revisionId),
              editionId: String(item.editionId),
              version: Number(item.version),
              contentDigest: String(item.contentDigest),
              kind: String(item.kind),
              botId: (item.botId as string | null) ?? null,
              mode: String(item.mode),
              createdAt: timestamp,
              edition: { content: match.content },
            });
          }
          return { count: data.length };
        },
        findFirst: async ({ where }: { where: { requestId: string } }) =>
          savedBindings.find((row) => row.requestId === where.requestId) ?? null,
      },
    };
    const sharedPrisma = {
      $transaction: (fn: (client: typeof catalogTx) => Promise<unknown>) => fn(catalogTx),
    } as unknown as PrismaClient;

    const catalog = learningAssetCatalog(sharedPrisma);
    const refs = learningReferences(sharedPrisma, previewKeySecret);

    // Space B sees ONLY the 2 published assets (knowledge & experience); the other 4 stay invisible.
    const spaceBCatalog = await runAsTenant(spaceBUser, () => catalog(spaceBUser, {}));
    expect(spaceBCatalog.items.map((item) => item.kind)).toEqual(["knowledge", "experience"]);
    expect(spaceBCatalog.items).toHaveLength(2);

    // Space B installs/subscribes to both published items cleanly.
    for (const [idx, item] of spaceBCatalog.items.entries()) {
      const pin = {
        publicationId: item.publicationId,
        revisionId: item.revisionId,
        editionId: item.editionId,
        version: item.version,
        contentDigest: item.contentDigest,
      };
      const previewed = await runAsTenant(spaceBUser, () =>
        refs.previewReference(spaceBUser, { pin, mode: "subscribe", botId: null }),
      );
      const bound = await runAsTenant(spaceBUser, () =>
        refs.reference(spaceBUser, {
          pin,
          mode: "subscribe",
          botId: null,
          previewKey: previewed.previewKey,
          confirmed: true,
          requestId: `ref-space-b-${idx + 1}`,
        }),
      );
      expect(bound.mode).toBe("subscribe");
      expect(bound.pin.revisionId).toBe(item.revisionId);
    }

    // Space B cannot reference an unpublished asset (e.g. skill).
    await expect(
      runAsTenant(spaceBUser, () =>
        refs.previewReference(spaceBUser, {
          pin: {
            publicationId: "pub-skill-unpublished",
            revisionId: "rev-skill-v1",
            editionId: "ed-skill-unpublished",
            version: 1,
            contentDigest: unpublishedSkillDigest,
          },
          mode: "reference",
          botId: null,
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);

    // Unauthorized external space sees nothing and is denied referencing.
    const outsideCatalog = await runAsTenant(unauthorizedSpaceUser, () =>
      catalog(unauthorizedSpaceUser, {}),
    );
    expect(outsideCatalog.items).toEqual([]);
    await expect(
      runAsTenant(unauthorizedSpaceUser, () =>
        refs.previewReference(unauthorizedSpaceUser, {
          pin: {
            publicationId: publishedEntries[0]!.publicationId,
            revisionId: publishedEntries[0]!.revisionId,
            editionId: publishedEntries[0]!.editionId,
            version: 1,
            contentDigest: publishedEntries[0]!.contentDigest,
          },
          mode: "reference",
          botId: null,
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);

    // Withdrawing a published edition immediately blocks recall & activation.
    publishedEntries[0]!.withdrawn = true;
    const afterWithdrawCatalog = await runAsTenant(spaceBUser, () => catalog(spaceBUser, {}));
    expect(afterWithdrawCatalog.items.map((item) => item.kind)).toEqual(["experience"]);
    await expect(
      runAsTenant(spaceBUser, () =>
        refs.previewReference(spaceBUser, {
          pin: {
            publicationId: publishedEntries[0]!.publicationId,
            revisionId: publishedEntries[0]!.revisionId,
            editionId: publishedEntries[0]!.editionId,
            version: 1,
            contentDigest: publishedEntries[0]!.contentDigest,
          },
          mode: "reference",
          botId: null,
        }),
      ),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(
      canActivateRevision({
        revision: { ...knowledgeRevV1, state: "published" },
        review: {
          revisionId: "rev-knowledge-v1",
          authorUserId: "author-a",
          reviewerUserId: "reviewer-a",
          decision: "approved",
          publishedAt: timestamp.toISOString(),
          withdrawnAt: "2026-12-13T01:00:00.000Z",
        },
      }),
    ).toEqual({ allowed: false, reasons: ["withdrawn"] });
  });

  it("Scenario 4 (K3 -> E1 -> E2): ticketless conversation correction proposes v2 draft with four inventory cases, blocks unreviewed v2, rolls out via pin/notify/auto_compatible, and auto-rolls back on metric degradation", () => {
    const candidates = buildSixAssetCandidates();
    const suite: LearningRevision[] = candidates.map((candidate) => ({
      revisionId: `rev-${candidate.kind}-v1`,
      state: "published",
      candidate,
    }));
    const skillV1 = suite.find((rev) => rev.candidate.kind === "skill")!;
    const evolution = learningEvolutionService();

    // 1. Space B member submits a ticketless conversation correction ("在库量包含冻结库存").
    const recorded = evolution.recordFeedbackOutcomes({
      caller: { kind: "self_feedback", actorUserId: "member-b", subjectUserId: "member-b" },
      authorizedSourceKinds: ["conversation", "knowledge"],
      events: [
        {
          id: "corr-frozen-stock-1",
          eventKey: "evt-corr-frozen-stock-1",
          sourceKind: "conversation",
          eventType: "correction",
          caseKey: "space-b-chat-1",
          usedRevisionId: skillV1.revisionId,
          ticketId: null,
          projectId: null,
          bindingId: "bind-space-b-skill",
          occurredAt: "2026-12-12T10:00:00Z",
          summary: "在库量包含冻结库存，排产前必须先扣减 60 件冻结库存，未知语义时暂缓物料结论。",
        },
      ],
    });
    expect(recorded.ticketlessConversationCorrections).toHaveLength(1);

    // 2. Propose v2 draft without altering active v1.
    const proposed = evolution.buildEvolutionProposal({
      activeRevisions: suite,
      feedbackEvents: recorded.allEvents,
      bindings: [
        { bindingId: "bind-space-b-skill", revisionId: skillV1.revisionId, policy: "notify" },
      ],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            kind: "skill",
            topicKey: skillV1.candidate.topicKey,
            title: skillV1.candidate.title,
            scope: skillV1.candidate.scope,
            exclusions: skillV1.candidate.exclusions,
            sourceIds: ["corr-frozen-stock-1"],
            dependencyIds: skillV1.candidate.dependencyIds,
            counterexamples: [
              {
                when: "在库量 480 包含 60 冻结库存",
                expected: "可用 420、缺口 60、最多 105 台草稿",
                sourceIds: ["corr-frozen-stock-1"],
              },
            ],
            reason: "根据跨空间无工单会话纠偏明确在库量扣减冻结库存语义",
            baseRevisionId: skillV1.revisionId,
            body: {
              inputs: [
                "inventory_basis",
                "quantity",
                "frozen_qty",
                "unit_consumption",
                "demand",
                "capacity",
              ],
              steps: [
                "Confirm inventory basis before computing availability",
                "Subtract frozen stock under approved on-hand formula",
                "Emit draft promise awaiting manager approval",
              ],
              outputs: ["draft_plan", "clarification_notice"],
              onMissing: "Pause material conclusion when inventory semantics are unknown",
              tests: [
                "450 available yields 112 units",
                "480 on-hand minus 60 frozen yields 105 units draft",
              ],
            },
          },
        ],
      },
      replayCasesByAsset: {
        [skillV1.revisionId]: buildInventoryCounterexampleCases(),
      },
    });
    expect(proposed.proposals).toHaveLength(1);
    const draft = proposed.proposals[0]!;
    expect(draft.draftRevision.state).toBe("draft");
    expect(draft.pendingReview).toBe(true);
    expect(proposed.activeRevisionMap["skill:inventory.promise"]).toBe(skillV1.revisionId);

    // 3. Compare v1 vs v2 and verify all four inventory regression baseline cases.
    const comparison = evolution.getEvolutionComparison({
      baseline: skillV1,
      candidate: draft.candidate,
      decision: draft.decision,
      evaluation: draft.evaluation,
      feedbackEvents: recorded.allEvents,
      activeRevisions: suite,
      bindings: [{ bindingId: "bind-space-b-skill", revisionId: skillV1.revisionId }],
    });
    expect(comparison.fourQuestions.why.trigger.ticketlessConversation).toBe(true);
    expect(comparison.inventoryOutcomeSummary).toEqual([
      {
        id: "inventory-available-450",
        scenario: "legacy_available_450",
        baselineMaxUnits: 112,
        candidateMaxUnits: 112,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-on-hand-480-frozen-60",
        scenario: "on_hand_subtract_frozen_only",
        baselineMaxUnits: 120,
        candidateMaxUnits: 105,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-available-420-ref-frozen-60",
        scenario: "available_with_reference_frozen",
        baselineMaxUnits: 105,
        candidateMaxUnits: 105,
        candidateMaterialConclusion: "ready",
        candidateCommitmentMode: "draft_only",
      },
      {
        id: "inventory-unknown-480",
        scenario: "unknown_inventory_semantics",
        baselineMaxUnits: 120,
        candidateMaxUnits: null,
        candidateMaterialConclusion: "pending_confirmation",
        candidateCommitmentMode: "draft_only",
      },
    ]);

    // 4. Unreviewed v2 cannot replace active v1.
    const unreviewedGate = evolution.evaluateActivationGate({
      currentActive: skillV1,
      candidate: draft.draftRevision,
      candidateReview: null,
      evaluationStatus: "review",
    });
    expect(unreviewedGate.allowed).toBe(false);
    expect(unreviewedGate.switched).toBe(false);
    expect(unreviewedGate.activeRevisionId).toBe(skillV1.revisionId);
    expect(unreviewedGate.blockedReasons).toEqual(["unreviewed", "unpublished"]);

    // 5. After independent review & publication, execute E2 rollout with pin/notify/auto_compatible policies.
    const approvedV1Review: RevisionReviewRecord = {
      revisionId: skillV1.revisionId,
      authorUserId: "author-a",
      reviewerUserId: "reviewer-a",
      decision: "approved",
      publishedAt: "2026-12-10T00:00:00.000Z",
    };
    const skillV2Published: LearningRevision = {
      revisionId: "rev-skill-v2",
      state: "published",
      candidate: draft.candidate,
    };
    const approvedV2Review: RevisionReviewRecord = {
      revisionId: skillV2Published.revisionId,
      authorUserId: "author-a",
      reviewerUserId: "reviewer-b",
      decision: "approved",
      publishedAt: "2026-12-13T00:00:00.000Z",
    };
    const baselineEntry: ApprovedRevisionEntry = {
      revisionId: skillV1.revisionId,
      revision: skillV1,
      review: approvedV1Review,
      requiredPermissions: ["inventory:read"],
    };
    const candidateEntry: ApprovedRevisionEntry = {
      revisionId: skillV2Published.revisionId,
      revision: skillV2Published,
      review: approvedV2Review,
      requiredPermissions: ["inventory:read"],
    };
    const targets: RolloutTargetBinding[] = [
      {
        bindingId: "bind-pilot-auto",
        spaceId: "space-pilot",
        currentRevisionId: skillV1.revisionId,
        policy: "auto_compatible",
      },
      {
        bindingId: "bind-pilot-pin",
        spaceId: "space-pilot",
        currentRevisionId: skillV1.revisionId,
        policy: "pin",
      },
      {
        bindingId: "bind-pilot-notify",
        spaceId: "space-pilot",
        currentRevisionId: skillV1.revisionId,
        policy: "notify",
      },
      {
        bindingId: "bind-prod-auto",
        spaceId: "space-prod",
        currentRevisionId: skillV1.revisionId,
        policy: "auto_compatible",
      },
    ];

    const rolloutDraft = createRolloutPlan({
      rolloutId: "rollout-skill-v2",
      baseline: baselineEntry,
      candidate: candidateEntry,
      targets,
      canarySpaceIds: ["space-pilot"],
      thresholds: { rollbackCooldownMs: 6 * 60 * 60_000 },
      requestKey: "req-e2-create",
      now: "2026-12-13T01:00:00.000Z",
    });
    const canary = startCanaryRollout({
      plan: rolloutDraft,
      expectedRevision: 1,
      candidate: candidateEntry,
      requestKey: "req-e2-start",
      now: "2026-12-13T01:05:00.000Z",
    });
    const targetById = new Map(canary.plan.targets.map((t) => [t.bindingId, t]));
    expect(targetById.get("bind-pilot-auto")).toMatchObject({
      status: "switched",
      effectiveRevisionId: "rev-skill-v2",
    });
    expect(targetById.get("bind-pilot-pin")).toMatchObject({
      status: "kept_pinned",
      effectiveRevisionId: skillV1.revisionId,
    });
    expect(targetById.get("bind-pilot-notify")).toMatchObject({
      status: "awaiting_confirmation",
      effectiveRevisionId: skillV1.revisionId,
    });
    expect(targetById.get("bind-prod-auto")).toMatchObject({
      status: "pending_gradual",
      effectiveRevisionId: skillV1.revisionId,
    });

    // Explicit confirmation switches the notify target while pin remains locked.
    const confirmedNotify = reevaluateRolloutTarget({
      plan: canary.plan,
      expectedRevision: canary.plan.revision,
      candidate: candidateEntry,
      bindingId: "bind-pilot-notify",
      updatedBinding: { confirmedUpgrade: true },
      requestKey: "req-e2-notify-confirm",
      now: "2026-12-13T01:10:00.000Z",
    });
    expect(
      confirmedNotify.plan.targets.find((t) => t.bindingId === "bind-pilot-notify"),
    ).toMatchObject({ status: "switched", effectiveRevisionId: "rev-skill-v2" });
    expect(
      confirmedNotify.plan.targets.find((t) => t.bindingId === "bind-pilot-pin"),
    ).toMatchObject({ status: "kept_pinned", effectiveRevisionId: skillV1.revisionId });

    // 6. Metric degradation triggers safe automatic rollback to approved v1 and enforces cooldown.
    const degradedMetrics: RolloutWindowMetrics = {
      windowStartAt: "2026-12-13T01:10:00.000Z",
      windowEndAt: "2026-12-13T02:15:00.000Z",
      baseline: {
        sampleCount: 40,
        successCount: 38,
        reworkCount: 2,
        timeoutCount: 0,
        humanInterventionCount: 1,
        consecutiveFailures: 0,
      },
      candidate: {
        sampleCount: 40,
        successCount: 24,
        reworkCount: 16,
        timeoutCount: 4,
        humanInterventionCount: 8,
        consecutiveFailures: 5,
      },
    };
    const windowEval = evaluateRolloutWindow(degradedMetrics);
    expect(windowEval.verdict).toBe("rollback");
    expect(windowEval.triggerReasons.length).toBeGreaterThan(0);

    const rolledBack = advanceRolloutStage({
      plan: confirmedNotify.plan,
      expectedRevision: confirmedNotify.plan.revision,
      candidate: candidateEntry,
      approvedHistory: [baselineEntry, candidateEntry],
      metrics: degradedMetrics,
      requestKey: "req-e2-auto-rollback",
      now: "2026-12-13T02:20:00.000Z",
    });
    expect(rolledBack.plan.stage).toBe("rolled_back");
    expect(
      rolledBack.plan.targets.every((target) => target.effectiveRevisionId === skillV1.revisionId),
    ).toBe(true);
    expect(
      isRevisionInRollbackCooldown(
        rolledBack.plan.rollbackCooldowns,
        "rev-skill-v2",
        "2026-12-13T03:00:00.000Z",
      ).active,
    ).toBe(true);
  });
});
