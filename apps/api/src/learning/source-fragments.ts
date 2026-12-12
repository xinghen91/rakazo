import { createHash } from "node:crypto";
import { containsRandomToken, looksLikeCredential } from "@rakazo/core/agent-import";
import { readMessageBlocks } from "@rakazo/db";

type Location =
  | { threadId: string; messageId: string; seq: number; replyToMessageId: string | null }
  | { documentId: string; revision: number }
  | { libraryId: string; itemId: string; updatedAt: string };

// Keep the database locator out of LearningInput and therefore out of the model prompt.
export type SourceLocation = Location & { start: number; end: number };
export type SourceFragment = {
  id: string;
  kind: "conversation" | "knowledge";
  caseKey: string;
  lineageKey: string;
  text: string;
  signal?: "authoritative";
};

export function digest(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function messageText(row: { id: string; blocks: unknown }) {
  const { blocks, intact } = readMessageBlocks(row);
  if (
    !intact ||
    blocks.some((block) => block.kind !== "text" && block.kind !== "image" && block.kind !== "file")
  )
    return "";
  return blocks
    .flatMap((block) =>
      block.kind === "text" && !block.peerInline && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n");
}

const sensitive =
  /(?:\b(?:bearer|basic)\s+[\w.+/~=-]+|\b[\w-]+:\/\/[^/\s]+@|(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|private[-_]?key|密码|密钥|口令|令牌)["'`]?\s*[:=：]\s*\S|@[\w.-]+\.[a-z]{2,})/iu;

export function sourceFragments(
  scope: { organizationId: string; spaceId: string },
  location: Location,
  body: string,
  authoritative = false,
) {
  const fragments: { source: SourceFragment; location: SourceLocation }[] = [];
  // Screen the whole value before splitting, including secrets spanning a fragment boundary.
  const normalized = body.normalize("NFKC");
  if (
    !body.trim() ||
    normalized.includes("\0") ||
    sensitive.test(normalized) ||
    looksLikeCredential(normalized) ||
    containsRandomToken(normalized)
  )
    return fragments;

  const conversation = "threadId" in location;
  const family = conversation
    ? ["thread", location.threadId]
    : "documentId" in location
      ? ["memory", location.documentId]
      : ["item", location.libraryId, location.itemId];
  const caseKey = digest(scope.organizationId, scope.spaceId, family);
  const lineageKey = conversation ? digest(caseKey, location.messageId) : caseKey;
  const version = digest(caseKey, location, body);
  // The compiler orders by id. Keep messages and excerpts in source order within each case.
  const sequence = conversation ? location.seq.toString().padStart(10, "0") : "0";
  for (let start = 0; start < body.length; ) {
    let end = Math.min(start + 32_000, body.length);
    if (end < body.length) {
      const newline = body.lastIndexOf("\n", end - 1);
      if (newline >= start) end = newline + 1;
      else if (/[\uD800-\uDBFF]/u.test(body[end - 1]!)) end--;
    }
    const text = body.slice(start, end);
    if (text.trim()) {
      fragments.push({
        source: {
          id: `${sequence}.${version}.${start.toString().padStart(10, "0")}`,
          kind: conversation ? "conversation" : "knowledge",
          caseKey,
          lineageKey,
          text,
          ...(!conversation && authoritative ? { signal: "authoritative" as const } : {}),
        },
        location: { ...location, start, end },
      });
    }
    start = end;
  }
  return fragments;
}
