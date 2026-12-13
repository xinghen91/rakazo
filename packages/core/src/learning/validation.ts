import { containsRandomToken, looksLikeCredential } from "../agent-import/credentials.js";
import { isPlainObject } from "../primitives/records.js";

const credentialSyntax =
  /(?:\b(?:bearer|basic)\s+[\w.+/~=-]+|[\w-]+:\/\/[^/\s]+@|(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|private[-_]?key|密码|密钥|口令|令牌)["'`]?\s*[:=：]\s*\S)/iu;

export function safeText(value: unknown, max = 2000): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max) return false;
  const normalized = value.normalize("NFKC");
  return (
    !normalized.includes("\0") &&
    !looksLikeCredential(normalized) &&
    !containsRandomToken(normalized) &&
    !credentialSyntax.test(normalized)
  );
}

export function isId(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 160) return false;
  return (
    value.trim() === value &&
    !value.includes("\0") &&
    /^[\p{L}\p{N}][\p{L}\p{N}_.:/-]*$/u.test(value) &&
    !value.includes("//")
  );
}

export function hasOnly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isPlainObject(value) && Object.keys(value).every((key) => keys.includes(key));
}

export function isList(value: unknown, allowEmpty = false): value is string[] {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.length <= 64 &&
    Array.from(value).every((entry) => safeText(entry))
  );
}

export function isIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 256 && Array.from(value).every(isId);
}

export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function isDate(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
