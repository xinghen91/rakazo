import { InspectionError } from "./formula.js";
import type { Observation } from "./observations.js";
import { gap, observeFact } from "./observations.js";
import type { InspectionTimes } from "./time.js";
import { instant } from "./time.js";
import type {
  InspectionEvidence,
  InspectionFact,
  InspectionInput,
  InspectionObject,
} from "./types.js";

export interface InspectionRow {
  evidence: InspectionEvidence;
  observation: Observation;
}

function sameRevision(
  left: InspectionFact,
  right: InspectionFact,
  input: InspectionInput,
  times: InspectionTimes,
) {
  const signature = (fact: InspectionFact) =>
    JSON.stringify([
      fact.spaceId,
      fact.projectId ?? null,
      fact.ownerId ?? null,
      fact.evidenceRef ?? null,
      instant(fact.occurredAt, times.zone) ?? fact.occurredAt,
      Boolean(fact.cancelled),
      Boolean(fact.fromInspection),
      Boolean(fact.withdrawn),
      observeFact(input, fact, times),
    ]);
  return signature(left) === signature(right);
}

export function inspectionRows(input: InspectionInput, times: InspectionTimes): InspectionRow[] {
  const { organizationId } = input.scope;
  const spaces = new Set(input.scope.spaceIds);
  const authorized = (object: InspectionObject) =>
    object.organizationId === organizationId &&
    spaces.has(object.spaceId) &&
    (object.exampleOnly === true) === (input.exampleOnly === true);
  const objects = new Map<string, InspectionObject>();
  for (const object of input.roster ?? []) {
    if (!authorized(object)) continue;
    const previous = objects.get(object.objectId);
    if (!object.objectId?.trim() || (previous && previous.spaceId !== object.spaceId)) {
      throw new InspectionError("BAD_REQUEST", "Each roster object needs one primary space.");
    }
    if (!previous) objects.set(object.objectId, object);
  }
  const latest = new Map<string, InspectionFact>();
  const conflicts = new Set<string>();
  for (const fact of input.facts) {
    if (!authorized(fact)) continue;
    const object = objects.get(fact.objectId);
    if (input.roster && object?.spaceId !== fact.spaceId) continue;
    if (!fact.objectId?.trim() || !Number.isSafeInteger(fact.version) || fact.version < 0) {
      throw new InspectionError("BAD_REQUEST", "Invalid inspection fact key or version.");
    }
    const imported = instant(fact.importedAt ?? fact.occurredAt, times.zone);
    if (imported === null) throw new InspectionError("BAD_REQUEST", "Invalid fact import date.");
    if (
      imported > times.calculatedAt ||
      (instant(fact.occurredAt, times.zone) ?? -Infinity) > times.asOf
    )
      continue;
    if (!input.roster && object && object.spaceId !== fact.spaceId) {
      throw new InspectionError("BAD_REQUEST", "A primary space is required for shared objects.");
    }
    const previous = latest.get(fact.objectId);
    if (previous && previous.version > fact.version) continue;
    if (previous && previous.version === fact.version) {
      if (!sameRevision(fact, previous, input, times)) conflicts.add(fact.objectId);
      const previousImported = instant(previous.importedAt ?? previous.occurredAt, times.zone)!;
      if (imported > previousImported) continue;
      if (
        imported === previousImported &&
        (previous.importedAt !== undefined || fact.importedAt === undefined)
      )
        continue;
    } else {
      conflicts.delete(fact.objectId);
    }
    latest.set(fact.objectId, fact);
    if (!input.roster) objects.set(fact.objectId, fact);
  }
  const rows: InspectionRow[] = [];
  for (const objectId of [...objects.keys()].sort()) {
    const object = objects.get(objectId)!;
    const fact = latest.get(objectId);
    const conflict = conflicts.has(objectId);
    const observation = conflict
      ? gap("conflicting_version")
      : fact
        ? observeFact(input, fact, times)
        : gap("missing_object");
    if (!observation) continue;
    const visible = !conflict && !fact?.withdrawn ? fact : undefined;
    const home = input.roster ? object : undefined;
    const evidence: InspectionEvidence = {
      organizationId,
      spaceId: object.spaceId,
      objectId,
      projectId: visible?.projectId ?? home?.projectId ?? null,
      ownerId: visible ? (visible.ownerId ?? null) : (home?.ownerId ?? null),
      exampleOnly: input.exampleOnly === true,
      version: fact?.version ?? null,
      occurredAt: visible?.occurredAt ?? null,
      importedAt: visible?.importedAt ?? null,
      evidenceRef: visible?.evidenceRef ?? null,
      values: observation.values,
      missingFields: observation.missingFields,
      materials: observation.materials,
      unit: observation.unit ?? null,
      rateVersion: observation.rateVersion,
    };
    rows.push({ evidence, observation });
  }
  return rows;
}
