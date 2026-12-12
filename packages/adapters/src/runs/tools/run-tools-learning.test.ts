import { toolResultTaintsRun } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ResolvedLearningAsset,
  resolveLearningAssets,
  revalidateLearningAssets,
} from "../../learning/resolve.js";
import {
  learningSearchTool,
  SEARCH_LEARNING_ASSETS,
} from "../../learning/search.tool-definition.js";
import { partitionTools } from "../../tools/builtin-tool-bridge.js";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";
import { learningSearchHandler } from "./run-tools-learning.js";

const search = vi.fn<typeof resolveLearningAssets>();
const recheck = vi.fn<typeof revalidateLearningAssets>();
const searchLearningAssets = learningSearchHandler(search, recheck);
const actor = { userId: "owner", botId: "my-bot", spaceId: "workspace" };
const citation = {
  title: "排班规则",
  summary: "检查交接单",
  kind: "knowledge",
  version: 2,
} as const;
const row: ResolvedLearningAsset = {
  ...citation,
  bindingId: "binding",
  editionId: "edition",
  publicationId: "publication",
  revisionId: "revision",
  contentDigest: "a".repeat(64),
  mode: "reference",
};
const query = { query: "交接单", limit: 1 };

function fixture(args: Record<string, unknown> = query) {
  const receivedOutsideMessage = vi.fn(async () => false);
  const finish = vi.fn(async (value: unknown) => value);
  const ctx = {
    run: { ...actor, threadId: "direct", trigger: "user" },
    thread: { ...actor, id: "direct" },
    bot: { ...actor, id: actor.botId },
    source: { ownerStartedRun: true, messagingChannelRun: false, voiceCall: false },
    tools: {
      disabled: new Set<string>(),
      builtins: [learningSearchTool],
      offered: [learningSearchTool],
    },
    trust: { receivedOutsideMessage },
    deps: { prisma: {} },
  };
  const invoke = () =>
    searchLearningAssets(
      ctx as unknown as Parameters<typeof searchLearningAssets>[0],
      { args, finish } as unknown as Parameters<typeof searchLearningAssets>[1],
    );
  return { ctx, finish, invoke, receivedOutsideMessage };
}

describe("reviewed learning search", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    search.mockResolvedValue([{ ...row, summary: "old evidence" }]);
    recheck.mockResolvedValue([row]);
  });

  it("offers a direct, read-only tool only in the owner's own conversation", () => {
    const offers = (extra: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]>) =>
      selectBuiltinToolsForRun({
        groupId: null,
        trigger: "user",
        graphicalToolsAllowed: false,
        learningReferencesAvailable: true,
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        ...extra,
      }).some((tool) => tool.name === SEARCH_LEARNING_ASSETS);
    expect(offers({})).toBe(true);
    expect(offers({ learningReferencesAvailable: false })).toBe(false);
    expect(offers({ trigger: "follow_up", followUpFromUser: true })).toBe(true);
    for (const extra of [
      { trigger: "follow_up" },
      { groupId: "team" },
      { trigger: "routine" },
      { privateChat: true },
      { voiceCall: true },
      { messagingChannelRun: true },
      { disabledBuiltinTools: [SEARCH_LEARNING_ASSETS] },
    ])
      expect(offers(extra)).toBe(false);
    expect(partitionTools([learningSearchTool]).listed).toContain(learningSearchTool);
    expect(toolResultTaintsRun(SEARCH_LEARNING_ASSETS)).toBe(true);
    expect(learningSearchTool.readOnly).toBe(true);
  });

  it("returns only the rechecked citation and keeps evidence out of effect storage", async () => {
    const { ctx, invoke, finish } = fixture();
    expect(await invoke()).toEqual({ results: [citation], untrusted: true });
    expect(search).toHaveBeenCalledWith(ctx.deps.prisma, { ...actor, purpose: "search", ...query });
    expect(recheck).toHaveBeenCalledWith(ctx.deps.prisma, actor, [
      { ...row, summary: "old evidence" },
    ]);
    expect(finish.mock.calls).toEqual([[{ requiresFreshSearch: true }]]);
  });

  it.each([
    { ...query, botId: "other" },
    { ...query, spaceId: "outside" },
    { ...query, userId: "other" },
    { ...query, purpose: "recall" },
    { query: " " },
    { ...query, limit: 6 },
    { ...query, kind: "skill" },
  ])("rejects invalid arguments %j", async (args) => {
    expect(await fixture(args).invoke()).toHaveProperty("error");
    expect(search).not.toHaveBeenCalled();
  });

  it.each([
    ["thread", { id: "different" }],
    ["thread", { botId: "other" }],
    ["thread", { spaceId: "other" }],
    ["thread", { userId: "other" }],
    ["thread", { externalConversationId: "channel" }],
    ["thread", { groupId: "team" }],
    ["thread", { ticketId: "ticket" }],
    ["thread", { memberUserId: "member" }],
    ["bot", { id: "other" }],
    ["bot", { userId: "other" }],
    ["bot", { spaceId: "other" }],
    ["bot", { archivedAt: new Date(0) }],
    ["source", { ownerStartedRun: false }],
    ["source", { voiceCall: true }],
    ["source", { messagingChannelRun: true }],
    ["run", { trigger: "routine" }],
    ["tools", { disabled: new Set([SEARCH_LEARNING_ASSETS]) }],
    ["tools", { offered: [] }],
    ["tools", { builtins: [] }],
  ] as const)("rejects a mismatched %s %j before looking up bindings", async (key, patch) => {
    const { ctx, invoke } = fixture();
    Object.assign(ctx[key], patch);
    expect(await invoke()).toHaveProperty("error");
    expect(search).not.toHaveBeenCalled();
  });

  it("discards a revoked edition even for an owner follow-up", async () => {
    const { ctx, invoke } = fixture();
    ctx.run.trigger = "follow_up";
    recheck.mockResolvedValue([]);
    expect(await invoke()).toEqual({ results: [], untrusted: true });
  });

  it("discards an in-flight result after outside steering", async () => {
    const { invoke, receivedOutsideMessage } = fixture();
    receivedOutsideMessage.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await invoke()).toHaveProperty("error");
    expect(search).toHaveBeenCalledOnce();
  });

  it("does not expose errors or fall back to stale evidence", async () => {
    recheck.mockRejectedValue(new Error("private detail"));
    const { invoke, finish } = fixture();
    const result = await invoke();
    expect(result).toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain("private detail");
    expect(finish).toHaveBeenCalledOnce();
  });

  it("preserves an uncertain outcome and never retries a failed finish", async () => {
    const { invoke, finish } = fixture();
    finish.mockResolvedValueOnce({ error: "uncertain" });
    expect(await invoke()).toEqual({ error: "uncertain" });
    finish.mockRejectedValueOnce(new Error("settlement failed"));
    await expect(invoke()).rejects.toThrow("settlement failed");
    expect(finish).toHaveBeenCalledTimes(2);
  });
});
