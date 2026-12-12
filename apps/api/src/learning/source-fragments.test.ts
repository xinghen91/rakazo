import { describe, expect, it } from "vitest";
import { messageText, sourceFragments } from "./source-fragments.js";

const scope = { organizationId: "org", spaceId: "space" };
const message = { threadId: "thread", messageId: "line", seq: 9, replyToMessageId: null };

describe("learning evidence", () => {
  it("keeps only authored captions, never file names, peer text or channel envelopes", () => {
    const caption = { kind: "text", text: "Check stock" };
    const read = (...blocks: unknown[]) => messageText({ id: "line", blocks });
    expect(read(caption, { kind: "file", name: "internal" })).toBe(caption.text);
    expect(read({ ...caption, peerInline: true })).toBe("");
    expect(read(caption, { kind: "channel_message" })).toBe("");
    expect(read({ kind: "steps", text: "private" })).toBe("");
  });

  it("orders messages, preserves identity across edits, and isolates equivalent wording", () => {
    const first = sourceFragments(scope, message, "Check stock")[0]!.source;
    const edit = sourceFragments(scope, message, "Check available stock")[0]!.source;
    const next = sourceFragments(
      scope,
      { ...message, seq: 10, messageId: "reply" },
      "Check stock",
    )[0]!.source;
    expect(edit.id).not.toBe(first.id);
    expect(edit.lineageKey).toBe(first.lineageKey);
    expect(first.id < next.id).toBe(true);
    expect(next.caseKey).toBe(first.caseKey);
    expect(next.lineageKey).not.toBe(first.lineageKey);
    expect(
      sourceFragments({ ...scope, spaceId: "other" }, message, first.text)[0]!.source.caseKey,
    ).not.toBe(first.caseKey);
    expect(first.signal).toBeUndefined();
  });

  it("splits a long revision into addressable excerpts of a single case without breaking Unicode", () => {
    const body = `${"量".repeat(31_999)}📦 units`;
    const location = { documentId: "manual", revision: 2 };
    const parts = sourceFragments(scope, location, body);
    expect(parts.map((part) => part.source.text)).toEqual(["量".repeat(31_999), "📦 units"]);
    expect(parts[1]!.location).toEqual({ ...location, start: 31_999, end: body.length });
    expect(parts[0]!.source.caseKey).toBe(parts[1]!.source.caseKey);
    expect(parts[0]!.source.id).not.toBe(parts[1]!.source.id);
    const newer = sourceFragments(scope, { ...location, revision: 3 }, body);
    expect(newer[0]!.source.id).not.toBe(parts[0]!.source.id);
    expect(newer[0]!.source.lineageKey).toBe(parts[0]!.source.lineageKey);
  });

  it("rejects sensitive material before splitting even across a fragment boundary", () => {
    expect(sourceFragments(scope, message, `${"量".repeat(31_999)}密码：示例`)).toEqual([]);
    expect(sourceFragments(scope, message, "contact user@example.test")).toEqual([]);
    expect(sourceFragments(scope, message, "   ")).toEqual([]);
  });
});
