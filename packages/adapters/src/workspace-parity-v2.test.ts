import { normalizeBoundSkillNames } from "../../contracts/src/bots/bot-skills.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  CURATED_MARKETPLACE_AGENTS,
  CURATED_MARKETPLACE_SKILLS,
  MARKETPLACE_MAX_AGENTS,
  MARKETPLACE_MAX_SKILLS,
  SUPPORTED_CN_IM_PROVIDERS,
} from "../../contracts/src/integrations/marketplace-catalog.ts";
import { signDingTalkWebhook, verifyCnImChannelConfig } from "./integrations/cn-im-channels.ts";
import { computeTwoWaySyncPlan, mapGitLabIssueToTicketPatch } from "./integrations/gitlab-sync.ts";
import { selectCrewExecutionOrder } from "./tasks/crew-orchestrator.ts";
import { evaluateAgentRunLimits } from "./tasks/run-limits.ts";
import { planSprintRollover } from "./tasks/sprint-scheduler.ts";

test("marketplace catalog stays within <=10 agents & <=10 skills and has zero third-party brand strings", () => {
  assert.ok(CURATED_MARKETPLACE_AGENTS.length > 0 && CURATED_MARKETPLACE_AGENTS.length <= MARKETPLACE_MAX_AGENTS);
  assert.ok(CURATED_MARKETPLACE_SKILLS.length > 0 && CURATED_MARKETPLACE_SKILLS.length <= MARKETPLACE_MAX_SKILLS);

  const forbidden = ["hi", "fox"].join("");
  const serialized = JSON.stringify({ CURATED_MARKETPLACE_AGENTS, CURATED_MARKETPLACE_SKILLS }).toLowerCase();
  assert.equal(serialized.includes(forbidden), false);
});

test("GitLab two-way sync maps issues and resolves pull/push updates cleanly", () => {
  const mapped = mapGitLabIssueToTicketPatch({
    iid: 42,
    title: "修复鉴权超时",
    description: "详情",
    state: "opened",
    labels: ["status::doing", "P0"],
    web_url: "https://gitlab.example.com/team/repo/-/issues/42",
    updated_at: "2026-12-12T08:00:00Z",
  });
  assert.equal(mapped.status, "doing");
  assert.equal(mapped.priority, "urgent");

  const plan = computeTwoWaySyncPlan({
    direction: "bidirectional",
    remoteIssues: [
      {
        iid: 1,
        title: "Remote newer",
        description: null,
        state: "opened",
        labels: [],
        web_url: "https://gitlab.example.com/team/repo/-/issues/1",
        updated_at: "2026-12-12T10:00:00Z",
      },
      {
        iid: 2,
        title: "New remote issue",
        description: null,
        state: "opened",
        labels: [],
        web_url: "https://gitlab.example.com/team/repo/-/issues/2",
        updated_at: "2026-12-12T10:00:00Z",
      },
    ],
    localTickets: [
      {
        id: "t1",
        title: "Linked ticket",
        description: null,
        status: "todo",
        priority: "normal",
        updatedAt: "2026-12-12T09:00:00Z",
      },
      {
        id: "t3",
        title: "New local ticket",
        description: null,
        status: "doing",
        priority: "high",
        updatedAt: "2026-12-12T10:30:00Z",
      },
    ],
    links: [{ ticketId: "t1", gitlabIssueIid: 1 }],
  });

  assert.equal(plan.toPullCreate.length, 1);
  assert.equal(plan.toPullUpdate.length, 1);
  assert.equal(plan.toPushCreate.length, 1);
});

test("CN IM channels strictly support WeCom, DingTalk, WeChat, and QQ with signing", () => {
  assert.deepEqual([...SUPPORTED_CN_IM_PROVIDERS], ["wecom", "dingtalk", "wechat", "qq"]);
  assert.equal(verifyCnImChannelConfig({ provider: "wecom", name: "研发群", webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc" }).valid, true);
  assert.equal(verifyCnImChannelConfig({ provider: "wechat", name: "服务号" }).valid, false);
  assert.equal(verifyCnImChannelConfig({ provider: "qq", name: "QQ 群助手", appId: "1020", secret: "sec" }).valid, true);

  const signed = signDingTalkWebhook("https://oapi.dingtalk.com/robot/send?access_token=xyz", "SEC123", 1700000000000);
  assert.ok(signed.includes("timestamp=1700000000000&sign="));
});

test("run-limits enforces concurrency, queue expiry, and max execution duration", () => {
  assert.equal(evaluateAgentRunLimits({ maxTaskConcurrency: 2 }, { kind: "task", activeCount: 1, queuedMinutes: 5 }).action, "admit");
  assert.equal(evaluateAgentRunLimits({ maxTaskConcurrency: 2 }, { kind: "task", activeCount: 2, queuedMinutes: 5 }).action, "queue");
  assert.equal(evaluateAgentRunLimits({ queueTimeoutHours: 4 }, { kind: "task", activeCount: 0, queuedMinutes: 300 }).action, "expire");
  assert.equal(evaluateAgentRunLimits({ maxRunMinutes: 30 }, { kind: "task", activeCount: 1, queuedMinutes: 0, runningMinutes: 35 }).action, "timeout");
});

test("sprint rollover and crew orchestration produce deterministic schedules", () => {
  const rollover = planSprintRollover([
    { id: "a", status: "done", estimateHours: 4 },
    { id: "b", status: "doing", estimateHours: 6 },
    { id: "c", status: "todo", estimateHours: 2 },
  ]);
  assert.deepEqual(rollover.completedIds, ["a"]);
  assert.deepEqual(rollover.rolloverIds, ["b", "c"]);
  assert.equal(rollover.remainingHours, 8);
  assert.equal(rollover.completionRate, 33);

  const stages = selectCrewExecutionOrder(
    "router",
    [
      { botId: "b1", name: "FE", roleTags: ["react", "ui"] },
      { botId: "b2", name: "BE", roleTags: ["prisma", "gitlab"] },
    ],
    "请同步 GitLab Issue 与 Prisma 迁移",
  );
  assert.equal(stages.length, 1);
  assert.equal(stages[0][0].botId, "b2");
});

test("normalizeBoundSkillNames trims, drops empty, and deduplicates case-insensitively", () => {
  assert.deepEqual(
    normalizeBoundSkillNames([" GitLab 双向同步 ", "", "gitlab 双向同步", "结构化代码审阅", "结构化代码审阅"]),
    ["GitLab 双向同步", "结构化代码审阅"],
  );
});

test("CN_IM_PROVIDERS is strictly restricted to WeCom, DingTalk, WeChat and QQ", () => {
  assert.deepEqual([...SUPPORTED_CN_IM_PROVIDERS].sort(), ["dingtalk", "qq", "wechat", "wecom"]);
});
