import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type {
  Bot,
  Group,
  Ticket,
  TicketComment,
  TicketPriority,
  TicketStatus,
  UpdateTicketInput,
} from "@rakazo/contracts";
import {
  isTicketCompletedStatus,
  TICKET_COMMENT_MAX_LENGTH,
  TICKET_DESCRIPTION_MAX_LENGTH,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { writeSaved } from "@rakazo/core/query";
import {
  Button,
  buttonVariants,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  toast,
} from "@rakazo/ui-web";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Copy, FileText, MessageCircle } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { MarkdownEditorField } from "../../../components/MarkdownContent";
import { MentionTextarea } from "../../../components/MentionTextarea";
import type { ComposerMention } from "@rakazo/core";
import { IconTooltip } from "../../../components/IconTooltip";
import { Notice } from "../../../components/Notice";
import {
  decodeArtifactBase64,
  downloadArtifactBytes,
} from "../../../lib/pages/artifact-open";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { selectedSpaceId } from "../../../lib/query/rpc";
import {
  SpaceRpcProvider,
  useBoundSpaceId,
  useSpaceRpc,
} from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { ticketCrewOption } from "../crews/ticket-crew-option";
import {
  SprintAvailabilityField,
  sprintSelection,
  useSprintAvailability,
} from "../sprints/SprintAvailability";
import { TicketAttachments } from "./TicketAttachments";
import { TicketConversations } from "./TicketConversations";
import { TicketCrewEvaluation } from "./TicketCrewEvaluation";
import { TicketLinks } from "./TicketLinks";
import { TicketMoveSpace } from "./TicketMoveSpace";
import { TicketPlanFields } from "./TicketPlans";
import { TicketSubtasks } from "./TicketSubtasks";
import { TicketSummon } from "./TicketSummon";
import { TicketTimeline } from "./TicketTimeline";
import type { WorkflowDraft } from "./TicketWorkflowFields";
import { TicketWorkflowFields } from "./TicketWorkflowFields";
import { useTicketPriorityLabels } from "./ticket-priority";
import { useTicketStatusLabels } from "./ticket-status";
import type { TicketChange } from "./use-ticket-change";

const UNASSIGNED_OWNER = "";

type TextDraft = { base: string; value: string };

function editText(draft: TextDraft | null, saved: string, value: string): TextDraft | null {
  const base = draft?.base ?? saved;
  return value === base || value === saved ? null : { base, value };
}

type TicketDialogProps = {
  ticket: Ticket | null;
  changing: boolean;
  onChange: (input: TicketChange) => void;
  bots: Bot[];
  groups: Group[];
  onClose: () => void;
  onOpen: (id: string) => void;
};

export function TicketDialog(props: TicketDialogProps) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const space = bound === undefined ? selectedSpaceId() : bound;
  const { ticket } = props;
  if (ticket && space && ticket.spaceId !== space)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>当前空间无法查看此任务。</Trans>
            </DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  return (
    <TicketEditor key={JSON.stringify([user, space, ticket?.spaceId, ticket?.id])} {...props} />
  );
}

