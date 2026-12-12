import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { SEARCH_LEARNING_ASSETS } from "../../learning/search.tool-definition.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import { USE_TOOL } from "../../tools/builtin.tool-definition.js";
import { resultNotKeptNote } from "./history-replay.prompt.js";
import { READ_TOOL_RESULT } from "./tool-result-recovery.tool-definition.js";

/** Old step and transcript records can encode the wrapper once or twice. */
export function decodeWrapperArguments(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const args: unknown = JSON.parse(value);
    return typeof args === "string" ? JSON.parse(args) : args;
  } catch {
    return undefined;
  }
}

export function requiresFreshRead(name: string | undefined) {
  return (
    name === SEARCH_LEARNING_ASSETS || name === READ_TOOL_RESULT || name === READ_MEETING_TRANSCRIPT
  );
}

/** An unidentified legacy wrapper cannot prove that the result is still usable. */
export function omitReplayedResult(name: string | undefined, args: unknown) {
  if (name !== USE_TOOL) return requiresFreshRead(name);
  const wrapper = decodeWrapperArguments(args);
  if (
    !wrapper ||
    typeof wrapper !== "object" ||
    !("name" in wrapper) ||
    typeof wrapper.name !== "string" ||
    !wrapper.name.trim()
  )
    return true;
  return requiresFreshRead(wrapper.name.trim());
}

/** Track only the disposition, never the evidence or arguments. Provider IDs can be reused. */
export function evidenceMatcher() {
  const pending = new Map<string, "omit" | "wrapped">();
  return (message: AgentMessage): boolean => {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        if (omitReplayedResult(part.name, part.arguments)) pending.set(part.id, "omit");
        else if (part.name === USE_TOOL) pending.set(part.id, "wrapped");
        else pending.delete(part.id);
      }
    }
    if (message.role !== "toolResult") return false;
    const target = pending.get(message.toolCallId);
    pending.delete(message.toolCallId);
    return (
      requiresFreshRead(message.toolName) ||
      target === "omit" ||
      (message.toolName === USE_TOOL && target !== "wrapped")
    );
  };
}

/** Keep pairing and scalar outcome only. Extra provider fields may duplicate evidence. */
export function omittedResult(
  message: Extract<Message, { role: "toolResult" }>,
  note?: string,
): Message {
  const { role, toolName, toolCallId } = message;
  const isError = message.isError === true;
  return {
    role,
    toolName,
    toolCallId,
    isError,
    timestamp: Number.isFinite(message.timestamp) ? message.timestamp : 0,
    content: [{ type: "text", text: note ?? resultNotKeptNote(isError ? "Failed." : "Done.") }],
  };
}
