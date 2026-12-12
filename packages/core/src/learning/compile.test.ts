import { describe, expect, it } from "vitest";
import type {
  ApprovedMcpContract,
  LearningInput,
  LearningProposal,
  LearningRevision,
  LearningSource,
} from "./index.js";
import {
  buildLearningPrompt,
  compileLearning,
  decideRevision,
  deduplicateSources,
  parseLearningResponse,
} from "./index.js";

const project: LearningSource = {
  id: "first",
  kind: "project",
  caseKey: "case-1",
  signal: "accepted",
  text: "An independent reviewer verified the export fields before release.",
};
const second: LearningSource = {
  ...project,
  id: "second",
  caseKey: "case-2",
  text: "The second export succeeded after field review and sign-off.",
};
const correction: LearningSource = {
  id: "correction",
  kind: "conversation",
  caseKey: "case-3",
  signal: "correction",
  text: "Only review fields with an explicit schema version.",
};
const policy: LearningSource = {
  id: "policy",
  kind: "knowledge",
  caseKey: "document",
  signal: "authoritative",
  text: "A reviewer must verify the export schema.",
};
const contract: ApprovedMcpContract = {
  id: "schema-v1",
  approved: true,
  version: "1",
  tool: "inspect_schema",
  inputs: ["dataset"],
  outputs: ["field names"],
  access: "read",
  permissions: ["schema.read"],
  healthCheck: "List a known public schema",
  failures: ["unknown dataset"],
};
const input: LearningInput = {
  sources: [project, second, policy],
  approvedContracts: [contract],
};
const shared = {
  topicKey: "export.review",
  title: "Check export fields",
  scope: "Reviewed exports",
  exclusions: ["Never release unapproved data"],
  sourceIds: ["first", "second"],
  reason: "Both projects required review",
};
const skill = {
  ...shared,
  kind: "skill",
  body: {
    inputs: ["dataset"],
    steps: ["Inspect fields", "Request approval"],
    outputs: ["draft"],
    onMissing: "Ask for schema",
    tests: ["Unapproved data stays private"],
  },
};
const agent = {
  ...shared,
  kind: "agent",
  body: {
    role: "Preparer",
    trigger: "Export requested",
    responsibilities: ["Check fields"],
    handoff: "Independent reviewer",
    deliverables: ["draft"],
  },
};
const mcp = { ...shared, kind: "mcp", body: { intent: "Inspect fields", contractId: contract.id } };
const knowledge = {
  ...shared,
  kind: "knowledge",
  sourceIds: ["policy"],
  body: { rule: "Review required", exceptions: [] },
};
const experience = {
  ...shared,
  kind: "experience",
  body: { situation: "Unknown schema", action: "Ask", outcome: "Clarified", lesson: "Check first" },
};
const memory = {
  ...shared,
  kind: "memory",
  body: {
    agreement: "Verify schema",
    audience: "Reviewers",
    trigger: "Preparing data",
    invalidation: "Policy replaced",
  },
};
const drafts = [skill, agent, mcp, knowledge, experience, memory];

function existing(item: unknown): LearningRevision {
  const result = compileLearning(input, { candidates: [item] });
  return { revisionId: "v1", state: "published", candidate: result.candidates[0]! };
}