function TicketEditor({
  ticket,
  changing,
  onChange,
  bots,
  groups,
  onClose,
  onOpen,
}: TicketDialogProps) {
  const { t } = useLingui();
  const formId = useId();
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const [titleDraft, setTitle] = useState<TextDraft | null>(null);
  const viewer = useQueryUserId();
  const [descriptionDraft, setDescription] = useState<TextDraft | null>(null);
  const [newOwner, setOwner] = useState<string | null>(null);
  const [crewChoice, setCrew] = useState<{ id: string; leader?: string } | null>(null);
  const newCrew = crewChoice?.id ?? null;
  const currentCrew = groups.find((group) => group.id === newCrew);
  const crewChanged =
    !ticket &&
    !!crewChoice &&
    (!currentCrew ||
      ticketCrewOption(currentCrew).disabled ||
      currentCrew.leaderBotId !== crewChoice.leader);
  const [newAssignee, setAssignee] = useState<string | null>(null);
  const [newTriage, setTriage] = useState(false);
  const [newStatus, setStatus] = useState<TicketStatus>("todo");
  const [newPriority, setPriority] = useState<TicketPriority>("normal");
  const [newProjectId, setProjectId] = useState<string | null>(null);
  const [newSprintId, setSprintId] = useState<string | null>(null);
  const [estimateDraft, setEstimateDraft] = useState<string | null>(null);
  const [newDueDate, setDueDate] = useState<string>("");
  const [newLabelIds, setNewLabelIds] = useState<string[]>([]);
  const [workflowDraft, setWorkflowDraft] = useState<WorkflowDraft>({});
  const savedTitle = ticket?.title ?? "";
  const savedDescription = ticket?.description ?? "";
  const title = titleDraft?.value ?? savedTitle;
  const description = descriptionDraft?.value ?? savedDescription;
  const owner = ticket ? ticket.assigneeBotId : newOwner;
  const crew = ticket ? ticket.assigneeGroupId : newCrew;
  const assignee = ticket ? ticket.assigneeUserId : newAssignee;
  const priority = ticket?.priority ?? newPriority;
  const estimateText =
    estimateDraft !== null
      ? estimateDraft
      : ticket?.estimateHours != null
        ? String(ticket.estimateHours)
        : "";
  const dueDateValue = ticket ? (ticket.dueDate ? ticket.dueDate.slice(0, 10) : "") : newDueDate;
  const activeLabelIds = ticket ? (ticket.labelIds ?? []) : newLabelIds;
  const titleChanged = title !== savedTitle;
  const descriptionChanged = description !== savedDescription;
  const textChanged = titleChanged || descriptionChanged;
  const queries = useSpaceQueries();
  const boundSpaceId = useBoundSpaceId();
  const spaceId =
    ticket?.spaceId ?? (boundSpaceId === undefined ? selectedSpaceId() : boundSpaceId);
  const availability = useSprintAvailability(spaceId ?? undefined);
  const { settings } = availability;
  const triageEnabled = settings.isSuccess && settings.data.triageEnabled;
  const blockedTriage = newTriage && !triageEnabled;
  const membersQuery = useQuery(
    queries.spaces.members.list.queryOptions({ input: spaceId ? { spaceId } : skipToken }),
  );
  const plansQuery = useQuery({
    ...queries.boards.plans.queryOptions(),
    enabled: !ticket,
  });
  const labelsQueryOptions = queries.workspaceSettings?.labels?.list?.queryOptions
    ? queries.workspaceSettings.labels.list.queryOptions({
        input: spaceId ? { spaceId } : undefined,
      })
    : { queryKey: ["ticket-dialog-labels-disabled"] as const, queryFn: async () => null };
  const labelsQuery = useQuery({
    ...labelsQueryOptions,
    enabled: Boolean(queries.workspaceSettings?.labels?.list),
  });
  const orgQueryOptions = queries.workspaceSettings?.org?.get?.queryOptions
    ? queries.workspaceSettings.org.get.queryOptions()
    : { queryKey: ["ticket-dialog-org-disabled"] as const, queryFn: async () => null };
  const orgQuery = useQuery({
    ...orgQueryOptions,
    enabled: Boolean(queries.workspaceSettings?.org?.get),
  });
  const priorityLevels = orgQuery.data?.priorityLevels;
  const availablePriorities = TICKET_PRIORITIES.filter(
    (value) => value !== "lowest" || priorityLevels !== 4 || ticket?.priority === "lowest",
  );
  const projectOptions = (plansQuery.data ?? []).filter(
    (plan) => plan.kind === "project" && !plan.archivedAt,
  );
  const sprint = sprintSelection(
    availability,
    plansQuery.isSuccess ? plansQuery.data : [],
    newSprintId,
  );
  const taskLabels = labelsQuery.data?.labels ?? [];
  const queryClient = useQueryClient();
  const commentsOptions = queries.tickets.comments.queryOptions({
    input: ticket ? { ticketId: ticket.id } : skipToken,
  });
  const commentsQuery = useQuery({ ...commentsOptions, refetchOnWindowFocus: "always" });
  const comments = commentsQuery.data ?? [];
  const [body, setBody] = useState("");
  const [commentMentions, setCommentMentions] = useState<ComposerMention[]>([]);
  const [subtaskDraft, setSubtaskDraft] = useState(false);
  const [chatDraft, setChatDraft] = useState(false);
  const [summonDraft, setSummonDraft] = useState(false);
  const canSummon =
    ticket &&
    !ticket.archivedAt &&
    !ticket.triagePending &&
    !isTicketCompletedStatus(ticket.status);
  const [destination, setDestination] = useState<string | null>(null);
  function openRelated(id: string) {
    if (unsavedInput) setDestination(id);
    else onOpen(id);
  }
  const unsavedInput =
    (Boolean(canSummon) && summonDraft) ||
    textChanged ||
    subtaskDraft ||
    chatDraft ||
    body.trim() !== "" ||
    Object.keys(workflowDraft).length > 0;
  const saving = useSave({
    save: async (_input, rpc) => {
      if (ticket)
        await rpc.tickets.update({
          id: ticket.id,
          ...(titleChanged ? { title } : {}),
          ...(descriptionChanged ? { description } : {}),
        });
      else {
        const parsedEstimate = estimateText.trim() === "" ? null : Number(estimateText.trim());
        const estimateHours =
          parsedEstimate !== null && Number.isFinite(parsedEstimate) && parsedEstimate >= 0
            ? parsedEstimate
            : undefined;
        const dueDate = newDueDate
          ? new Date(`${newDueDate}T00:00:00.000Z`).toISOString()
          : undefined;
        await rpc.tickets.create({
          ...workflowDraft,
          title,
          description,
          ...(workflowDraft.workflowId || newStatus === "todo" ? {} : { status: newStatus }),
          assigneeBotId: newCrew ? null : newOwner,
          assigneeGroupId: newOwner ? null : newCrew,
          ...(crewChoice?.leader && !newOwner ? { expectedLeaderBotId: crewChoice.leader } : {}),
          ...(newAssignee ? { assigneeUserId: newAssignee } : {}),
          ...(newTriage ? { triagePending: true } : {}),
          ...(newProjectId ? { projectId: newProjectId } : {}),
          ...(sprint.current ? { sprintId: sprint.current.id } : {}),
          ...(estimateHours !== undefined ? { estimateHours } : {}),
          ...(dueDate ? { dueDate } : {}),
          ...(newLabelIds.length > 0 ? { labelIds: newLabelIds } : {}),
          priority: newPriority,
        });
      }
    },
    stale: [queries.tickets.list.key(), queries.tickets.get.key()],
    onFailed: (error) => {
      if (newCrew && errorCode(error) === "CONFLICT") {
        void queryClient.invalidateQueries({ queryKey: queries.groups.list.key() });
        setCrew(null);
      }
    },
    closesScreen: true,
    onSaved: () => onClose(),
  });
  const commenting = useSave({
    save: async (text: string, rpc) => {
      if (!ticket) return;
      const row = await rpc.tickets.comment({
        ticketId: ticket.id,
        body: text,
        mentions: commentMentions.flatMap((mention) =>
          mention.kind === "bot" || mention.kind === "member"
            ? [{ kind: mention.kind, id: mention.id }]
            : [],
        ),
      });
      // A list already on screen shows the comment at once, unless a read already brought it.
      if (queryClient.getQueryData(commentsOptions.queryKey)) {
        await writeSaved(queryClient, commentsOptions.queryKey, (previous = []) =>
          previous.some((item) => item.id === row.id) ? previous : [...previous, row],
        );
      } else {
        // A first read still in flight was sent before the post, so it is not waited for.
        await queryClient.cancelQueries({ queryKey: commentsOptions.queryKey, exact: true });
      }
      // Listed now, so the box empties before the list is read again, unless a newer
      // draft was typed while the post was in flight.
      setBody((current) => (current === text ? "" : current));
      setCommentMentions([]);
    },
    stale: [commentsOptions.queryKey],
  });
  const ownerBot = bots.find((bot) => bot.id === owner);
  const ownerCrew = groups.find((group) => group.id === crew);
  const triageOptions: Array<{
    value: NonNullable<UpdateTicketInput["triage"]>;
    label: string;
  }> = ticket?.triagePending
    ? [
        { value: "accept", label: t`Finish triage` },
        ...(triageEnabled && ticket.triageSnoozedUntil
          ? ([{ value: "send", label: t`Return to triage` }] as const)
          : []),
        ...(triageEnabled
          ? ([
              { value: "tomorrow", label: t`Snooze for 24 hours` },
              { value: "nextWeek", label: t`Snooze for 7 days` },
            ] as const)
          : []),
      ]
    : [{ value: "send", label: t`Send to triage` }];
  const busy = changing || saving.pending || commenting.pending;
  const failure = saving.error ?? commenting.error;
  const shownError = failure
    ? errorText(failure)
    : commentsQuery.error
      ? errorText(commentsQuery.error)
      : "";

  function changeField(input: TicketChange) {
    if (busy) return;
    saving.reset();
    commenting.reset();
    onChange(input);
  }

  const propertiesPanel = (
    <div className={ticket ? "space-y-4" : "grid gap-5 sm:grid-cols-2"}>
      <Field>
        <FieldLabel htmlFor={`${formId}-assignee`}>
          <Trans>Assignee</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${formId}-assignee`}
          value={assignee ?? UNASSIGNED_OWNER}
          onValueChange={(value) => {
            const assigneeUserId = value || null;
            if (!ticket) setAssignee(assigneeUserId);
            else if (assigneeUserId !== (ticket.assigneeUserId ?? null))
              changeField({ id: ticket.id, assigneeUserId });
          }}
          disabled={busy || !membersQuery.data}
          options={[
            { value: UNASSIGNED_OWNER, label: t`Unassigned` },
            ...(membersQuery.data?.members ?? []).map((member) => ({
              value: member.userId,
              label: accountDisplay(member, t`Member`).label,
            })),
          ]}
        />
        {membersQuery.error ? <Notice tone="error">{errorText(membersQuery.error)}</Notice> : null}
      </Field>
      <Field>
        <FieldLabel htmlFor={`${formId}-owner`}>
          <Trans>Bot executor</Trans>
        </FieldLabel>
        <div className="flex items-center gap-2">
          <OptionSelect
            id={`${formId}-owner`}
            className="min-w-0 flex-1"
            value={owner ?? UNASSIGNED_OWNER}
            onValueChange={(value) => {
              const assigneeBotId = value === UNASSIGNED_OWNER ? null : value;
              if (!ticket) {
                setOwner(assigneeBotId);
                if (assigneeBotId) setCrew(null);
              } else if (assigneeBotId !== ticket.assigneeBotId || ticket.assigneeGroupId)
                changeField({ id: ticket.id, assigneeBotId, assigneeGroupId: null });
            }}
            disabled={busy}
            options={[
              { value: UNASSIGNED_OWNER, label: t`Unassigned` },
              ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
            ]}
          />
          {ownerBot ? (
            <IconTooltip label={t`Chat with ${ownerBot.name}`}>
              <Link
                to={`/app/${ownerBot.id}`}
                aria-label={t`Chat with ${ownerBot.name}`}
                className={buttonVariants({
                  variant: "ghost",
                  size: "icon",
                  className: "text-muted-foreground",
                })}
              >
                <MessageCircle />
              </Link>
            </IconTooltip>
          ) : null}
        </div>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${formId}-crew`}>
          <Trans>Crew executor</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${formId}-crew`}
          value={crewChanged ? null : (crew ?? UNASSIGNED_OWNER)}
          placeholder={crewChanged ? t`请重新选择小队` : undefined}
          onValueChange={(value) => {
            const assigneeGroupId = value === UNASSIGNED_OWNER ? null : value;
            const target = groups.find((group) => group.id === assigneeGroupId);
            if (assigneeGroupId && (!target || ticketCrewOption(target).disabled)) return;
            const leader = target?.leaderBotId ?? undefined;
            if (!ticket) {
              saving.reset();
              setCrew(assigneeGroupId ? { id: assigneeGroupId, leader } : null);
              if (assigneeGroupId) setOwner(null);
            } else if (assigneeGroupId !== ticket.assigneeGroupId || ticket.assigneeBotId)
              changeField({
                id: ticket.id,
                assigneeGroupId,
                assigneeBotId: null,
                ...(leader ? { expectedLeaderBotId: leader } : {}),
              });
          }}
          disabled={busy}
          options={[
            { value: UNASSIGNED_OWNER, label: t`Unassigned` },
            ...groups.map(ticketCrewOption),
          ]}
        />
        {crewChanged ? (
          <Notice tone="warning">{t`小队队长已变化，请重新选择小队后再创建工单。`}</Notice>
        ) : null}
        {ownerCrew ? (
          <Link
            to={`/app/g/${encodeURIComponent(ownerCrew.id)}`}
            className="text-label text-muted-foreground underline underline-offset-2"
          >
            <Trans>Open crew chat</Trans>
          </Link>
        ) : null}
      </Field>
      {(!ticket && !workflowDraft.workflowId) || (ticket && !ticket.workflowId) ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-status`}>
            <Trans>Status</Trans>
          </FieldLabel>
          <OptionSelect<TicketStatus>
            id={`${formId}-status`}
            value={ticket ? ticket.status : newStatus}
            onValueChange={(status) => {
              if (!ticket) setStatus(status);
              else if (status !== ticket.status) changeField({ id: ticket.id, status });
            }}
            disabled={busy}
            options={TICKET_STATUSES.map((value) => ({ value, label: statuses[value] }))}
          />
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${formId}-priority`}>
          <Trans>Priority</Trans>
        </FieldLabel>
        <OptionSelect<TicketPriority>
          id={`${formId}-priority`}
          value={priority}
          onValueChange={(value) => {
            if (!ticket) setPriority(value);
            else if (value !== ticket.priority) changeField({ id: ticket.id, priority: value });
          }}
          disabled={busy}
          options={availablePriorities.map((value) => ({ value, label: priorities[value] }))}
        />
      </Field>
      {!ticket && projectOptions.length > 0 ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-new-project`}>
            <Trans>专项</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${formId}-new-project`}
            value={newProjectId ?? UNASSIGNED_OWNER}
            onValueChange={(value) => setProjectId(value || null)}
            disabled={busy}
            options={[
              { value: UNASSIGNED_OWNER, label: t`不关联专项` },
              ...projectOptions.map((plan) => ({ value: plan.id, label: plan.name })),
            ]}
          />
        </Field>
      ) : null}
      {!ticket ? (
        <SprintAvailabilityField selection={sprint} disabled={busy} onChange={setSprintId} />
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${formId}-estimate`}>
          <Trans>估时（小时）</Trans>
        </FieldLabel>
        <Input
          id={`${formId}-estimate`}
          type="number"
          min={0}
          max={10000}
          step="0.5"
          placeholder={t`例如 2`}
          value={estimateText}
          disabled={busy}
          onChange={(event) => setEstimateDraft(event.currentTarget.value)}
          onBlur={() => {
            if (!ticket || estimateDraft === null) return;
            const trimmed = estimateDraft.trim();
            const nextValue = trimmed === "" ? null : Number(trimmed);
            setEstimateDraft(null);
            if (nextValue !== null && (!Number.isFinite(nextValue) || nextValue < 0)) return;
            if (nextValue !== (ticket.estimateHours ?? null)) {
              changeField({ id: ticket.id, estimateHours: nextValue });
            }
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${formId}-due`}>
          <Trans>截止日期</Trans>
        </FieldLabel>
        <Input
          id={`${formId}-due`}
          type="date"
          value={dueDateValue}
          disabled={busy}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            if (!ticket) {
              setDueDate(raw);
              return;
            }
            const nextIso = raw ? new Date(`${raw}T00:00:00.000Z`).toISOString() : null;
            changeField({ id: ticket.id, dueDate: nextIso });
          }}
        />
      </Field>
      {taskLabels.length > 0 ? (
        <Field className={ticket ? undefined : "sm:col-span-2"}>
          <FieldLabel>
            <Trans>标签</Trans>
          </FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            {taskLabels.map((label) => {
              const selected = activeLabelIds.includes(label.id);
              return (
                <button
                  key={label.id}
                  type="button"
                  disabled={busy}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption transition-colors ${
                    selected
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted/60"
                  }`}
                  onClick={() => {
                    const nextIds = selected
                      ? activeLabelIds.filter((id) => id !== label.id)
                      : [...activeLabelIds, label.id];
                    if (!ticket) setNewLabelIds(nextIds);
                    else changeField({ id: ticket.id, labelIds: nextIds });
                  }}
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: label.color }}
                  />
                  <span>{label.name}</span>
                </button>
              );
            })}
          </div>
        </Field>
      ) : null}
    </div>
  );

  const workflowPanel = (
    <TicketWorkflowFields
      ticket={ticket}
      draft={workflowDraft}
      onChange={setWorkflowDraft}
      members={(membersQuery.data?.members ?? []).map((member) => ({
        value: member.userId,
        label: accountDisplay(member, t`Member`).label,
      }))}
    />
  );

  return (
    <Dialog
      open
      disablePointerDismissal={unsavedInput}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={
          ticket
            ? "max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-[min(64rem,calc(100%_-_2rem))] sm:px-7"
            : "max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-[min(42rem,calc(100%_-_2rem))] sm:px-8"
        }
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-8">
            {ticket?.ref ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border bg-muted/60 px-2 py-0.5 font-mono text-caption text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => void navigator.clipboard?.writeText(ticket.ref)}
                title={t`复制任务编号`}
              >
                <span>{ticket.ref}</span>
                <Copy className="size-3" />
              </button>
            ) : null}
            <DialogTitle className="min-w-0 flex-1 truncate">
              {ticket?.title ?? t`New ticket`}
            </DialogTitle>
            {ticket &&
            viewer &&
            ticket.createdByUserId === viewer &&
            !ticket.archivedAt &&
            !isTicketCompletedStatus(ticket.status) ? (
              busy || unsavedInput ? (
                <Button type="button" variant="secondary" size="sm" disabled>
                  <Trans>保存后发起协同</Trans>
                </Button>
              ) : (
                <Link
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                  to={`/app/board/settings/coordination?${new URLSearchParams({ spaceId: ticket.spaceId, ticketId: ticket.id })}`}
                >
                  <Trans>交给小队</Trans>
                </Link>
              )
            ) : null}
          </div>
          {ticket?.sourceRef ? (
            <p className="text-label text-muted-foreground">
              <Trans>Source: {ticket.sourceRef}</Trans>
            </p>
          ) : null}
        </DialogHeader>
        {ticket ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-5">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (busy || !title.trim() || !textChanged) return;
                  commenting.reset();
                  saving.run();
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-title`}>
                      <Trans>Title</Trans>
                    </FieldLabel>
                    <Input
                      id={`${formId}-title`}
                      value={title}
                      onChange={(event) => {
                        const value = event.target.value;
                        setTitle((draft) => editText(draft, savedTitle, value));
                      }}
                      maxLength={TICKET_TITLE_MAX_LENGTH}
                      disabled={saving.pending}
                      required
                    />
                  </Field>
                  <Field>
                    <MarkdownEditorField
                      id={`${formId}-description`}
                      testId="ticket-description"
                      label={<Trans>Description</Trans>}
                      value={description}
                      onChange={(value) =>
                        setDescription((draft) => editText(draft, savedDescription, value))
                      }
                      defaultMode={savedDescription.trim() ? "preview" : "edit"}
                      resetKey={ticket.id}
                      maxLength={TICKET_DESCRIPTION_MAX_LENGTH}
                      disabled={saving.pending}
                    />
                  </Field>
                  {textChanged ? (
                    <div className="flex justify-end">
                      <Button type="submit" disabled={busy || !title.trim()}>
                        <Trans>Save</Trans>
                      </Button>
                    </div>
                  ) : null}
                </FieldGroup>
              </form>
              <SpaceRpcProvider spaceId={ticket.spaceId}>
                <TicketSubtasks
                  ticketId={ticket.id}
                  archived={Boolean(ticket.archivedAt)}
                  onOpen={openRelated}
                  onDirty={setSubtaskDraft}
                />
              </SpaceRpcProvider>
              <TicketAttachments ticketId={ticket.id} />
              <TicketLinks ticketId={ticket.id} onOpen={openRelated} />
              <TicketCrewEvaluation
                ticketId={ticket.id}
                crewId={ticket.assigneeGroupId}
                groups={groups}
              />
              <SpaceRpcProvider spaceId={ticket.spaceId}>
                {canSummon ? (
                  <TicketSummon
                    ticketId={ticket.id}
                    spaceId={ticket.spaceId}
                    bots={bots}
                    groups={groups}
                    onDirty={setSummonDraft}
                  />
                ) : null}
                <TicketConversations
                  ticketId={ticket.id}
                  spaceId={ticket.spaceId}
                  bots={bots}
                  onDirty={setChatDraft}
                />
              </SpaceRpcProvider>
              <TicketTimeline ticketId={ticket.id} />
              <div data-testid="ticket-comments" className="space-y-3 border-t pt-4">
                {comments.map((row) => (
                  <TicketCommentRow
                    key={row.id}
                    row={row}
                    ticketId={ticket.id}
                    botLinked={Boolean(
                      row.authorBotId && bots.some((bot) => bot.id === row.authorBotId),
                    )}
                  />
                ))}
                <form
                  className="space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (busy || !body.trim()) return;
                    saving.reset();
                    commenting.run(body);
                  }}
                >
                  <MentionTextarea
                    id={`${formId}-comment`}
                    value={body}
                    onChange={setBody}
                    onMentionsChange={setCommentMentions}
                    bots={bots}
                    members={(membersQuery.data?.members ?? []).map((member) => ({
                      id: member.userId,
                      name: accountDisplay(member, t`Member`).label,
                      email: member.email,
                    }))}
                    placeholder={t`输入评论，@智能体立即执行，@成员生成待办...`}
                    maxLength={TICKET_COMMENT_MAX_LENGTH}
                    disabled={busy}
                    textareaClassName="min-h-24"
                  />
                  <div className="flex justify-end">
                    <Button type="submit" disabled={busy || !body.trim()}>
                      <Trans>Comment</Trans>
                    </Button>
                  </div>
                </form>
              </div>
            </div>
            <aside className="space-y-4 rounded-xl border bg-muted/20 p-4">
              <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                <Trans>任务属性</Trans>
              </p>
              {propertiesPanel}
              <div className="border-t pt-3">{workflowPanel}</div>
              <div className="border-t pt-3">
                <TicketPlanFields ticket={ticket} />
              </div>
              {!ticket.archivedAt && (triageEnabled || ticket.triagePending) ? (
                <div className="border-t pt-3">
                  <OptionSelect
                    aria-label={t`Triage action`}
                    placeholder={ticket.triagePending ? t`Needs triage` : t`Triage action`}
                    value={null}
                    disabled={busy}
                    options={triageOptions}
                    onValueChange={(triage) => changeField({ id: ticket.id, triage })}
                  />
                </div>
              ) : null}
              <div className="border-t pt-3">
                <TicketMoveSpace ticket={ticket} onMoved={onClose} />
              </div>
            </aside>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || crewChanged || blockedTriage || sprint.blocked || !title.trim()) return;
              commenting.reset();
              saving.run();
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${formId}-title`}>
                  <Trans>Title</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-title`}
                  value={title}
                  onChange={(event) => {
                    const value = event.target.value;
                    setTitle((draft) => editText(draft, savedTitle, value));
                  }}
                  maxLength={TICKET_TITLE_MAX_LENGTH}
                  disabled={saving.pending}
                  required
                />
              </Field>
              <Field>
                <MarkdownEditorField
                  id={`${formId}-description`}
                  testId="ticket-description"
                  label={<Trans>Description</Trans>}
                  value={description}
                  onChange={(value) =>
                    setDescription((draft) => editText(draft, savedDescription, value))
                  }
                  defaultMode="edit"
                  maxLength={TICKET_DESCRIPTION_MAX_LENGTH}
                  disabled={saving.pending}
                />
              </Field>
              {propertiesPanel}
              {workflowPanel}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {triageEnabled || newTriage ? (
                  <Field orientation="horizontal" className="w-auto gap-2">
                    <Checkbox
                      id={`${formId}-triage`}
                      checked={newTriage}
                      disabled={busy}
                      onCheckedChange={setTriage}
                    />
                    <FieldLabel htmlFor={`${formId}-triage`}>
                      {blockedTriage ? (
                        <Trans>分拣不可用，请取消勾选后创建普通任务</Trans>
                      ) : (
                        <Trans>Send to triage</Trans>
                      )}
                    </FieldLabel>
                  </Field>
                ) : null}
                <Button
                  type="submit"
                  className="ml-auto"
                  disabled={busy || crewChanged || blockedTriage || sprint.blocked || !title.trim()}
                >
                  <Trans>Create</Trans>
                </Button>
              </div>
            </FieldGroup>
          </form>
        )}
        {destination ? (
          <ConfirmDialog
            title={t`放弃未保存的内容并打开其他任务？`}
            confirmLabel={t`放弃并打开`}
            onCancel={() => setDestination(null)}
            onConfirm={() => {
              setDestination(null);
              onOpen(destination);
            }}
          />
        ) : null}
        {shownError ? <Notice tone="error">{shownError}</Notice> : null}
      </DialogContent>
    </Dialog>
  );
}

/** The first heading or line of a comment, so a collapsed row still says what it is about. */
function commentSummary(body: string) {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw
      .replace(/^#+\s*/u, "")
      .replace(/^>\s*/u, "")
      .replace(/[@*`#]/gu, "")
      .trim();
    if (line) return line.length > 80 ? `${line.slice(0, 80)}…` : line;
  }
  return "";
}

