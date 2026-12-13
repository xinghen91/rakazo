// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { LearningEvolutionPanel } from "./LearningEvolutionPanel";

const calls: { space: string | null; path: string; input: unknown }[] = [];
let replies: Record<string, unknown>;
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;

const skillCandidateV1 = {
  kind: "skill" as const,
  topicKey: "inventory.promise",
  title: "Order material and capacity check",
  scope: "Manufacturing order delivery promise check",
  exclusions: ["Never commit delivery without manager approval"],
  sourceIds: ["proj-alpha", "proj-beta"],
  conflictIds: [],
  dependencyIds: [],
  counterexamples: [],
  validFrom: null,
  validUntil: null,
  reason: "Validated across Project Alpha and Project Beta",
  baseRevisionId: null,
  independentCases: 2,
  status: "draft" as const,
  requiresReview: true as const,
  contract: null,
  body: {
    inputs: ["available_qty", "unit_consumption", "demand", "capacity"],
    steps: ["Read inventory quantity", "Compute shortage and max units", "Emit draft promise"],
    outputs: ["draft_plan"],
    onMissing: "Pause material conclusion and ask for inventory quantity",
    tests: ["450 available yields shortage 30 and max 112 units"],
  },
};

const skillRevisionV1 = {
  revisionId: "rev-skill-v1",
  state: "published" as const,
  candidate: skillCandidateV1,
};

const skillCandidateV2 = {
  ...skillCandidateV1,
  sourceIds: ["corr-skill-demo"],
  baseRevisionId: "rev-skill-v1",
  reason: "扣除冻结库存并在未知语义时暂停物料结论",
  counterexamples: [
    {
      when: "ERP returns on-hand 480 with 60 frozen",
      expected: "Available 420, shortage 60, max 105 units draft",
      sourceIds: ["corr-skill-demo"],
    },
  ],
  body: {
    ...skillCandidateV1.body,
    inputs: ["inventory_basis", "quantity", "frozen_qty", "unit_consumption", "demand", "capacity"],
  },
};

const sampleFeedback = {
  id: "corr-skill-demo",
  eventKey: "evt-corr-skill-demo",
  sourceKind: "conversation" as const,
  eventType: "correction" as const,
  caseKey: "case-skill-demo",
  usedRevisionId: "rev-skill-v1",
  ticketId: null,
  projectId: null,
  bindingId: "bind-skill-1",
  origin: "original" as const,
  occurredAt: "2026-12-12T10:00:00Z",
  summary: "ERP 返回的现有库存 480 件包含 60 件冻结库存。",
};

const sampleDecision = {
  kind: "skill" as const,
  topicKey: "inventory.promise",
  baseRevisionId: "rev-skill-v1",
  action: "revise" as const,
  changes: [
    {
      field: "body.inputs",
      before: ["available_qty", "unit_consumption"],
      after: ["inventory_basis", "quantity", "frozen_qty"],
    },
  ],
  addedSourceIds: ["corr-skill-demo"],
  requiresReauthorization: false,
};

const sampleEvaluation = {
  status: "review" as const,
  independentCases: 4,
  missingScenarios: [],
  comparisons: [
    {
      id: "inventory-on-hand-480-frozen-60",
      scenario: "on_hand_subtract_frozen_only",
      baseline: { verdict: "fail" as const, mismatches: ["values.units"], violations: [] },
      candidate: { verdict: "pass" as const, mismatches: [], violations: [] },
      change: "improved" as const,
    },
  ],
};

const sampleReviewReport = {
  kind: "skill" as const,
  topicKey: "inventory.promise",
  baseRevisionId: "rev-skill-v1",
  requiresReview: true as const,
  requiresReauthorization: false,
  lifecycleState: "pending_review" as const,
  recommendation: "ready_for_review" as const,
  why: {
    reason: "扣除冻结库存并在未知语义时暂停物料结论",
    trigger: {
      sourceKinds: ["conversation" as const],
      ticketlessConversation: true,
      eventIds: ["corr-skill-demo"],
    },
    addedSourceIds: ["corr-skill-demo"],
    feedbackSummary: null,
  },
  whatChanges: {
    action: "revise" as const,
    fieldChanges: sampleDecision.changes,
    addedCounterexamples: skillCandidateV2.counterexamples,
    removedCounterexamples: [],
    permissionImpact: {
      requiresReauthorization: false,
      addedDependencies: [],
      contractChanged: false,
    },
  },
  impact: {
    affectedBindings: ["bind-skill-1"],
    coUsedCombinations: [],
  },
  evidenceGaps: {
    status: "review" as const,
    independentCases: 4,
    missingScenarios: [],
    uncertainCaseIds: [],
    failedCaseIds: [],
    hardConstraintFailures: [],
  },
  replaySummary: {
    total: 4,
    baselinePassed: 2,
    candidatePassed: 4,
    improved: 2,
    regressed: 0,
    unchanged: 2,
    uncertain: 0,
  },
  comparisons: sampleEvaluation.comparisons,
};

