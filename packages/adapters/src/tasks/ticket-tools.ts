import { createHash } from "node:crypto";
import type { JobPublisher, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import type { LabFeature, TicketStatus } from "@rakazo/contracts";
import {
  CommentTicketInput,
  CreateTicketInput,
  DEFAULT_SPACE_TASK_SETTINGS,
  MAX_TICKET_ATTACHMENTS,
  TICKET_TITLE_MAX_LENGTH,
  TicketStatusSchema,
  UpdateTicketInput,
} from "@rakazo/contracts";
import { ClientError, sliceWellFormed } from "@rakazo/core";
import type { Prisma, PrismaClient, RunLease, ThreadEvents } from "@rakazo/db";
import {
  allocateTicketNumber,
  assertRunCanWriteHistory,
  ensureBoard,
  findTicket,
  listTicketComments,
  lockActiveTicketPlan,
  notifyTicketInbox,
  recordTicketEvent,
  resolveTicketWorkflow,
  toTicketCommentDto,
  toTicketDto,
} from "@rakazo/db";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../runtime/pi/pi-runtime-limits.js";
import type { TicketChangeNotifier } from "./ticket-changes.js";
import {
  cancelPendingTicketRuns,
  canDispatchTicket,
  lockTicket,
  ticketCrewLeader,
  ticketStatusInclude,
} from "./ticket-dispatch.js";
import {
  classifyTicketStatusEmailKind,
  notifyTicketLifecycleEmail,
} from "./ticket-email-notifications.js";
import { wakeTicketCrewLeader } from "./ticket-wake.js";

type TicketToolDeps = {
  prisma: PrismaClient;
  jobs?: JobPublisher;
  email?: TransactionalEmailProvider;
  notificationEmail?: TransactionalEmailProvider;
  inboundEmailDomain?: string;
  events?: Partial<Pick<ThreadEvents, "publishSpaceChange">>;
  publicUrl?: string;
  deploymentLabs?: readonly LabFeature[];
  onTicketChange?: TicketChangeNotifier;
  onTicketEvent?: (event: {
    ticket: ReturnType<typeof toTicketDto>;
    kind: "status_changed" | "assignee_changed";
    eventId: string;
    /** The person who made the change, when a person did; null when an agent did. */
    actorUserId: string | null;
  }) => Promise<void>;
};

// A missing settings row must behave exactly like the settings screen.
async function triageDisabled(tx: Pick<PrismaClient, "spaceTaskSettings">, spaceId: string) {
  const settings = await tx.spaceTaskSettings.findUnique({
    where: { spaceId },
    select: { triageEnabled: true },
  });
  return !(settings?.triageEnabled ?? DEFAULT_SPACE_TASK_SETTINGS.triageEnabled);
}

const TRIAGE_DISABLED = "Triage is disabled in this space.";

function ticketInputError(error: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  return error.issues
    .map(({ path, message }) => {
      const field =
        path[0] === "assigneeBotId" ? "ownerBotId" : path[0] === "ticketId" ? "id" : path.join(".");
      return field ? `${field}: ${message}` : message;
    })
    .join("; ");
}

const STATUS_ERROR = `status must be one of ${TicketStatusSchema.options.join(", ")}.`;
function coerceInputStatus(value: string) {
  const parsed = TicketStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
/**
 * An assignee must be one of the acting user's own bots, as the HTTP API
 * requires through `repos.getBot`. Assigning wakes the bot, which runs as its
 * owner, so another member's bot in the same space is not a valid target.
 */
async function ownBotInSpace(
  deps: TicketToolDeps,
  input: { spaceId: string; userId: string },
  botId: string,
) {
  return Boolean(
    await deps.prisma.bot.findFirst({
      where: { id: botId, spaceId: input.spaceId, userId: input.userId, archivedAt: null },
      select: { id: true },
    }),
  );
}

async function lockTicketAssignee(
  tx: Pick<PrismaClient, "$queryRaw">,
  spaceId: string,
  assigneeUserId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM space_members WHERE "spaceId" = ${spaceId}
      AND "userId" = ${assigneeUserId} FOR KEY SHARE`;
  return rows.length > 0;
}

// 与小队编辑互斥，随后锁定成员关系和 Bot，避免校验后离队或归档。
async function lockedCrewLeader(
  tx: Prisma.TransactionClient,
  spaceId: string,
  groupId: string | null | undefined,
  expectedLeaderBotId?: string,
) {
  let leader: string | null = null;
  if (groupId) {
    const groups = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM chat_groups
      WHERE id = ${groupId} AND "spaceId" = ${spaceId} AND "archivedAt" IS NULL FOR SHARE`;
    if (groups.length) leader = await ticketCrewLeader(tx, spaceId, groupId);
    if (leader) {
      const members = await tx.$queryRaw<{ id: string }[]>`
        SELECT b.id FROM bots b JOIN chat_group_members m ON m."botId" = b.id
        WHERE m."groupId" = ${groupId} AND b.id = ${leader}
          AND b."spaceId" = ${spaceId} AND b."archivedAt" IS NULL FOR SHARE OF b, m`;
      if (!members.length) leader = null;
    }
  }
  if (expectedLeaderBotId !== undefined && leader !== expectedLeaderBotId)
    throw new ClientError("CONFLICT", "小队队长已变更，请刷新后重新确认。");
  return leader;
}

// 复用派工事务（嵌套保存点）确定运行对象。提交后只唤醒该运行，避免通知器再次选人。
async function prepareCrewWake(
  tx: Prisma.TransactionClient,
  deps: TicketToolDeps,
  ticket: { id: string; spaceId: string; assigneeGroupId: string | null },
  expectedLeaderBotId: string | undefined,
  wake: boolean,
) {
  if (
    !wake ||
    !expectedLeaderBotId ||
    !ticket.assigneeGroupId ||
    !deps.jobs ||
    !deps.onTicketChange
  )
    return;
  const jobs = deps.jobs;
  let runId: string | undefined;
  await wakeTicketCrewLeader(
    {
      prisma: tx as PrismaClient,
      deploymentLabs: deps.deploymentLabs,
      jobs: {
        ...jobs,
        enqueue: async (job) => {
          if (job.name === "run.continue") runId = job.payload.runId;
        },
      },
    },
    { spaceId: ticket.spaceId, ticketId: ticket.id, groupId: ticket.assigneeGroupId },
  );
  return async () => {
    if (runId) await wakeRun(jobs, runId);
  };
}

const LIST_TICKETS_LIMIT = 50;
const LIST_DESCRIPTION_CHARS = 200;

/**
 * The page key is the ticket's `createdAt` with `id` as the tiebreaker, because
 * both never change. A key on `updatedAt` would move a ticket that is edited
 * while a bot pages the board: the ticket would end up above the saved cursor
 * and no later page could return it. A stable key keeps the scan complete.
 */
function encodeTicketListCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeTicketListCursor(
  cursor: string,
): { createdAt: Date; id: string } | { error: string } {
  let raw: string;
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    return { error: "cursor is invalid." };
  }
  const split = raw.indexOf("|");
  if (split <= 0) return { error: "cursor is invalid." };
  const createdAt = new Date(raw.slice(0, split));
  const id = raw.slice(split + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) return { error: "cursor is invalid." };
  return { createdAt, id };
}