/**
 * Agent replies on a ticket are long, so each one stays collapsed until the reader opens it.
 * The header keeps who wrote it, the first line of what it says, and when.
 */
function TicketCommentRow({
  row,
  ticketId,
  botLinked,
}: {
  row: TicketComment;
  ticketId: string;
  botLinked: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const summary = commentSummary(row.body);
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const attachments = useQuery({
    ...queries.tickets.attachments.queryOptions({ input: { ticketId } }),
    // Only comments that point at a file need the list, and the body names it.
    enabled: row.body.includes("《") && row.body.includes(".md》"),
  });
  const [downloading, setDownloading] = useState(false);
  const named = /《([^》]+)》/u.exec(row.body)?.[1];
  const file = attachments.data?.find((item) => item.name === named);
  async function download() {
    if (!file) return;
    setDownloading(true);
    try {
      const content = await rpc.tickets.attachment({ ticketId, attachmentId: file.id });
      downloadArtifactBytes(file.name, file.mimeType, decodeArtifactBase64(content.contentBase64));
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setDownloading(false);
    }
  }
  return (
    <Collapsible
      data-testid="ticket-comment"
      open={open}
      onOpenChange={setOpen}
      className="rounded-lg border bg-muted/20 text-body"
    >
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 p-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className={`shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${
            open ? "rotate-90" : ""
          }`}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-label text-muted-foreground">
            <span className="font-medium">{row.authorName}</span>
            <time dateTime={row.createdAt} className="ml-auto shrink-0">
              {formatRelativeTime(row.createdAt)}
            </time>
          </span>
          <span className="truncate text-body-sm font-medium" dir="auto" title={summary}>
            {summary || t`（无内容）`}
          </span>
          {file ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={downloading}
              onClick={(event) => {
                event.stopPropagation();
                void download();
              }}
            >
              <FileText aria-hidden className="size-3.5" />
              <span className="max-w-[16rem] truncate">{file.name}</span>
            </Button>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-3 pb-3 pt-2">
        <div className="mb-2 text-label">
          {botLinked ? (
            <Link to={`/app/${row.authorBotId}`} className="font-medium hover:text-foreground">
              {row.authorName}
            </Link>
          ) : (
            <span className="font-medium">{row.authorName}</span>
          )}
        </div>
        <ChatMarkdown>{row.body}</ChatMarkdown>
      </CollapsibleContent>
    </Collapsible>
  );
}
