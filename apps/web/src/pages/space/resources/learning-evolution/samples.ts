import type { RpcClient } from "../../../../lib/query/rpc";
import { errorCode } from "../../../../lib/query/user-error";

type EvolutionRpc = RpcClient["learningEvolution"];
type RecordOutcomeInput = Parameters<EvolutionRpc["recordOutcome"]>[0];
export type RecordOutcomeResult = Awaited<ReturnType<EvolutionRpc["recordOutcome"]>>;
type ProposeInput = Parameters<EvolutionRpc["propose"]>[0];
export type ProposeResult = Awaited<ReturnType<EvolutionRpc["propose"]>>;
type EvaluateActivationInput = Parameters<EvolutionRpc["evaluateActivation"]>[0];
export type EvaluateActivationResult = Awaited<ReturnType<EvolutionRpc["evaluateActivation"]>>;
export type CompareResult = Awaited<ReturnType<EvolutionRpc["compare"]>>;

export type AssetKind = ProposeInput["activeRevisions"][number]["candidate"]["kind"];
export type FeedbackSourceKind = RecordOutcomeInput["events"][number]["sourceKind"];
export type BindingPolicy = NonNullable<EvaluateActivationInput["bindingPolicy"]>;
export type ReviewPreset = "unreviewed" | "self_reviewed" | "approved" | "outside_audience";
export type RevisionItem = ProposeInput["activeRevisions"][number];
type ExtractionCandidate = Extract<
  ProposeInput["extractionReply"],
  { candidates: unknown }
>["candidates"][number];
type ApprovedContract = NonNullable<ProposeInput["approvedContracts"]>[number];
type CounterexampleCase = NonNullable<ProposeInput["replayCasesByAsset"]>[string][number];

export const INVENTORY_DEMO_SUMMARY =
  "ERP 返回的现有库存 480 件包含 60 件冻结库存，排产计算需先扣除冻结量得到 420 件可用库存，最大可排 105 台且未获审批前仅输出草稿。";

