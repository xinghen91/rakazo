/**
 * Normalizes per-Agent bound skill names: trims whitespace, drops empty entries,
 * and deduplicates case-insensitively while preserving the original display casing and order.
 */
export function normalizeBoundSkillNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of names) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}
