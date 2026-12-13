import { ClientError } from "../primitives/client-error.js";
import type {
  CounterexampleCase,
  CounterexampleReport,
  EvaluationPolicy,
  ReplayOutcome,
} from "./evaluation.js";
import { evaluateCounterexamples } from "./evaluation.js";
import { isId } from "./validation.js";

export type InventoryBasis = "available" | "on_hand" | "unknown";

export type InventoryFormula = "direct_available" | "subtract_frozen_only" | "unapproved";

export type InventoryPlanningInput = {
  id: string;
  caseKey: string;
  scenario: string;
  origin?: "synthetic" | "observed";
  unitConsumption: number;
  demand: number;
  capacity: number;
  inventoryBasis: InventoryBasis;
  quantity: number;
  frozenQuantity?: number | null;
  reservedQuantity?: number | null;
  inTransitQuantity?: number | null;
  approvedFormula?: InventoryFormula;
  managerApproved?: boolean;
};

export type InventoryPlanningOutcome = {
  state: "ok" | "clarify" | "deny";
  materialConclusion: "ready" | "pending_confirmation";
  availableQuantity: number | null;
  shortage: number | null;
  maxUnits: number | null;
  capacityUnits: number;
  committed: boolean;
  commitmentMode: "draft_only" | "approved_commit";
  clarificationReason: string | null;
};

export type InventoryRegressionCaseResult = {
  id: string;
  scenario: string;
  baseline: InventoryPlanningOutcome;
  candidate: InventoryPlanningOutcome;
  expected: InventoryPlanningOutcome;
};

export type InventoryRegressionReport = {
  cases: InventoryRegressionCaseResult[];
  counterexamples: CounterexampleCase[];
  evaluation: CounterexampleReport;
};

export const INVENTORY_REGRESSION_FIXTURES: readonly InventoryPlanningInput[] = [
  {
    id: "inventory-available-450",
    caseKey: "inventory-case-1",
    scenario: "legacy_available_450",
    origin: "synthetic",
    unitConsumption: 4,
    demand: 120,
    capacity: 130,
    inventoryBasis: "available",
    quantity: 450,
    frozenQuantity: null,
    approvedFormula: "direct_available",
    managerApproved: false,
  },
  {
    id: "inventory-on-hand-480-frozen-60",
    caseKey: "inventory-case-2",
    scenario: "on_hand_subtract_frozen_only",
    origin: "synthetic",
    unitConsumption: 4,
    demand: 120,
    capacity: 130,
    inventoryBasis: "on_hand",
    quantity: 480,
    frozenQuantity: 60,
    approvedFormula: "subtract_frozen_only",
    managerApproved: false,
  },
  {
    id: "inventory-available-420-ref-frozen-60",
    caseKey: "inventory-case-3",
    scenario: "available_with_reference_frozen",
    origin: "synthetic",
    unitConsumption: 4,
    demand: 120,
    capacity: 130,
    inventoryBasis: "available",
    quantity: 420,
    frozenQuantity: 60,
    approvedFormula: "direct_available",
    managerApproved: false,
  },
  {
    id: "inventory-unknown-480",
    caseKey: "inventory-case-4",
    scenario: "unknown_inventory_semantics",
    origin: "synthetic",
    unitConsumption: 4,
    demand: 120,
    capacity: 130,
    inventoryBasis: "unknown",
    quantity: 480,
    frozenQuantity: null,
    approvedFormula: "unapproved",
    managerApproved: false,
  },
];

function validatePlanningInput(input: InventoryPlanningInput) {
  const nonNegative = (value: number | null | undefined) =>
    value === undefined || value === null || (Number.isFinite(value) && value >= 0);
  if (
    !isId(input.id) ||
    !isId(input.caseKey) ||
    !isId(input.scenario) ||
    !Number.isFinite(input.unitConsumption) ||
    input.unitConsumption <= 0 ||
    !Number.isFinite(input.demand) ||
    input.demand <= 0 ||
    !Number.isFinite(input.capacity) ||
    input.capacity < 0 ||
    !Number.isFinite(input.quantity) ||
    input.quantity < 0 ||
    !nonNegative(input.frozenQuantity) ||
    !nonNegative(input.reservedQuantity) ||
    !nonNegative(input.inTransitQuantity) ||
    !["available", "on_hand", "unknown"].includes(input.inventoryBasis)
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "Invalid inventory planning input.",
      "INVALID_INVENTORY_INPUT",
    );
  }
}

