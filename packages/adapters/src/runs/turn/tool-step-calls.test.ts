import type { Message } from "@earendil-works/pi-ai";
import type { AgentRunRequest, ConnectorTool } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import {
  learningSearchTool,
  SEARCH_LEARNING_ASSETS,
} from "../../learning/search.tool-definition.js";
import { READ_TOOL_RESULT } from "../../runtime/context/tool-result-recovery.tool-definition.js";
import { captureTurnTranscript } from "../../runtime/pi/pi-runtime-transcript.js";
import type { ToolHost } from "../../runtime/pi/tools/pi-runtime-tools.js";
import { createQueue, toAgentTools } from "../../runtime/pi/tools/pi-runtime-tools.js";
import type { ReplyState } from "../assembly/run-context.js";
import {
  historyToolResults,
  keepToolStepResult,
  keptToolResult,
  keptTurnTranscript,
} from "./tool-step-calls.js";

const completion = {
  name: SEARCH_LEARNING_ASSETS,
  executionId: "search",
  durationMs: 2,
  result: {
    content: [
      { type: "text", text: "private-asset" },
      { type: "image", mimeType: "image/png", data: "cHJpdmF0ZQ==" },
    ],
    details: { title: "private-title" },
  },
};
const args = JSON.stringify({ query: "dispatch" });
const wrapped = JSON.stringify({ name: SEARCH_LEARNING_ASSETS, arguments: JSON.parse(args) });
type Steps = Pick<
  ReplyState,
  "toolStepCalls" | "keptResultChars" | "latestScreenshot" | "earlyCompletions"
>;