describe("evidence and extraction", () => {
  it("keeps per-run text out of the prefix and case identifiers out of model input", () => {
    const prompt = buildLearningPrompt(input);
    expect(prompt.system).toBe(buildLearningPrompt({ sources: [] }).system);
    expect(JSON.parse(prompt.user).families.flat()).toEqual([
      { id: project.id, kind: project.kind, signal: project.signal, text: project.text },
      { id: policy.id, kind: policy.kind, signal: policy.signal, text: policy.text },
      { id: second.id, kind: second.kind, signal: second.signal, text: second.text },
    ]);
    expect(compileLearning(input, null).issues).toEqual([
      { index: null, code: "pending_extraction" },
    ]);
  });

  it("compiles six traceable, review-only drafts and pins the trusted contract", () => {
    const result = compileLearning(input, JSON.stringify({ candidates: drafts }));
    expect(result.issues).toEqual([]);
    expect(result.candidates.map(({ kind }) => kind)).toEqual(drafts.map(({ kind }) => kind));
    expect(result.candidates.every((item) => item.requiresReview && item.status === "draft")).toBe(
      true,
    );
    expect(result.candidates[2]?.contract).toEqual(contract);
    expect(result.candidates[2]?.contract).not.toBe(contract);
    expect(result.decisions[2]).toMatchObject({ action: "create", requiresReauthorization: true });
    expect(result.decisions[3]?.addedSourceIds).toEqual(["policy"]);
  });

  it("keeps rejected cases as counterexamples or conflicts, never as supporting evidence", () => {
    const rejected: LearningSource = {
      ...second,
      id: "declined",
      caseKey: "failed",
      signal: "rejected",
    };
    const batch = { ...input, sources: [...input.sources, rejected] };
    const wrong = compileLearning(batch, {
      candidates: drafts.map((item) => ({ ...item, sourceIds: [...item.sourceIds, rejected.id] })),
    });
    expect(wrong.candidates).toEqual([]);
    expect(wrong.issues.map((issue) => issue.code)).toEqual(drafts.map(() => "invalid_support"));
    const valid = compileLearning(batch, {
      candidates: [
        { ...experience, conflictIds: [rejected.id] },
        {
          ...skill,
          counterexamples: [
            { when: "Approval denied", expected: "Stop", sourceIds: [rejected.id] },
          ],
        },
      ],
    });
    expect(valid.issues).toEqual([]);
    expect(valid.candidates.map((item) => item.status)).toEqual(["conflict", "draft"]);
  });

  it("does not bind an executable MCP template on the strength of two observations alone", () => {
    const batch = { ...input, sources: [project, { ...second, signal: undefined }] };
    const result = compileLearning(batch, { candidates: [mcp] });
    expect(result.candidates).toMatchObject([{ status: "requirement", contract: null }]);
    expect(result.issues).toEqual([{ index: 0, code: "insufficient_evidence" }]);
  });

  it("isolates a single correction and an authoritative clause without requiring a project", () => {
    const result = compileLearning(
      { sources: [policy, correction] },
      {
        candidates: [
          knowledge,
          ...[experience, memory, skill, agent].map((item) => ({
            ...item,
            sourceIds: [correction.id],
          })),
        ],
      },
    );
    expect(result.candidates.map(({ kind, status }) => [kind, status])).toEqual([
      ["knowledge", "draft"],
      ["experience", "needs_evidence"],
      ["memory", "needs_evidence"],
    ]);
    expect(result.issues.map(({ code }) => code)).toEqual([
      "insufficient_evidence",
      "insufficient_evidence",
    ]);
  });

  it("unions overlapping lineages and business cases transitively, independent of order", () => {
    const sources: LearningSource[] = [
      project,
      project,
      { ...project, id: "retry", lineageKey: "manual" },
      { ...second, lineageKey: "manual" },
      { ...second, id: "third", caseKey: "case-3", lineageKey: "first" },
      { ...second, id: "quote", origin: "derived" },
      { ...second, id: "summary", origin: "generated" },
      { ...second, id: "simulation", origin: "synthetic" },
      { ...second, id: "impression", signal: "exposure" },
      { ...second, id: "finished", signal: "executed" },
    ];
    const groups = deduplicateSources(sources);
    expect(groups.map((group) => group.map(({ id }) => id))).toEqual([
      ["first", "retry", "second", "third"],
    ]);
    expect(deduplicateSources([...sources].reverse())).toEqual(groups);
    const result = compileLearning({ sources }, { candidates: [skill, experience] });
    expect(result.candidates).toMatchObject([{ kind: "experience", independentCases: 1 }]);
    expect(result.issues).toEqual([{ index: 0, code: "insufficient_evidence" }]);
    expect(() => deduplicateSources([project, { ...project, text: "Different" }])).toThrow();
  });

  it("leaves an unmet tool need inert and refuses model-supplied connection details", () => {
    const result = compileLearning({ sources: input.sources }, { candidates: [mcp] });
    expect(result.candidates).toMatchObject([
      { status: "requirement", contract: null, body: { contractId: null } },
    ]);
    expect(result.issues[0]?.code).toBe("unapproved_contract");
    expect(mcp.body.contractId).toBe(contract.id);
    const injected = { ...mcp, body: { ...mcp.body, headers: {} } };
    expect(compileLearning(input, { candidates: [injected] }).candidates).toEqual([]);
    expect(() =>
      buildLearningPrompt({
        ...input,
        approvedContracts: [{ ...contract, approved: false } as unknown as ApprovedMcpContract],
      }),
    ).toThrow();
  });

  it("rejects unsafe text, fields and forged evidence without echoing the rejected material", () => {
    const marker = "Authorization: Bearer fixture-only";
    expect(() => buildLearningPrompt({ sources: [{ ...project, text: marker }] })).toThrow(
      "Invalid learning context.",
    );
    const result = compileLearning(input, {
      candidates: [
        { ...skill, body: { ...skill.body, steps: [marker] } },
        { ...agent, requiresReview: false },
        { ...memory, conflictIds: ["missing"] },
        { ...knowledge, dependencyIds: ["unlisted"] },
        {
          ...experience,
          counterexamples: [{ when: "changed", expected: "ask", sourceIds: ["absent"] }],
        },
        mcp,
      ],
    });
    expect(result.issues.map(({ code }) => code)).toEqual([
      "invalid_candidate",
      "invalid_candidate",
      "unknown_source",
      "unavailable_dependency",
      "unknown_source",
    ]);
    expect(result.candidates.map(({ kind }) => kind)).toEqual(["mcp"]);
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it("rejects malformed envelopes, conflicting duplicates, invalid dates and missing body fields", () => {
    for (const reply of ["{", "[]", { candidates: [], status: "published" }]) {
      expect(parseLearningResponse(reply).issues[0]?.code).toBe("invalid_response");
    }
    const result = parseLearningResponse({
      candidates: [
        skill,
        { ...skill, title: "Other" },
        { ...knowledge, validFrom: "2026-02-30" },
        { ...experience, body: {} },
        { ...agent, conflictIds: ["first"] },
      ],
    });
    expect(result.proposals).toEqual([]);
    expect(result.issues).toHaveLength(5);
  });
});

describe("version decisions", () => {
  it.each(drafts)(
    "revises $kind from a conversation without altering the published parent",
    (draft) => {
      const prior = existing(draft);
      const copy = structuredClone(prior);
      const result = compileLearning(
        { ...input, sources: [correction], previous: [prior] },
        {
          candidates: [
            {
              ...draft,
              sourceIds: [correction.id],
              scope: "Versioned schemas",
              baseRevisionId: "v1",
            },
          ],
        },
      );
      expect(result.issues).toEqual([]);
      expect(result.decisions).toMatchObject([
        {
          action: "revise",
          baseRevisionId: "v1",
          addedSourceIds: [correction.id],
          changes: [{ field: "scope", before: shared.scope, after: "Versioned schemas" }],
        },
      ]);
      expect(result.candidates[0]?.requiresReview).toBe(true);
      expect(prior).toEqual(copy);
    },
  );

  it("distinguishes new evidence, replay, dependency changes and rejected drafts", () => {
    const prior = existing(experience);
    const context = { ...input, sources: [...input.sources, correction], previous: [prior] };
    const item = {
      ...experience,
      baseRevisionId: "v1",
      reason: "Other wording",
      sourceIds: ["second", "first"],
    };
    const replay = compileLearning(context, { candidates: [item] });
    expect(replay.candidates).toEqual([]);
    expect(replay.decisions[0]?.action).toBe("skip");
    const extra = { ...item, sourceIds: [...item.sourceIds, correction.id] };
    const evidence = compileLearning(context, { candidates: [extra] });
    expect(evidence.candidates).toEqual([]);
    expect(evidence.decisions[0]).toMatchObject({
      action: "evidence",
      addedSourceIds: [correction.id],
    });
    const changed = compileLearning(
      { ...context, dependencyIds: ["dep"] },
      { candidates: [{ ...item, dependencyIds: ["dep"] }] },
    );
    expect(changed.decisions[0]).toMatchObject({ action: "revise", requiresReauthorization: true });
    expect(decideRevision(changed.candidates[0]!, { ...prior, state: "rejected" }).action).toBe(
      "skip",
    );
  });

  it("flags contract changes, opposition and mismatched version attribution", () => {
    const parent = existing(mcp);
    const context = {
      ...input,
      previous: [parent],
      approvedContracts: [{ ...contract, version: "2" }],
    };
    const updated = { ...mcp, baseRevisionId: "v1", conflictIds: [policy.id] };
    const result = compileLearning(context, { candidates: [updated] });
    expect(result.candidates[0]?.status).toBe("conflict");
    expect(result.decisions[0]?.requiresReauthorization).toBe(true);
    expect(result.decisions[0]?.changes.map(({ field }) => field)).toEqual([
      "conflict",
      "contract.version",
    ]);
    expect(compileLearning(context, { candidates: [mcp] }).issues[0]?.code).toBe("stale_revision");
    const feedback: LearningSource = { ...correction, kind: "feedback", usedRevisionId: "v0" };
    const proposal: LearningProposal = { ...result.candidates[0]!, sourceIds: [feedback.id] };
    expect(() =>
      decideRevision({ ...result.candidates[0]!, ...proposal }, { ...parent, revisionId: "v0" }),
    ).toThrow();
    const stale = compileLearning(
      { ...context, sources: [feedback] },
      { candidates: [{ ...mcp, baseRevisionId: "v1", sourceIds: [feedback.id] }] },
    );
    expect(stale.issues).toEqual([{ index: 0, code: "stale_revision" }]);
  });
});
