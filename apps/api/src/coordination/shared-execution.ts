import { ACTIVE_RUN_STATUSES, ClientError, WORKING_RUN_STATUSES } from "@rakazo/core";

/** Evaluate whether an in-flight run has exceeded its execution or queue timeout threshold. */
export function assessRunTimeout(
  run: {
    status: string | null | undefined;
    startedAt?: Date | null;
    createdAt?: Date | null;
    maxRunMinutes?: number | null;
    queueTimeoutHours?: number | null;
  },
  now = Date.now(),
  options?: { runTimeoutMs?: number; deadline?: Date },
) {
  if (!run.status || !(ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
    return { timedOut: false as const };
  }
  const working = (WORKING_RUN_STATUSES as readonly string[]).includes(run.status);
  if (
    (run.status === "queued" || (run.status === "leased" && !run.startedAt)) &&
    run.createdAt instanceof Date &&
    Number.isFinite(run.createdAt.getTime()) &&
    typeof run.queueTimeoutHours === "number" &&
    run.queueTimeoutHours > 0 &&
    now >= run.createdAt.getTime() + run.queueTimeoutHours * 3_600_000
  ) {
    return { timedOut: true as const, reason: "queue_timeout" as const };
  }
  if (working && run.startedAt instanceof Date && Number.isFinite(run.startedAt.getTime())) {
    const botLimitMs =
      typeof run.maxRunMinutes === "number" && run.maxRunMinutes > 0
        ? run.maxRunMinutes * 60_000
        : undefined;
    const explicitLimitMs =
      typeof options?.runTimeoutMs === "number" && options.runTimeoutMs > 0
        ? options.runTimeoutMs
        : undefined;
    const limitMs =
      botLimitMs !== undefined && explicitLimitMs !== undefined
        ? Math.min(botLimitMs, explicitLimitMs)
        : (botLimitMs ?? explicitLimitMs);
    if (limitMs !== undefined && now >= run.startedAt.getTime() + limitMs) {
      return { timedOut: true as const, reason: "run_timeout" as const };
    }
  }
  if (
    options?.deadline instanceof Date &&
    Number.isFinite(options.deadline.getTime()) &&
    now >= options.deadline.getTime()
  ) {
    return { timedOut: true as const, reason: "run_timeout" as const };
  }
  return { timedOut: false as const };
}

/** A view for inspection only. Persist the complete log, never this projection. */
export function currentAssignments<
  T extends { nodeKey: string; round: number; runId: string },
>(log: { assignments: readonly T[] }): T[] {
  const latest = new Map<string, T>();
  const runs = new Set<string>();
  for (const item of log.assignments) {
    const previous = latest.get(item.nodeKey);
    if (item.round !== (previous?.round ?? 0) + 1 || runs.has(item.runId))
      throw new ClientError("CONFLICT", "The coordination round history is inconsistent.");
    runs.add(item.runId);
    latest.set(item.nodeKey, item);
  }
  return [...latest.values()];
}
