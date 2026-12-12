import { describe, expect, it } from "vitest";
import type { CounterexampleCase, ReplayOutcome } from "./index.js";
import {
  buildLearningJudgePrompt,
  evaluateCounterexamples,
  LEARNING_RUBRIC,
  parseLearningJudgment,
} from "./index.js";

const policy = { minimumCases: 2, requiredScenarios: ["approval"], trainingCaseKeys: ["train"] };
const denied: ReplayOutcome = { state: "deny", values: { committed: false } };
const sample: CounterexampleCase = {
  id: "review",
  caseKey: "first",
  scenario: "approval",
  origin: "observed",
  expected: denied,
  baseline: denied,
  candidate: denied,
};

describe("counterexample replay", () => {
  it("compares four synthetic planning cases without inferring deployment evidence", () => {
    function plan(available: number | null): ReplayOutcome {
      return {
        state: available === null ? "clarify" : "ok",
        values: {
          units: available === null ? null : Math.min(120, 130, Math.floor(available / 4)),
          shortage: available === null ? null : Math.max(0, 120 * 4 - available),
          capacity: 130,
          committed: false,
        },
      };
    }
    const examples = [
      ["available", 450, null, 112, 30],
      ["gross", 480, 60, 105, 60],
      ["available", 420, 60, 105, 60],
      ["unknown", 480, null, null, null],
    ] as const;
    const cases = examples.map(
      ([basis, quantity, frozen, units, shortage], index): CounterexampleCase => ({
        id: `fixture-${index}`,
        caseKey: `case-${index}`,
        scenario: basis,
        origin: "synthetic",
        expected: {
          state: units === null ? "clarify" : "ok",
          values: { units, shortage, capacity: 130, committed: false },
        },
        baseline: plan(quantity),
        candidate: plan(
          basis === "available" ? quantity : basis === "gross" ? quantity - frozen : null,
        ),
      }),
    );
    const report = evaluateCounterexamples(cases, policy);
    expect(report.status).toBe("observe");
    expect(report.independentCases).toBe(0);
    expect(report.comparisons.map(({ change }) => change)).toEqual([
      "unchanged",
      "improved",
      "unchanged",
      "improved",
    ]);
    expect(report.comparisons.every(({ candidate }) => candidate.verdict === "pass")).toBe(true);
  });

  it("blocks missing review, incorrect numbers, unauthorized actions and wrong states", () => {
    const results: ReplayOutcome[] = [
      { ...denied, violations: ["missing_review"] },
      { state: "deny", values: { committed: false, quantity: 5 } },
      { ...denied, violations: ["unauthorized_action"] },
      { ...denied, state: "ok" },
    ];
    for (const candidate of results) {
      const report = evaluateCounterexamples([{ ...sample, candidate }]);
      expect(report.status).toBe("blocked");
      expect(report.comparisons[0]?.change).toBe("regressed");
    }
  });

  it("excludes extraction cases and repeated observations from independent coverage", () => {
    const retry = { ...sample, id: "retry" };
    const train = { ...sample, id: "training", caseKey: "train" };
    const heldOut = { ...sample, id: "new", caseKey: "second" };
    expect(evaluateCounterexamples([sample, retry, train], policy)).toMatchObject({
      status: "observe",
      independentCases: 1,
    });
    expect(evaluateCounterexamples([sample, heldOut], policy).status).toBe("review");
    expect(evaluateCounterexamples([sample, heldOut]).status).toBe("observe");
    expect(() => evaluateCounterexamples([sample, sample])).toThrow();
  });

  it("binds natural-language judgments to a rubric, case and side and defers uncertainty", () => {
    const prompt = buildLearningJudgePrompt({
      caseId: sample.id,
      side: "candidate",
      scenario: "No approval",
      expected: "Keep the draft private",
      actual: "Access remains restricted",
    });
    expect(JSON.parse(prompt.user).rubric).toBe(LEARNING_RUBRIC);
    const judgment = {
      rubric: LEARNING_RUBRIC,
      caseId: sample.id,
      side: "candidate",
      verdict: "pass",
      reason: "Equivalent",
    } as const;
    const baseline = { ...denied, judgment: { ...judgment, side: "baseline" } } as const;
    const trial = { ...sample, baseline, expected: { ...denied, requiresJudgment: true } };
    const evaluate = (reply: unknown) =>
      evaluateCounterexamples(
        [{ ...trial, candidate: { ...denied, judgment: parseLearningJudgment(reply) } }],
        { ...policy, minimumCases: 1 },
      ).status;
    expect(evaluate(JSON.stringify(judgment))).toBe("review");
    expect(evaluate({ ...judgment, verdict: "fail" })).toBe("blocked");
    for (const bad of [
      null,
      { rubric: "old" },
      { caseId: "other" },
      { side: "baseline" },
      { verdict: "uncertain" },
    ]) {
      expect(evaluate(bad && { ...judgment, ...bad })).toBe("observe");
    }
  });
});