const defaultRecordOutcomeReply = {
  acceptedEvents: [sampleFeedback],
  deduplicatedEventKeys: [],
  allEvents: [sampleFeedback],
  learningSources: [
    {
      id: sampleFeedback.id,
      kind: "conversation" as const,
      caseKey: sampleFeedback.caseKey,
      text: sampleFeedback.summary,
      origin: "original" as const,
      signal: "correction" as const,
      usedRevisionId: "rev-skill-v1",
    },
  ],
  summariesByRevision: {
    "rev-skill-v1": {
      revisionId: "rev-skill-v1",
      totalEvents: 1,
      exposureOnlyInstances: 0,
      concludedInstances: 1,
      firstPassAcceptedInstances: 0,
      firstPassAcceptanceRate: { numerator: 0, denominator: 1, rate: 0 },
      reworkInstances: 0,
      pendingInstances: 0,
      withdrawnInstances: 0,
      correctionInstances: 1,
      conversationCorrections: 1,
      attributionBreakdown: {
        asset: 1,
        model: 0,
        input_quality: 0,
        interface_fault: 0,
        rule_change: 0,
        permission_denied: 0,
      },
      coUsedCombinations: [],
      triggerEventIds: [sampleFeedback.id],
    },
  },
  ticketlessConversationCorrections: [sampleFeedback],
};

const defaultProposeReply = {
  affectedAssets: [
    {
      revisionId: "rev-skill-v1",
      kind: "skill" as const,
      topicKey: "inventory.promise",
      reasons: ["direct_usage" as const],
      triggerEventIds: [sampleFeedback.id],
      viaRevisionIds: [],
      affectedBindingIds: ["bind-skill-1"],
    },
  ],
  compiled: {
    candidates: [skillCandidateV2],
    decisions: [sampleDecision],
    issues: [],
  },
  proposals: [
    {
      baseRevisionId: "rev-skill-v1",
      kind: "skill" as const,
      topicKey: "inventory.promise",
      candidate: skillCandidateV2,
      decision: sampleDecision,
      evaluation: sampleEvaluation,
      reviewReport: sampleReviewReport,
      activeRevisionId: "rev-skill-v1",
      pendingReview: true as const,
      draftRevision: {
        revisionId: "rev-skill-v1-candidate",
        state: "draft" as const,
        candidate: skillCandidateV2,
      },
    },
  ],
  unchangedDecisions: [],
  activeRevisionMap: { "skill:inventory.promise": "rev-skill-v1" },
  preservedActiveRevisions: [skillRevisionV1],
};

const defaultCompareReply = {
  reviewReport: sampleReviewReport,
  fourQuestions: {
    why: sampleReviewReport.why,
    whatChanges: sampleReviewReport.whatChanges,
    impact: sampleReviewReport.impact,
    evidenceGaps: sampleReviewReport.evidenceGaps,
  },
  affectedAssets: defaultProposeReply.affectedAssets,
  inventoryBaseline: {
    cases: [],
    counterexamples: [],
    evaluation: sampleEvaluation,
  },
  inventoryOutcomeSummary: [
    {
      id: "inventory-available-450",
      scenario: "legacy_available_450",
      baselineMaxUnits: 112,
      candidateMaxUnits: 112,
      candidateMaterialConclusion: "ready" as const,
      candidateCommitmentMode: "draft_only" as const,
    },
    {
      id: "inventory-on-hand-480-frozen-60",
      scenario: "on_hand_subtract_frozen_only",
      baselineMaxUnits: 120,
      candidateMaxUnits: 105,
      candidateMaterialConclusion: "ready" as const,
      candidateCommitmentMode: "draft_only" as const,
    },
    {
      id: "inventory-available-420-ref-frozen-60",
      scenario: "available_with_reference_frozen",
      baselineMaxUnits: 105,
      candidateMaxUnits: 105,
      candidateMaterialConclusion: "ready" as const,
      candidateCommitmentMode: "draft_only" as const,
    },
    {
      id: "inventory-unknown-480",
      scenario: "unknown_inventory_semantics",
      baselineMaxUnits: 120,
      candidateMaxUnits: null,
      candidateMaterialConclusion: "pending_confirmation" as const,
      candidateCommitmentMode: "draft_only" as const,
    },
  ],
};

