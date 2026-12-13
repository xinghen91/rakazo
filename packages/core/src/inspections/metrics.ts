import { definitionsFor } from "./catalog.js";
import { compileMetricExpression, InspectionError, safeNumber } from "./formula.js";
import type { InspectionRow } from "./roster.js";
import type {
  InspectionInput,
  InspectionSnapshot,
  MetricCard,
  MetricContribution,
  MetricDefinition,
  MetricStatus,
} from "./types.js";

function emptyCard(key: string, version: number, status: MetricStatus): MetricCard {
  return {
    key,
    version,
    status,
    value: null,
    numerator: null,
    denominator: null,
    excluded: null,
    unit: null,
  };
}

function contributionsFor(
  definition: MetricDefinition,
  rows: InspectionRow[],
): MetricContribution[] {
  const { key, version: metricVersion, source } = definition;
  const numerator = compileMetricExpression(source, definition.numerator);
  const denominator =
    definition.denominator === undefined
      ? null
      : compileMetricExpression(source, definition.denominator);
  const where =
    definition.where === undefined ? null : compileMetricExpression(source, definition.where);
  return rows.map(({ observation, evidence }) => {
    const row = { ...evidence, key, metricVersion, numerator: null, denominator: null };
    if (observation.reason) return { ...row, reason: observation.reason };
    const applies = where ? where(evidence.values) : 1;
    if (applies === 0) return { ...row, reason: "not_applicable" };
    const top = numerator(evidence.values);
    const bottom = denominator ? denominator(evidence.values) : null;
    if (applies !== 1 || top === null || (denominator && (bottom === null || bottom < 0))) {
      return { ...row, reason: "invalid_formula" };
    }
    return { ...row, numerator: top, denominator: bottom, reason: null };
  });
}

function aggregate(
  snapshot: InspectionSnapshot,
  key: string,
  version: number,
  rows: MetricContribution[],
  hasRoster: boolean,
): MetricCard {
  const empty = (status: MetricStatus) => emptyCard(key, version, status);
  if (!snapshot.connected) return empty("not_connected");
  const coverage = key === "coverage";
  if (coverage && !hasRoster) return empty("unknown");
  const included = rows.filter((row) => row.numerator !== null);
  const excluded = rows.length - included.length;
  const incomplete = rows.some((row) => row.reason && row.reason !== "not_applicable");
  if (!snapshot.scope.canDrill && snapshot.scope.minimumGroupSize) {
    const count = coverage ? rows.filter((row) => row.numerator === 1).length : included.length;
    if (count < snapshot.scope.minimumGroupSize) return empty("suppressed");
  }
  if (!included.length) {
    const missing = incomplete || (!hasRoster && !rows.length);
    return { ...empty(missing ? "missing_data" : "no_sample"), excluded };
  }
  const unitSensitive =
    !coverage &&
    (snapshot.source === "finance" ||
      (snapshot.source === "manufacturing" &&
        key !== "limited_order_rate" &&
        key !== "shortage_order_rate"));
  const first = included[0]!;
  if (
    unitSensitive &&
    included.some((row) => row.unit !== first.unit || row.rateVersion !== first.rateVersion)
  ) {
    for (const row of included) {
      row.numerator = null;
      row.denominator = null;
      row.reason = "incompatible_unit";
    }
    return { ...empty("missing_data"), excluded: rows.length };
  }
  let numerator = 0;
  let denominator = first.denominator === null ? null : 0;
  for (const row of included) {
    numerator += row.numerator!;
    if (denominator !== null) denominator += row.denominator!;
    if (!safeNumber(numerator) || (denominator !== null && !safeNumber(denominator))) {
      return { ...empty("missing_data"), excluded };
    }
  }
  const value =
    denominator === null ? numerator : denominator === 0 ? null : numerator / denominator;
  if (value !== null && !safeNumber(value)) return { ...empty("missing_data"), excluded };
  if (
    incomplete &&
    !coverage &&
    (snapshot.source === "finance" || (key === "unapproved_commitments" && numerator === 0))
  ) {
    return { ...empty("missing_data"), excluded };
  }
  let status: MetricStatus = "ok";
  if (value === null) status = incomplete ? "missing_data" : "no_sample";
  else if (snapshot.stale) status = "stale";
  else if (!coverage && (!hasRoster || incomplete)) status = "partial";
  return {
    key,
    version,
    status,
    value,
    numerator,
    denominator,
    excluded,
    unit: unitSensitive ? first.unit : null,
  };
}

export function computeCards(
  snapshot: InspectionSnapshot,
  input: InspectionInput,
  rows: InspectionRow[],
) {
  const { source } = snapshot;
  const hasRoster = input.roster != null;
  const addCard = (key: string, version: number, contributions: MetricContribution[]) => {
    const card = aggregate(snapshot, key, version, contributions, hasRoster);
    snapshot.cards.push(card);
    if (snapshot.scope.canDrill) {
      for (const row of contributions) snapshot.contributions.push(row);
    }
  };
  const definitions = input.metrics ?? definitionsFor(source);
  const keys = new Set(["coverage"]);
  if (source !== "finance") keys.add("net_revenue");
  for (const definition of definitions) {
    if (
      definition.source !== source ||
      !Number.isSafeInteger(definition.version) ||
      definition.version < 1 ||
      !/^[a-z][a-z0-9_]{0,79}$/.test(definition.key) ||
      keys.has(definition.key)
    ) {
      throw new InspectionError("BAD_REQUEST", "Invalid or duplicate metric definition.");
    }
    keys.add(definition.key);
    addCard(definition.key, definition.version, contributionsFor(definition, rows));
  }
  addCard(
    "coverage",
    1,
    rows.map(({ evidence, observation }) => ({
      ...evidence,
      key: "coverage",
      metricVersion: 1,
      numerator: hasRoster ? Number(!observation.reason) : null,
      denominator: hasRoster ? 1 : null,
      reason: hasRoster ? observation.reason : "unknown_roster",
    })),
  );
  if (source === "manufacturing") snapshot.cards.push(emptyCard("net_revenue", 1, "not_connected"));
}
