import { validTimezoneOrUtc, zonedDateTime } from "../primitives/time.js";
import { InspectionError } from "./formula.js";
import type { InspectionInput } from "./types.js";

export function instant(value: unknown, zone: string): number | null {
  return typeof value === "string" ? (zonedDateTime(value, zone)?.getTime() ?? null) : null;
}

export function requireTime(value: string, zone: string): number {
  const result = instant(value, zone);
  if (result === null) throw new InspectionError("BAD_REQUEST", "Invalid inspection date.");
  return result;
}

function validateZone(zone: string) {
  if (validTimezoneOrUtc(zone) !== zone) {
    throw new InspectionError("BAD_REQUEST", "Invalid inspection time zone.");
  }
}

export function inspectionTimes(input: InspectionInput) {
  const zone = input.timeZone ?? "UTC";
  validateZone(zone);
  const asOf = requireTime(input.asOf, zone);
  const calculatedAt = requireTime(input.calculatedAt ?? input.asOf, zone);
  const start = input.window ? requireTime(input.window.start, zone) : -Infinity;
  const end = input.window ? requireTime(input.window.end, zone) : Infinity;
  if (start >= end || calculatedAt < asOf) {
    throw new InspectionError("BAD_REQUEST", "Invalid inspection window or calculation time.");
  }
  const stale =
    input.freshUntil !== undefined && requireTime(input.freshUntil, zone) < calculatedAt;
  return { zone, asOf, calculatedAt, start, end, stale };
}

export type InspectionTimes = ReturnType<typeof inspectionTimes>;

export function businessDeadline(
  receivedAt: string,
  minutes: number,
  intervals: readonly { start: string; end: string }[],
  timeZone: string,
): string | null {
  validateZone(timeZone);
  const received = requireTime(receivedAt, timeZone);
  if (!Number.isSafeInteger(minutes) || minutes < 0) {
    throw new InspectionError("BAD_REQUEST", "Invalid business duration.");
  }
  let remaining = minutes * 60_000;
  let previousEnd = -Infinity;
  let deadline = minutes === 0 ? received : null;
  for (const interval of intervals) {
    const start = requireTime(interval.start, timeZone);
    const end = requireTime(interval.end, timeZone);
    if (start < previousEnd || end <= start) {
      throw new InspectionError("BAD_REQUEST", "Working intervals must be ordered and disjoint.");
    }
    previousEnd = end;
    const cursor = Math.max(start, received);
    if (deadline !== null || cursor >= end) continue;
    if (remaining <= end - cursor) deadline = cursor + remaining;
    remaining -= end - cursor;
  }
  return deadline === null ? null : new Date(deadline).toISOString();
}
