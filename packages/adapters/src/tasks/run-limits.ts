export interface AgentRunLimits {
  maxTaskConcurrency: number;
  maxChatConcurrency: number;
  maxRunMinutes: number;
  queueTimeoutHours: number;
}

export interface AgentRunEvaluationInput {
  kind: "task" | "chat";
  activeCount: number;
  queuedMinutes: number;
  runningMinutes?: number;
}

export type RunAdmissionDecision =
  | { action: "admit" }
  | { action: "queue"; reason: string }
  | { action: "expire"; reason: string }
  | { action: "timeout"; reason: string };

export const DEFAULT_AGENT_RUN_LIMITS: AgentRunLimits = {
  maxTaskConcurrency: 4,
  maxChatConcurrency: 6,
  maxRunMinutes: 45,
  queueTimeoutHours: 12,
};

export function evaluateAgentRunLimits(
  limits: Partial<AgentRunLimits>,
  input: AgentRunEvaluationInput,
): RunAdmissionDecision {
  const effective: AgentRunLimits = { ...DEFAULT_AGENT_RUN_LIMITS, ...limits };
  if (input.runningMinutes !== undefined && input.runningMinutes >= effective.maxRunMinutes) {
    return {
      action: "timeout",
      reason: `运行已达到上限 ${effective.maxRunMinutes} 分钟，自动中止。`,
    };
  }
  if (input.queuedMinutes >= effective.queueTimeoutHours * 60) {
    return {
      action: "expire",
      reason: `排队超过 ${effective.queueTimeoutHours} 小时，已自动过期。`,
    };
  }
  const cap = input.kind === "task" ? effective.maxTaskConcurrency : effective.maxChatConcurrency;
  if (input.activeCount >= cap) {
    return {
      action: "queue",
      reason: `当前并发已满（${input.activeCount}/${cap}），进入等待队列。`,
    };
  }
  return { action: "admit" };
}
