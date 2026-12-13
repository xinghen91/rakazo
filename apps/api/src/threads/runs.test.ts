import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  activityNotificationsEnabled,
  activityPreview,
  listSpaceRuns,
  resolveRunActivityModel,
} from "./runs.js";

describe("run activity copy", () => {
  it.each([
    [
      "request",
      "Maya",
      "Please check the release workflow.",
      "Maya asked: Please check the release workflow.",
      "request",
    ],
    ["result", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["status", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["fyi", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["request", "  ", " first\n second ", "Another agent asked: first second", "request"],
    ["result", "  ", " first\n second ", "Update from Another agent: first second", "update"],
    ["request", " Maya ", " \n ", "Maya asked", "request"],
    ["result", " Maya ", "", "Update from Maya", "update"],
    ["request", "", "", "Another agent asked", "request"],
    ["result", "", "", "Update from Another agent", "update"],
  ])(
    "preserves the legacy label for %s from '%s' with text '%s'",
    (intent, fromBotName, text, legacy, kind) => {
      expect(
        activityPreview({
          trigger: "bot_message",
          prompt: "[bot] private internal routing envelope",
          sourceBlocks: [
            { kind: "bot_message_received", fromBotId: "peer", fromBotName, text, intent },
          ],
        }),
      ).toEqual({
        promptSnippet: legacy,
        agentMessage: {
          fromBotName: fromBotName.trim(),
          kind,
          text: text.replace(/\s+/g, " ").trim(),
        },
      });
    },
  );

  it.each(["created", "call_end"])("shows no prompt for a %s run", (trigger) => {
    expect(
      activityPreview({ trigger, prompt: "You were just created. Call ask_user right away." }),
    ).toEqual({ promptSnippet: "", agentMessage: null });
  });

  it("caps the whole legacy label and the structured text independently", () => {
    expect(activityPreview({ trigger: "user", prompt: " hello\n world " })).toEqual({
      promptSnippet: "hello world",
      agentMessage: null,
    });
    const preview = activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "Peer",
          intent: "request",
          text: "x".repeat(130),
        },
      ],
    });
    expect(preview).toEqual({
      promptSnippet: `Peer asked: ${"x".repeat(107)}…`,
      agentMessage: { fromBotName: "Peer", kind: "request", text: `${"x".repeat(119)}…` },
    });
    expect(activityPreview({ trigger: "user", prompt: "x".repeat(130) }).promptSnippet).toBe(
      `${"x".repeat(119)}…`,
    );
  });

  it("keeps surrogate pairs intact at the activity preview boundary", () => {
    const emoji = "\u{1f600}";
    const preview = (prompt: string) => activityPreview({ trigger: "user", prompt }).promptSnippet;
    expect(preview("a".repeat(118) + emoji)).toBe("a".repeat(118) + emoji);
    expect(preview("a".repeat(118) + emoji + "x")).toBe("a".repeat(118) + "\u2026");
    expect(preview("a".repeat(117) + emoji + "xx")).toBe("a".repeat(117) + emoji + "\u2026");
  });

  it("keeps structured agent message text intact at the same boundary", () => {
    const text = "a".repeat(118) + "\u{1f600}x";
    const preview = activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "Peer",
          text,
          intent: "request",
        },
      ],
    });
    expect(preview.agentMessage).toEqual({
      fromBotName: "Peer",
      kind: "request",
      text: "a".repeat(118) + "\u2026",
    });
  });

  it.each([
    undefined,
    null,
    [],
    [{ kind: "invalid" }],
    [{ kind: "text", text: "not a peer message" }],
  ])("fails closed when an agent message has no valid structured source: %j", (sourceBlocks) => {
    expect(
      activityPreview({
        trigger: "bot_message",
        prompt: "[bot] private internal routing envelope",
        sourceBlocks,
      }),
    ).toEqual({ promptSnippet: "Message from another agent", agentMessage: { kind: "unknown" } });
  });
});

