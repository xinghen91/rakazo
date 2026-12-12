import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message, ToolCall } from "@earendil-works/pi-ai";
import type { AgentRunModel } from "@rakazo/adapter-kit";
import { SEARCH_LEARNING_ASSETS } from "../../learning/search.tool-definition.js";
import { TRANSCRIPT_RESULT_OMITTED } from "../../meetings/meeting-chat.prompt.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import {
  evidenceMatcher,
  omitReplayedResult,
  omittedResult,
} from "../../runtime/context/tool-evidence.js";
import {
  expireToolResultNotice,
  TOOL_RESULT_UNAVAILABLE,
} from "../../runtime/context/tool-result-recovery.prompt.js";
import { READ_TOOL_RESULT } from "../../runtime/context/tool-result-recovery.tool-definition.js";
import { withoutThinkingFrom } from "../../runtime/thinking-signatures.js";
import type { ReplySnapshot } from "../assembly/reply-snapshot.js";

export interface TurnModelSelection {
  provider: string;
  id: string;
  connectionId?: string;
  fixedPersonalConnection?: true;
  auth: "oauth" | "api-key";
  thinkingLevel?: AgentRunModel["thinkingLevel"];
}

export interface ComputerModeCheckpoint {
  version: 1;
  mode: "main" | "computer";
  main: TurnModelSelection;
  computer: TurnModelSelection;
}

/** Internal, versioned transcript; never a client event payload. */
export interface TurnCheckpoint {
  version: 1;
  /** Credential-free role state; absent on legacy checkpoints. */
  computerMode?: ComputerModeCheckpoint;
  /** Active backup account for a turn saved outside computer mode. */
  backupModel?: TurnModelSelection;
  provider: string;
  model: string;
  systemPrompt: string;
  pendingToolCallId: string;
  messages: Message[];
  historyMessageIds?: string[];
  /** Connector tool IDs shown by find_tool and the connector that owns each one. */
  foundConnectorTools?: [id: string, connectorId: string][];
  /** The instructions the saved system prompt was built from; own writes resume guarding on it. */
  ownInstructionsBaseline?: string;
  /** Executor-assigned occurrences include canonical arguments and the paused call. */
  effectOccurrences?: Array<{ executionId: string; fingerprint: string; occurrence: number }>;
  /** Tool calls the turn made before it was saved; the resumed turn counts on from here. */
  toolCallCount?: number;
  /** The reply so far, saved only when the turn was handed back between steps. */
  reply?: unknown;
  routineItemsEnabled?: true;
  routineItemNotes?: unknown;
  /** Only explicit sequential checkpoints guarantee an unstarted tail. */
  executionMode?: "parallel" | "sequential";
}

export function serializeTurnCheckpoint(checkpoint: TurnCheckpoint): string {
  return JSON.stringify(withoutCheckpointEvidence(checkpoint));
}

// A resumed reply carries its own execution IDs, distinct from the wire call IDs.
function withoutReplyEvidence(value: unknown): unknown {
  const saved = value as Partial<ReplySnapshot> | undefined;
  if (!Array.isArray(saved?.toolCalls) || !Array.isArray(saved.toolStepCalls)) return value;
  const calls = new Map(saved.toolStepCalls.filter(Array.isArray));
  const ids = new Set(
    saved.toolCalls
      .filter((call) => omitReplayedResult(call?.tool, calls.get(call?.executionId)?.arguments))
      .map((call) => call.executionId),
  );
  if (!ids.size) return value;
  let removed = 0;
  const toolStepCalls = saved.toolStepCalls.map((entry) => {
    if (!Array.isArray(entry) || !ids.has(entry[0]) || !entry[1]) return entry;
    const [id, call] = entry;
    removed += call.result?.length ?? 0;
    return [id, { arguments: call.arguments, failed: call.failed }];
  });
  return {
    ...saved,
    toolStepCalls,
    keptResultChars: Math.max(0, (saved.keptResultChars ?? 0) - removed),
    latestScreenshot:
      saved.latestScreenshot && !ids.has(saved.latestScreenshot.executionId)
        ? saved.latestScreenshot
        : undefined,
  };
}

