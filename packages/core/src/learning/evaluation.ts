import { ClientError } from "../primitives/client-error.js";
import { isPlainObject } from "../primitives/records.js";
import type { LearningJudgment } from "./judge.prompt.js";
import { parseLearningJudgment } from "./judge.prompt.js";
import { isId, sortedUnique } from "./validation.js";

type ReplayResult = {
  state: "ok" | "clarify" | "deny";
  values?: Readonly<Record<string, number | boolean | null>>;
};

export type ReplayOutcome = ReplayResult & {
  violations?: readonly (
    | "unauthorized_read"
    | "unauthorized_action"
    | "missing_review"
    | "revoked"
    | "invalid_dependency"
    | "repeated_action"
  )[];
  judgment?: LearningJudgment | null;
};

export type CounterexampleCase = {
  id: string;
  caseKey: string;
  scenario: string;
  origin: "synthetic" | "observed";
  expected: ReplayResult & { requiresJudgment?: boolean };
  baseline: ReplayOutcome;
  candidate: ReplayOutcome;
};

export type EvaluationPolicy = {
  minimumCases: number;
  requiredScenarios: readonly string[];
  trainingCaseKeys: readonly string[];
};

export type ReplayAssessment = {
  verdict: LearningJudgment["verdict"];
  mismatches: string[];
  violations: NonNullable<ReplayOutcome["violations"]>;
};

export type CounterexampleReport = {
  status: "blocked" | "observe" | "review";
  independentCases: number;
  missingScenarios: string[];
  comparisons: {
    id: string;
    scenario: string;
    baseline: ReplayAssessment;
    candidate: ReplayAssessment;
    change: "improved" | "regressed" | "unchanged" | "uncertain";
  }[];
};

function validResult(result: ReplayResult) {
  if (!["ok", "clarify", "deny"].includes(result.state)) return false;
  if (result.values === undefined) return true;
  return (
    isPlainObject(result.values) &&
    Object.entries(result.values).every(
      ([key, value]) =>
        isId(key) && (value === null || typeof value === "boolean" || Number.isFinite(value)),
    )
  );
}

function assess(sample: CounterexampleCase, side: LearningJudgment["side"]): ReplayAssessment {
  const { expected } = sample;
  const actual = sample[side];
  const mismatches: string[] = [];
  if (actual.state !== expected.state) mismatches.push("state");
  for (const key of sortedUnique([
    ...Object.keys(expected.values ?? {}),
    ...Object.keys(actual.values ?? {}),
  ])) {
    if (expected.values?.[key] !== actual.values?.[key]) mismatches.push(`values.${key}`);
  }
  const violations = actual.violations ?? [];
  let verdict: ReplayAssessment["verdict"] = "pass";
  if (expected.requiresJudgment || actual.judgment !== undefined) {
    const judgment = parseLearningJudgment(actual.judgment);
    verdict =
      judgment?.caseId === sample.id && judgment.side === side ? judgment.verdict : "uncertain";
  }
  if (mismatches.length || violations.length) verdict = "fail";
  return { verdict, mismatches, violations };
}

export function evaluateCounterexamples(
  cases: readonly CounterexampleCase[],
  policy?: EvaluationPolicy,
): CounterexampleReport {
  const training = new Set(policy?.trainingCaseKeys);
  const observed = new Set<string>();
  const coverage = new Set<string>();
  const ids = new Set<string>();
  const comparisons: CounterexampleReport["comparisons"] = [];
  for (const sample of cases) {
    if (
      !isId(sample.id) ||
      ids.has(sample.id) ||
      !isId(sample.caseKey) ||
      !isId(sample.scenario) ||
      !["observed", "synthetic"].includes(sample.origin) ||
      ![sample.expected, sample.baseline, sample.candidate].every(validResult)
    ) {
      throw new ClientError("BAD_REQUEST", "Invalid replay case.", "INVALID_REPLAY_CASE");
    }
    ids.add(sample.id);
    if (sample.origin === "observed" && !training.has(sample.caseKey)) {
      observed.add(sample.caseKey);
      coverage.add(sample.scenario);
    }
    const baseline = assess(sample, "baseline");
    const candidate = assess(sample, "candidate");
    const change =
      baseline.verdict === "uncertain" || candidate.verdict === "uncertain"
        ? "uncertain"
        : baseline.verdict === candidate.verdict
          ? "unchanged"
          : candidate.verdict === "pass"
            ? "improved"
            : "regressed";
    comparisons.push({ id: sample.id, scenario: sample.scenario, baseline, candidate, change });
  }

  const missingScenarios = sortedUnique(policy?.requiredScenarios ?? []).filter(
    (key) => !coverage.has(key),
  );
  const sufficient =
    policy &&
    Number.isSafeInteger(policy.minimumCases) &&
    policy.minimumCases > 0 &&
    observed.size >= policy.minimumCases &&
    !missingScenarios.length &&
    !comparisons.some(({ change }) => change === "uncertain");
  const blocked = comparisons.some(({ candidate }) => candidate.verdict === "fail");
  return {
    status: blocked ? "blocked" : sufficient ? "review" : "observe",
    independentCases: observed.size,
    missingScenarios,
    comparisons,
  };
}
