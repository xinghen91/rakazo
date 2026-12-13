import type { RpcClient } from "../../../../lib/query/rpc";
import { errorCode } from "../../../../lib/query/user-error";

type RolloutRpc = RpcClient["learningRollout"];
type ListPlansOutput = Awaited<ReturnType<RolloutRpc["listPlans"]>>;
export type RolloutPlan = ListPlansOutput["plans"][number];
export type RolloutCooldown = ListPlansOutput["activeCooldowns"][number];
export type RolloutTarget = RolloutPlan["targets"][number];
export type RolloutStage = RolloutPlan["stage"];
export type BindingPolicy = RolloutTarget["policy"];
export type TargetStatus = RolloutTarget["status"];
export type TriggerReason = NonNullable<RolloutPlan["lastEvaluation"]>["triggerReasons"][number];
export type SafetySignal = NonNullable<RolloutPlan["lastEvaluation"]>["safetySignals"][number];
type CreatePlanInput = Parameters<RolloutRpc["createPlan"]>[0];
type AdvanceMetrics = Parameters<RolloutRpc["advance"]>[0]["metrics"];
type ApprovedRevisionEntry = CreatePlanInput["candidate"];
type LearningCandidate = ApprovedRevisionEntry["revision"]["candidate"];
export type AssetKind = LearningCandidate["kind"];

export type StageFilter = "all" | RolloutStage | "observe";
export type MetricsPreset = "healthy" | "observe" | "degraded";
export type BannerState = { tone: "success" | "warning" | "error"; message: string } | null;

export const ASSET_KINDS: readonly AssetKind[] = [
  "skill",
  "agent",
  "mcp",
  "knowledge",
  "experience",
  "memory",
];

export const METRICS_PRESET_VALUES: Record<
  MetricsPreset,
  {
    sampleCount: string;
    successCount: string;
    reworkCount: string;
    timeoutCount: string;
    humanInterventionCount: string;
    consecutiveFailures: string;
  }
> = {
  healthy: {
    sampleCount: "24",
    successCount: "23",
    reworkCount: "1",
    timeoutCount: "0",
    humanInterventionCount: "1",
    consecutiveFailures: "0",
  },
  observe: {
    sampleCount: "6",
    successCount: "6",
    reworkCount: "0",
    timeoutCount: "0",
    humanInterventionCount: "0",
    consecutiveFailures: "0",
  },
  degraded: {
    sampleCount: "20",
    successCount: "12",
    reworkCount: "7",
    timeoutCount: "4",
    humanInterventionCount: "5",
    consecutiveFailures: "4",
  },
};

export function nextRequestKey(action: string) {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `rollout-${action}-${suffix}`;
}

