import type { CoordinationNode, CoordinationValue } from "@rakazo/core";

function parseJsonObject(candidate: string) {
  let record: unknown;
  try {
    record = JSON.parse(candidate);
  } catch {
    return;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return;
  return record as Record<string, unknown>;
}

const fencedBlock = /\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}/gi;

/** The JSON object a reply declares, or undefined when no single object is unambiguous. */
function jsonObjectOf(text: string) {
  const trimmed = text.trim();
  const direct = parseJsonObject(trimmed);
  if (direct) return direct;
  const whole = trimmed.match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i)?.[1];
  if (whole !== undefined) return parseJsonObject(whole);
  // A reply may explain itself in prose and embed the object in one fenced block.
  const objects: Record<string, unknown>[] = [];
  for (const match of trimmed.matchAll(fencedBlock)) {
    const record = parseJsonObject(match[1] ?? "");
    if (record) objects.push(record);
  }
  return objects.length === 1 ? objects[0] : undefined;
}

// Quantitative checks consume only the actual output. A reviewer cannot supply a different value.
export function fieldsOf(node: CoordinationNode, text: string) {
  if (!node.fields?.length) return;
  const record = jsonObjectOf(text);
  if (!record) return;
  const entries = new Map(Object.entries(record));
  const fields: Record<string, CoordinationValue> = {};
  for (const { key, type } of node.fields) {
    const value = entries.get(key);
    if (
      typeof value === type &&
      (typeof value === "number" || typeof value === "string" || typeof value === "boolean")
    )
      fields[key] = value;
  }
  return fields;
}
