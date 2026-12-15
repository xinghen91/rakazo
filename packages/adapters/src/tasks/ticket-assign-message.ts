import { randomUUID } from "node:crypto";
import type { AgentRuntime } from "@rakazo/adapter-kit";
import { redactSecrets } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { recordUsage } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { secretValuesToRedact } from "../models/model-secret.js";
import { resolveOneShotModel } from "../models/one-shot-model.js";

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_MESSAGE_CHARS = 1_200;

/** The task as the assigner hands it over, all of it already public to the assignee. */
export interface TicketAssignBrief {
  ref: string;
  title: string;
  status?: string | null;
  priority?: string | null;
  dueAt?: Date | null;
  description?: string | null;
  /** What the assigner wrote when they handed the task over. */
  note?: string | null;
  /** Who the task is handed to: an agent's name or a crew's. */
  assigneeName: string;
  /** The person handing it over. */
  assignerName: string | null;
}

export interface TicketAssignMessageDeps {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  secrets: Parameters<typeof resolveOneShotModel>[0]["secrets"];
  deploymentProvider: string;
  deploymentModel: string;
  deploymentModelKey?: string;
  allowPrivateEndpoint?: boolean;
  timeoutMs?: number;
}

/**
 * The message the assigner sends the assignee when a task is handed over: the task's own
 * information, worded by the model as a short handover in the assigner's voice. Falls back to a
 * plain wording of the same facts when the model is unavailable, so the handover never goes
 * missing.
 */
export async function writeTicketAssignMessage(
  deps: TicketAssignMessageDeps,
  bot: Parameters<typeof resolveOneShotModel>[1],
  brief: TicketAssignBrief,
): Promise<string> {
  const fallback = plainAssignMessage(brief);
  const secretsToRedact: string[] = [];
  try {
    const resolved = await resolveOneShotModel(deps, bot, (values) =>
      secretsToRedact.push(...values),
    );
    if (!resolved) return fallback;
    secretsToRedact.push(
      ...secretValuesToRedact({
        kind: "openai_compatible",
        baseUrl: resolved.model.baseUrl ?? "",
        apiKey: resolved.model.apiKey,
        headers: resolved.model.headers,
      }),
    );
    const writerId = `ticket-assign-message:${randomUUID()}`;
    let text = "";
    for await (const event of deps.runtime.run(
      {
        botId: bot.id,
        threadId: writerId,
        runId: writerId,
        usageOperationKind: "setup",
        onUsage: async (usage) => {
          await recordUsage(deps.prisma, usage, {
            spaceId: bot.spaceId,
            botId: bot.id,
            userId: bot.userId,
            operationId: writerId,
            operationKind: "setup",
          });
        },
        prompt: renderAssignPrompt(brief),
        instructions: ASSIGN_MESSAGE_INSTRUCTIONS,
        history: [],
        tools: [],
        model: resolved.model,
      },
      {
        operationId: writerId,
        traceId: writerId,
        spaceId: bot.spaceId,
        userId: bot.userId,
        botId: bot.id,
        signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      },
    )) {
      if (event.type === "done" && event.text) text = event.text;
      if (event.type === "usage" && !event.accounted) {
        await recordUsage(deps.prisma, event, {
          spaceId: bot.spaceId,
          botId: bot.id,
          userId: bot.userId,
          operationId: writerId,
          operationKind: "setup",
        });
      }
    }
    const cleaned = cleanMessage(text);
    return cleaned && cleaned.length >= 12 ? cleaned : fallback;
  } catch (error) {
    getLogger().error(
      "ticket assign message failed",
      redactSecrets(safeError(error), secretsToRedact),
    );
    return fallback;
  }
}

/** The same handover in plain words, for when no model answered. */
export function plainAssignMessage(brief: TicketAssignBrief): string {
  const lines = [
    `${brief.assigneeName}，你好，${brief.assignerName ?? "我"}把任务 ${brief.ref}「${brief.title}」指派给你。`,
  ];
  const facts = [
    brief.priority ? `优先级：${brief.priority}` : null,
    brief.status ? `当前状态：${brief.status}` : null,
    brief.dueAt ? `截止时间：${formatDue(brief.dueAt)}` : null,
  ].filter(Boolean);
  if (facts.length) lines.push(facts.join("，") + "。");
  const description = brief.description?.trim();
  if (description) lines.push(`任务说明：${truncate(description, 600)}`);
  const note = brief.note?.trim();
  if (note) lines.push(`补充要求：${truncate(note, 400)}`);
  lines.push("请阅读任务详情后开工，进展和问题随时在任务评论和对话里同步。");
  return lines.join("\n");
}

function renderAssignPrompt(brief: TicketAssignBrief): string {
  return [
    "Write the handover message the assigner sends the assignee for this task.",
    "",
    `Task: ${brief.ref} — ${brief.title}`,
    `Assignee: ${brief.assigneeName}`,
    `Assigner: ${brief.assignerName ?? "the requester"}`,
    brief.status ? `Status: ${brief.status}` : null,
    brief.priority ? `Priority: ${brief.priority}` : null,
    brief.dueAt ? `Due: ${brief.dueAt.toISOString()}` : null,
    brief.description ? `Description:\n${truncate(brief.description.trim(), 2_000)}` : null,
    brief.note ? `Assigner's note:\n${truncate(brief.note.trim(), 1_000)}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

const ASSIGN_MESSAGE_INSTRUCTIONS = [
  "You write one chat message: the assigner handing a task to the assignee.",
  "Write in the language the task title and description are written in.",
  "Write in the assigner's own voice, addressed to the assignee by name, as one short message",
  "of at most 150 words. Open with the task's reference and title, then say what is asked, the",
  "priority and due date when given, and anything the assigner added. Do not invent details,",
  "dates or requirements that are not in the task. No greeting beyond the addressee's name, no",
  "sign-off, no markdown headings or lists, no code fences: plain sentences that read as a",
  "message a person typed. Output only the message text.",
].join("\n");

function cleanMessage(text: string): string {
  return text
    .trim()
    .replace(/^```[a-z]*\n?/i, "")
    .replace(/\n?```$/, "")
    .replace(/^["'「]|["'」]$/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, MAX_MESSAGE_CHARS)
    .trim();
}

function formatDue(due: Date): string {
  return `${due.toISOString().slice(0, 10)} ${due.toISOString().slice(11, 16)} UTC`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
