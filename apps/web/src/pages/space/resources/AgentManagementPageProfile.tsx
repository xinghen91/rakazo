import { Trans, useLingui } from "@lingui/react/macro";
import type { ListedBot } from "@rakazo/contracts";
import { TICKET_DESCRIPTION_MAX_LENGTH, TICKET_TITLE_MAX_LENGTH } from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { activityPreview, runStatusLabel } from "@rakazo/i18n/activity";
import {
  Badge,
  Button,
  buttonVariants,
  Disclosure,
  Empty,
  EmptyTitle,
  Field,
  FieldGroup,
  FieldLabel,
  FormActions,
  Input,
  SectionHeading,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArchiveRestore, Compass, Plus, Settings2 } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { MarkdownContent, MarkdownSourceViewer } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import {
  SettingsGroup,
  SettingsListRow,
  SettingsRow,
} from "../../../components/settings/SettingsRows";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { RoutineRunHistory } from "../../routines/RoutineRunHistory";
import type { WorkflowDraft } from "../tickets/TicketWorkflowFields";
import { TicketWorkflowFields } from "../tickets/TicketWorkflowFields";
import { useTicketStatusLabels } from "../tickets/ticket-status";
import { LearningReferences } from "./LearningReferences";
import { marketplaceEntry } from "./MarketplacePageLinks";

type ProfileProps = {
  bot: ListedBot;
  spaceName: string;
  model: string;
  modelSource: string;
  instructionSource: string;
  computer: string;
  owner: string;
  visibility: string;
  status: string;
  editable: boolean;
  view: "profile" | "history" | "assign";
  board: boolean;
  formatRunModel?: (provider?: string | null, modelId?: string | null) => string | null;
  togglingTaskAssignment?: boolean;
  onToggleTaskAssignment?: () => void;
  onEdit: () => void;
  onRestore?: () => void;
  onClose: () => void;
};