function truncateText(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  return `${sliceWellFormed(value, maxChars - 1)}…`;
}

function truncateDescription(value: string | null | undefined) {
  if (!value) return value;
  return truncateText(value, LIST_DESCRIPTION_CHARS);
}

/**
 * A list is for scanning and updating tickets; board, space, and creator
 * metadata and full descriptions live in `ticket_get` so each page fits the
 * tool result limit.
 */
function toTicketListItem(
  row: Parameters<typeof toTicketDto>[0],
  ticketPrefix: string,
  useIdRef = false,
) {
  const dto = toTicketDto(row, ticketPrefix);
  return {
    id: dto.id,
    ref: useIdRef ? dto.id : dto.ref,
    title: truncateText(dto.title, TICKET_TITLE_MAX_LENGTH),
    description: truncateDescription(dto.description),
    status: dto.status,
    priority: dto.priority,
    assigneeBotId: dto.assigneeBotId,
    ...(dto.assigneeUserId ? { assigneeUserId: dto.assigneeUserId } : {}),
    updatedAt: dto.updatedAt,
    ...(dto.archivedAt ? { archivedAt: dto.archivedAt } : {}),
  };
}

export async function listBoardTickets(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    status?: string;
    archived?: boolean;
    assigneeBotId?: string;
    cursor?: string;
  },
) {
  let status: TicketStatus | undefined;
  if (input.status !== undefined) {
    status = coerceInputStatus(input.status);
    if (!status) return { error: STATUS_ERROR };
  }
  const cursor = input.cursor?.trim();
  let pageCursor: { createdAt: Date; id: string } | undefined;
  if (cursor) {
    const decoded = decodeTicketListCursor(cursor);
    if ("error" in decoded) return decoded;
    pageCursor = decoded;
  }
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const rows = await deps.prisma.ticket.findMany({
    where: {
      spaceId: input.spaceId,
      boardId: board.id,
      archivedAt: input.archived ? { not: null } : null,
      // Closed tickets are history, so omit them from the default board listing.
      ...(status ? { status } : input.archived ? {} : { status: { not: "closed" } }),
      ...(input.assigneeBotId ? { assigneeBotId: input.assigneeBotId } : {}),
      ...(pageCursor
        ? {
            OR: [
              { createdAt: { lt: pageCursor.createdAt } },
              { createdAt: pageCursor.createdAt, id: { lt: pageCursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LIST_TICKETS_LIMIT + 1,
  });
  const tickets: ReturnType<typeof toTicketListItem>[] = [];
  let serializedTicketsLength = 0;
  let nextCursor: string | undefined;
  let useIdRef = false;
  const pageLimit = Math.min(rows.length, LIST_TICKETS_LIMIT);
  for (let index = 0; index < pageLimit; index += 1) {
    const row = rows[index]!;
    let item = toTicketListItem(row, board.ticketPrefix, useIdRef);
    let length = serializedTicketsLength + JSON.stringify(item).length + Number(tickets.length > 0);
    // Reserve space for nextCursor whenever another row remains after this one,
    // including when the result budget itself ends the page early.
    const cursorAfter = rows.length > index + 1 ? encodeTicketListCursor(row) : undefined;
    const envelopeLength = JSON.stringify(
      cursorAfter ? { tickets: [], nextCursor: cursorAfter } : { tickets: [] },
    ).length;
    if (length + envelopeLength > TOOL_RESULT_TEXT_LIMIT) {
      if (tickets.length > 0) break;
      // An imported board can store an unbounded ticketPrefix; fall back to id,
      // which ticket_get accepts, so even the first row stays within the budget.
      useIdRef = true;
      item = { ...item, ref: item.id };
      length = JSON.stringify(item).length;
    }
    tickets.push(item);
    serializedTicketsLength = length;
    nextCursor = cursorAfter;
  }
  return {
    tickets,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export async function getTicket(deps: TicketToolDeps, input: { spaceId: string; ref: string }) {
  const ref = input.ref.trim();
  if (!ref) return { error: "ref is required." };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const row =
    (await findTicket(deps.prisma, input.spaceId, board, { ref })) ??
    (await findTicket(deps.prisma, input.spaceId, board, { id: ref }));
  if (!row) return { error: `Ticket ${ref} not found.` };
  const comments = await listTicketComments(deps.prisma, input.spaceId, row.id);
  return {
    ticket: toTicketDto(row, board.ticketPrefix),
    comments: comments.map(toTicketCommentDto),
  };
}

export async function createTicket(
  deps: TicketToolDeps,
  input: Pick<
    CreateTicketInput,
    "workflowId" | "stageKey" | "fieldValues" | "expectedLeaderBotId"
  > & {
    spaceId: string;
    botId?: string;
    userId: string;
    title: string;
    description?: string;
    status?: string;
    priority?: string;
    projectId?: string | null;
    sprintId?: string | null;
    estimateHours?: number | null;
    dueDate?: string | null;
    labelIds?: string[];
    ownerBotId?: string | null;
    assigneeGroupId?: string | null;
    assigneeUserId?: string | null;
    triagePending?: boolean;
    /** Stable key for a ticket created on someone's behalf, so a resend never duplicates it. */
    sourceKey?: string | null;
  },
) {
  const parsed = CreateTicketInput.safeParse({
    ...input,
    assigneeBotId:
      input.ownerBotId === undefined && !input.assigneeGroupId ? input.botId : input.ownerBotId,
  });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const data = parsed.data;
  if (data.assigneeBotId && !(await ownBotInSpace(deps, input, data.assigneeBotId))) {
    return { error: "Unknown bot." };
  }
  if (data.assigneeBotId && data.assigneeGroupId) {
    return { error: "Choose an agent or a crew, not both." };
  }
  const result = await deps.prisma.$transaction(async (tx) => {
    if (
      data.assigneeUserId &&
      !(await lockTicketAssignee(tx, input.spaceId, data.assigneeUserId))
    ) {
      return null;
    }
    const leader = await lockedCrewLeader(
      tx,
      input.spaceId,
      data.assigneeGroupId,
      data.expectedLeaderBotId,
    );
    if (data.assigneeGroupId && !leader) return { error: "Unknown crew." };
    const workflow = await resolveTicketWorkflow(tx, input.spaceId, data);
    if (workflow.error !== undefined) return { error: workflow.error };
    if (
      (data.triagePending || workflow.data.triagePending) &&
      (await triageDisabled(tx, input.spaceId))
    ) {
      return { error: TRIAGE_DISABLED };
    }
    if (
      data.sprintId &&
      !(await lockActiveTicketPlan(tx, input.spaceId, "sprint", data.sprintId))
    ) {
      return { error: "Active sprint not found in this space." };
    }
    if (
      data.projectId &&
      !(await lockActiveTicketPlan(tx, input.spaceId, "project", data.projectId))
    ) {
      return { error: "Active project not found in this space." };
    }
    const board = await ensureBoard(tx as PrismaClient, input.spaceId);
    const number = await allocateTicketNumber(tx, board.id);
    const row = await tx.ticket.create({
      include: ticketStatusInclude,
      data: {
        ...workflow.data,
        boardId: board.id,
        spaceId: input.spaceId,
        number,
        title: data.title,
        description: data.description ?? null,
        ...(data.status && !workflow.data.status ? { status: data.status } : {}),
        priority: data.priority,
        ...(data.projectId ? { projectId: data.projectId } : {}),
        ...(data.sprintId ? { sprintId: data.sprintId } : {}),
        ...(data.estimateHours !== undefined ? { estimateHours: data.estimateHours } : {}),
        ...(data.dueDate !== undefined
          ? { dueDate: data.dueDate ? new Date(data.dueDate) : null }
          : {}),
        ...(data.labelIds ? { labelIds: data.labelIds } : {}),
        assigneeBotId: data.assigneeBotId ?? null,
        ...(data.assigneeGroupId ? { assigneeGroupId: data.assigneeGroupId } : {}),
        ...(data.assigneeUserId ? { assigneeUserId: data.assigneeUserId } : {}),
        ...(data.triagePending ? { triagePending: true } : {}),
        createdByBotId: input.botId ?? null,
        createdByUserId: input.userId,
        ...(input.sourceKey ? { sourceKey: input.sourceKey } : {}),
      },
    });
    await recordTicketEvent(tx, {
      spaceId: input.spaceId,
      ticketId: row.id,
      kind: "created",
      actor: input.botId ? { type: "bot", id: input.botId } : { type: "user", id: input.userId },
    });
    const executor = row.assigneeBotId ?? leader;
    const wake = canDispatchTicket(row) && !!executor && executor !== input.botId;
    const prepared = await prepareCrewWake(tx, deps, row, data.expectedLeaderBotId, wake);
    return { row, board, wake, prepared };
  });
  if (!result) return { error: "Unknown space member." };
  if (result.error !== undefined) return { error: result.error };
  const { row, board, prepared } = result;
  await prepared?.();
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: row.id,
    assigneeBotId: row.assigneeBotId,
    assigneeGroupId: row.assigneeGroupId,
    wakeAssignee: result.wake && !prepared,
  });
  if (row.assigneeBotId || row.assigneeGroupId || row.assigneeUserId) {
    await notifyTicketLifecycleEmail(deps, {
      spaceId: input.spaceId,
      ticketId: row.id,
      kind: "assigned",
      eventId: `create:${row.id}`,
      actorBotId: input.botId ?? null,
      summary: "新任务已创建并完成指派",
    });
  }
  return { ticket: toTicketDto(row, board.ticketPrefix) };
}

export async function updateTicket(
  deps: TicketToolDeps,
  input: Pick<
    UpdateTicketInput,
    "workflowId" | "stageKey" | "fieldValues" | "expectedLeaderBotId"
  > & {
    spaceId: string;
    botId?: string;
    userId: string;
    id: string;
    title?: string;
    description?: string | null;
    priority?: string | null;
    status?: string;
    estimateHours?: number | null;
    dueDate?: string | null;
    labelIds?: string[];
    archived?: boolean;
    ownerBotId?: string | null;
    ownerGroupId?: string | null;
    assigneeGroupId?: string | null;
    assigneeUserId?: string | null;
    triage?: UpdateTicketInput["triage"];
  },
) {
  const parsed = UpdateTicketInput.safeParse({
    ...input,
    assigneeBotId: input.ownerBotId,
    assigneeGroupId: input.ownerGroupId === undefined ? input.assigneeGroupId : input.ownerGroupId,
  });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const data = parsed.data;
  if (data.assigneeBotId && !(await ownBotInSpace(deps, input, data.assigneeBotId)))
    return { error: "Unknown bot." };
  if (data.assigneeBotId && data.assigneeGroupId) {
    return { error: "Choose an agent or a crew, not both." };
  }
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const result = await deps.prisma.$transaction(async (tx) => {
    if (
      data.assigneeUserId &&
      !(await lockTicketAssignee(tx, input.spaceId, data.assigneeUserId))
    ) {
      return { error: "Unknown space member." } as const;
    }
    await lockTicket(tx, input.spaceId, data.id);
    const current = await tx.ticket.findFirst({
      where: { id: data.id, spaceId: input.spaceId, boardId: board.id },
      include: ticketStatusInclude,
    });
    if (!current) return null;
    const { triage } = data;
    const inTriage = current.triagePending || current.statusRow?.category === "triage";
    if (triage && (current.archivedAt || (!inTriage && triage !== "send"))) {
      return { error: "This ticket cannot be moved in triage." } as const;
    }
    const groupId = data.assigneeBotId
      ? null
      : data.assigneeGroupId === undefined
        ? current.assigneeGroupId
        : data.assigneeGroupId;
    const checkCrew =
      data.assigneeGroupId || data.expectedLeaderBotId !== undefined || triage === "accept";
    const leader = checkCrew
      ? await lockedCrewLeader(tx, input.spaceId, groupId, data.expectedLeaderBotId)
      : null;
    if (checkCrew && groupId && !leader) return { error: "Unknown crew." } as const;
    const workflow = await resolveTicketWorkflow(tx, input.spaceId, data, current);
    if (workflow.error !== undefined) return { error: workflow.error };
    // Keep edits and acceptance available for the existing queue, including snoozed tickets.
    const enteringStage =
      workflow.data.triagePending &&
      (!inTriage ||
        (workflow.data.stageKey && workflow.data.stageKey !== current.stageKey) ||
        (workflow.data.workflowId && workflow.data.workflowId !== current.workflowId));
    if (
      ((triage && triage !== "accept") || enteringStage) &&
      (await triageDisabled(tx, input.spaceId))
    ) {
      return { error: TRIAGE_DISABLED } as const;
    }
    const delayDays = triage === "tomorrow" ? 1 : triage === "nextWeek" ? 7 : 0;
    const row = await tx.ticket.update({
      where: { id: current.id },
      include: ticketStatusInclude,
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.priority !== undefined ? { priority: data.priority ?? "normal" } : {}),
        ...(data.estimateHours !== undefined ? { estimateHours: data.estimateHours } : {}),
        ...(data.dueDate !== undefined
          ? { dueDate: data.dueDate ? new Date(data.dueDate) : null }
          : {}),
        ...(data.labelIds !== undefined ? { labelIds: data.labelIds } : {}),
        ...(data.assigneeGroupId || data.assigneeBotId !== undefined
          ? { assigneeBotId: data.assigneeGroupId ? null : data.assigneeBotId }
          : {}),
        ...(data.assigneeBotId || data.assigneeGroupId !== undefined
          ? { assigneeGroupId: data.assigneeBotId ? null : data.assigneeGroupId }
          : {}),
        ...(data.assigneeUserId !== undefined ? { assigneeUserId: data.assigneeUserId } : {}),
        ...(triage
          ? {
              triagePending: triage !== "accept",
              triageSnoozedUntil: delayDays ? new Date(Date.now() + delayDays * 86_400_000) : null,
            }
          : {}),
        ...(data.archived !== undefined
          ? { archivedAt: data.archived ? (current.archivedAt ?? new Date()) : null }
          : {}),
        ...workflow.data,
      },
    });
    const reassigned =
      row.assigneeBotId !== current.assigneeBotId ||
      row.assigneeGroupId !== current.assigneeGroupId;
    const ready = canDispatchTicket(row);
    const wasReady = canDispatchTicket(current);
    if (reassigned || (wasReady && !ready)) {
      await cancelPendingTicketRuns(tx, row, !ready);
    }
    const actor = input.botId
      ? { type: "bot" as const, id: input.botId }
      : { type: "user" as const, id: input.userId };
    const events: Array<{
      kind: "status_changed" | "assignee_changed";
      eventId: string;
      actorUserId: string | null;
    }> = [];
    // Resolving a previously missing status ID leaves the business stage unchanged.
    if (
      row.status !== current.status ||
      row.stageKey !== current.stageKey ||
      (current.statusId !== null && row.statusId !== current.statusId)
    ) {
      const statusEvent = await recordTicketEvent(tx, {
        spaceId: input.spaceId,
        ticketId: row.id,
        kind: "status_changed",
        actor,
        metadata: {
          fromStatus: current.status,
          toStatus: row.status,
          ...(current.stageKey ? { fromStage: current.stageKey } : {}),
          ...(row.stageKey ? { toStage: row.stageKey } : {}),
          ...(current.statusId ? { fromStatusId: current.statusId } : {}),
          ...(row.statusId ? { toStatusId: row.statusId } : {}),
        },
      });
      events.push({
        kind: "status_changed",
        eventId: statusEvent.id,
        actorUserId: input.botId ? null : input.userId,
      });
      await notifyTicketInbox(tx, {
        spaceId: input.spaceId,
        ticketId: row.id,
        title: "Status changed",
        body: row.status === current.status ? row.title : `${current.status} → ${row.status}`,
        authorUserId: input.userId,
        type: "status_changed",
        eventId: statusEvent.id,
      });
    }
    if (reassigned || row.assigneeUserId !== current.assigneeUserId) {
      const assignmentEvent = await recordTicketEvent(tx, {
        spaceId: input.spaceId,
        ticketId: row.id,
        kind: "assignee_changed",
        actor,
        metadata: {
          assigneeBotId: row.assigneeBotId,
          assigneeGroupId: row.assigneeGroupId,
          assigneeUserId: row.assigneeUserId,
        },
      });
      events.push({
        kind: "assignee_changed",
        eventId: assignmentEvent.id,
        actorUserId: input.botId ? null : input.userId,
      });
    }
    const wake = ready && (reassigned || !wasReady);
    const prepared = await prepareCrewWake(
      tx,
      deps,
      row,
      data.expectedLeaderBotId,
      wake && leader !== input.botId,
    );
    return { row, events, wake, leader, prepared, previousStatus: current.status };
  });
  if (!result) return { error: "Ticket not found." };
  if (result.error !== undefined) return { error: result.error };
  const { assigneeBotId, assigneeGroupId } = result.row;
  await result.prepared?.();
  let wakeAssignee = false;
  if (result.wake && assigneeBotId && assigneeBotId !== input.botId) {
    wakeAssignee =
      data.assigneeBotId === assigneeBotId || (await ownBotInSpace(deps, input, assigneeBotId));
  } else if (result.wake && assigneeGroupId && !result.prepared) {
    const executor =
      result.leader ?? (await ticketCrewLeader(deps.prisma, input.spaceId, assigneeGroupId));
    wakeAssignee = executor !== null && executor !== input.botId;
  }
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: result.row.id,
    assigneeBotId,
    assigneeGroupId,
    wakeAssignee,
  });
  const ticket = toTicketDto(result.row, board.ticketPrefix);
  for (const event of result.events) await deps.onTicketEvent?.({ ticket, ...event });
  for (const event of result.events) {
    if (
      event.kind === "assignee_changed" &&
      (result.row.assigneeBotId || result.row.assigneeGroupId || result.row.assigneeUserId)
    ) {
      await notifyTicketLifecycleEmail(deps, {
        spaceId: input.spaceId,
        ticketId: result.row.id,
        kind: "assigned",
        eventId: event.eventId,
        actorBotId: input.botId ?? null,
        summary: "任务指派人或执行小队已更新",
      });
    } else if (event.kind === "status_changed") {
      const emailKind = classifyTicketStatusEmailKind({
        status: result.row.status,
        category: result.row.statusRow?.category,
        stageKey: result.row.stageKey,
      });
      if (emailKind) {
        await notifyTicketLifecycleEmail(deps, {
          spaceId: input.spaceId,
          ticketId: result.row.id,
          kind: emailKind,
          eventId: event.eventId,
          actorBotId: input.botId ?? null,
          fromStatus: result.previousStatus,
          toStatus: result.row.status,
        });
      }
    }
  }
  return { ticket };
}

export async function commentTicket(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    botId?: string;
    userId?: string;
    id: string;
    body: string;
    execution?: { runId: string; lease?: RunLease };
  },
) {
  const parsed = CommentTicketInput.safeParse({ ticketId: input.id, body: input.body });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const ticket = await findTicket(deps.prisma, input.spaceId, board, { id: input.id });
  if (!ticket) return { error: "Ticket not found." };
  // Long deliverables read better as a file than as a wall of text in the comment stream.
  const body = foldLongComment(parsed.data.body);
  const row = await deps.prisma.$transaction(async (tx) => {
    // The executor provides the lease, never the tool arguments. Only its own assigned
    // ticket may turn a comment into evidence for this attempt.
    const execution = input.execution;
    let linked = false;
    if (execution?.lease && input.botId && input.userId) {
      await lockTicket(tx, input.spaceId, ticket.id);
      await assertRunCanWriteHistory(tx, execution.runId, { lease: execution.lease });
      linked = !!(await tx.run.findFirst({
        where: {
          id: execution.runId,
          userId: input.userId,
          spaceId: input.spaceId,
          botId: input.botId,
          trigger: "tickets",
          status: "running",
          leaseFence: execution.lease.fence,
          leaseOwner: execution.lease.owner,
          thread: {
            ticketId: ticket.id,
            spaceId: input.spaceId,
            userId: input.userId,
            ticket: {
              spaceId: input.spaceId,
              assigneeBotId: input.botId,
              sourceKey: { startsWith: "coordination/" },
            },
          },
        },
        select: { id: true },
      }));
    }
    const comment = await tx.ticketComment.create({
      include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
      data: {
        ticketId: ticket.id,
        spaceId: input.spaceId,
        authorBotId: input.botId ?? null,
        authorUserId: input.userId ?? null,
        body: body.text,
      },
    });
    if (body.attachment) {
      await createTicketAttachment(tx, input.spaceId, ticket.id, body.attachment);
    }
    await tx.ticket.update({ where: { id: ticket.id }, data: { updatedAt: new Date() } });
    await recordTicketEvent(tx, {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      kind: "commented",
      actor: input.botId
        ? { type: "bot", id: input.botId }
        : input.userId
          ? { type: "user", id: input.userId }
          : { type: "system", id: null },
      metadata: {
        commentId: comment.id,
        ...(linked && execution?.lease
          ? {
              runId: execution.runId,
              fence: execution.lease.fence,
              bodyHash: createHash("sha256").update(comment.body).digest("hex"),
            }
          : {}),
      },
    });
    await notifyTicketInbox(tx, {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      title: "New comment",
      body: body.text,
      authorUserId: input.userId ?? null,
      commentId: comment.id,
    });
    return comment;
  });
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: ticket.id,
    assigneeBotId: ticket.assigneeBotId,
    wakeAssignee: false,
  });
  return { comment: toTicketCommentDto(row) };
}