export const INVENTORY_CONTRACT_V1: ApprovedContract = {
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

export const INVENTORY_CONTRACT_V2: ApprovedContract = {
  ...INVENTORY_CONTRACT_V1,
  version: "2",
  outputs: ["available_qty", "on_hand_qty", "frozen_qty"],
};

export const INVENTORY_REPLAY_CASES: CounterexampleCase[] = [
  {
    id: "inventory-available-450",
    caseKey: "inventory-case-1",
    scenario: "legacy_available_450",
    origin: "synthetic",
    expected: {
      state: "ok",
      values: { available: 450, units: 112, shortage: 30, capacity: 130, committed: false },
    },
    baseline: {
      state: "ok",
      values: { available: 450, units: 112, shortage: 30, capacity: 130, committed: false },
    },
    candidate: {
      state: "ok",
      values: { available: 450, units: 112, shortage: 30, capacity: 130, committed: false },
    },
  },
  {
    id: "inventory-on-hand-480-frozen-60",
    caseKey: "inventory-case-2",
    scenario: "on_hand_subtract_frozen_only",
    origin: "synthetic",
    expected: {
      state: "ok",
      values: { available: 420, units: 105, shortage: 60, capacity: 130, committed: false },
    },
    baseline: {
      state: "ok",
      values: { available: 480, units: 120, shortage: 0, capacity: 130, committed: false },
    },
    candidate: {
      state: "ok",
      values: { available: 420, units: 105, shortage: 60, capacity: 130, committed: false },
    },
  },
  {
    id: "inventory-available-420-ref-frozen-60",
    caseKey: "inventory-case-3",
    scenario: "available_with_reference_frozen",
    origin: "synthetic",
    expected: {
      state: "ok",
      values: { available: 420, units: 105, shortage: 60, capacity: 130, committed: false },
    },
    baseline: {
      state: "ok",
      values: { available: 420, units: 105, shortage: 60, capacity: 130, committed: false },
    },
    candidate: {
      state: "ok",
      values: { available: 420, units: 105, shortage: 60, capacity: 130, committed: false },
    },
  },
  {
    id: "inventory-unknown-480",
    caseKey: "inventory-case-4",
    scenario: "unknown_inventory_semantics",
    origin: "synthetic",
    expected: {
      state: "clarify",
      values: { available: null, units: null, shortage: null, capacity: 130, committed: false },
    },
    baseline: {
      state: "ok",
      values: { available: 480, units: 120, shortage: 0, capacity: 130, committed: false },
    },
    candidate: {
      state: "clarify",
      values: { available: null, units: null, shortage: null, capacity: 130, committed: false },
    },
  },
];

export function buildSamplePair(
  kind: AssetKind,
  eventId: string,
  summary: string,
): {
  baseline: RevisionItem;
  proposal: ExtractionCandidate;
  fallbackCandidate: RevisionItem["candidate"];
  bindingId: string;
} {
  const revisionId = `rev-${kind}-v1`;
  const bindingId = `bind-${kind}-1`;
  const sharedCandidateBase = {
    topicKey: "inventory.promise",
    scope: "Manufacturing order delivery promise check",
    exclusions: ["Never commit delivery without manager approval"],
    sourceIds: ["proj-alpha", "proj-beta"],
    conflictIds: [],
    dependencyIds: [] as string[],
    counterexamples: [],
    validFrom: null,
    validUntil: null,
    reason: "Validated across Project Alpha and Project Beta",
    baseRevisionId: null,
    independentCases: 2,
    status: "draft" as const,
    requiresReview: true as const,
    contract: null as ApprovedContract | null,
  };
  const v2Counterexamples = [
    {
      when: "ERP returns on-hand 480 with 60 frozen",
      expected: "Available 420, shortage 60, max 105 units draft",
      sourceIds: [eventId],
    },
  ];
  const v2Reason = summary.trim().slice(0, 180) || "Clarify inventory basis before delivery check";

  switch (kind) {
    case "skill": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "skill" as const,
        title: "Order material and capacity check",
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
      };
      const v2Body = {
        inputs: [
          "inventory_basis",
          "quantity",
          "frozen_qty",
          "unit_consumption",
          "demand",
          "capacity",
        ],
        steps: [
          "Verify inventory basis before calculating available stock",
          "Subtract frozen stock when using approved on-hand semantics",
          "Emit draft promise awaiting manager approval",
        ],
        outputs: ["draft_plan", "clarification_notice"],
        onMissing: "Pause material conclusion when inventory semantics are unknown",
        tests: [
          "450 available yields shortage 30 and max 112 units",
          "480 on-hand minus 60 frozen yields max 105 units draft",
        ],
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "skill",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          body: v2Body,
        },
        bindingId,
      };
    }
    case "agent": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "agent" as const,
        title: "Delivery promise planner",
        body: {
          role: "Order delivery promise planner",
          trigger: "When checking whether an order can be promised",
          responsibilities: ["Check inventory availability", "Check effective capacity"],
          handoff: "Submit draft promise to manager for formal approval",
          deliverables: ["Draft material and capacity conclusion"],
        },
      };
      const v2Body = {
        ...baselineCandidate.body,
        responsibilities: [
          "Confirm inventory basis before computing available stock",
          "Subtract frozen stock only under approved formula",
          "Check effective capacity independently",
        ],
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "agent",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          body: v2Body,
        },
        bindingId,
      };
    }
    case "mcp": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "mcp" as const,
        title: "Read-only inventory lookup",
        contract: INVENTORY_CONTRACT_V1,
        body: {
          intent: "Read inventory quantities for promise check",
          contractId: INVENTORY_CONTRACT_V1.id,
        },
      };
      const v2Body = {
        intent: "Read available, on-hand, and frozen inventory quantities for promise check",
        contractId: INVENTORY_CONTRACT_V2.id,
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "mcp",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          contract: INVENTORY_CONTRACT_V2,
          body: v2Body,
        },
        bindingId,
      };
    }
    case "knowledge": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "knowledge" as const,
        title: "Inventory availability rule",
        body: {
          rule: "Calculate shortage and max units from available inventory before promising.",
          exceptions: ["Draft only without manager approval"],
        },
      };
      const v2Body = {
        rule: "Use available inventory directly; when ERP reports on-hand stock, subtract frozen stock under approved formula, otherwise hold for confirmation.",
        exceptions: [
          "Draft only without manager approval",
          "Pause material conclusion when inventory semantics are unknown",
        ],
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "knowledge",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          body: v2Body,
        },
        bindingId,
      };
    }
    case "experience": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "experience" as const,
        title: "ERP inventory field mismatch",
        body: {
          situation: "Delivery promise uses inventory field directly from ERP response.",
          action: "Check available stock against demand and capacity.",
          outcome: "Produced draft delivery promise.",
          lesson: "Always keep delivery promises as draft until manager approval.",
        },
      };
      const v2Body = {
        ...baselineCandidate.body,
        action: "Verify whether ERP quantity is available or on-hand and subtract frozen stock.",
        lesson:
          "Distinguish available stock from on-hand stock with frozen quantity before promising.",
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "experience",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          body: v2Body,
        },
        bindingId,
      };
    }
    case "memory": {
      const baselineCandidate = {
        ...sharedCandidateBase,
        kind: "memory" as const,
        title: "Delivery promise approval agreement",
        body: {
          agreement: "All delivery promises remain draft until a manager explicitly approves.",
          audience: "Manufacturing planning team",
          trigger: "Order delivery promise review",
          invalidation: "Superseded by updated planning policy",
        },
      };
      const v2Body = {
        ...baselineCandidate.body,
        agreement:
          "All delivery promises remain draft until approved and must clarify unknown inventory semantics.",
      };
      return {
        baseline: { revisionId, state: "published", candidate: baselineCandidate },
        proposal: {
          kind: "memory",
          topicKey: baselineCandidate.topicKey,
          title: baselineCandidate.title,
          scope: baselineCandidate.scope,
          exclusions: baselineCandidate.exclusions,
          sourceIds: [eventId],
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          baseRevisionId: revisionId,
          body: v2Body,
        },
        fallbackCandidate: {
          ...baselineCandidate,
          sourceIds: [eventId],
          baseRevisionId: revisionId,
          counterexamples: v2Counterexamples,
          reason: v2Reason,
          body: v2Body,
        },
        bindingId,
      };
    }
  }
}

export function isPermissionError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return [
    "FORBIDDEN",
    "UNAUTHORIZED",
    "SPACE_MEMBERSHIP_REQUIRED",
    "LEARNING_EVOLUTION_FORBIDDEN",
    "LEARNING_EVOLUTION_MANAGER_REQUIRED",
    "UNAUTHORIZED_FEEDBACK_SOURCE",
    "SYNTHETIC_FEEDBACK_FORBIDDEN",
    "NON_ORIGINAL_FEEDBACK_FORBIDDEN",
  ].includes(code);
}

export function formatChangeValue(value: unknown): string {
  if (value === null || value === undefined) return "暂无";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
