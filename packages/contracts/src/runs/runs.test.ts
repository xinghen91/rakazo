import { describe, expect, it } from "vitest";
import { providerQuotaResetAt, RunActivityRowSchema } from "./runs.js";

describe("providerQuotaResetAt", () => {
  const now = Date.parse("2026-10-30T12:00:00Z");
  const tomorrow = Date.parse("2026-10-31T00:00:00Z");
  const body = (headers: Record<string, string>) =>
    `429 ${JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day", code: 429, metadata: { headers } } })}`;

  it.each([
    ["an epoch in milliseconds", body({ "X-RateLimit-Reset": String(tomorrow) }), tomorrow],
    ["an epoch in seconds", body({ "X-RateLimit-Reset": String(tomorrow / 1000) }), tomorrow],
    ["a Retry-After in seconds", body({ "Retry-After": "7200" }), now + 7_200_000],
    [
      "a header copied into an envelope",
      JSON.stringify({ primaryError: body({ "X-RateLimit-Reset": String(tomorrow) }) }),
      tomorrow,
    ],
  ])("reads %s", (_label, text, expected) => {
    expect(providerQuotaResetAt(text, now)).toBe(expected);
  });

  it.each([
    ["a reset within the hour", body({ "X-RateLimit-Reset": String(now + 60_000) })],
    ["a reset in the past", body({ "X-RateLimit-Reset": String(now - 60_000) })],
    ["a short Retry-After", body({ "Retry-After": "30" })],
    ["no reset", '429: {"message":"Rate limit reached"}'],
  ])("ignores %s", (_label, text) => {
    expect(providerQuotaResetAt(text, now)).toBeUndefined();
  });
});

describe("RunActivityRowSchema", () => {
  const baseRow = {
    runId: "run-1",
    botId: "bot-1",
    botName: "Scout",
    groupId: null,
    groupName: null,
    threadId: "thread-1",
    status: "completed" as const,
    trigger: "user" as const,
    notificationsEnabled: true,
    promptSnippet: "Check metrics",
    agentMessage: null,
    updatedAt: "2026-12-13T00:00:00.000Z",
  };

  it("allows optional and nullable modelProvider and modelId", () => {
    expect(RunActivityRowSchema.parse(baseRow)).toMatchObject({ runId: "run-1" });
    expect(
      RunActivityRowSchema.parse({
        ...baseRow,
        modelProvider: "openai",
        modelId: "gpt-4.1",
      }),
    ).toMatchObject({ modelProvider: "openai", modelId: "gpt-4.1" });
    expect(
      RunActivityRowSchema.parse({
        ...baseRow,
        modelProvider: null,
        modelId: null,
      }),
    ).toMatchObject({ modelProvider: null, modelId: null });
  });
});
