export interface TriageCandidate {
  id: string;
  title: string;
  source?: string | null;
  triagePending?: boolean;
  triageSnoozedUntil?: string | null;
}

export function isTriageActionable(candidate: TriageCandidate, nowMs = Date.now()): boolean {
  if (!candidate.triagePending) return false;
  if (!candidate.triageSnoozedUntil) return true;
  const wakeMs = Date.parse(candidate.triageSnoozedUntil);
  return Number.isNaN(wakeMs) || wakeMs <= nowMs;
}

export function suggestPriorityFromTitle(title: string): "urgent" | "high" | "normal" | "low" {
  const lower = title.toLowerCase();
  if (/p0|sev0|紧急|线上故障|崩溃|crash|outage/.test(lower)) return "urgent";
  if (/p1|高优|阻塞|安全|漏洞|security|blocker/.test(lower)) return "high";
  if (/p3|低优|优化文案|typo|cleanup/.test(lower)) return "low";
  return "normal";
}