/** Comments longer than this become a short summary plus a Markdown attachment. */
export const TICKET_COMMENT_INLINE_MAX_LENGTH = 1500;

type FoldedComment = {
  text: string;
  attachment: { name: string; mimeType: string; content: Buffer; sourceKey: string } | null;
};

export function foldLongComment(body: string): FoldedComment {
  const trimmed = body.trim();
  // A JSON object is a structured hand-off (coordination output fields), not prose to fold.
  if (trimmed.length <= TICKET_COMMENT_INLINE_MAX_LENGTH || trimmed.startsWith("{")) {
    return { text: body, attachment: null };
  }
  const heading = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/u, "").replace(/^>\s*/u, "").trim())
    .find((line) => line.length > 0);
  const name = `${fileNameSafe(heading ?? "交付内容")}.md`;
  const content = Buffer.from(body, "utf8");
  const summary = heading ? `**${heading}**\n\n` : "";
  return {
    text: `${summary}> 内容较长（${body.length} 字），全文已作为附件《${name}》保存，点击「附件」查看或下载。`,
    attachment: {
      name,
      mimeType: "text/markdown",
      content,
      sourceKey: `comment:${createHash("sha256").update(body).digest("hex")}`,
    },
  };
}

function fileNameSafe(value: string) {
  const cleaned = value.replace(/[\\/:*?"<>|\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
  return (cleaned || "交付内容").slice(0, 60);
}

async function createTicketAttachment(
  tx: Prisma.TransactionClient,
  spaceId: string,
  ticketId: string,
  file: NonNullable<FoldedComment["attachment"]>,
) {
  const existing = await tx.ticketAttachment.count({ where: { spaceId, ticketId } });
  if (existing >= MAX_TICKET_ATTACHMENTS) return;
  const dup = await tx.ticketAttachment.findFirst({
    where: { spaceId, ticketId, sourceKey: file.sourceKey },
    select: { id: true },
  });
  if (dup) return;
  await tx.ticketAttachment.create({
    data: {
      spaceId,
      ticketId,
      name: file.name,
      mimeType: file.mimeType,
      size: file.content.byteLength,
      content: new Uint8Array(file.content),
      sourceKey: file.sourceKey,
    },
    select: { id: true },
  });
}

/** A file the agent hands over as a deliverable. Same limits as uploads from the board UI. */
export async function attachTicket(
  deps: TicketToolDeps,
  input: { spaceId: string; id: string; name: string; mimeType?: string; body: string },
) {
  const name = fileNameSafe(input.name.replace(/\.[^.]+$/u, "")) + extensionOf(input.name);
  const mimeType = allowedMimeType(input.mimeType, extensionOf(input.name));
  const content = Buffer.from(input.body, "utf8");
  if (!content.byteLength) return { error: "Attachment is empty." };
  if (content.byteLength > 256 * 1024) return { error: "Attachment exceeds 256 KB." };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const ticket = await findTicket(deps.prisma, input.spaceId, board, { id: input.id });
  if (!ticket) return { error: "Ticket not found." };
  const sourceKey = `agent:${createHash("sha256").update(content).digest("hex")}`;
  const result = await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.ticketAttachment.count({ where: { spaceId: input.spaceId, ticketId: ticket.id } });
    if (existing >= MAX_TICKET_ATTACHMENTS) return { error: "This ticket has reached its attachment limit." };
    const dup = await tx.ticketAttachment.findFirst({
      where: { spaceId: input.spaceId, ticketId: ticket.id, sourceKey },
      select: { id: true, name: true, mimeType: true, size: true },
    });
    if (dup) return { attachment: dup };
    const created = await tx.ticketAttachment.create({
      data: {
        spaceId: input.spaceId,
        ticketId: ticket.id,
        name,
        mimeType,
        size: content.byteLength,
        content: new Uint8Array(content),
        sourceKey,
      },
      select: { id: true, name: true, mimeType: true, size: true },
    });
    await tx.ticket.update({ where: { id: ticket.id }, data: { updatedAt: new Date() } });
    return { attachment: created };
  });
  if ("error" in result) return result;
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: ticket.id,
    assigneeBotId: ticket.assigneeBotId,
    wakeAssignee: false,
  });
  return result;
}

function extensionOf(name: string) {
  const match = name.match(/(\.[A-Za-z0-9]+)$/u);
  return match ? match[1]!.toLowerCase() : ".md";
}

function allowedMimeType(mimeType: string | undefined, extension: string) {
  const byExtension: Record<string, string> = {
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".json": "application/json",
  };
  return byExtension[extension] ?? mimeType?.split(";")[0]?.trim() ?? "text/plain";
}