function withoutCheckpointEvidence(checkpoint: TurnCheckpoint): TurnCheckpoint {
  const omit = evidenceMatcher();
  return {
    ...checkpoint,
    messages: checkpoint.messages.map((message) =>
      omit(message) &&
      message.role === "toolResult" &&
      message.toolName !== READ_MEETING_TRANSCRIPT &&
      message.toolName !== READ_TOOL_RESULT
        ? omittedResult(message)
        : withoutSavedToolEvidence(message),
    ),
    ...(checkpoint.reply !== undefined && { reply: withoutReplyEvidence(checkpoint.reply) }),
  };
}

/** Keep the wire result paired with its call without saving the evidence the tool read. */
export function withoutSavedToolEvidence<T extends AgentMessage>(message: T): T {
  if (message.role !== "toolResult") return message;
  if (message.toolName === SEARCH_LEARNING_ASSETS) return omittedResult(message) as T;
  const note =
    message.toolName === READ_MEETING_TRANSCRIPT
      ? TRANSCRIPT_RESULT_OMITTED
      : message.toolName === READ_TOOL_RESULT
        ? TOOL_RESULT_UNAVAILABLE
        : undefined;
  if (!note) {
    const content = message.content.map((part) => {
      if (part.type !== "text") return part;
      const text = expireToolResultNotice(part.text);
      return text === part.text ? part : { ...part, text };
    });
    return content.some((part, index) => part !== message.content[index])
      ? { ...message, content }
      : message;
  }
  return omittedResult(message, note) as T;
}

export function restoreTurnCheckpoint(
  blob: string,
  model: Pick<AgentRunModel, "provider" | "id">,
): TurnCheckpoint {
  const checkpoint = JSON.parse(blob) as TurnCheckpoint;
  if (
    checkpoint.version !== 1 ||
    typeof checkpoint.systemPrompt !== "string" ||
    typeof checkpoint.provider !== "string" ||
    typeof checkpoint.model !== "string" ||
    typeof checkpoint.pendingToolCallId !== "string" ||
    !Array.isArray(checkpoint.messages) ||
    (checkpoint.foundConnectorTools !== undefined &&
      (!Array.isArray(checkpoint.foundConnectorTools) ||
        !checkpoint.foundConnectorTools.every(
          (entry) =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === "string" &&
            typeof entry[1] === "string",
        )))
  ) {
    throw new Error("Unsupported turn checkpoint");
  }
  const saved = withoutCheckpointEvidence(checkpoint);
  const { messages } = saved;
  while (messages.at(-1)?.role === "assistant") {
    const tail = messages.at(-1)!;
    if (tail.role !== "assistant" || (tail.stopReason !== "aborted" && tail.stopReason !== "error"))
      break;
    messages.pop();
  }
  return {
    ...saved,
    messages:
      checkpoint.provider === model.provider && checkpoint.model === model.id
        ? messages
        : withoutThinkingFrom(messages, 0),
  };
}

/** The calls a saved turn runs when it resumes: the pending one, or every unresolved one in turn. */
export function resumingTurnCheckpointCalls(checkpoint: TurnCheckpoint): ToolCall[] {
  const unresolved = unresolvedTurnCheckpointCalls(checkpoint.messages);
  return checkpoint.executionMode === "sequential"
    ? unresolved
    : unresolved.filter((call) => call.id === checkpoint.pendingToolCallId);
}

/** Match results in transcript order: wire IDs may repeat in later responses. */
export function unresolvedTurnCheckpointCalls(messages: Message[]): ToolCall[] {
  const pending = new Map<string, ToolCall>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.content) if (call.type === "toolCall") pending.set(call.id, call);
    } else if (message.role === "toolResult") {
      pending.delete(message.toolCallId);
    }
  }
  return [...pending.values()];
}
