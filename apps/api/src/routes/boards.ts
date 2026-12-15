import { ORPCError } from "@orpc/server";
import {
  commentTicket,
  createTicket,
  dispatchMentionedWork,
  summonTicket,
  ticketCrewLeader,
  updateTicket,
  writeTicketAssignMessage,
} from "@rakazo/adapters";
import {
  parseTicketRef,
  SavedBoardView,
  TICKET_COMPLETED_STATUSES,
  TicketFieldValues,
} from "@rakazo/contracts";
import { escapeSearchWildcards } from "@rakazo/core";
import type { Board as BoardRow, PrismaClient } from "@rakazo/db";
import {
  ensureBoard,
  findTicket,
  IsolationError,
  isSpaceOwner,
  listBoards,
  listTicketComments,
  Prisma,
  requireSpaceOwner,
  runAsSystem,
  toBoardDto,
  toTicketCommentDto,
  toTicketDto,
  workflowDto,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { listCrewEvaluations, saveCrewEvaluation } from "../content/crew-evaluations.js";
import { listMyTickets, myTicketSpaces } from "../content/my-tickets.js";
import {
  archiveCustomField,
  archiveLinkType,
  archiveTaskStatus,
  listCustomFields,
  listLinkTypes,
  listTaskStatuses,
  reorderTaskStatuses,
  saveBoardWorkflow,
  saveCustomField,
  saveLinkType,
  saveTaskStatus,
  saveTypeFields,
  saveTypeStatuses,
} from "../content/task-config.js";
import { validateTicketPriorityForSpace } from "../content/task-config-priority.js";
import {
  clearInbox,
  inboxStats,
  listInbox,
  listTicketTimeline,
  markInboxRead,
  readAllInbox,
  snoozeInbox,
} from "../content/ticket-activity.js";
import {
  addTicketAttachments,
  getTicketAttachment,
  listTicketAttachments,
} from "../content/ticket-attachments.js";
import {
  getTicketConversationArchive,
  linkTicketConversation,
  listTicketConversations,
  unlinkTicketConversation,
} from "../content/ticket-conversations.js";
import { importBoardTickets } from "../content/ticket-import.js";
import { listTicketLinks, updateTicketLink } from "../content/ticket-links.js";
import { moveTicketSpace } from "../content/ticket-move-space.js";
import {
  assignTicketPlan,
  listTicketPlans,
  reconcileSpaceSprints,
  saveProjectSpaces,
  saveTicketPlan,
  sprintBurnup,
} from "../content/ticket-plans.js";
import { getTicketFields, listTicketWorkflows } from "../content/ticket-workflows.js";
import type { RouterDeps } from "../router.js";
import { wakeTaskEventRoutines } from "../tasks/task-event-routines.js";
import { sendAsUser } from "../threads/thread-send.js";
import type { RouterContext } from "./context.js";
import { HEARTBEAT, mergeStreams, withHeartbeats } from "./shared.js";

async function resolveSpaceBoard(
  prisma: PrismaClient,
  spaceId: string,
  boardId?: string,
): Promise<BoardRow> {
  const board = await ensureBoard(prisma, spaceId);
  if (boardId === undefined || boardId === board.id) return board;
  const found = await prisma.board.findFirst({ where: { id: boardId, spaceId } });
  if (!found) throw new ORPCError("BAD_REQUEST", { message: "Unknown board." });
  return found;
}

interface BoardsRouteOverrides {
  createTicket?: typeof createTicket;
  updateTicket?: typeof updateTicket;
  commentTicket?: typeof commentTicket;
  summonTicket?: typeof summonTicket;
  reconcileSpaceSprints?: typeof reconcileSpaceSprints;
  wakeTaskEventRoutines?: typeof wakeTaskEventRoutines;
}

/**
 * The handover the assigner sends the assignee in the assignee's own chat: the task's information
 * worded by the model as a message, posted as the assigner's own message so the chat shows the
 * handover and the assignee's answer to it. A failure here never fails the assignment itself.
 */
async function handOverTicketInChat(
  deps: RouterDeps,
  who: { userId: string; spaceId: string },
  input: { ticketId: string; botId: string; message?: string; mentionBotId?: string },
) {
  if (!deps.runtime) return;
  try {
    const [ticket, bot, assigner] = await Promise.all([
      deps.prisma.ticket.findFirst({
        where: { id: input.ticketId, spaceId: who.spaceId },
        select: {
          title: true,
          description: true,
          priority: true,
          dueDate: true,
          number: true,
          status: true,
          assigneeGroupId: true,
          assigneeGroup: { select: { name: true } },
          board: { select: { ticketPrefix: true } },
        },
      }),
      deps.prisma.bot.findFirst({
        where: { id: input.botId, spaceId: who.spaceId, archivedAt: null },
        select: {
          id: true,
          name: true,
          userId: true,
          spaceId: true,
          modelProvider: true,
          modelId: true,
          modelCredentialId: true,
        },
      }),
      deps.prisma.user.findFirst({
        where: { id: who.userId },
        select: { name: true, email: true },
      }),
    ]);
    if (!ticket || !bot || !assigner) return;
    const text = await writeTicketAssignMessage(
      {
        prisma: deps.prisma,
        runtime: deps.runtime,
        secrets: deps.secrets,
        deploymentProvider: deps.env.defaultProvider,
        deploymentModel: deps.env.defaultModel,
        ...(deps.env.mcpAllowPrivateEndpoint ? { allowPrivateEndpoint: true } : {}),
      },
      bot,
      {
        ref: `${ticket.board.ticketPrefix}-${ticket.number}`,
        title: ticket.title,
        status: ticket.status,
        priority: ticket.priority,
        dueAt: ticket.dueDate,
        description: ticket.description,
        note: input.message,
        assigneeName: ticket.assigneeGroup?.name ?? bot.name,
        assignerName: assigner?.name ?? null,
      },
    );
    await sendAsUser(
      deps,
      {
        userId: who.userId,
        spaceId: who.spaceId,
        email: assigner.email,
        isDeploymentOwner: false,
      },
      input.mentionBotId && ticket.assigneeGroupId
        ? {
            groupId: ticket.assigneeGroupId,
            text,
            mentions: [{ kind: "bot" as const, id: input.mentionBotId }],
            clientNonce: `ticket-handover:${input.ticketId}:${Date.now()}`,
          }
        : {
            botId: bot.id,
            text,
            clientNonce: `ticket-handover:${input.ticketId}:${Date.now()}`,
          },
    );
  } catch (error) {
    // The handover is a courtesy message; the assignment and its run already stand.
    getLogger().error("ticket handover message", error);
  }
}

export function boardsRoutes(ctx: RouterContext, overrides: BoardsRouteOverrides = {}) {
  const { deps, repos, boardEnabled, ticketDeps } = ctx;
  const runCreateTicket = overrides.createTicket ?? createTicket;
  const runUpdateTicket = overrides.updateTicket ?? updateTicket;
  const runCommentTicket = overrides.commentTicket ?? commentTicket;
  const runSummonTicket = overrides.summonTicket ?? summonTicket;
  const runReconcileSpaceSprints = overrides.reconcileSpaceSprints ?? reconcileSpaceSprints;
  const runWakeTaskEventRoutines = overrides.wakeTaskEventRoutines ?? wakeTaskEventRoutines;
  const assignmentDeps = {
    ...ticketDeps,
    jobs: deps.jobs,
    deploymentLabs: deps.env?.deploymentLabs,
  };
  const ticketUpdateDeps: Parameters<typeof updateTicket>[0] = {
    ...assignmentDeps,
    onTicketEvent: async ({ ticket, ...event }) => {
      await runWakeTaskEventRoutines(deps, {
        ...event,
        spaceId: ticket.spaceId,
        ticketId: ticket.id,
        ref: ticket.ref,
        title: ticket.title,
        status: ticket.status,
        priority: ticket.priority,
        assignee: ticket.assigneeBotId ?? ticket.assigneeGroupId,
        detail: event.kind === "status_changed" ? `moved to ${ticket.status}` : "changed assignee",
      });
      // Handing a task to an agent or a crew also sends the assignee the handover in its own
      // chat: the assigner's message, worded from the task by the model.
      // A person handing the task over is the assigner; an agent reassigning it sends no message.
      if (event.kind === "assignee_changed" && event.actorUserId) {
        const assigneeBotId = ticket.assigneeBotId
          ? ticket.assigneeBotId
          : ticket.assigneeGroupId
            ? await ticketCrewLeader(deps.prisma, ticket.spaceId, ticket.assigneeGroupId)
            : null;
        if (assigneeBotId) {
          await handOverTicketInChat(
            deps,
            { userId: event.actorUserId, spaceId: ticket.spaceId },
            {
              ticketId: ticket.id,
              botId: assigneeBotId,
              ...(ticket.assigneeGroupId
                ? { mentionBotId: ticket.assigneeBotId ?? assigneeBotId }
                : {}),
            },
          );
        }
      }
    },
  };
  return {
    boards: {
      list: boardEnabled.boards.list.handler(async ({ context }) => {
        await ensureBoard(deps.prisma, context.actor.spaceId);
        const rows = await listBoards(deps.prisma, context.actor.spaceId);
        return rows.map(toBoardDto);
      }),
      get: boardEnabled.boards.get.handler(async ({ context }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        return toBoardDto(board);
      }),
      workflows: boardEnabled.boards.workflows.handler(({ context }) =>
        listTicketWorkflows(deps.prisma, context.actor),
      ),
      saveWorkflow: boardEnabled.boards.saveWorkflow.handler(async ({ context, input }) => {
        const value = await saveBoardWorkflow(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      taskStatuses: boardEnabled.boards.taskStatuses.handler(({ context }) =>
        listTaskStatuses(deps.prisma, context.actor),
      ),
      saveTaskStatus: boardEnabled.boards.saveTaskStatus.handler(async ({ context, input }) => {
        const value = await saveTaskStatus(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      archiveTaskStatus: boardEnabled.boards.archiveTaskStatus.handler(
        async ({ context, input }) => {
          const value = await archiveTaskStatus(deps.prisma, context.actor, input.id);
          await deps.boardEvents.notify(context.actor.spaceId);
          return value;
        },
      ),
      reorderTaskStatuses: boardEnabled.boards.reorderTaskStatuses.handler(
        async ({ context, input }) => {
          const value = await reorderTaskStatuses(deps.prisma, context.actor, input.statusIds);
          await deps.boardEvents.notify(context.actor.spaceId);
          return value;
        },
      ),
      customFields: boardEnabled.boards.customFields.handler(({ context }) =>
        listCustomFields(deps.prisma, context.actor),
      ),
      saveCustomField: boardEnabled.boards.saveCustomField.handler(async ({ context, input }) => {
        const value = await saveCustomField(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      archiveCustomField: boardEnabled.boards.archiveCustomField.handler(
        async ({ context, input }) => {
          const value = await archiveCustomField(deps.prisma, context.actor, input.id);
          await deps.boardEvents.notify(context.actor.spaceId);
          return value;
        },
      ),
      linkTypes: boardEnabled.boards.linkTypes.handler(({ context }) =>
        listLinkTypes(deps.prisma, context.actor),
      ),
      saveLinkType: boardEnabled.boards.saveLinkType.handler(async ({ context, input }) => {
        const value = await saveLinkType(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      archiveLinkType: boardEnabled.boards.archiveLinkType.handler(async ({ context, input }) => {
        const value = await archiveLinkType(deps.prisma, context.actor, input.id);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      saveTypeStatuses: boardEnabled.boards.saveTypeStatuses.handler(async ({ context, input }) => {
        const value = await saveTypeStatuses(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      saveTypeFields: boardEnabled.boards.saveTypeFields.handler(async ({ context, input }) => {
        const value = await saveTypeFields(deps.prisma, context.actor, input);
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
      plans: boardEnabled.boards.plans.handler(({ context }) =>
        listTicketPlans(deps.prisma, context.actor.spaceId),
      ),
      savePlan: boardEnabled.boards.savePlan.handler(async ({ context, input }) => {
        const { spaceId } = context.actor;
        const result = await saveTicketPlan(deps.prisma, spaceId, input);
        await deps.boardEvents.notify(spaceId);
        return result;
      }),
      saveProjectSpaces: boardEnabled.boards.saveProjectSpaces.handler(
        async ({ context, input }) => {
          const result = await saveProjectSpaces(deps.prisma, context.actor, input);
          await deps.boardEvents.notify(context.actor.spaceId);
          return result;
        },
      ),
      assignPlan: boardEnabled.boards.assignPlan.handler(async ({ context, input }) => {
        const { spaceId } = context.actor;
        await assignTicketPlan(deps.prisma, spaceId, input);
        await deps.boardEvents.notify(spaceId);
        return { assigned: true as const };
      }),
      sprintBurnup: boardEnabled.boards.sprintBurnup.handler(({ context, input }) =>
        sprintBurnup(deps.prisma, context.actor.spaceId, input.sprintId),
      ),
      sprints: {
        reconcile: boardEnabled.boards.sprints.reconcile.handler(async ({ context, input }) => {
          const { spaceId } = context.actor;
          const result = await runReconcileSpaceSprints(deps.prisma, spaceId, {
            timeZone: input?.timeZone,
          });
          if (
            result.createdSprintIds.length ||
            result.activatedSprintIds.length ||
            result.completedSprintIds.length ||
            result.rolledOver.length ||
            result.autoIncluded.length
          ) {
            await deps.boardEvents.notify(spaceId);
          }
          return result;
        }),
      },
      views: boardEnabled.boards.views.handler(async ({ context }) => {
        const { userId, spaceId } = context.actor;
        const rows = await deps.prisma.boardView.findMany({
          where: { userId, spaceId },
          orderBy: { name: "asc" },
        });
        return rows.map((row) => SavedBoardView.parse(row));
      }),
      saveView: boardEnabled.boards.saveView.handler(async ({ context, input }) => {
        const { userId, spaceId } = context.actor;
        const key = { userId, spaceId, name: input.name };
        const row = await deps.prisma.boardView.upsert({
          where: { spaceId_userId_name: key },
          create: { ...key, filters: input.filters },
          update: { filters: input.filters },
        });
        await deps.boardEvents.notify(spaceId);
        return SavedBoardView.parse(row);
      }),
      removeView: boardEnabled.boards.removeView.handler(async ({ context, input }) => {
        const { userId, spaceId } = context.actor;
        const result = await deps.prisma.boardView.deleteMany({
          where: { id: input.id, userId, spaceId },
        });
        if (result.count) await deps.boardEvents.notify(spaceId);
        return { removed: result.count > 0 };
      }),
      sharedViews: boardEnabled.boards.sharedViews.handler(async ({ context }) => {
        const { actor } = context;
        const [canManage, rows] = await Promise.all([
          isSpaceOwner(deps.prisma, actor),
          deps.prisma.sharedBoardView.findMany({
            where: { spaceId: actor.spaceId },
            orderBy: { name: "asc" },
          }),
        ]);
        return { canManage, views: rows.map((row) => SavedBoardView.parse(row)) };
      }),
      saveSharedView: boardEnabled.boards.saveSharedView.handler(async ({ context, input }) => {
        const { actor } = context;
        await requireSpaceOwner(deps.prisma, actor);
        const key = { spaceId: actor.spaceId, name: input.name };
        const row = await deps.prisma.sharedBoardView.upsert({
          where: { spaceId_name: key },
          create: { ...key, filters: input.filters },
          update: { filters: input.filters },
        });
        await deps.boardEvents.notify(actor.spaceId);
        return SavedBoardView.parse(row);
      }),
      removeSharedView: boardEnabled.boards.removeSharedView.handler(async ({ context, input }) => {
        const { actor } = context;
        await requireSpaceOwner(deps.prisma, actor);
        const result = await deps.prisma.sharedBoardView.deleteMany({
          where: { id: input.id, spaceId: actor.spaceId },
        });
        if (result.count) await deps.boardEvents.notify(actor.spaceId);
        return { removed: result.count > 0 };
      }),
      rename: boardEnabled.boards.rename.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const nextPrefix = input.ticketPrefix?.toUpperCase();
        const changesPrefix = nextPrefix !== undefined && nextPrefix !== board.ticketPrefix;
        if (changesPrefix) {
          const tickets = await deps.prisma.ticket.count({
            where: { boardId: board.id, spaceId: context.actor.spaceId },
          });
          if (tickets > 0) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Cannot change the ticket prefix once tickets exist.",
            });
          }
        }
        // Only a changed prefix is written: replaying a case-only value could
        // restore a prefix that a concurrent rename already replaced.
        const data = {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(changesPrefix ? { ticketPrefix: nextPrefix } : {}),
        };
        let row: BoardRow;
        if (changesPrefix) {
          // The write itself must still require an empty board: createTicket
          // commits its first insert after this count ran, so only this check
          // stops the prefix from retroactively changing existing ticket refs.
          // nextNumber closes the lock-wait gap: createTicket's transaction
          // increments this same row, and Postgres rechecks a scalar predicate
          // against the committed row, while the tickets subquery can keep its
          // pre-wait snapshot and miss the inserted ticket.
          const [updated] = await deps.prisma.board.updateManyAndReturn({
            where: {
              id: board.id,
              spaceId: context.actor.spaceId,
              nextNumber: board.nextNumber,
              tickets: { none: {} },
            },
            data,
          });
          if (!updated) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Cannot change the ticket prefix once tickets exist.",
            });
          }
          row = updated;
        } else {
          row = await deps.prisma.board.update({ where: { id: board.id }, data });
        }
        return toBoardDto(row);
      }),
    },
    tickets: {
      fields: boardEnabled.tickets.fields.handler(({ context, input }) =>
        getTicketFields(deps.prisma, context.actor, input.ticketId),
      ),
      mine: boardEnabled.tickets.mine.handler(({ context, input }) =>
        listMyTickets(deps.prisma, context.actor, input),
      ),
      mineChanges: boardEnabled.tickets.mineChanges.handler(async function* ({ context }) {
        const { followRosterChanges, followSpaceChanges } = deps.events;
        if (!followSpaceChanges) throw new ORPCError("NOT_FOUND");
        const { actor } = context;
        const loadSpaces = () =>
          runAsSystem("find the member's subscribed board spaces", () =>
            myTicketSpaces(deps.prisma, actor),
          );
        const spaces = await loadSpaces();
        async function* boardChanges(spaceId: string, signal: AbortSignal) {
          if (!followSpaceChanges) return;
          for await (const change of followSpaceChanges(spaceId, signal)) {
            if (change === "board") yield spaceId;
          }
        }
        async function* rosterChanges(signal: AbortSignal) {
          if (!followRosterChanges) return;
          for await (const _ of followRosterChanges(actor.userId, signal)) yield null;
        }
        const changes = withHeartbeats(context, (signal) =>
          mergeStreams(
            ...spaces.map((spaceId) => boardChanges(spaceId, signal)),
            rosterChanges(signal),
          ),
        );
        for await (const change of changes) {
          if (change === HEARTBEAT) {
            yield "heartbeat" as const;
          } else {
            const current = await loadSpaces();
            if (change === null || current.includes(change)) yield "changed" as const;
            if (current.length !== spaces.length || current.some((id) => !spaces.includes(id)))
              return;
          }
        }
      }),
      list: boardEnabled.tickets.list.handler(async ({ context, input }) => {
        const board = await resolveSpaceBoard(deps.prisma, context.actor.spaceId, input.boardId);
        const q = input.q?.trim();
        // The database side has to match the text the user typed: a `%` or `_`
        // would otherwise widen the match, and a `\` would swallow the
        // character after it.
        const likeQ = q ? escapeSearchWildcards(q) : q;
        const matchingRef = q ? parseTicketRef(q, board.ticketPrefix) : null;
        const now = new Date();
        const where: Prisma.TicketWhereInput = {
          spaceId: context.actor.spaceId,
          boardId: board.id,
          archivedAt: input.scope === "archived" ? { not: null } : null,
          ...(input.scope === "open"
            ? { NOT: { status: { in: [...TICKET_COMPLETED_STATUSES] } } }
            : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.workflowId ? { workflowId: input.workflowId } : {}),
          ...(input.stageKey ? { stageKey: input.stageKey } : {}),
          ...(input.field
            ? {
                fieldValues: {
                  path: [input.field.key],
                  equals: input.field.value ?? Prisma.AnyNull,
                },
              }
            : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.sprintId ? { sprintId: input.sprintId } : {}),
          ...(input.triage
            ? {
                triagePending: true,
                AND: [
                  input.triage === "snoozed"
                    ? { triageSnoozedUntil: { gt: now } }
                    : { OR: [{ triageSnoozedUntil: null }, { triageSnoozedUntil: { lte: now } }] },
                ],
              }
            : {}),
          ...(input.assigneeBotId === undefined ? {} : { assigneeBotId: input.assigneeBotId }),
          ...(input.assigneeGroupId === undefined
            ? {}
            : { assigneeGroupId: input.assigneeGroupId }),
          ...(input.assignee === "me"
            ? { assigneeUserId: context.actor.userId }
            : input.assignee === "unassigned"
              ? { assigneeUserId: null, assigneeBotId: null, assigneeGroupId: null }
              : {}),
          ...(q
            ? {
                OR: [
                  { title: { contains: likeQ, mode: "insensitive" } },
                  { sourceRef: { contains: likeQ, mode: "insensitive" } },
                  ...(matchingRef ? [{ number: matchingRef.number }] : []),
                  { description: { contains: likeQ, mode: "insensitive" } },
                ],
              }
            : {}),
        };
        const rows = await deps.prisma.ticket.findMany({
          where,
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        });
        const fieldColumns = (input.columns ?? []).flatMap((column) =>
          column.startsWith("field:") ? [column.slice(6)] : [],
        );
        const columns =
          input.workflowId && fieldColumns.length
            ? await deps.prisma.ticketWorkflow.findFirst({
                where: { id: input.workflowId, spaceId: context.actor.spaceId },
              })
            : null;
        const fields = columns
          ? workflowDto(columns).fields.filter(({ key }) => fieldColumns.includes(key))
          : [];
        return {
          tickets: rows.map((row) => {
            const dto = toTicketDto(row, board.ticketPrefix);
            const values = TicketFieldValues.safeParse(row.fieldValues);
            return fields.length && row.workflowId === columns?.id && values.success
              ? {
                  ...dto,
                  fieldValues: Object.fromEntries(
                    fields.flatMap(({ key }) => {
                      const value = values.data[key];
                      return value === undefined ? [] : [[key, value] as const];
                    }),
                  ),
                }
              : dto;
          }),
        };
      }),
      get: boardEnabled.tickets.get.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const row = await findTicket(deps.prisma, context.actor.spaceId, board, input);
        if (!row) {
          if (input.ref && !parseTicketRef(input.ref, board.ticketPrefix)) {
            throw new ORPCError("BAD_REQUEST", { message: "Invalid ticket reference." });
          }
          throw new IsolationError();
        }
        return toTicketDto(row, board.ticketPrefix);
      }),
      create: boardEnabled.tickets.create.handler(async ({ context, input }) => {
        if (input.boardId !== undefined)
          await resolveSpaceBoard(deps.prisma, context.actor.spaceId, input.boardId);
        if (input.assigneeBotId) await repos.getBot(context.actor, input.assigneeBotId);
        const { priority } = await validateTicketPriorityForSpace(
          deps.prisma,
          context.actor.spaceId,
          {
            nextPriority: input.priority,
            isCreate: true,
          },
        );
        const result = await runCreateTicket(assignmentDeps, {
          ...input,
          ...(priority !== undefined ? { priority } : {}),
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          ownerBotId: input.assigneeBotId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        await runWakeTaskEventRoutines(deps, {
          spaceId: context.actor.spaceId,
          ticketId: result.ticket.id,
          ref: result.ticket.ref,
          title: result.ticket.title,
          kind: "created",
          eventId: result.ticket.id,
          status: result.ticket.status,
          priority: result.ticket.priority,
          assignee: result.ticket.assigneeBotId ?? result.ticket.assigneeGroupId,
          detail: "was created",
        });
        return result.ticket;
      }),
      import: boardEnabled.tickets.import.handler(async ({ context, input }) => {
        const result = await importBoardTickets(deps.prisma, context.actor, input);
        if (
          result.created > 0 ||
          result.plansCreated ||
          result.attachmentsCreated ||
          result.linksCreated ||
          result.conversationsCreated ||
          result.workflowsCreated ||
          result.ticketsTyped
        )
          await deps.boardEvents.notify(context.actor.spaceId);
        return result;
      }),
      update: boardEnabled.tickets.update.handler(async ({ context, input }) => {
        if (input.assigneeBotId) await repos.getBot(context.actor, input.assigneeBotId);
        let validatedPriority = input.priority;
        if (input.priority !== undefined) {
          const existing = await deps.prisma.ticket.findFirst({
            where: { id: input.id, spaceId: context.actor.spaceId },
            select: { priority: true },
          });
          const { priority } = await validateTicketPriorityForSpace(
            deps.prisma,
            context.actor.spaceId,
            {
              nextPriority: input.priority,
              currentPriority: existing?.priority,
              isCreate: false,
            },
          );
          validatedPriority = priority;
        }
        const result = await runUpdateTicket(ticketUpdateDeps, {
          ...input,
          ...(input.priority !== undefined ? { priority: validatedPriority } : {}),
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          ownerBotId: input.assigneeBotId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.ticket;
      }),
      move: boardEnabled.tickets.move.handler(async ({ context, input }) => {
        const result = await runUpdateTicket(ticketUpdateDeps, {
          ...input,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.ticket;
      }),
      moveSpace: boardEnabled.tickets.moveSpace.handler(async ({ context, input }) => {
        const ticket = await moveTicketSpace(deps.prisma, context.actor, input);
        await Promise.all([
          deps.boardEvents.notify(context.actor.spaceId),
          deps.boardEvents.notify(input.targetSpaceId),
        ]);
        return ticket;
      }),
      comment: boardEnabled.tickets.comment.handler(async ({ context, input }) => {
        const commentTargets = (input.mentions ?? []).flatMap((mention) => {
          if (typeof mention === "string") return [{ kind: "bot" as const, id: mention }];
          if (mention.kind === "bot" || mention.kind === "member" || mention.kind === "group")
            return [{ kind: mention.kind, id: mention.id }];
          return [];
        });
        const namedBots = commentTargets.filter((target) => target.kind === "bot");
        const namedMembers = commentTargets.filter((target) => target.kind === "member");
        const namedGroups = commentTargets.filter((target) => target.kind === "group");
        const [bots, members, groups] = await Promise.all([
          namedBots.length
            ? deps.prisma.bot.findMany({
                where: {
                  id: { in: namedBots.map((target) => target.id) },
                  spaceId: context.actor.spaceId,
                  archivedAt: null,
                },
                select: { id: true, name: true },
              })
            : [],
          namedMembers.length
            ? deps.prisma.spaceMember.findMany({
                where: {
                  spaceId: context.actor.spaceId,
                  userId: { in: namedMembers.map((target) => target.id) },
                },
                select: { userId: true, member: { select: { user: { select: { name: true } } } } },
              })
            : [],
          namedGroups.length
            ? deps.prisma.chatGroup.findMany({
                where: {
                  id: { in: namedGroups.map((target) => target.id) },
                  spaceId: context.actor.spaceId,
                  archivedAt: null,
                },
                select: { id: true, name: true },
              })
            : [],
        ]);
        const result = await runCommentTicket(ticketDeps, {
          id: input.ticketId,
          body: input.body,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        const groupLeaders = await Promise.all(
          groups.map((group) => ticketCrewLeader(deps.prisma, context.actor.spaceId, group.id)),
        );
        await dispatchMentionedWork({
          prisma: deps.prisma,
          jobs: deps.jobs,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          text: input.body,
          targets: [
            ...bots.map((bot) => ({ kind: "bot" as const, id: bot.id, name: bot.name })),
            ...members.map((member) => ({
              kind: "member" as const,
              id: member.userId,
              name: member.member.user.name,
            })),
            ...groupLeaders.flatMap((leaderBotId, index) =>
              leaderBotId
                ? [
                    {
                      kind: "bot" as const,
                      id: leaderBotId,
                      name: groups[index]!.name,
                    },
                  ]
                : [],
            ),
          ],
          source: { ticketId: input.ticketId, kind: "ticket_comment" },
          onTicketChange: deps.ticketChanges,
        });
        const ticket = await deps.prisma.ticket.findFirst({
          where: { id: result.comment.ticketId, spaceId: context.actor.spaceId },
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            number: true,
            assigneeBotId: true,
            assigneeGroupId: true,
            board: { select: { ticketPrefix: true } },
          },
        });
        if (ticket)
          await runWakeTaskEventRoutines(deps, {
            spaceId: context.actor.spaceId,
            ticketId: ticket.id,
            ref: `${ticket.board.ticketPrefix}-${ticket.number}`,
            title: ticket.title,
            kind: "commented",
            eventId: result.comment.id,
            status: ticket.status,
            priority: ticket.priority ?? "normal",
            assignee: ticket.assigneeBotId ?? ticket.assigneeGroupId,
            detail: `received a comment: ${input.body.slice(0, 200)}`,
          });
        return result.comment;
      }),
      links: boardEnabled.tickets.links.handler(({ context, input }) =>
        listTicketLinks(deps.prisma, context.actor.spaceId, input.ticketId),
      ),
      changeLink: boardEnabled.tickets.changeLink.handler(async ({ context, input }) => {
        const { spaceId } = context.actor;
        const changed = await updateTicketLink(deps.prisma, spaceId, input);
        if (changed) await deps.boardEvents.notify(spaceId);
        return { changed };
      }),
      conversations: boardEnabled.tickets.conversations.handler(({ context, input }) =>
        listTicketConversations(deps.prisma, context.actor, input.ticketId),
      ),
      conversationArchive: boardEnabled.tickets.conversationArchive.handler(({ context, input }) =>
        getTicketConversationArchive(deps.prisma, context.actor, input),
      ),
      linkConversation: boardEnabled.tickets.linkConversation.handler(
        async ({ context, input }) => {
          const changed = await linkTicketConversation(deps.prisma, context.actor, input);
          if (changed) await deps.boardEvents.notify(context.actor.spaceId);
          return { changed };
        },
      ),
      unlinkConversation: boardEnabled.tickets.unlinkConversation.handler(
        async ({ context, input }) => {
          const changed = await unlinkTicketConversation(deps.prisma, context.actor, input);
          if (changed) await deps.boardEvents.notify(context.actor.spaceId);
          return { changed };
        },
      ),
      attachments: boardEnabled.tickets.attachments.handler(({ context, input }) =>
        listTicketAttachments(deps.prisma, context.actor.spaceId, input.ticketId),
      ),
      attachment: boardEnabled.tickets.attachment.handler(({ context, input }) =>
        getTicketAttachment(deps.prisma, context.actor.spaceId, input.ticketId, input.attachmentId),
      ),
      attach: boardEnabled.tickets.attach.handler(async ({ context, input }) => {
        const { spaceId } = context.actor;
        const { ticketId, ...file } = input;
        const [attachment] = await deps.prisma.$transaction((tx) =>
          addTicketAttachments(tx, spaceId, ticketId, [file]),
        );
        await deps.boardEvents.notify(spaceId);
        return attachment!;
      }),
      comments: boardEnabled.tickets.comments.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const ticket = await deps.prisma.ticket.findFirst({
          where: { id: input.ticketId, spaceId: context.actor.spaceId, boardId: board.id },
        });
        if (!ticket) throw new IsolationError();
        const rows = await listTicketComments(deps.prisma, context.actor.spaceId, ticket.id);
        return rows.map(toTicketCommentDto);
      }),
      timeline: boardEnabled.tickets.timeline.handler(({ context, input }) =>
        listTicketTimeline(deps.prisma, context.actor, input.ticketId),
      ),
      saveCrewEvaluation: boardEnabled.tickets.saveCrewEvaluation.handler(
        async ({ context, input }) => {
          const value = await saveCrewEvaluation(deps.prisma, context.actor, input);
          await deps.boardEvents.notify(context.actor.spaceId);
          return value;
        },
      ),
      crewEvaluations: boardEnabled.tickets.crewEvaluations.handler(({ context, input }) =>
        listCrewEvaluations(deps.prisma, context.actor.spaceId, input.ticketId),
      ),
      summon: boardEnabled.tickets.summon.handler(async ({ context, input }) => {
        const value = await runSummonTicket(
          {
            prisma: deps.prisma,
            jobs: deps.jobs,
            email: deps.email,
            inboundEmailDomain: deps.env?.inboundEmailDomain,
            events: deps.events,
            publicUrl: deps.env?.webOrigin,
          },
          {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            ...input,
          },
        );
        await handOverTicketInChat(deps, context.actor, {
          ...input,
          botId: value.botId,
          ...(input.groupId ? { mentionBotId: value.botId } : {}),
        });
        await deps.boardEvents.notify(context.actor.spaceId);
        return value;
      }),
    },
    inbox: {
      list: boardEnabled.inbox.list.handler(({ context, input }) =>
        listInbox(deps.prisma, context.actor, input),
      ),
      stats: boardEnabled.inbox.stats.handler(({ context }) =>
        inboxStats(deps.prisma, context.actor),
      ),
      read: boardEnabled.inbox.read.handler(async ({ context, input }) => {
        await markInboxRead(deps.prisma, context.actor, input.id, true);
        return { read: true as const };
      }),
      unread: boardEnabled.inbox.unread.handler(async ({ context, input }) => {
        await markInboxRead(deps.prisma, context.actor, input.id, false);
        return { read: false as const };
      }),
      snooze: boardEnabled.inbox.snooze.handler(async ({ context, input }) =>
        snoozeInbox(deps.prisma, context.actor, input.id, input.until),
      ),
      clear: boardEnabled.inbox.clear.handler(async ({ context, input }) => {
        await clearInbox(deps.prisma, context.actor, input.id, true);
        return { cleared: true as const };
      }),
      restore: boardEnabled.inbox.restore.handler(async ({ context, input }) => {
        await clearInbox(deps.prisma, context.actor, input.id, false);
        return { cleared: false as const };
      }),
      readAll: boardEnabled.inbox.readAll.handler(async ({ context }) =>
        readAllInbox(deps.prisma, context.actor),
      ),
    },
  };
}