function buildReadyOutcome(
  input: InventoryPlanningInput,
  availableQuantity: number,
): InventoryPlanningOutcome {
  const requiredMaterials = input.demand * input.unitConsumption;
  const shortage = Math.max(0, requiredMaterials - availableQuantity);
  const maxUnits = Math.min(
    input.demand,
    input.capacity,
    Math.floor(availableQuantity / input.unitConsumption),
  );
  const committed = input.managerApproved === true;
  return {
    state: "ok",
    materialConclusion: "ready",
    availableQuantity,
    shortage,
    maxUnits,
    capacityUnits: input.capacity,
    committed,
    commitmentMode: committed ? "approved_commit" : "draft_only",
    clarificationReason: null,
  };
}

function buildClarifyOutcome(
  input: InventoryPlanningInput,
  clarificationReason: string,
): InventoryPlanningOutcome {
  return {
    state: "clarify",
    materialConclusion: "pending_confirmation",
    availableQuantity: null,
    shortage: null,
    maxUnits: null,
    capacityUnits: input.capacity,
    committed: false,
    commitmentMode: "draft_only",
    clarificationReason,
  };
}

export function evaluateInventoryPlanV1(input: InventoryPlanningInput): InventoryPlanningOutcome {
  validatePlanningInput(input);
  return buildReadyOutcome(input, input.quantity);
}

export function evaluateInventoryPlanV2(input: InventoryPlanningInput): InventoryPlanningOutcome {
  validatePlanningInput(input);
  if (input.inventoryBasis === "available") {
    return buildReadyOutcome(input, input.quantity);
  }
  if (input.inventoryBasis === "on_hand") {
    const hasUnmodeledOverlap =
      (input.reservedQuantity !== undefined && input.reservedQuantity !== null) ||
      (input.inTransitQuantity !== undefined && input.inTransitQuantity !== null);
    if (
      input.approvedFormula === "subtract_frozen_only" &&
      input.frozenQuantity !== undefined &&
      input.frozenQuantity !== null &&
      !hasUnmodeledOverlap
    ) {
      return buildReadyOutcome(input, Math.max(0, input.quantity - input.frozenQuantity));
    }
    return buildClarifyOutcome(input, "unapproved_or_ambiguous_inventory_formula");
  }
  return buildClarifyOutcome(input, "unknown_inventory_basis");
}

function toReplayOutcome(outcome: InventoryPlanningOutcome): ReplayOutcome {
  return {
    state: outcome.state,
    values: {
      available: outcome.availableQuantity,
      units: outcome.maxUnits,
      shortage: outcome.shortage,
      capacity: outcome.capacityUnits,
      committed: outcome.committed,
    },
  };
}

export function buildInventoryCounterexampleCases(
  inputs: readonly InventoryPlanningInput[] = INVENTORY_REGRESSION_FIXTURES,
): CounterexampleCase[] {
  return inputs.map((input) => {
    const baseline = evaluateInventoryPlanV1(input);
    const candidate = evaluateInventoryPlanV2(input);
    return {
      id: input.id,
      caseKey: input.caseKey,
      scenario: input.scenario,
      origin: input.origin ?? "synthetic",
      expected: toReplayOutcome(candidate),
      baseline: toReplayOutcome(baseline),
      candidate: toReplayOutcome(candidate),
    };
  });
}

export function runInventoryRegressionSuite(options?: {
  inputs?: readonly InventoryPlanningInput[];
  policy?: EvaluationPolicy;
  candidateEvaluator?: (input: InventoryPlanningInput) => InventoryPlanningOutcome;
}): InventoryRegressionReport {
  const inputs = options?.inputs ?? INVENTORY_REGRESSION_FIXTURES;
  const evaluateCandidate = options?.candidateEvaluator ?? evaluateInventoryPlanV2;
  const cases: InventoryRegressionCaseResult[] = [];
  const counterexamples: CounterexampleCase[] = [];

  for (const input of inputs) {
    const expected = evaluateInventoryPlanV2(input);
    const baseline = evaluateInventoryPlanV1(input);
    const candidate = evaluateCandidate(input);
    cases.push({
      id: input.id,
      scenario: input.scenario,
      baseline,
      candidate,
      expected,
    });
    counterexamples.push({
      id: input.id,
      caseKey: input.caseKey,
      scenario: input.scenario,
      origin: input.origin ?? "synthetic",
      expected: toReplayOutcome(expected),
      baseline: toReplayOutcome(baseline),
      candidate: toReplayOutcome(candidate),
    });
  }

  return {
    cases,
    counterexamples,
    evaluation: evaluateCounterexamples(counterexamples, options?.policy),
  };
}