export function sanitizeRolloutId(raw: string, fallback: string) {
  const cleaned = raw
    .trim()
    .replaceAll("//", "/")
    .replace(/[^\p{L}\p{N}_.:/-]+/gu, "-")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function parseSpaceList(raw: string, fallbackSpaceId: string) {
  const items = raw
    .split(/[\n,，\s]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => sanitizeRolloutId(entry, ""))
    .filter(Boolean);
  const unique = [...new Set(items)];
  return unique.length > 0 ? unique : [fallbackSpaceId];
}

export function parseAssetKind(assetKey: string): AssetKind | null {
  const prefix = assetKey.split(":")[0];
  return ASSET_KINDS.includes(prefix as AssetKind) ? (prefix as AssetKind) : null;
}

export function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`;
}

export function formatSignedPercent(value: number) {
  const points = Math.round(value * 100);
  return points > 0 ? `+${points}%` : `${points}%`;
}

export function formatTimestamp(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function parseNonNegativeInt(raw: string, fallback: number) {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function buildCandidateForKind(
  kind: AssetKind,
  topicKey: string,
  versionLabel: string,
  baseRevisionId: string | null,
): LearningCandidate {
  const common = {
    topicKey,
    title: `${topicKey} ${versionLabel}`,
    scope: `Space shared ${kind} rollout`,
    exclusions: ["Never bypass explicit space authorization"],
    sourceIds: [`src-${sanitizeRolloutId(versionLabel, "v1")}`],
    conflictIds: [],
    dependencyIds: [],
    counterexamples: [],
    validFrom: null,
    validUntil: null,
    reason: `Published revision ${versionLabel} for ${topicKey}`,
    baseRevisionId,
    independentCases: 2,
    status: "draft" as const,
    requiresReview: true as const,
  };

  switch (kind) {
    case "skill":
      return {
        ...common,
        kind: "skill",
        contract: null,
        body: {
          inputs: ["task_context"],
          steps: ["Validate inputs", "Execute verified routine"],
          outputs: ["structured_result"],
          onMissing: "Pause execution and request missing context",
          tests: ["Baseline verification case passes"],
        },
      };
    case "agent":
      return {
        ...common,
        kind: "agent",
        contract: null,
        body: {
          role: "Space operations specialist",
          trigger: "Assigned shared workflow ticket",
          responsibilities: ["Execute standard workflow within space scope"],
          handoff: "Return structured summary for human verification",
          deliverables: ["Execution report"],
        },
      };
    case "mcp": {
      const contractId = sanitizeRolloutId(`contract-${topicKey}-${versionLabel}`, "contract-v1");
      return {
        ...common,
        kind: "mcp",
        contract: {
          id: contractId,
          version: versionLabel,
          approved: true,
          tool: `tool_${sanitizeRolloutId(topicKey, "shared")}`,
          inputs: ["query"],
          outputs: ["result"],
          access: "read",
          permissions: ["workspace.read"],
          healthCheck: "Ping read-only sample endpoint",
          failures: ["timeout"],
        },
        body: {
          intent: `Approved read-only MCP capability for ${topicKey}`,
          contractId,
        },
      };
    }
    case "knowledge":
      return {
        ...common,
        kind: "knowledge",
        contract: null,
        body: {
          rule: `Standard operating rule for ${topicKey} (${versionLabel})`,
          exceptions: ["Escalate to space manager when policy conflicts"],
        },
      };
    case "experience":
      return {
        ...common,
        kind: "experience",
        contract: null,
        body: {
          situation: `Shared workflow execution for ${topicKey}`,
          action: `Apply verified revision ${versionLabel}`,
          outcome: "Reduced rework and preserved safety guardrails",
          lesson: "Always verify prerequisites before committing actions",
        },
      };
    case "memory":
      return {
        ...common,
        kind: "memory",
        contract: null,
        body: {
          agreement: `Team convention for ${topicKey} (${versionLabel})`,
          audience: "Space members",
          trigger: "During related planning or review tasks",
          invalidation: "Supersede when a newer approved revision is published",
        },
      };
  }
}

export function buildApprovedRevisionEntry(params: {
  kind: AssetKind;
  topicKey: string;
  revisionId: string;
  versionLabel: string;
  baseRevisionId: string | null;
  publishedAt: string;
  allowedAudienceIds?: string[];
}): ApprovedRevisionEntry {
  return {
    revisionId: params.revisionId,
    revision: {
      revisionId: params.revisionId,
      state: "published",
      candidate: buildCandidateForKind(
        params.kind,
        params.topicKey,
        params.versionLabel,
        params.baseRevisionId,
      ),
    },
    review: {
      revisionId: params.revisionId,
      authorUserId: "author-learning",
      reviewerUserId: "reviewer-manager",
      decision: "approved",
      publishedAt: params.publishedAt,
      ...(params.allowedAudienceIds && params.allowedAudienceIds.length > 0
        ? { allowedAudienceIds: params.allowedAudienceIds }
        : {}),
    },
    requiredPermissions: params.kind === "mcp" ? ["workspace.read"] : [],
  };
}

export function buildMetricsWindow(params: {
  preset: MetricsPreset;
  sampleCount: number;
  successCount: number;
  reworkCount: number;
  timeoutCount: number;
  humanInterventionCount: number;
  consecutiveFailures: number;
}): AdvanceMetrics {
  const nowMs = Date.now();
  const windowMinutes = params.preset === "observe" ? 5 : 60;
  const windowEndAt = new Date(nowMs).toISOString();
  const windowStartAt = new Date(nowMs - windowMinutes * 60_000).toISOString();
  const clampedSuccess = Math.min(params.successCount, params.sampleCount);
  const clampedRework = Math.min(params.reworkCount, params.sampleCount);
  const clampedTimeout = Math.min(params.timeoutCount, params.sampleCount);
  const clampedIntervention = Math.min(params.humanInterventionCount, params.sampleCount);

  return {
    windowStartAt,
    windowEndAt,
    baseline: {
      sampleCount: 20,
      successCount: 19,
      reworkCount: 1,
      timeoutCount: 0,
      humanInterventionCount: 1,
      consecutiveFailures: 0,
    },
    candidate: {
      sampleCount: params.sampleCount,
      successCount: clampedSuccess,
      reworkCount: clampedRework,
      timeoutCount: clampedTimeout,
      humanInterventionCount: clampedIntervention,
      consecutiveFailures: params.consecutiveFailures,
    },
  };
}

export function isCooldownError(error: unknown) {
  return errorCode(error) === "ROLLOUT_COOLDOWN_ACTIVE";
}

export function isConflictError(error: unknown) {
  const code = errorCode(error);
  return code === "CONFLICT" || code === "ROLLOUT_REVISION_CONFLICT";
}

export function isManagerError(error: unknown) {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED" || code === "LEARNING_ROLLOUT_FORBIDDEN";
}

export function stageBadgeVariant(
  stage: RolloutStage,
  isObserving: boolean,
): "default" | "secondary" | "destructive" | "outline" {
  if (stage === "rolled_back" || stage === "halted") return "destructive";
  if (stage === "active") return "default";
  if (isObserving) return "outline";
  return "secondary";
}

export function targetStatusBadgeVariant(
  status: TargetStatus,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "switched") return "default";
  if (
    status === "rolled_back" ||
    status === "halted_no_safe_revision" ||
    status === "blocked_permission_change"
  ) {
    return "destructive";
  }
  if (
    status === "awaiting_confirmation" ||
    status === "blocked_local_customization" ||
    status === "blocked_audience"
  ) {
    return "outline";
  }
  return "secondary";
}
