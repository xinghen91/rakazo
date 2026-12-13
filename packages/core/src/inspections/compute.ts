import { InspectionError, metricFields } from "./formula.js";
import { computeCards } from "./metrics.js";
import type { InspectionRow } from "./roster.js";
import { inspectionRows } from "./roster.js";
import { checkedScope } from "./scope.js";
import { inspectionTimes } from "./time.js";
import type {
  ExclusionReason,
  InspectionCheck,
  InspectionInput,
  InspectionSnapshot,
  MetricCardDiff,
  MetricContribution,
  SnapshotComparison,
  SnapshotDiffCause,
} from "./types.js";

function inspectRow(snapshot: InspectionSnapshot, row: InspectionRow, fallbackOwnerId?: string) {
  const { source, ruleVersion } = snapshot;
  const { evidence, observation } = row;
  const checks = [
    ...observation.checks,
    { rule: "missing_data" as const, value: Number(!!observation.reason), materialId: undefined },
  ];
  for (const check of checks) {
    const dedupeKey = JSON.stringify([
      evidence.organizationId,
      source,
      snapshot.exampleOnly,
      check.rule,
      ruleVersion,
      evidence.objectId,
      check.materialId ?? null,
    ]);
    const result: InspectionCheck = {
      ...evidence,
      ...check,
      ownerId: evidence.ownerId ?? fallbackOwnerId ?? null,
      ruleVersion,
      dedupeKey,
    };
    if (check.value > 0) snapshot.risks.push(result);
    else snapshot.passed.push(result);
  }
}

export function computeInspection(input: InspectionInput): InspectionSnapshot {
  const scope = checkedScope(input.scope);
  const revision = input.revision ?? 1;
  const ruleVersion = input.ruleVersion ?? 1;
  if (
    !Object.hasOwn(metricFields, input.source) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !Number.isSafeInteger(ruleVersion) ||
    ruleVersion < 1
  ) {
    throw new InspectionError("BAD_REQUEST", "Invalid inspection source or revision.");
  }
  const times = inspectionTimes(input);
  const snapshot: InspectionSnapshot = {
    scope,
    source: input.source,
    revision,
    ruleVersion,
    timeZone: times.zone,
    asOf: new Date(times.asOf).toISOString(),
    calculatedAt: new Date(times.calculatedAt).toISOString(),
    window: input.window && { ...input.window },
    exampleOnly: input.exampleOnly === true,
    connected: input.connected ?? true,
    stale: times.stale,
    cards: [],
    contributions: [],
    risks: [],
    passed: [],
  };
  const rows = snapshot.connected ? inspectionRows(input, times) : [];
  computeCards(snapshot, input, rows);
  if (scope.canDrill && !snapshot.stale) {
    for (const row of rows) inspectRow(snapshot, row, input.fallbackOwnerId);
  }
  return snapshot;
}

function isGapReason(reason: ExclusionReason | null): boolean {
  return reason !== null && reason !== "not_applicable";
}

function sameContributionValues(left: MetricContribution, right: MetricContribution): boolean {
  return left.numerator === right.numerator && left.denominator === right.denominator;
}

export function compareSnapshots(
  before: InspectionSnapshot,
  after: InspectionSnapshot,
): SnapshotComparison {
  if (before.source !== after.source || before.exampleOnly !== after.exampleOnly) {
    throw new InspectionError("BAD_REQUEST", "Snapshots must share source and dataset mode.");
  }
  const beforeScope = checkedScope(before.scope);
  const afterScope = checkedScope(after.scope);
  const scopeChanged = JSON.stringify(beforeScope) !== JSON.stringify(afterScope);
  const beforeCards = new Map(before.cards.map((card) => [card.key, card]));
  const canCompareRows =
    !scopeChanged &&
    beforeScope.canDrill &&
    afterScope.canDrill &&
    before.connected &&
    after.connected;

  const cards: MetricCardDiff[] = after.cards.map((afterCard) => {
    const beforeCard = beforeCards.get(afterCard.key);
    const causes = new Set<SnapshotDiffCause>();
    if (scopeChanged) causes.add("scope_change");
    if (!beforeCard || beforeCard.version !== afterCard.version) causes.add("definition_change");

    const valueDelta =
      beforeCard?.value != null && afterCard.value != null
        ? afterCard.value - beforeCard.value
        : null;
    const numeratorDelta =
      beforeCard?.numerator != null && afterCard.numerator != null
        ? afterCard.numerator - beforeCard.numerator
        : null;
    const denominatorDelta =
      beforeCard?.denominator != null && afterCard.denominator != null
        ? afterCard.denominator - beforeCard.denominator
        : null;

    if (canCompareRows && beforeCard && beforeCard.version === afterCard.version) {
      const beforeRows = new Map(
        before.contributions
          .filter((row) => row.key === afterCard.key)
          .map((row) => [row.objectId, row]),
      );
      const afterRows = new Map(
        after.contributions
          .filter((row) => row.key === afterCard.key)
          .map((row) => [row.objectId, row]),
      );
      for (const objectId of new Set([...beforeRows.keys(), ...afterRows.keys()])) {
        const previous = beforeRows.get(objectId);
        const current = afterRows.get(objectId);
        if (!previous || !current) {
          if (isGapReason(previous?.reason ?? null) || isGapReason(current?.reason ?? null)) {
            causes.add("data_backfill");
          } else {
            causes.add("business_change");
          }
          continue;
        }
        const prevGap = isGapReason(previous.reason);
        const currGap = isGapReason(current.reason);
        if (prevGap !== currGap) {
          causes.add("data_backfill");
        } else if (!prevGap && !currGap && !sameContributionValues(previous, current)) {
          causes.add("business_change");
        }
      }
    } else if (beforeCard && !scopeChanged && beforeCard.version === afterCard.version) {
      if (
        beforeCard.excluded !== afterCard.excluded ||
        beforeCard.status !== afterCard.status ||
        before.connected !== after.connected
      ) {
        causes.add("data_backfill");
      } else if (numeratorDelta !== 0 || denominatorDelta !== 0 || valueDelta !== 0) {
        causes.add("business_change");
      }
    }

    const conclusive =
      !causes.has("scope_change") &&
      !causes.has("definition_change") &&
      before.connected &&
      after.connected &&
      !before.stale &&
      !after.stale &&
      beforeCard?.status === "ok" &&
      afterCard.status === "ok";

    return {
      key: afterCard.key,
      beforeVersion: beforeCard?.version ?? null,
      afterVersion: afterCard.version,
      beforeStatus: beforeCard?.status ?? null,
      afterStatus: afterCard.status,
      beforeValue: beforeCard?.value ?? null,
      afterValue: afterCard.value,
      valueDelta,
      numeratorDelta,
      denominatorDelta,
      causes: [...causes],
      conclusive,
    };
  });

  return {
    source: after.source,
    beforeRevision: before.revision,
    afterRevision: after.revision,
    scopeChanged,
    cards,
  };
}