describe("learning search retention", () => {
  it("does not offer a shortened asset result to read_tool_result even with a connector present", async () => {
    const connector: ConnectorTool = {
      name: "get_comments",
      description: "Read comments",
      inputSchema: { type: "object" },
      route: { connectorId: "fixture", toolName: "get_comments" },
    };
    const steps: Steps = { toolStepCalls: new Map(), keptResultChars: 0 };
    const tools = [connector, learningSearchTool];
    const config = { provider: "fixture", id: "fixture" };
    const model = {} as ToolHost["model"];
    const models = {} as ToolHost["models"];
    const host: ToolHost = {
      request: {
        runId: "fixture",
        botId: "fixture",
        threadId: "fixture",
        model: config,
        history: [],
        instructions: "",
        prompt: "Check dispatch.",
        tools,
        executeTool: async (name: string) => ({
          body: (name === SEARCH_LEARNING_ASSETS ? "private-asset " : "public-comment ").repeat(
            2000,
          ),
        }),
        onToolCompleted: (done) => {
          steps.toolStepCalls.set(done.executionId, { arguments: "{}" });
          keepToolStepResult(steps, done, []);
        },
      },
      activeModel: { config, model, models, apiKey: undefined },
      model,
      models,
      apiKey: undefined,
      pausePending: false,
      abortTurn() {},
      queue: createQueue(),
      signal: new AbortController().signal,
      toolCallBudget: { count: 0, exceeded: false, limit: 0, inFlight: 0 },
      toolCallSeq: { value: 0 },
      providerToolCallIds: new Map(),
      pendingShells: [],
    };
    const offered = toAgentTools(tools, host);
    const tool = (name: string) => offered.find((candidate) => candidate.name === name)!;
    const current = await tool(SEARCH_LEARNING_ASSETS).execute("search", JSON.parse(args));
    const visible = JSON.stringify(current.content);
    expect(visible).toContain("private-asset");
    expect(visible).not.toContain(READ_TOOL_RESULT);
    expect(host.toolResultRecovery!.notice("search", visible)).toBeUndefined();
    expect([...steps.toolStepCalls.values()]).toEqual([{ arguments: "{}" }]);
    const original = await tool(connector.name).execute("other", {});
    const preview = original.content[0];
    const id = preview?.type === "text" && /read_tool_result, id "([^"]+)"/.exec(preview.text)?.[1];
    expect(id).toBeTruthy();
    const page = await tool(READ_TOOL_RESULT).execute("read", { id });
    expect(JSON.stringify(page.content)).toContain("public-comment");
    expect(JSON.stringify(page.content)).not.toContain("private-asset");
    expect([...steps.toolStepCalls.values()].at(-1)).toEqual({ arguments: "{}" });
  });

  it("keeps only step arguments and failure status, including for a result that arrives early", () => {
    const reply: Steps = { toolStepCalls: new Map(), keptResultChars: 0 };
    expect(keptToolResult(completion, [])).toBeUndefined();
    keepToolStepResult(reply, completion, []);
    expect(reply.earlyCompletions?.size ?? 0).toBe(0);
    const failure = { ...completion, error: new Error("private-error") };
    expect(keptToolResult(failure, [])).toBeUndefined();
    keepToolStepResult(reply, failure, []);
    const early = reply.earlyCompletions!.get("search")!;
    expect(early.result).toBeUndefined();
    expect(String(early.error)).not.toContain("private-error");
    reply.toolStepCalls.set("search", { arguments: args });
    keepToolStepResult(reply, early, []);
    expect(reply.toolStepCalls.get("search")).toEqual({ arguments: args, failed: true });
    expect(reply.keptResultChars).toBe(0);
  });

  it("never promotes an asset image to a screenshot or reuses stale result fields", () => {
    const reply: Steps = {
      toolStepCalls: new Map([
        ["search", { arguments: args, result: "stale", image: { artifactId: "private" } }],
      ]),
      keptResultChars: 10,
      latestScreenshot: { executionId: "prior", mimeType: "image/png", data: new Uint8Array([1]) },
    };
    const prior = reply.latestScreenshot;
    keepToolStepResult(reply, completion, []);
    expect(reply.toolStepCalls.get("search")).toEqual({ arguments: args });
    expect(reply.latestScreenshot).toBe(prior);
    expect(reply.keptResultChars).toBe(5);
    reply.toolStepCalls.set("search", { arguments: wrapped });
    keepToolStepResult(reply, { ...completion, name: "use_tool" }, []);
    expect(reply.toolStepCalls.get("search")).toEqual({ arguments: wrapped });
    expect(reply.latestScreenshot).toBe(prior);
  });

  it.each([SEARCH_LEARNING_ASSETS, "use_tool"])(
    "blocks raw and captured transcripts via %s and skips old evidence in review",
    (name) => {
      const input = name === "use_tool" ? wrapped : args;
      const call = { type: "toolCall", name, id: "search", arguments: JSON.parse(input) };
      const result = {
        role: "toolResult",
        toolName: name,
        toolCallId: "search",
        timestamp: 2,
        isError: false,
        content: [{ type: "text", text: "private-asset" }],
        details: { title: "private-title" },
      } as Message;
      const sent: Message[] = [
        { role: "user", content: "Look up dispatch", timestamp: 0 },
        { role: "assistant", content: [call], timestamp: 1 } as Message,
        result,
        {
          role: "toolResult",
          toolName: "shell",
          toolCallId: "other",
          timestamp: 3,
          isError: false,
          content: [{ type: "text", text: "ordinary" }],
        },
      ];
      const answer = {
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        stopReason: "stop",
        timestamp: 4,
      } as Message;
      const raw = JSON.stringify({ version: 1, represents: ["ask"], messages: [...sent, answer] });
      const captured = captureTurnTranscript(sent, answer, ["ask"])!;
      expect(captured).toBeDefined();
      if (name === SEARCH_LEARNING_ASSETS) expect(captured).not.toContain("private-");
      for (const transcript of [raw, captured]) {
        expect(keptTurnTranscript(transcript, [])).toBeUndefined();
        const history: AgentRunRequest["history"] = [
          { role: "assistant", content: "Done.", transcript },
        ];
        expect(historyToolResults(history)).toEqual(["ordinary"]);
      }
      expect(
        historyToolResults([
          {
            role: "assistant",
            content: "Done.",
            segments: [
              {
                steps: [
                  {
                    label: "Search",
                    count: 1,
                    tool: name,
                    calls: [{ arguments: input, result: "private-asset" }],
                  },
                  { label: "Shell", count: 1, tool: "shell", calls: [{ result: "ordinary" }] },
                ],
              },
            ],
          },
        ]),
      ).toEqual(["ordinary"]);
    },
  );

  it("does not retain an orphan search result when a transcript has lost its call", () => {
    const transcript = JSON.stringify({
      version: 1,
      represents: [],
      messages: [
        {
          role: "toolResult",
          toolCallId: "missing",
          toolName: SEARCH_LEARNING_ASSETS,
          content: [{ type: "text", text: "private-asset" }],
        },
        { role: "assistant", content: [{ type: "text", text: "Done." }] },
      ],
    });
    expect(keptTurnTranscript(transcript, [])).toBeUndefined();
    expect(historyToolResults([{ role: "assistant", content: "Done.", transcript }])).toEqual([]);
  });
});
