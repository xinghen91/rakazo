import { InspectionError } from "./formula.js";
import { requireDetail } from "./scope.js";
import type { InspectionCheck, InspectionSnapshot, InspectionSource } from "./types.js";

export type FindingStatus = "new" | "assigned" | "in_progress" | "pending_review" | "resolved";

export interface FindingEvidence {
  revision: number;
  asOf: string;
  calculatedAt: string;
  version: number | null;
  evidenceRef: string | null;
  value: number;
}

export interface InspectionFinding {
  key: string;
  cycle: number;
  source: InspectionSource;
  status: FindingStatus;
  ownerId: string | null;
  risk: InspectionCheck;
  evidence: readonly FindingEvidence[];
}

function reference(snapshot: InspectionSnapshot, check: InspectionCheck): FindingEvidence {
  return {
    revision: snapshot.revision,
    asOf: snapshot.asOf,
    calculatedAt: snapshot.calculatedAt,
    version: check.version,
    evidenceRef: check.evidenceRef,
    value: check.value,
  };
}

function inScope(finding: InspectionFinding, snapshot: InspectionSnapshot) {
  return (
    finding.source === snapshot.source &&
    finding.risk.organizationId === snapshot.scope.organizationId &&
    finding.risk.exampleOnly === snapshot.exampleOnly &&
    snapshot.scope.spaceIds.includes(finding.risk.spaceId)
  );
}

function newer(finding: InspectionFinding, snapshot: InspectionSnapshot) {
  const last = finding.evidence.at(-1);
  return (
    last &&
    snapshot.revision > last.revision &&
    snapshot.asOf >= last.asOf &&
    snapshot.calculatedAt >= last.calculatedAt
  );
}

export function reconcileFindings(
  previous: readonly InspectionFinding[],
  snapshot: InspectionSnapshot,
): { findings: InspectionFinding[]; created: InspectionFinding[] } {
  requireDetail(snapshot, snapshot.scope);
  const visible = previous.filter((finding) => inScope(finding, snapshot));
  const findings = new Map(visible.map((finding) => [finding.key, finding]));
  const latest = new Map<string, InspectionFinding>();
  const created: InspectionFinding[] = [];
  for (const finding of visible) {
    const prior = latest.get(finding.risk.dedupeKey);
    if (!prior || prior.cycle < finding.cycle) latest.set(finding.risk.dedupeKey, finding);
  }
  for (const risk of snapshot.risks) {
    const prior = latest.get(risk.dedupeKey);
    if (prior && !newer(prior, snapshot)) continue;
    const evidence = reference(snapshot, risk);
    const ownerId = risk.ownerId ?? null;
    if (prior && prior.status !== "resolved") {
      const status = !ownerId
        ? "new"
        : prior.status === "new" || prior.ownerId !== ownerId
          ? "assigned"
          : prior.status;
      const updated: InspectionFinding = {
        ...prior,
        status,
        ownerId,
        risk,
        evidence: [...prior.evidence, evidence],
      };
      findings.set(prior.key, updated);
      latest.set(risk.dedupeKey, updated);
      continue;
    }
    const cycle = (prior?.cycle ?? 0) + 1;
    const finding: InspectionFinding = {
      key: JSON.stringify([risk.dedupeKey, cycle]),
      source: snapshot.source,
      cycle,
      status: ownerId ? "assigned" : "new",
      ownerId,
      risk,
      evidence: [evidence],
    };
    latest.set(risk.dedupeKey, finding);
    findings.set(finding.key, finding);
    created.push(finding);
  }
  return { findings: [...findings.values()], created };
}

export function verifyFinding(
  finding: InspectionFinding,
  snapshot: InspectionSnapshot,
): InspectionFinding {
  requireDetail(snapshot, snapshot.scope);
  if (!inScope(finding, snapshot)) throw new InspectionError("FORBIDDEN", "Finding unavailable.");
  const passed = snapshot.passed.find(
    (check) => check.dedupeKey === finding.risk.dedupeKey && check.spaceId === finding.risk.spaceId,
  );
  if (
    finding.status !== "pending_review" ||
    !newer(finding, snapshot) ||
    snapshot.stale ||
    !snapshot.connected ||
    !passed ||
    passed.version === null ||
    (finding.risk.version !== null && passed.version <= finding.risk.version)
  ) {
    throw new InspectionError(
      "CONFLICT",
      "Review requires new, passing evidence for this finding.",
      "RECHECK_REQUIRED",
    );
  }
  return {
    ...finding,
    status: "resolved",
    evidence: [...finding.evidence, reference(snapshot, passed)],
  };
}
