import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import { withModelRoles } from "../models/model-roles.test-support.js";
import { plainAssignMessage, writeTicketAssignMessage } from "./ticket-assign-message.js";

const bot = {
  id: "bot",
  spaceId: "space",
  userId: "owner",
  name: "Architect",
  modelProvider: "openai-compatible",
  modelId: "fixture-model",
  modelCredentialId: "credential",
};

const brief = {
  ref: "NEW-12",
  title: "总体架构与数据库设计",
  priority: "urgent",
  dueAt: new Date("2026-12-20T09:00:00Z"),
  description: "完成 F01-F19 的架构设计和数据库表设计。",
  note: "本周五前出初稿",
  assigneeName: "治理与架构小队",
  assignerName: "邢工",
};

function modelPrisma() {
  return {
    deploymentSettings: { findUnique: async () => null },
    spaceMember: { findUnique: async () => null },
    userModelCredential: {
      findFirst: async () => ({
        id: "credential",
        userId: "owner",
        provider: "openai-compatible",
        label: "fixture",
        secretId: "secret",
        supportsImages: false,
        defaultModel: null,
        thinkingLevel: null,
        userPreferences: [],
      }),
    },
    secret: { findFirst: async () => ({ id: "secret", ciphertext: "sealed" }) },
  } as never;
}

describe("ticket assign message", () => {
  it("sends the model's wording of the task as the handover", async () => {
    let seen: AgentRunRequest | undefined;
    const run = async function* (request: AgentRunRequest) {
      seen = request;
      yield {
        type: "done",
        text: "架构小队，NEW-12「总体架构与数据库设计」交给你们，优先级紧急，周五前出初稿。",
      };
    };
    const text = await writeTicketAssignMessage(
      {
        prisma: withModelRoles(modelPrisma()),
        runtime: { run } as never,
        secrets: {
          load: async () =>
            JSON.stringify({
              kind: "openai_compatible",
              apiKey: "fixture-key",
              baseUrl: "http://127.0.0.1:8080/v1",
            }),
        } as never,
        deploymentProvider: "openai-compatible",
        deploymentModel: "fixture-model",
      },
      bot,
      brief,
    );
    expect(text).toContain("NEW-12");
    expect(text).toContain("总体架构与数据库设计");
    expect(seen?.prompt).toContain("本周五前出初稿");
    expect(seen?.tools).toEqual([]);
  });

  it("falls back to the plain handover when no model answers", async () => {
    const text = await writeTicketAssignMessage(
      {
        prisma: withModelRoles(modelPrisma()),
        runtime: {
          run: async function* () {
            yield { type: "text", text: "partial" } as never;
            throw new Error("provider down");
          },
        } as never,
        secrets: { load: async () => "sealed" } as never,
        deploymentProvider: "openai-compatible",
        deploymentModel: "fixture-model",
      },
      bot,
      brief,
    );
    expect(text).toContain("NEW-12");
    expect(text).toContain("本周五前出初稿");
    expect(text).toContain("治理与架构小队");
  });

  it("words the plain handover from the task's own facts", () => {
    const text = plainAssignMessage(brief);
    expect(text).toContain("治理与架构小队，你好");
    expect(text).toContain("优先级：urgent");
    expect(text).toContain("截止时间：2026-12-20 09:00 UTC");
    expect(text).toContain("完成 F01-F19 的架构设计和数据库表设计。");
  });
});
