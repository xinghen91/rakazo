import { InspectionError } from "./formula.js";
import type { InspectionScope, InspectionSnapshot } from "./types.js";

function forbidden(): never {
  throw new InspectionError("FORBIDDEN", "Inspection access is unavailable.");
}

export function checkedScope(scope: InspectionScope): InspectionScope {
  if (
    !scope.organizationId?.trim() ||
    !scope.spaceIds?.length ||
    scope.spaceIds.some((spaceId) => !spaceId?.trim()) ||
    (typeof scope.revision === "string"
      ? !scope.revision.trim()
      : !Number.isSafeInteger(scope.revision))
  )
    forbidden();
  if (
    scope.minimumGroupSize !== undefined &&
    (!Number.isSafeInteger(scope.minimumGroupSize) || scope.minimumGroupSize < 1)
  )
    forbidden();
  return {
    organizationId: scope.organizationId,
    spaceIds: [...new Set(scope.spaceIds)].sort(),
    canDrill: scope.canDrill === true,
    revision: scope.revision,
    minimumGroupSize: scope.minimumGroupSize,
  };
}

export function requireDetail(snapshot: InspectionSnapshot, scope: InspectionScope) {
  const current = checkedScope(scope);
  if (
    !current.canDrill ||
    JSON.stringify(current) !== JSON.stringify(checkedScope(snapshot.scope))
  ) {
    forbidden();
  }
}

export function drillInspection(
  snapshot: InspectionSnapshot,
  scope: InspectionScope,
  key: string,
  page: { after?: string; limit?: number } = {},
) {
  requireDetail(snapshot, scope);
  const current = checkedScope(scope);
  const spaces = new Set(current.spaceIds);
  const limit = page.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new InspectionError("BAD_REQUEST", "Invalid inspection page size.");
  }
  if (!snapshot.cards.some((card) => card.key === key)) {
    throw new InspectionError("NOT_FOUND", "Metric unavailable.");
  }
  const metricRows = snapshot.contributions.filter((row) => row.key === key);
  if (
    metricRows.some(
      (row) => row.organizationId !== current.organizationId || !spaces.has(row.spaceId),
    )
  ) {
    forbidden();
  }
  const rows = metricRows.filter((row) => page.after === undefined || row.objectId > page.after);
  return {
    rows: rows.slice(0, limit),
    next: rows.length > limit ? rows[limit - 1]!.objectId : null,
  };
}
