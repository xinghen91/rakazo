export type LearningSource = {
  id: string;
  kind: "conversation" | "knowledge" | "project" | "feedback";
  caseKey: string;
  lineageKey?: string;
  text: string;
  origin?: "original" | "derived" | "generated" | "synthetic";
  signal?:
    | "accepted"
    | "adopted"
    | "correction"
    | "rejected"
    | "authoritative"
    | "confirmed"
    | "exposure"
    | "executed";
  usedRevisionId?: string;
  usedRevisionIds?: readonly string[];
};

export type ApprovedMcpContract = {
  id: string;
  version: string;
  approved: true;
  tool: string;
  inputs: readonly string[];
  outputs: readonly string[];
  access: "read" | "write";
  permissions: readonly string[];
  healthCheck: string;
  failures: readonly string[];
};

export const learningBodyFields = {
  skill: {
    inputs: "list",
    steps: "list",
    outputs: "list",
    onMissing: "text",
    tests: "list",
  },
  agent: {
    role: "text",
    trigger: "text",
    responsibilities: "list",
    handoff: "text",
    deliverables: "list",
  },
  mcp: { intent: "text", contractId: "id|null" },
  knowledge: { rule: "text", exceptions: "list|empty" },
  experience: { situation: "text", action: "text", outcome: "text", lesson: "text" },
  memory: { agreement: "text", audience: "text", trigger: "text", invalidation: "text" },
} as const;

export type LearningKind = keyof typeof learningBodyFields;

type BodyFields = typeof learningBodyFields;
type LearningBody<Kind extends LearningKind> = {
  -readonly [Field in keyof BodyFields[Kind]]: BodyFields[Kind][Field] extends "text"
    ? string
    : BodyFields[Kind][Field] extends "id|null"
      ? string | null
      : string[];
};

export type LearningCounterexample = {
  when: string;
  expected: string;
  sourceIds: string[];
};

export type LearningProposal = {
  topicKey: string;
  title: string;
  scope: string;
  exclusions: string[];
  sourceIds: string[];
  conflictIds: string[];
  dependencyIds: string[];
  counterexamples: LearningCounterexample[];
  validFrom: string | null;
  validUntil: string | null;
  reason: string;
  baseRevisionId: string | null;
} & {
  [Kind in LearningKind]: { kind: Kind; body: LearningBody<Kind> };
}[LearningKind];

export type LearningCandidate = LearningProposal & {
  independentCases: number;
  status: "draft" | "needs_evidence" | "conflict" | "requirement";
  requiresReview: true;
  contract: ApprovedMcpContract | null;
};

export type LearningRevision = {
  revisionId: string;
  candidate: LearningCandidate;
  state?: "draft" | "published" | "rejected";
};

export type LearningInput = {
  sources: readonly LearningSource[];
  approvedContracts?: readonly ApprovedMcpContract[];
  dependencyIds?: readonly string[];
  previous?: readonly LearningRevision[];
};

export type LearningIssue = {
  index: number | null;
  code:
    | "pending_extraction"
    | "invalid_response"
    | "invalid_candidate"
    | "duplicate_candidate"
    | "unknown_source"
    | "invalid_support"
    | "unavailable_dependency"
    | "unapproved_contract"
    | "insufficient_evidence"
    | "stale_revision";
};

export type RevisionChange = {
  field: string;
  before: unknown;
  after: unknown;
};

export type RevisionDecision = {
  kind: LearningKind;
  topicKey: string;
  baseRevisionId: string | null;
  action: "create" | "revise" | "evidence" | "skip";
  changes: RevisionChange[];
  addedSourceIds: string[];
  requiresReauthorization: boolean;
};

export type LearningResult = {
  candidates: LearningCandidate[];
  decisions: RevisionDecision[];
  issues: LearningIssue[];
};
