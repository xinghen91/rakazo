import { describe, expect, it } from "vitest";
import {
  applyBotInternalSettingFlags,
  applyTaskAssignmentPausedFlag,
  BOT_TASK_ASSIGNMENT_PAUSED_FLAG,
  FIRST_BOT_SPAWN_KEY,
  formatPlanningRoleFlag,
  hasTaskAssignmentPausedFlag,
  ListedBotSchema,
  readPlanningRoleFlag,
  UpdateBotInput,
} from "./bot.js";

const baseListedBot = {
  id: "bot-1",
  spaceId: "space-1",
  name: "Planner",
  title: "",
  description: "",
  instructions: "Plan weekly work.",
  color: "#4f46e5",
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
  computerMode: "team" as const,
  updatedAt: "2026-12-13T00:00:00.000Z",
  createdAt: "2026-12-13T00:00:00.000Z",
  voiceId: null,
  autoSpeak: false,
  modelProvider: "openai",
  modelId: "gpt-4.1",
  thinkingLevel: null,
  teamChatAmbientEnabled: false,
  teamChatRules: "",
  webhookConfigured: false,
  spawnKey: null,
};

describe("bot metadata contracts", () => {
  it("accepts optional templateOrigin and taskAssignmentPaused fields on ListedBot", () => {
    const withoutMetadata = ListedBotSchema.parse(baseListedBot);
    expect(withoutMetadata.templateOrigin).toBeUndefined();
    expect(withoutMetadata.taskAssignmentPaused).toBeUndefined();

    const withMetadata = ListedBotSchema.parse({
      ...baseListedBot,
      spawnKey: FIRST_BOT_SPAWN_KEY,
      templateOrigin: {
        kind: "template",
        templateId: "morning-briefing",
        label: "Morning briefing",
        version: 2,
        customized: true,
        community: false,
      },
      taskAssignmentPaused: true,
    });
    expect(withMetadata.templateOrigin).toEqual({
      kind: "template",
      templateId: "morning-briefing",
      label: "Morning briefing",
      version: 2,
      customized: true,
      community: false,
    });
    expect(withMetadata.taskAssignmentPaused).toBe(true);
  });

  it("accepts taskAssignmentPaused in UpdateBotInput while rejecting internal flags in disabledBuiltinTools", () => {
    expect(UpdateBotInput.parse({ botId: "bot-1", taskAssignmentPaused: true })).toEqual({
      botId: "bot-1",
      taskAssignmentPaused: true,
    });
    expect(
      UpdateBotInput.safeParse({
        botId: "bot-1",
        disabledBuiltinTools: [BOT_TASK_ASSIGNMENT_PAUSED_FLAG],
      }).success,
    ).toBe(false);
  });

  it("toggles the internal task-assignment pause flag without disturbing built-in tool names", () => {
    const paused = applyTaskAssignmentPausedFlag(["web_search", "shell"], true);
    expect(hasTaskAssignmentPausedFlag(paused)).toBe(true);
    expect(paused).toEqual(["web_search", "shell", BOT_TASK_ASSIGNMENT_PAUSED_FLAG]);

    const resumed = applyTaskAssignmentPausedFlag(paused, false);
    expect(hasTaskAssignmentPausedFlag(resumed)).toBe(false);
    expect(resumed).toEqual(["web_search", "shell"]);
  });

  it("persists and clears business planning role flags independently of taskAssignmentPaused", () => {
    const role = {
      businessKey: "manufacturing",
      businessLabel: "制造业排产",
      roleLabel: "规划设计智能体",
    };
    const encoded = applyBotInternalSettingFlags(["web_search"], {
      taskAssignmentPaused: true,
      planningRole: role,
    });
    expect(encoded).toContain(formatPlanningRoleFlag(role));
    expect(hasTaskAssignmentPausedFlag(encoded)).toBe(true);
    expect(readPlanningRoleFlag(encoded)).toEqual(role);

    const cleared = applyBotInternalSettingFlags(encoded, {
      taskAssignmentPaused: true,
      planningRole: null,
      spawnKey: "planner:manufacturing",
    });
    expect(hasTaskAssignmentPausedFlag(cleared)).toBe(true);
    expect(readPlanningRoleFlag(cleared, "planner:manufacturing")).toBeNull();
    expect(readPlanningRoleFlag([], "planner:software")).toEqual({
      businessKey: "software",
      businessLabel: "软件研发",
      roleLabel: "规划设计智能体",
    });
  });
});