export function AgentProfile({
  bot,
  spaceName,
  model,
  modelSource,
  instructionSource,
  computer,
  owner,
  visibility,
  status,
  editable,
  view,
  board,
  formatRunModel,
  togglingTaskAssignment,
  onToggleTaskAssignment,
  onEdit,
  onRestore,
  onClose,
}: ProfileProps) {
  const { t } = useLingui();
  const [assign, setAssign] = useState(view === "assign");
  const [saving, setSaving] = useState(false);
  const memoryLabel =
    bot.memoryScope === "isolated"
      ? t`Isolated`
      : bot.memoryScope === "shared"
        ? t`Shared`
        : t`Space default`;
  return (
    <OverlayDialog
      title={bot.name}
      description={
        <>
          {spaceName}
          <span className="ms-2">{status}</span>
          {bot.planningRole ? (
            <Badge variant="secondary" className="ms-2 gap-1 bg-primary/10 text-primary">
              <Compass className="size-3" />
              <span>
                {bot.planningRole.roleLabel} / {bot.planningRole.businessLabel}
              </span>
            </Badge>
          ) : null}
        </>
      }
      onClose={onClose}
      size="lg"
      closeDisabled={saving}
    >
      <Tabs defaultValue={view === "assign" ? "tasks" : view} className="gap-5">
        <TabsList aria-label={t`Agent profile`}>
          <TabsTrigger value="profile" disabled={saving}>
            <Trans>Settings</Trans>
          </TabsTrigger>
          <TabsTrigger value="history" disabled={saving}>
            <Trans>Run history</Trans>
          </TabsTrigger>
          {board ? (
            <TabsTrigger value="tasks">
              <Trans>Tasks</Trans>
            </TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent value="profile" className="space-y-5">
          {bot.description ? (
            <MarkdownContent text={bot.description} className="text-body" />
          ) : null}
          <SettingsGroup>
            <SettingsRow label={t`Owner`} control={owner} />
            {bot.planningRole ? (
              <SettingsRow
                label={t`业务规划设计角色`}
                description={t`负责该业务线的需求理解、方案规划、任务拆解与验收汇总。`}
                control={
                  <Badge variant="secondary" className="gap-1 bg-primary/10 text-primary">
                    <Compass className="size-3" />
                    <span>
                      {bot.planningRole.roleLabel} / {bot.planningRole.businessLabel}
                    </span>
                  </Badge>
                }
              />
            ) : null}
            <SettingsRow
              label={t`Conversations`}
              description={
                bot.conversationMode === "private"
                  ? t`Each member has a private conversation with this agent.`
                  : t`Space members share the conversation with this agent.`
              }
              control={visibility}
            />
            <SettingsRow label={t`Memory`} control={memoryLabel} />
            <SettingsRow
              label={t`Model`}
              description={modelSource}
              control={<span className="break-words">{model}</span>}
            />
            <SettingsRow label={t`Instruction source`} control={instructionSource} />
            <SettingsRow label={t`Computer`} control={computer} />
            <SettingsRow
              label={t`Task assignment`}
              description={
                bot.archivedAt
                  ? t`Archived agents cannot be assigned tasks until restored.`
                  : bot.taskAssignmentPaused
                    ? t`Task assignment is paused. Direct chats remain available.`
                    : t`Available for task assignment in this space.`
              }
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span>
                    {bot.archivedAt
                      ? t`Paused (archived)`
                      : bot.taskAssignmentPaused
                        ? t`Paused`
                        : t`Accepting tasks`}
                  </span>
                  {!bot.archivedAt && editable && onToggleTaskAssignment ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={togglingTaskAssignment}
                      onClick={onToggleTaskAssignment}
                    >
                      {bot.taskAssignmentPaused
                        ? t`Resume task assignment`
                        : t`Pause task assignment`}
                    </Button>
                  ) : null}
                </div>
              }
            />
            <SettingsRow label={t`Concurrent tasks`} control={bot.maxTaskConcurrency} />
            <SettingsRow label={t`Run time limit`} control={t`${bot.maxRunMinutes} min`} />
          </SettingsGroup>
          {bot.instructions ? (
            <Disclosure summary={t`Instructions`}>
              <div className="mt-2">
                <MarkdownSourceViewer text={bot.instructions} maxHeightClassName="max-h-[26rem]" />
              </div>
            </Disclosure>
          ) : null}
          <LearningReferences bot={bot} />
          {!bot.archivedAt && editable ? (
            <FormActions>
              <Link
                className={buttonVariants({ variant: "secondary" })}
                to={marketplaceEntry("skills", "/app/board/settings/agents", bot.spaceId, bot.id)}
              >
                <Trans>从市场选择技能</Trans>
              </Link>
              <Button variant="secondary" onClick={onEdit}>
                <Settings2 data-icon="inline-start" />
                <Trans>Edit settings</Trans>
              </Button>
            </FormActions>
          ) : bot.archivedAt && editable && onRestore ? (
            <FormActions>
              <Button variant="secondary" onClick={onRestore}>
                <ArchiveRestore data-icon="inline-start" />
                <Trans>Restore</Trans>
              </Button>
            </FormActions>
          ) : null}
        </TabsContent>
        <TabsContent value="history">
          {bot.archivedAt ? (
            <Notice tone="warning">
              <Trans>Restore the agent to view its runs.</Trans>
            </Notice>
          ) : (
            <AgentRuns
              bot={bot}
              model={model}
              modelSource={modelSource}
              instructionSource={instructionSource}
              formatRunModel={formatRunModel}
            />
          )}
        </TabsContent>
        {board ? (
          <TabsContent value="tasks">
            {assign && !bot.archivedAt && !bot.taskAssignmentPaused ? (
              <AssignTask bot={bot} onPending={setSaving} onClose={() => setAssign(false)} />
            ) : (
              <AgentTasks bot={bot} onAssign={() => setAssign(true)} />
            )}
          </TabsContent>
        ) : null}
      </Tabs>
    </OverlayDialog>
  );
}