describe("run activity notification preference", () => {
  it("silences only direct messages", () => {
    expect(activityNotificationsEnabled(null, false)).toBe(false);
    expect(activityNotificationsEnabled("group-1", false)).toBe(true);
  });
});

it("hides opaque sender names in Activity previews", () => {
  expect(
    activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "__TestTok1__",
          text: "Ready",
          intent: "result",
        },
      ],
    }),
  ).toEqual({
    promptSnippet: "Update from Another agent: Ready",
    agentMessage: { fromBotName: "", kind: "update", text: "Ready" },
  });
});

describe("resolveRunActivityModel", () => {
  it("prefers the run's recorded model, then falls back to routine and bot config", () => {
    expect(
      resolveRunActivityModel({
        modelProvider: "openai",
        modelId: "gpt-4.1",
        routine: { modelProvider: "anthropic", modelId: "claude-sonnet-4" },
        bot: { modelProvider: "deepseek", modelId: "deepseek-chat" },
      }),
    ).toEqual({ modelProvider: "openai", modelId: "gpt-4.1" });

    expect(
      resolveRunActivityModel({
        modelProvider: null,
        modelId: null,
        routine: { modelProvider: "anthropic", modelId: "claude-sonnet-4" },
        bot: { modelProvider: "deepseek", modelId: "deepseek-chat" },
      }),
    ).toEqual({ modelProvider: "anthropic", modelId: "claude-sonnet-4" });

    expect(
      resolveRunActivityModel({
        modelProvider: null,
        modelId: null,
        routine: null,
        bot: { modelProvider: "deepseek", modelId: "deepseek-chat" },
      }),
    ).toEqual({ modelProvider: "deepseek", modelId: "deepseek-chat" });

    expect(
      resolveRunActivityModel({
        modelProvider: null,
        modelId: null,
        routine: null,
        bot: { modelProvider: null, modelId: null },
      }),
    ).toEqual({ modelProvider: null, modelId: null });
  });
});

describe("listSpaceRuns model metadata", () => {
  const actor = {
    spaceId: "space-1",
    userId: "user-1",
    email: "user@rakazo.test",
    isDeploymentOwner: false,
  } satisfies Actor;

  it("populates modelProvider and modelId from run records with bot fallback", async () => {
    const now = new Date("2026-12-13T08:00:00.000Z");
    const prisma = {
      run: {
        findMany: vi.fn(async () => [
          {
            id: "run-1",
            botId: "bot-1",
            threadId: "thread-1",
            userId: "user-1",
            status: "running",
            trigger: "user",
            modelProvider: "openai",
            modelId: "gpt-4.1",
            browserEgressRoute: null,
            updatedAt: now,
            completedAt: null,
            bot: {
              name: "Analyst",
              archivedAt: null,
              notifyOnFinish: true,
              modelProvider: "deepseek",
              modelId: "deepseek-chat",
            },
            routine: null,
            task: { prompt: "Summarize quarterly pipeline" },
            sourceMessage: null,
            thread: { groupId: null, group: null },
          },
          {
            id: "run-2",
            botId: "bot-2",
            threadId: "thread-2",
            userId: "user-1",
            status: "queued",
            trigger: "user",
            modelProvider: null,
            modelId: null,
            browserEgressRoute: null,
            updatedAt: now,
            completedAt: null,
            bot: {
              name: "Planner",
              archivedAt: null,
              notifyOnFinish: false,
              modelProvider: "deepseek",
              modelId: "deepseek-chat",
            },
            routine: null,
            task: { prompt: "Draft launch checklist" },
            sourceMessage: null,
            thread: { groupId: null, group: null },
          },
        ]),
      },
    } as unknown as PrismaClient;

    const rows = await listSpaceRuns(prisma, actor, "active");
    expect(rows).toEqual([
      expect.objectContaining({
        runId: "run-1",
        modelProvider: "openai",
        modelId: "gpt-4.1",
      }),
      expect.objectContaining({
        runId: "run-2",
        modelProvider: "deepseek",
        modelId: "deepseek-chat",
      }),
    ]);
  });
});
