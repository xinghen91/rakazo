import { createRouterClient, implement, ORPCError } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import { learningEvolutionRpc } from "@rakazo/contracts";
import type {
  ApprovedMcpContract,
  AssetUsageFeedback,
  LearningCandidate,
  LearningKind,
  LearningRevision,
  LearningSource,
  RevisionReviewRecord,
} from "@rakazo/core";
import {
  buildInventoryCounterexampleCases,
  compileLearning,
  INVENTORY_REGRESSION_FIXTURES,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import type { RouterContext } from "../routes/context.js";
import { asTenant } from "../routes/context.js";
import type {
  LearningEvolutionPrismaClient,
  LearningEvolutionRepository,
} from "./evolution-prisma-repository.js";
import { createPrismaLearningEvolutionRepository } from "./evolution-prisma-repository.js";
import { learningEvolutionRoutes } from "./evolution-routes.js";

type MembershipRecord = {
  organizationId: string;
  role: string;
  member: { role: string };
} | null;

const spaceOwnerActor: Actor = {
  spaceId: "space-alpha",
  userId: "owner-1",
  email: "owner@rakazo.test",
  isDeploymentOwner: false,
};

const orgAdminActor: Actor = {
  spaceId: "space-alpha",
  userId: "org-admin-1",
  email: "admin@rakazo.test",
  isDeploymentOwner: false,
};

const regularMemberActor: Actor = {
  spaceId: "space-alpha",
  userId: "member-1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

const guestActor: Actor = {
  spaceId: "space-alpha",
  userId: "guest-1",
  email: "guest@rakazo.test",
  isDeploymentOwner: false,
};

const outsiderActor: Actor = {
  spaceId: "space-beta",
  userId: "member-1",
  email: "member@rakazo.test",
  isDeploymentOwner: false,
};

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

const inventoryContractV2: ApprovedMcpContract = {
  ...inventoryContractV1,
  version: "2",
  outputs: ["available_qty", "on_hand_qty", "frozen_qty"],
};

const projectAlpha: LearningSource = {
  id: "proj-alpha",
  kind: "project",
  caseKey: "project-alpha",
  signal: "accepted",
  text: "Project Alpha checked 450 available footpads at unit consumption 4, demand 120, capacity 130, yielding shortage 30 and max 112 units as draft pending manager approval.",
};

const projectBeta: LearningSource = {
  id: "proj-beta",
  kind: "project",
  caseKey: "project-beta",
  signal: "accepted",
  text: "Project Beta reused the same inventory and capacity check sequence and kept promises in draft until manager approval.",
};

const inventoryPolicyDoc: LearningSource = {
  id: "policy-v1",
  kind: "knowledge",
  caseKey: "inventory-policy-doc",
  signal: "authoritative",
  text: "Promising delivery requires checking available inventory and effective capacity first; without manager approval, output draft only.",
};

function buildPublishedV1Suite(): LearningRevision[] {
  const sharedMeta = {
    topicKey: "inventory.promise",
    scope: "Manufacturing order delivery promise check",
    exclusions: ["Never commit delivery without manager approval"],
    sourceIds: ["proj-alpha", "proj-beta"],
    reason: "Validated across Project Alpha and Project Beta",
  };

  const compiled = compileLearning(
    {
      sources: [projectAlpha, projectBeta, inventoryPolicyDoc],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
    },
    {
      candidates: [
        {
          ...sharedMeta,
          kind: "knowledge",
          title: "Inventory availability rule",
          sourceIds: ["policy-v1"],
          body: {
            rule: "Calculate shortage and max units from available inventory before promising.",
            exceptions: ["Draft only without manager approval"],
          },
        },
        {
          ...sharedMeta,
          kind: "mcp",
          title: "Read-only inventory lookup",
          body: {
            intent: "Read inventory quantities for promise check",
            contractId: inventoryContractV1.id,
          },
        },
        {
          ...sharedMeta,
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
          ...sharedMeta,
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
      ],
    },
  );

  expect(compiled.issues).toEqual([]);
  return compiled.candidates.map((candidate) => ({
    revisionId: `rev-${candidate.kind}-v1`,
    state: "published",
    candidate,
  }));
}

function requireRevisionByKind<Kind extends LearningKind>(
  revisions: readonly LearningRevision[],
  kind: Kind,
): LearningRevision & { candidate: Extract<LearningCandidate, { kind: Kind }> } {
  const match = revisions.find(
    (item): item is LearningRevision & { candidate: Extract<LearningCandidate, { kind: Kind }> } =>
      item.candidate.kind === kind,
  );
  if (!match) throw new Error(`Missing revision for kind ${kind}`);
  return match;
}

function createHarness(options?: {
  memberships?: Record<string, MembershipRecord>;
  tenantActorOverride?: Actor | null;
  skipTenantScope?: boolean;
  prismaEvolutionClient?: LearningEvolutionPrismaClient;
  repository?: LearningEvolutionRepository;
}) {
  const memberships: Record<string, MembershipRecord> = options?.memberships ?? {
    [`${spaceOwnerActor.spaceId}:${spaceOwnerActor.userId}`]: {
      organizationId: "org-1",
      role: "owner",
      member: { role: "member" },
    },
    [`${orgAdminActor.spaceId}:${orgAdminActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "admin" },
    },
    [`${regularMemberActor.spaceId}:${regularMemberActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "member" },
    },
    [`${guestActor.spaceId}:${guestActor.userId}`]: {
      organizationId: "org-1",
      role: "member",
      member: { role: "guest" },
    },
  };

  const findFirst = vi.fn(
    async ({
      where,
    }: {
      where: {
        spaceId: string;
        userId: string;
      };
    }) => memberships[`${where.spaceId}:${where.userId}`] ?? null,
  );

  const deps = {
    prisma: {
      spaceMember: { findFirst },
      ...(options?.prismaEvolutionClient ?? {}),
    } as unknown as PrismaClient,
  } as unknown as RouterDeps;

  const os = implement(learningEvolutionRpc).$context<{ actor: Actor | null }>();
  const authed = os.use(async ({ context, next }) => {
    const actor = context.actor;
    if (!actor) throw new ORPCError("UNAUTHORIZED");
    if (options?.skipTenantScope) {
      return next({ context: { ...context, actor } });
    }
    const tenantActor = options?.tenantActorOverride ?? actor;
    return asTenant(tenantActor, () => next({ context: { ...context, actor } }));
  });

  const router = os.router({
    ...learningEvolutionRoutes(
      {
        deps,
        authed: authed as unknown as RouterContext["authed"],
      } as unknown as RouterContext,
      options?.repository ? { repository: options.repository } : undefined,
    ),
  });

  const clientFor = (actor: Actor | null) =>
    createRouterClient(router, {
      context: { actor },
    });

  return { clientFor, findFirst };
}

function conversationCorrection(revisionId: string): AssetUsageFeedback {
  return {
    id: "corr-on-hand-1",
    eventKey: "evt-corr-on-hand-1",
    sourceKind: "conversation",
    eventType: "correction",
    caseKey: "chat-on-hand-1",
    usedRevisionId: revisionId,
    ticketId: null,
    projectId: null,
    bindingId: "bind-skill-1",
    occurredAt: "2026-12-12T10:00:00Z",
    summary: "New ERP on-hand stock includes 60 frozen footpads; subtract frozen stock first.",
  };
}

describe("learningEvolutionRoutes", () => {
  it("supports member self-feedback and manager outcome recording with deduplication", async () => {
    const { clientFor, findFirst } = createHarness();
    const memberClient = clientFor(regularMemberActor);
    const ownerClient = clientFor(spaceOwnerActor);
    const correction = conversationCorrection("rev-skill-v1");

    const firstPass = await memberClient.learningEvolution.recordOutcome({
      events: [correction],
    });
    expect(firstPass.acceptedEvents).toHaveLength(1);
    expect(firstPass.deduplicatedEventKeys).toEqual([]);
    expect(firstPass.ticketlessConversationCorrections).toHaveLength(1);
    expect(firstPass.summariesByRevision["rev-skill-v1"]?.conversationCorrections).toBe(1);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          spaceId: regularMemberActor.spaceId,
          userId: regularMemberActor.userId,
        }),
      }),
    );

    const replay = await memberClient.learningEvolution.recordOutcome({
      existingEvents: firstPass.allEvents,
      events: [correction],
    });
    expect(replay.acceptedEvents).toEqual([]);
    expect(replay.deduplicatedEventKeys).toEqual([correction.eventKey]);

    const managerAcceptance = await ownerClient.learningEvolution.recordOutcome({
      events: [
        {
          id: "acc-1",
          eventKey: "evt-acc-1",
          sourceKind: "acceptance",
          eventType: "accepted",
          caseKey: "ticket-alpha-1",
          usedRevisionId: "rev-skill-v1",
          ticketId: "ticket-alpha-1",
          projectId: "project-alpha",
          occurredAt: "2026-12-12T10:30:00Z",
          summary: "Manager accepted the draft promise after subtracting frozen stock.",
        },
      ],
    });
    expect(managerAcceptance.acceptedEvents).toHaveLength(1);
    expect(managerAcceptance.summariesByRevision["rev-skill-v1"]?.firstPassAcceptedInstances).toBe(
      1,
    );
  });

  it("proposes v2 drafts without mutating v1 active revisions and compares four inventory baseline cases", async () => {
    const { clientFor } = createHarness();
    const adminClient = clientFor(orgAdminActor);
    const suite = buildPublishedV1Suite();
    const skillV1 = requireRevisionByKind(suite, "skill");
    const agentV1 = requireRevisionByKind(suite, "agent");
    const correction = conversationCorrection(skillV1.revisionId);

    const proposed = await adminClient.learningEvolution.propose({
      activeRevisions: suite,
      feedbackEvents: [correction],
      learningSources: [projectAlpha, projectBeta],
      bindings: [{ bindingId: "bind-skill-1", revisionId: skillV1.revisionId, policy: "notify" }],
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
            sourceIds: ["proj-alpha", "proj-beta", correction.id],
            dependencyIds: skillV1.candidate.dependencyIds,
            counterexamples: [
              {
                when: "ERP returns on-hand 480 with 60 frozen",
                expected: "Available 420, shortage 60, max 105 units draft",
                sourceIds: [correction.id],
              },
            ],
            reason: "Revise skill for on-hand minus frozen semantics",
            baseRevisionId: skillV1.revisionId,
            body: {
              ...skillV1.candidate.body,
              inputs: [
                "inventory_basis",
                "quantity",
                "frozen_qty",
                "unit_consumption",
                "demand",
                "capacity",
              ],
              onMissing:
                "Pause material conclusion when inventory semantics are unknown and keep capacity calculation",
            },
          },
          {
            kind: "agent",
            topicKey: agentV1.candidate.topicKey,
            title: agentV1.candidate.title,
            scope: agentV1.candidate.scope,
            exclusions: agentV1.candidate.exclusions,
            sourceIds: ["proj-alpha", "proj-beta", correction.id],
            dependencyIds: agentV1.candidate.dependencyIds,
            reason: "Evidence supplemented without material agent change",
            baseRevisionId: agentV1.revisionId,
            body: agentV1.candidate.body,
          },
        ],
      },
      replayCasesByAsset: {
        [skillV1.revisionId]: buildInventoryCounterexampleCases(),
      },
    });

    expect(proposed.compiled.issues).toEqual([]);
    expect(proposed.proposals).toHaveLength(1);
    expect(proposed.unchangedDecisions).toHaveLength(1);
    expect(proposed.unchangedDecisions[0]?.action).toBe("evidence");
    expect(proposed.activeRevisionMap["skill:inventory.promise"]).toBe(skillV1.revisionId);

    const draft = proposed.proposals[0]!;
    expect(draft.pendingReview).toBe(true);
    expect(draft.draftRevision.state).toBe("draft");
    expect(draft.draftRevision.revisionId).toBe(`${skillV1.revisionId}-candidate`);
    expect(draft.activeRevisionId).toBe(skillV1.revisionId);
    expect(draft.reviewReport.why.trigger.ticketlessConversation).toBe(true);

    const comparison = await adminClient.learningEvolution.compare({
      baseline: skillV1,
      candidate: draft.candidate,
      decision: draft.decision,
      evaluation: draft.evaluation,
      feedbackEvents: [correction],
      activeRevisions: suite,
      bindings: [{ bindingId: "bind-skill-1", revisionId: skillV1.revisionId }],
    });

    expect(comparison.fourQuestions.why.trigger.ticketlessConversation).toBe(true);
    expect(comparison.fourQuestions.whatChanges.addedCounterexamples).toHaveLength(1);
    expect(comparison.fourQuestions.impact.affectedBindings).toEqual(["bind-skill-1"]);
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

    const observedComparison = await adminClient.learningEvolution.compare({
      baseline: skillV1,
      candidate: draft.candidate,
      decision: draft.decision,
      evaluation: draft.evaluation,
      inventoryRegression: {
        inputs: INVENTORY_REGRESSION_FIXTURES.map((fixture) => ({
          ...fixture,
          origin: "observed" as const,
        })),
        policy: {
          minimumCases: 4,
          requiredScenarios: [
            "legacy_available_450",
            "on_hand_subtract_frozen_only",
            "available_with_reference_frozen",
            "unknown_inventory_semantics",
          ],
          trainingCaseKeys: [],
        },
      },
    });
    expect(observedComparison.inventoryBaseline.evaluation.status).toBe("review");
    expect(observedComparison.inventoryBaseline.evaluation.independentCases).toBe(4);
  });

  it("enforces activation gates for review, audience, reauthorization and binding rollout policies", async () => {
    const { clientFor } = createHarness();
    const ownerClient = clientFor(spaceOwnerActor);
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const mcpV1 = suite.find((item) => item.candidate.kind === "mcp")!;

    const skillV2Draft: LearningRevision = {
      revisionId: "rev-skill-v2",
      state: "draft",
      candidate: {
        ...skillV1.candidate,
        baseRevisionId: skillV1.revisionId,
      },
    };
    const skillV2Published: LearningRevision = { ...skillV2Draft, state: "published" };

    const unreviewed = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Draft,
      candidateReview: null,
      evaluationStatus: "review",
    });
    expect(unreviewed.allowed).toBe(false);
    expect(unreviewed.switched).toBe(false);
    expect(unreviewed.activeRevisionId).toBe(skillV1.revisionId);
    expect(unreviewed.blockedReasons).toEqual(["unreviewed", "unpublished"]);

    const selfReviewed = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: {
        revisionId: skillV2Published.revisionId,
        authorUserId: "owner-1",
        reviewerUserId: "owner-1",
        decision: "approved",
        publishedAt: "2026-12-12T12:00:00Z",
      },
      evaluationStatus: "review",
    });
    expect(selfReviewed.allowed).toBe(false);
    expect(selfReviewed.blockedReasons).toEqual(["self_review_forbidden"]);

    const validReview: RevisionReviewRecord = {
      revisionId: skillV2Published.revisionId,
      authorUserId: "author-1",
      reviewerUserId: "reviewer-2",
      decision: "approved",
      publishedAt: "2026-12-12T12:00:00Z",
      allowedAudienceIds: ["trial-group-a"],
    };

    const outsideAudience = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: validReview,
      evaluationStatus: "review",
      audienceId: "general-org-member",
    });
    expect(outsideAudience.allowed).toBe(false);
    expect(outsideAudience.blockedReasons).toEqual(["outside_approved_audience"]);

    const pinnedHeld = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: validReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "pin",
    });
    expect(pinnedHeld.allowed).toBe(false);
    expect(pinnedHeld.policyHoldReason).toBe("pinned_binding");

    const notifyHeld = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: validReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "notify",
    });
    expect(notifyHeld.allowed).toBe(false);
    expect(notifyHeld.policyHoldReason).toBe("notify_requires_confirmation");

    const notifyConfirmed = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: skillV1,
      candidate: skillV2Published,
      candidateReview: validReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      bindingPolicy: "notify",
      explicitUpgradeConfirmed: true,
    });
    expect(notifyConfirmed.allowed).toBe(true);
    expect(notifyConfirmed.switched).toBe(true);
    expect(notifyConfirmed.activeRevisionId).toBe(skillV2Published.revisionId);
    expect(notifyConfirmed.policyHoldReason).toBeNull();

    const mcpV2Published: LearningRevision = {
      revisionId: "rev-mcp-v2",
      state: "published",
      candidate: {
        ...mcpV1.candidate,
        baseRevisionId: mcpV1.revisionId,
        contract: inventoryContractV2,
      },
    };
    const mcpReview: RevisionReviewRecord = {
      revisionId: mcpV2Published.revisionId,
      authorUserId: "author-1",
      reviewerUserId: "reviewer-2",
      decision: "approved",
      publishedAt: "2026-12-12T12:30:00Z",
      allowedAudienceIds: ["trial-group-a"],
    };

    const reauthBlocked = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: mcpV1,
      candidate: mcpV2Published,
      candidateReview: mcpReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      reauthorized: false,
    });
    expect(reauthBlocked.allowed).toBe(false);
    expect(reauthBlocked.requiresReauthorization).toBe(true);
    expect(reauthBlocked.blockedReasons).toEqual(["reauthorization_required"]);

    const reauthActivated = await ownerClient.learningEvolution.evaluateActivation({
      currentActive: mcpV1,
      candidate: mcpV2Published,
      candidateReview: mcpReview,
      evaluationStatus: "review",
      audienceId: "trial-group-a",
      reauthorized: true,
      bindingPolicy: "auto_compatible",
    });
    expect(reauthActivated.allowed).toBe(true);
    expect(reauthActivated.switched).toBe(true);
    expect(reauthActivated.activeRevisionId).toBe(mcpV2Published.revisionId);
  });

  it("blocks unauthenticated, cross-space, non-member, guest and unauthorized role calls", async () => {
    const suite = buildPublishedV1Suite();
    const skillV1 = suite.find((item) => item.candidate.kind === "skill")!;
    const correction = conversationCorrection(skillV1.revisionId);

    const compareInput = {
      baseline: skillV1,
      candidate: skillV1.candidate,
      decision: {
        kind: "skill" as const,
        topicKey: skillV1.candidate.topicKey,
        baseRevisionId: skillV1.revisionId,
        action: "skip" as const,
        changes: [],
        addedSourceIds: [],
        requiresReauthorization: false,
      },
      evaluation: {
        status: "observe" as const,
        independentCases: 0,
        missingScenarios: [],
        comparisons: [],
      },
    };

    const { clientFor } = createHarness();

    await expect(
      clientFor(null).learningEvolution.recordOutcome({ events: [correction] }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const outsiderClient = clientFor(outsiderActor);
    await expect(
      outsiderClient.learningEvolution.recordOutcome({ events: [correction] }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "SPACE_MEMBERSHIP_REQUIRED" });
    await expect(
      outsiderClient.learningEvolution.evaluateActivation({ currentActive: skillV1 }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "SPACE_MEMBERSHIP_REQUIRED" });

    const guestClient = clientFor(guestActor);
    await expect(
      guestClient.learningEvolution.recordOutcome({ events: [correction] }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "LEARNING_EVOLUTION_FORBIDDEN" });
    await expect(guestClient.learningEvolution.compare(compareInput)).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "LEARNING_EVOLUTION_FORBIDDEN",
    });

    const memberClient = clientFor(regularMemberActor);
    await expect(
      memberClient.learningEvolution.recordOutcome({
        events: [
          { ...correction, id: "acc-forged", eventKey: "evt-acc", sourceKind: "acceptance" },
        ],
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "UNAUTHORIZED_FEEDBACK_SOURCE" });
    await expect(
      memberClient.learningEvolution.propose({
        activeRevisions: suite,
        feedbackEvents: [correction],
        extractionReply: null,
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "LEARNING_EVOLUTION_MANAGER_REQUIRED" });
    await expect(
      memberClient.learningEvolution.evaluateActivation({ currentActive: skillV1 }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "LEARNING_EVOLUTION_MANAGER_REQUIRED" });
    await expect(memberClient.learningEvolution.compare(compareInput)).rejects.toMatchObject({
      kind: "FORBIDDEN",
      code: "LEARNING_EVOLUTION_MANAGER_REQUIRED",
    });

    const ownerClient = clientFor(spaceOwnerActor);
    await expect(
      ownerClient.learningEvolution.recordOutcome({
        events: [{ ...correction, id: "syn-1", eventKey: "evt-syn-1", origin: "synthetic" }],
      }),
    ).rejects.toMatchObject({ kind: "FORBIDDEN", code: "SYNTHETIC_FEEDBACK_FORBIDDEN" });
    await expect(
      ownerClient.learningEvolution.recordOutcome({
        existingEvents: [correction],
        events: [{ ...correction, summary: "Tampered conflicting summary for same eventKey." }],
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "CONFLICTING_FEEDBACK_EVENT" });

    const mismatchedTenantHarness = createHarness({
      tenantActorOverride: { ...spaceOwnerActor, spaceId: "space-other" },
    });
    await expect(
      mismatchedTenantHarness
        .clientFor(spaceOwnerActor)
        .learningEvolution.evaluateActivation({ currentActive: skillV1 }),
    ).rejects.toBeInstanceOf(IsolationError);

    const missingTenantHarness = createHarness({ skipTenantScope: true });
    await expect(
      missingTenantHarness
        .clientFor(spaceOwnerActor)
        .learningEvolution.recordOutcome({ events: [correction] }),
    ).rejects.toBeInstanceOf(IsolationError);

    await expect(
      runAsTenant(spaceOwnerActor, () =>
        ownerClient.learningEvolution.recordOutcome({
          events: [correction],
          caller: { kind: "authorized_service", serviceId: "spoofed" },
        } as never),
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("persists outcomes and proposals via default Prisma injection, deduplicates replays across restarts without existingEvents, and isolates spaces", async () => {
    type OutcomeRow = {
      id: string;
      organizationId: string;
      spaceId: string;
      eventKey: string;
      assetRevisionId: string;
      sourceKind: string;
      record: unknown;
      createdAt: Date;
    };
    type ProposalRow = {
      id: string;
      organizationId: string;
      spaceId: string;
      assetKey: string;
      baselineRevisionId: string | null;
      candidateRevisionId: string;
      status: string;
      record: unknown;
      createdAt: Date;
      updatedAt: Date;
    };
    const outcomes = new Map<string, OutcomeRow>();
    const proposals = new Map<string, ProposalRow>();

    const buildEvolutionPrisma = (): LearningEvolutionPrismaClient => {
      const tx = {
        learningEvolutionOutcome: {
          async findMany({
            where,
          }: {
            where: {
              organizationId: string;
              spaceId: string;
              assetRevisionId?: { in: string[] };
            };
          }) {
            const rows: OutcomeRow[] = [];
            for (const row of outcomes.values()) {
              if (row.organizationId !== where.organizationId || row.spaceId !== where.spaceId) {
                continue;
              }
              if (
                where.assetRevisionId?.in &&
                !where.assetRevisionId.in.includes(row.assetRevisionId)
              ) {
                continue;
              }
              rows.push(structuredClone(row));
            }
            return rows.sort(
              (left, right) =>
                left.createdAt.getTime() - right.createdAt.getTime() ||
                left.id.localeCompare(right.id),
            );
          },
          async createMany({
            data,
            skipDuplicates,
          }: {
            data: Array<{
              id: string;
              organizationId: string;
              spaceId: string;
              eventKey: string;
              assetRevisionId: string;
              sourceKind: string;
              record: unknown;
              createdAt?: Date;
            }>;
            skipDuplicates?: boolean;
          }) {
            let count = 0;
            for (const item of data) {
              const key = JSON.stringify([item.spaceId, item.eventKey]);
              if (outcomes.has(key)) {
                if (skipDuplicates) continue;
                throw new Error("Duplicate outcome");
              }
              outcomes.set(key, {
                ...item,
                record: structuredClone(item.record),
                createdAt: item.createdAt ?? new Date(),
              });
              count += 1;
            }
            return { count };
          },
        },
        learningEvolutionProposal: {
          async findMany({
            where,
          }: {
            where: { organizationId: string; spaceId: string; assetKey?: string };
          }) {
            const rows: ProposalRow[] = [];
            for (const row of proposals.values()) {
              if (row.organizationId !== where.organizationId || row.spaceId !== where.spaceId) {
                continue;
              }
              if (where.assetKey && row.assetKey !== where.assetKey) continue;
              rows.push(structuredClone(row));
            }
            return rows.sort(
              (left, right) =>
                right.updatedAt.getTime() - left.updatedAt.getTime() ||
                left.id.localeCompare(right.id),
            );
          },
          async upsert({
            where,
            create,
            update,
          }: {
            where: {
              spaceId_assetKey_candidateRevisionId: {
                spaceId: string;
                assetKey: string;
                candidateRevisionId: string;
              };
            };
            create: {
              id: string;
              organizationId: string;
              spaceId: string;
              assetKey: string;
              baselineRevisionId: string | null;
              candidateRevisionId: string;
              status: string;
              record: unknown;
              createdAt?: Date;
              updatedAt?: Date;
            };
            update: {
              baselineRevisionId: string | null;
              status: string;
              record: unknown;
              updatedAt?: Date;
            };
          }) {
            const key = JSON.stringify([
              where.spaceId_assetKey_candidateRevisionId.spaceId,
              where.spaceId_assetKey_candidateRevisionId.assetKey,
              where.spaceId_assetKey_candidateRevisionId.candidateRevisionId,
            ]);
            const existing = proposals.get(key);
            const next: ProposalRow = existing
              ? {
                  ...existing,
                  ...update,
                  record: structuredClone(update.record),
                  updatedAt: update.updatedAt ?? new Date(),
                }
              : {
                  ...create,
                  record: structuredClone(create.record),
                  createdAt: create.createdAt ?? new Date(),
                  updatedAt: create.updatedAt ?? new Date(),
                };
            proposals.set(key, next);
            return structuredClone(next);
          },
        },
      };
      return {
        ...tx,
        async $transaction<T>(fn: (inner: typeof tx) => Promise<T>): Promise<T> {
          return fn(tx);
        },
      };
    };

    const spaceBetaOwnerActor: Actor = {
      spaceId: "space-beta",
      userId: "owner-beta-1",
      email: "owner-beta@rakazo.test",
      isDeploymentOwner: false,
    };
    const memberships: Record<string, MembershipRecord> = {
      [`${spaceOwnerActor.spaceId}:${spaceOwnerActor.userId}`]: {
        organizationId: "org-1",
        role: "owner",
        member: { role: "member" },
      },
      [`${spaceBetaOwnerActor.spaceId}:${spaceBetaOwnerActor.userId}`]: {
        organizationId: "org-1",
        role: "owner",
        member: { role: "member" },
      },
    };

    const suite = buildPublishedV1Suite();
    const skillV1 = requireRevisionByKind(suite, "skill");
    const correction = conversationCorrection(skillV1.revisionId);

    // First process: record outcome and generate proposal via default Prisma repository.
    const firstProcess = createHarness({
      memberships,
      prismaEvolutionClient: buildEvolutionPrisma(),
    });
    const ownerBeforeRestart = firstProcess.clientFor(spaceOwnerActor);
    const firstRecord = await ownerBeforeRestart.learningEvolution.recordOutcome({
      events: [correction],
    });
    expect(firstRecord.acceptedEvents).toHaveLength(1);
    expect(firstRecord.deduplicatedEventKeys).toEqual([]);
    expect(outcomes.size).toBe(1);

    const proposePayload = {
      activeRevisions: suite,
      feedbackEvents: [correction],
      learningSources: [projectAlpha, projectBeta],
      bindings: [
        { bindingId: "bind-skill-1", revisionId: skillV1.revisionId, policy: "notify" as const },
      ],
      approvedContracts: [inventoryContractV1],
      dependencyIds: ["rev-knowledge-v1", "rev-mcp-v1", "rev-skill-v1"],
      extractionReply: {
        candidates: [
          {
            kind: "skill" as const,
            topicKey: skillV1.candidate.topicKey,
            title: skillV1.candidate.title,
            scope: skillV1.candidate.scope,
            exclusions: skillV1.candidate.exclusions,
            sourceIds: ["proj-alpha", "proj-beta", correction.id],
            dependencyIds: skillV1.candidate.dependencyIds,
            counterexamples: [
              {
                when: "ERP returns on-hand 480 with 60 frozen",
                expected: "Available 420, shortage 60, max 105 units draft",
                sourceIds: [correction.id],
              },
            ],
            reason: "Revise skill for on-hand minus frozen semantics",
            baseRevisionId: skillV1.revisionId,
            body: {
              ...skillV1.candidate.body,
              inputs: ["inventory_basis", "quantity", "frozen_qty", "unit_consumption"],
            },
          },
        ],
      },
      replayCasesByAsset: {
        [skillV1.revisionId]: buildInventoryCounterexampleCases(),
      },
    };
    const firstProposal = await ownerBeforeRestart.learningEvolution.propose(proposePayload);
    expect(firstProposal.proposals).toHaveLength(1);
    expect(proposals.size).toBe(1);

    // Second process (simulated cold restart): new router + Prisma client backed by same tables.
    const restartedProcess = createHarness({
      memberships,
      prismaEvolutionClient: buildEvolutionPrisma(),
    });
    const ownerAfterRestart = restartedProcess.clientFor(spaceOwnerActor);

    // Replay same event WITHOUT passing existingEvents: server auto-deduplicates from DB.
    const replayedWithoutExisting = await ownerAfterRestart.learningEvolution.recordOutcome({
      events: [correction],
    });
    expect(replayedWithoutExisting.acceptedEvents).toEqual([]);
    expect(replayedWithoutExisting.deduplicatedEventKeys).toEqual([correction.eventKey]);
    expect(replayedWithoutExisting.allEvents).toHaveLength(1);
    expect(outcomes.size).toBe(1);

    // Conflicting summary for same persisted eventKey is still rejected after restart.
    await expect(
      ownerAfterRestart.learningEvolution.recordOutcome({
        events: [{ ...correction, summary: "Conflicting replay payload after restart." }],
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "CONFLICTING_FEEDBACK_EVENT" });

    // Re-running propose after restart idempotently upserts without duplicate rows.
    await ownerAfterRestart.learningEvolution.propose(proposePayload);
    expect(proposals.size).toBe(1);

    const verifyRepo = createPrismaLearningEvolutionRepository(buildEvolutionPrisma());
    const persistedProposals = await verifyRepo.listProposals({
      organizationId: "org-1",
      spaceId: "space-alpha",
    });
    expect(persistedProposals).toHaveLength(1);
    expect(persistedProposals[0]?.draftRevision.revisionId).toBe(
      firstProposal.proposals[0]?.draftRevision.revisionId,
    );

    // Another space in the same org is isolated: same eventKey is accepted independently and sees no space-alpha proposals.
    const betaOwner = restartedProcess.clientFor(spaceBetaOwnerActor);
    const betaOutcome = await betaOwner.learningEvolution.recordOutcome({
      events: [correction],
    });
    expect(betaOutcome.acceptedEvents).toHaveLength(1);
    expect(betaOutcome.deduplicatedEventKeys).toEqual([]);
    expect(outcomes.size).toBe(2);
    expect(
      await verifyRepo.listProposals({ organizationId: "org-1", spaceId: "space-beta" }),
    ).toEqual([]);
  });
});
