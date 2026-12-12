export type CoordinationPromptInput = { business: string; rules?: string };

export type CoordinationValue = string | number | boolean;

export type CoordinationField = {
  key: string;
  type: "number" | "string" | "boolean";
  unit?: string;
};

export type CoordinationFact = CoordinationField & {
  value: CoordinationValue | null;
  source: string;
  question?: string;
};

export type CoordinationExpression =
  | CoordinationValue
  | { fact: string }
  | { node: string; field: string }
  | {
      op:
        | "eq"
        | "ne"
        | "gt"
        | "gte"
        | "lt"
        | "lte"
        | "and"
        | "or"
        | "not"
        | "add"
        | "sub"
        | "mul"
        | "div"
        | "mod"
        | "floor"
        | "min"
        | "max";
      args: CoordinationExpression[];
    };

export type CoordinationRule = {
  id: string;
  description: string;
  source: string;
  test: CoordinationExpression;
};

export type CoordinationNode = {
  key: string;
  title: string;
  role: string;
  needs: string[];
  output: string;
  parent?: string;
  joinChildren?: boolean;
  required?: boolean;
  capabilities?: string[];
  due?: string;
  inputs?: string[];
  condition?: string;
  guards?: string[];
  approval?: string;
  fields?: CoordinationField[];
  checks?: string[];
  criteria?: string[];
  independentReview?: boolean;
};

export type CoordinationPlan = {
  title: string;
  summary: string;
  assumptions?: string[];
  questions?: string[];
  facts: CoordinationFact[];
  rules: CoordinationRule[];
  nodes: CoordinationNode[];
  deliverables: string[];
};

export type CoordinationIssue = {
  code: string;
  path: string;
  message: string;
  ruleId?: string;
};

export type CoordinationEvidence = {
  output: string;
  ref: string;
  version: string;
  fields?: Record<string, CoordinationValue>;
  authorId?: string;
  review?: { reviewerId: string; version: string; decision: "accepted" | "rejected" };
};

export type CoordinationNodeState = {
  status:
    | "pending"
    | "ready"
    | "running"
    | "completed"
    | "review"
    | "accepted"
    | "skipped"
    | "rejected"
    | "blocked"
    | "failed"
    | "canceled"
    | "duplicate";
  approval?: "approved" | "rejected";
  expectedVersion?: string;
  inputVersions?: Record<string, string>;
  evidence?: CoordinationEvidence;
};

export type CoordinationState = {
  facts?: Record<string, CoordinationValue | null>;
  nodes?: Record<string, CoordinationNodeState>;
};

export type CoordinationDecision = {
  status: "ready" | "skipped" | "waiting" | "rejected" | "accepted";
  reason: string;
  dependencies?: string[];
  missing?: string[];
  ruleId?: string;
  inputs?: Record<string, CoordinationValue | null>;
  issues?: CoordinationIssue[];
};

export type CoordinationEvaluation = {
  ready: string[];
  skipped: string[];
  rejected: string[];
  waiting: string[];
  accepted: string[];
  decisions: Record<string, CoordinationDecision>;
  progress: { accepted: number; required: number };
  complete: boolean;
};