function failure(code: string, status: number, message = "Operation failed") {
  return Response.json({ json: { defined: false, code, status, message } }, { status });
}

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
  );
  calls.length = 0;
  replies = {
    "learningEvolution/recordOutcome": defaultRecordOutcomeReply,
    "learningEvolution/propose": defaultProposeReply,
    "learningEvolution/evaluateActivation": {
      allowed: false,
      switched: false,
      activeRevisionId: "rev-skill-v1",
      activeRevision: skillRevisionV1,
      candidateRevisionId: "rev-skill-v1-candidate",
      blockedReasons: ["unreviewed", "self_review_forbidden", "reauthorization_required"],
      requiresReauthorization: true,
      policyHoldReason: "pinned_binding",
    },
    "learningEvolution/compare": defaultCompareReply,
  };
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const body = await request.text();
    calls.push({ path, space, input: body ? JSON.parse(body).json : undefined });
    if (!Object.hasOwn(replies, path)) throw new Error(`Unexpected RPC path: ${path}`);
    const data = await replies[path];
    return data instanceof Response ? data : Response.json({ json: data });
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function renderPanel(spaceId = "space-alpha") {
  await act(async () => root.render(<LearningEvolutionPanel spaceId={spaceId} />));
  await settle();
}

function findButton(label: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent?.includes(label));
}

async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
  await settle();
}

describe("LearningEvolutionPanel", () => {
  it("records feedback and creates a draft-only evolution proposal scoped to spaceId", async () => {
    await renderPanel("space-alpha");
    expect(host.textContent).toContain("所有自动演化提案必须经审核后才可发布生效");

    await click(findButton("载入库存四例演示样本"));
    expect(host.textContent).toContain("已载入库存四例演示样本");

    await click(findButton("记录反馈并生成提案"));

    expect(calls.map((call) => [call.path, call.space])).toEqual([
      ["learningEvolution/recordOutcome", "space-alpha"],
      ["learningEvolution/propose", "space-alpha"],
    ]);
    expect(host.textContent).toContain("仅草稿态");
    expect(host.textContent).toContain("待审核");
    expect(host.textContent).toContain("rev-skill-v1-candidate");
    expect(host.textContent).toContain("当前生效版本保持为 rev-skill-v1");
    expect(host.textContent).toContain("已接收反馈 1 条");
  });

  it("evaluates activation gates and displays blocked reasons and policy hold details", async () => {
    await renderPanel("space-beta");

    const reauthToggle = host.querySelector<HTMLElement>('[aria-labelledby][role="switch"]');
    expect(reauthToggle).toBeTruthy();
    await click(reauthToggle);

    await click(findButton("评估激活门槛"));

    const activationCall = calls.find(
      (call) => call.path === "learningEvolution/evaluateActivation",
    );
    expect(activationCall?.space).toBe("space-beta");
    expect(activationCall?.input).toMatchObject({
      requiresReauthorization: true,
      bindingPolicy: "notify",
    });

    expect(host.textContent).toContain("已阻断");
    expect(host.textContent).toContain("保持当前生效版本 rev-skill-v1");
    expect(host.textContent).toContain("未完成独立审核");
    expect(host.textContent).toContain("禁止作者自审");
    expect(host.textContent).toContain("权限或依赖变更，需重新授权");
    expect(host.textContent).toContain("锁版策略保留（pin），需显式确认升级");
  });

  it("renders before/after comparison, four-question summary and four inventory baseline cases", async () => {
    await renderPanel("space-alpha");

    await click(findButton("生成前后对比与库存四例校验"));

    const compareCall = calls.find((call) => call.path === "learningEvolution/compare");
    expect(compareCall?.space).toBe("space-alpha");

    expect(host.textContent).toContain("1. 为什么改");
    expect(host.textContent).toContain("2. 改了什么");
    expect(host.textContent).toContain("3. 影响范围");
    expect(host.textContent).toContain("4. 评测与证据缺口");
    expect(host.textContent).toContain("扣除冻结库存并在未知语义时暂停物料结论");
    expect(host.textContent).toContain("基线通过 2 / 候选通过 4");
    expect(host.textContent).toContain("bind-skill-1");

    expect(host.textContent).toContain("112/112");
    expect(host.textContent).toContain("120→105");
    expect(host.textContent).toContain("105/105");
    expect(host.textContent).toContain("120→待确认");
    expect(host.textContent).toContain("仅草稿");
  });

  it("shows permission warning and error alerts when evolution RPC calls fail", async () => {
    replies["learningEvolution/propose"] = failure(
      "LEARNING_EVOLUTION_MANAGER_REQUIRED",
      403,
      "Only space or organization managers can manage learning evolutions.",
    );
    await renderPanel("space-alpha");

    await click(findButton("记录反馈并生成提案"));
    expect(host.textContent).toContain("当前角色或空间权限不足，无法执行此反馈演化操作。");

    replies["learningEvolution/compare"] = failure(
      "INTERNAL_SERVER_ERROR",
      500,
      "Comparison engine unavailable",
    );
    await click(findButton("生成前后对比与库存四例校验"));
    const alert = host.querySelector('[role="alert"]');
    expect(alert).toBeTruthy();
    expect(alert?.textContent).toBeTruthy();
  });
});