function AgentRuns({
  bot,
  model,
  modelSource,
  instructionSource,
  formatRunModel,
}: {
  bot: ListedBot;
  model: string;
  modelSource: string;
  instructionSource: string;
  formatRunModel?: (provider?: string | null, modelId?: string | null) => string | null;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const chats = { bots: [bot.id], groups: [] };
  const active = useQuery(
    queries.runs.list.queryOptions({
      input: { filter: "active", chats },
      refetchOnWindowFocus: "always",
    }),
  );
  const recent = useQuery(
    queries.runs.list.queryOptions({
      input: { filter: "recent", chats },
      refetchOnWindowFocus: "always",
    }),
  );
  const routines = useQuery(queries.routines.list.queryOptions({ input: { botId: bot.id } }));
  const [expanded, setExpanded] = useState<string | null>(null);
  const runs = [...(active.data?.runs ?? []), ...(recent.data?.runs ?? [])].filter(
    (run) => run.botId === bot.id && !run.groupId,
  );
  const unique = new Map(runs.map((run) => [run.runId, run]));
  const error = active.error ?? recent.error;
  const automations = routines.data?.filter((routine) => routine.botId === bot.id) ?? [];
  return (
    <div className="space-y-6">
      <SettingsGroup>
        <SettingsRow
          label={t`Effective model`}
          description={modelSource}
          control={<span className="break-words">{model}</span>}
        />
        <SettingsRow label={t`Instruction source`} control={instructionSource} />
      </SettingsGroup>
      <section className="space-y-2">
        <SectionHeading>
          <Trans>Active and latest direct runs</Trans>
        </SectionHeading>
        {error ? (
          <Notice tone="error">
            {errorText(error)}{" "}
            <Button
              variant="text"
              onClick={() => {
                void active.refetch();
                void recent.refetch();
              }}
            >
              <Trans>Retry</Trans>
            </Button>
          </Notice>
        ) : active.isPending || recent.isPending ? (
          <Spinner aria-label={t`Loading runs`} />
        ) : !unique.size ? (
          <Empty>
            <EmptyTitle>
              <Trans>No runs yet</Trans>
            </EmptyTitle>
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {[...unique.values()].map((run) => {
              const runModel = formatRunModel?.(run.modelProvider, run.modelId) ?? run.modelId;
              return (
                <li key={run.runId}>
                  <Link
                    to={`/app/${encodeURIComponent(bot.id)}`}
                    className="flex items-center gap-3 rounded-lg px-3 py-3 hover:bg-accent"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {activityPreview(run) || t`Open conversation`}
                      </span>
                      {runModel ? (
                        <span className="block truncate text-label text-muted-foreground">
                          {runModel}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-body-sm">{runStatusLabel(run.status)}</span>
                    <time className="text-label text-muted-foreground" dateTime={run.updatedAt}>
                      {formatRelativeTime(run.updatedAt)}
                    </time>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {routines.error ? (
        <Notice tone="error">
          {errorText(routines.error)}{" "}
          <Button variant="text" onClick={() => void routines.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </Notice>
      ) : routines.isPending ? (
        <Spinner aria-label={t`Loading automations`} />
      ) : automations.length ? (
        <SettingsGroup title={t`Automation history`}>
          {automations.map((routine) => (
            <div key={routine.id}>
              <SettingsListRow
                label={routine.name}
                onClick={() => setExpanded(expanded === routine.id ? null : routine.id)}
              />
              {expanded === routine.id ? (
                <div className="px-4 pb-4">
                  <RoutineRunHistory routineId={routine.id} />
                </div>
              ) : null}
            </div>
          ))}
        </SettingsGroup>
      ) : null}
    </div>
  );
}

function AgentTasks({ bot, onAssign }: { bot: ListedBot; onAssign: () => void }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const labels = useTicketStatusLabels();
  const [archived, setArchived] = useState(false);
  const tasks = useQuery(
    queries.tickets.list.queryOptions({
      input: { scope: archived ? "archived" : "board", assigneeBotId: bot.id },
      refetchOnWindowFocus: "always",
    }),
  );
  const tickets =
    tasks.data?.tickets.filter(
      (ticket) => ticket.spaceId === bot.spaceId && ticket.assigneeBotId === bot.id,
    ) ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="text" onClick={() => setArchived(!archived)}>
          {archived ? t`Show current tasks` : t`Show archived tasks`}
        </Button>
        {!bot.archivedAt && !bot.taskAssignmentPaused ? (
          <Button variant="secondary" onClick={onAssign}>
            <Plus data-icon="inline-start" />
            <Trans>Assign task</Trans>
          </Button>
        ) : null}
      </div>
      {!bot.archivedAt && bot.taskAssignmentPaused ? (
        <Notice tone="warning">
          <Trans>Task assignment is paused for this agent.</Trans>
        </Notice>
      ) : null}
      {tasks.error ? (
        <Notice tone="error">
          {errorText(tasks.error)}{" "}
          <Button variant="text" onClick={() => void tasks.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </Notice>
      ) : tasks.isPending ? (
        <Spinner aria-label={t`Loading tasks`} />
      ) : !tickets.length ? (
        <Empty>
          <EmptyTitle>{archived ? t`No archived tasks` : t`No assigned tasks`}</EmptyTitle>
        </Empty>
      ) : (
        <ul className="divide-y divide-border">
          {tickets.map((ticket) => (
            <li key={ticket.id}>
              <Link
                className="flex items-center gap-3 rounded-lg px-3 py-3 hover:bg-accent"
                to={`/app/board?detail=${encodeURIComponent(ticket.id)}${archived ? "&tickets=archived" : ""}`}
              >
                <span className="text-label text-muted-foreground">{ticket.ref}</span>
                <span className="min-w-0 flex-1 truncate">{ticket.title}</span>
                <span className="text-body-sm">
                  {ticket.triagePending ? t`Triage` : labels[ticket.status]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssignTask({
  bot,
  onClose,
  onPending,
}: {
  bot: ListedBot;
  onClose: () => void;
  onPending: (saving: boolean) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const members = useQuery(
    queries.spaces.members.list.queryOptions({ input: { spaceId: bot.spaceId } }),
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [draft, setDraft] = useState<WorkflowDraft>({});
  const create = useSave({
    save: (_input: undefined, rpc) =>
      rpc.tickets.create({
        ...draft,
        title: title.trim(),
        description,
        priority: "normal",
        assigneeBotId: bot.id,
      }),
    stale: [queries.tickets.list.key(), queries.tickets.mine.key()],
    failed: t`Could not assign task`,
    onFailed: () => onPending(false),
    onSaved: (ticket) => {
      onPending(false);
      onClose();
      if (ticket.spaceId !== bot.spaceId || ticket.assigneeBotId !== bot.id)
        toast.error(t`Task created. Check the assignee on the board.`);
    },
  });
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() && !create.pending) {
          onPending(true);
          create.run(undefined);
        }
      }}
    >
      {create.error ? (
        <Notice tone="error">{errorText(create.error, t`Could not assign task`)}</Notice>
      ) : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={id}>
            <Trans>Task title</Trans>
          </FieldLabel>
          <Input
            id={id}
            required
            maxLength={TICKET_TITLE_MAX_LENGTH}
            value={title}
            onChange={(event) => {
              if (create.error) create.reset();
              setTitle(event.target.value);
            }}
            disabled={create.pending}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-description`}>
            <Trans>Description</Trans>
          </FieldLabel>
          <Textarea
            id={`${id}-description`}
            value={description}
            maxLength={TICKET_DESCRIPTION_MAX_LENGTH}
            onChange={(event) => {
              if (create.error) create.reset();
              setDescription(event.target.value);
            }}
            disabled={create.pending}
          />
        </Field>
        {members.error ? (
          <Notice tone="error">
            {errorText(members.error)}{" "}
            <Button type="button" variant="text" onClick={() => void members.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </Notice>
        ) : null}
        <TicketWorkflowFields
          ticket={null}
          draft={draft}
          onChange={setDraft}
          members={(members.data?.members ?? []).map((member) => ({
            value: member.userId,
            label: accountDisplay(member, t`Member`).label,
          }))}
        />
      </FieldGroup>
      <FormActions>
        <Button type="button" variant="secondary" disabled={create.pending} onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          disabled={!title.trim() || create.pending}
        >{t`Assign to ${bot.name}`}</Button>
      </FormActions>
    </form>
  );
}
