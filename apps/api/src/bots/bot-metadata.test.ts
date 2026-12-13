import type { ListedBot } from "@rakazo/contracts";
import {
  BOT_TASK_ASSIGNMENT_PAUSED_FLAG,
  BOT_TEMPLATE_IMPORT_KEY_PREFIX,
  FIRST_BOT_SPAWN_KEY,
  formatPlanningRoleFlag,
} from "@rakazo/contracts";
import { findBotTemplate } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { enrichListedBots, resolveBotTemplateOrigin } from "./bot-metadata.js";

const briefing = findBotTemplate("morning-briefing")!;

function makeListedBot(overrides: Partial<ListedBot> = {}): ListedBot {
  return {
    id: "bot-1",
    spaceId: "space-1",
    ownerId: "user-1",
    name: "Scout",
    title: "",
    description: "",
    instructions: "",
    color: "#3b82f6",
    notifyOnFinish: true,
    pinned: false,
    sectionId: null,
    archivedAt: null,
    unread: false,
    parentBotId: null,
    memoryScope: null,
    threadId: "thread-1",
    preview: "",
    status: "idle",
    runErrorId: null,
    computerMode: "team",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    voiceId: null,
    autoSpeak: false,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    fleetManagement: true,
    replyMode: "chat",
    conversationMode: "shared",
    disabledBuiltinTools: [],
    maxTaskConcurrency: 50,
    maxChatConcurrency: 10,
    maxRunMinutes: 60,
    queueTimeoutHours: 24,
    webhookConfigured: false,
    spawnKey: null,
    ...overrides,
  };
}

describe("resolveBotTemplateOrigin", () => {
  it("resolves built-in template metadata and tracks whether instructions were customized", () => {
    expect(
      resolveBotTemplateOrigin({
        instructions: briefing.instructions,
        spawnKey: null,
        importRow: {
          source: "template",
          importKey: `${BOT_TEMPLATE_IMPORT_KEY_PREFIX}${briefing.id}`,
        },
      }),
    ).toEqual({
      kind: "template",
      templateId: briefing.id,
      label: briefing.name,
      version: briefing.version,
      customized: false,
      community: false,
    });

    expect(
      resolveBotTemplateOrigin({
        instructions: "Tailored briefing prompt",
        spawnKey: null,
        importRow: {
          source: "template",
          importKey: `${BOT_TEMPLATE_IMPORT_KEY_PREFIX}${briefing.id}`,
        },
      }),
    ).toMatchObject({
      kind: "template",
      templateId: briefing.id,
      customized: true,
    });
  });

  it("resolves preset and custom origins from spawnKey", () => {
    expect(
      resolveBotTemplateOrigin({
        instructions: "Welcome",
        spawnKey: FIRST_BOT_SPAWN_KEY,
      }),
    ).toEqual({
      kind: "preset",
      templateId: FIRST_BOT_SPAWN_KEY,
      label: "Onboarding",
    });

    expect(
      resolveBotTemplateOrigin({
        instructions: "Custom",
        spawnKey: "c123456789012345678901234",
      }),
    ).toEqual({ kind: "custom" });
  });
});

describe("enrichListedBots", () => {
  it("hydrates built-in templates, shared templates, presets, and taskAssignmentPaused from storage", async () => {
    const sharedId = "shared-abcdef1234567890abcdef12";
    const prisma = {
      agentImport: {
        findMany: vi.fn(async () => [
          {
            botId: "bot-builtin",
            source: "template",
            importKey: `${BOT_TEMPLATE_IMPORT_KEY_PREFIX}${briefing.id}`,
          },
          {
            botId: "bot-shared",
            source: "template",
            importKey: `${BOT_TEMPLATE_IMPORT_KEY_PREFIX}${sharedId}`,
          },
        ]),
      },
      bot: {
        findMany: vi.fn(async () => [
          { id: "bot-builtin", disabledBuiltinTools: [BOT_TASK_ASSIGNMENT_PAUSED_FLAG] },
          {
            id: "bot-shared",
            disabledBuiltinTools: [
              "web_search",
              formatPlanningRoleFlag({
                businessKey: "software",
                businessLabel: "软件研发",
                roleLabel: "规划设计智能体",
              }),
            ],
          },
          { id: "bot-preset", disabledBuiltinTools: [] },
        ]),
      },
      botTemplateShare: {
        findMany: vi.fn(async () => [
          {
            templateId: sharedId,
            version: 4,
            status: "approved",
            template: {
              name: "Release Reviewer",
              summary: "Checks releases",
              description: "",
              instructions: "Check every release tag.",
              skills: [],
              routines: [],
              apps: [],
            },
          },
        ]),
      },
    };

    const enriched = await enrichListedBots(prisma as never, { spaceId: "space-1" }, [
      makeListedBot({ id: "bot-builtin", instructions: briefing.instructions }),
      makeListedBot({ id: "bot-shared", instructions: "Edited release check" }),
      makeListedBot({ id: "bot-preset", spawnKey: FIRST_BOT_SPAWN_KEY }),
    ]);

    expect(enriched[0]?.templateOrigin).toEqual({
      kind: "template",
      templateId: briefing.id,
      label: briefing.name,
      version: briefing.version,
      customized: false,
      community: false,
    });
    expect(enriched[0]?.taskAssignmentPaused).toBe(true);

    expect(enriched[1]?.templateOrigin).toEqual({
      kind: "template",
      templateId: sharedId,
      label: "Release Reviewer",
      version: 4,
      customized: true,
      community: true,
    });
    expect(enriched[1]?.taskAssignmentPaused).toBe(false);
    expect(enriched[1]?.planningRole).toEqual({
      businessKey: "software",
      businessLabel: "软件研发",
      roleLabel: "规划设计智能体",
    });

    expect(enriched[2]?.templateOrigin).toEqual({
      kind: "preset",
      templateId: FIRST_BOT_SPAWN_KEY,
      label: "Onboarding",
    });
    expect(enriched[2]?.taskAssignmentPaused).toBe(false);
    expect(enriched[2]?.planningRole).toBeNull();
  });
});
