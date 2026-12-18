import { Trans, useLingui } from "@lingui/react/macro";
import type {
  BoardTableColumn,
  ListTicketsInput,
  Ticket,
  TicketFieldValue,
} from "@rakazo/contracts";
import {
  BOARD_TABLE_COLUMNS,
  BoardTableColumns,
  ListTicketsInput as ListTicketsInputSchema,
} from "@rakazo/contracts";
import { accountDisplay, followStream } from "@rakazo/core";
import {
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
} from "@rakazo/ui-web";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  ChevronLeft,
  Columns3,
  FolderKanban,
  LayoutGrid,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Search,
  SlidersHorizontal,
  SquareKanban,
  Table2,
  Upload,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { Notice } from "../../components/Notice";
import { AskBotButton } from "../../components/spaces/AskBotButton";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { spaceChanged } from "../../lib/query/space-changes";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";
import { BoardTableColumnMenu } from "./BoardTableColumnMenu";
import { BoardViewsDialog } from "./BoardViewsDialog";
import { BoardColumns, TicketTable } from "./board-views";
import { ImportTicketsDialog } from "./ImportTicketsDialog";
import { TicketDialog } from "./tickets/TicketDialog";
import { TicketPlanning } from "./tickets/TicketPlans";
import { TicketFieldEditor } from "./tickets/TicketWorkflowFields";
import { TicketWorkflowSettings } from "./tickets/TicketWorkflowSettings";
import { useTicketChange } from "./tickets/use-ticket-change";

const _UNASSIGNED_OWNER = "";

export function BoardPage() {
  const { t } = useLingui();
  // From md up the rail holds the window controls and the way back to chats.
  const rail = useAppRail();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "table" ? "table" : "kanban";
  const filter = params.get("tickets");
  const scope = filter === "open" || filter === "archived" ? filter : "board";
  const table = view === "table" || scope === "archived";
  const tableColumns = BoardTableColumns.safeParse(params.getAll("column"));
  const customColumns =
    params.has("column") && tableColumns.success
      ? tableColumns.data
      : params.get("columns") === "title"
        ? []
        : undefined;
  const columns = customColumns ?? [...BOARD_TABLE_COLUMNS];
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const ownerFilter = params.get("owner");
  const unassigned = ownerFilter === "unassigned";
  const mine = ownerFilter === "me";
  const triageFilter = params.get("triage");
  const triage =
    scope !== "archived" && (triageFilter === "ready" || triageFilter === "snoozed")
      ? triageFilter
      : undefined;
  const projectId = params.get("project") || undefined;
  const sprintId = params.get("sprint") || undefined;
  const planningFilter = Boolean(projectId || sprintId);
  const workflowId = params.get("type") ?? undefined;
  const stageKey = workflowId ? (params.get("stage") ?? undefined) : undefined;
  const rawField = workflowId ? params.get("field") : null;
  const field = parseFieldFilter(rawField);
  const groupParam = params.get("group") || undefined;
  const query = (params.get("q") ?? "").slice(0, 200);
  const [searchDraft, setSearchDraft] = useState<string | null>(null);
  const workflowSettings = useQuery(queries.boards.workflows.queryOptions());
  const workflows = workflowSettings.data?.workflows ?? [];
  const chosen =
    workflows.find((item) => item.id === workflowId) ??
    (workflowId || groupParam ? undefined : workflows.find((wf) => wf.isDefault));
  const groupWorkflow =
    chosen ??
    (groupParam
      ? workflows.find((wf) =>
          wf.fields.some((item) => item.key === groupParam && item.kind === "select" && item.options?.length),
        )
      : undefined) ??
    workflows.find((wf) => wf.isDefault) ??
    workflows[0];
  const groupableFields =
    groupWorkflow?.fields.filter((item) => item.kind === "select" && item.options?.length) ?? [];
  const groupByField = !table && groupParam
    ? groupableFields.find((item) => item.key === groupParam)
    : undefined;
  const effectiveWorkflowId = workflowId ?? (groupByField ? groupWorkflow?.id : undefined);
  const queryColumns: BoardTableColumn[] | undefined = (() => {
    if (table && customColumns) return columns;
    if (groupByField) return [`field:${groupByField.key}` as BoardTableColumn];
    return undefined;
  })();
  const listInput: ListTicketsInput = {
    ...(scope === "board" ? {} : { scope }),
    ...(mine || unassigned ? { assignee: ownerFilter } : {}),
    ...(triage ? { triage } : {}),
    ...(query ? { q: query } : {}),
    ...(projectId ? { projectId } : {}),
    ...(sprintId ? { sprintId } : {}),
    ...(effectiveWorkflowId ? { workflowId: effectiveWorkflowId } : {}),
    ...(stageKey ? { stageKey } : {}),
    ...(field ? { field } : {}),
    ...(queryColumns ? { columns: queryColumns } : {}),
  };
  const ticketsOptions = queries.tickets.list.queryOptions({ input: listInput });
  const ticketsQuery = useQuery({ ...ticketsOptions, refetchOnWindowFocus: "always" });
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const tickets = ticketsQuery.data?.tickets ?? [];
  const bots = botsQuery.data ?? [];
  const groups = groupsQuery.data ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get("detail"));
  const detailParam = params.get("detail");
  useEffect(() => {
    if (detailParam) setSelectedId(detailParam);
  }, [detailParam]);
  const creating = selectedId === "new";
  const [showImport, setShowImport] = useState(false);
  const [showPlanning, setShowPlanning] = useState(false);
  const [showViews, setShowViews] = useState(false);
  const [showWorkflowSettings, setShowWorkflowSettings] = useState(false);
  const [fieldKey, setFieldKey] = useState<string | null>(null);
  const [fieldDraft, setFieldDraft] = useState<TicketFieldValue | undefined>();
  // A change can take the open ticket out of the filtered list; its dialog keeps showing it.
  const [leftScope, setLeftScope] = useState<Ticket | null>(null);
  const chosenField = chosen?.fields.find(({ key }) => key === (fieldKey ?? field?.key));
  const showMembers =
    chosenField?.kind === "member" ||
    (table &&
      chosen?.fields.some(
        ({ key, kind }) => kind === "member" && columns.includes(`field:${key}`),
      ));
  const shellSpace = useOutletContext<string | null>();
  const workspaceId = shellSpace || selectedSpaceId() || tickets[0]?.spaceId;
  const typeMemberOptions = useQuery(
    queries.spaces.members.list.queryOptions({
      input: showMembers && workspaceId ? { spaceId: workspaceId } : skipToken,
    }),
  );
  const members = new Map(
    (typeMemberOptions.data?.members ?? []).map((member) => [
      member.userId,
      accountDisplay(member, t`Member`).label,
    ]),
  );
  const change = useTicketChange(scope, listInput, setLeftScope);
  const pending = change.pending ? change.input : undefined;
  const shownTickets = pending
    ? tickets.map((ticket) => (ticket.id === pending.id ? { ...ticket, ...pending } : ticket))
    : tickets;
  const inView = shownTickets.find((ticket) => ticket.id === selectedId);
  const selectedRead = useQuery({
    ...queries.tickets.get.queryOptions({
      input: selectedId && !creating ? { id: selectedId } : skipToken,
    }),
    enabled: Boolean(selectedId && !creating && !inView && leftScope?.id !== selectedId),
  });
  const selected = inView ?? (leftScope?.id === selectedId ? leftScope : undefined) ?? selectedRead.data;
  const loadFailed =
    ticketsQuery.error ?? botsQuery.error ?? groupsQuery.error ?? selectedRead.error;
  const [liveUnavailable, setLiveUnavailable] = useState(false);
  const error = loadFailed
    ? errorText(loadFailed)
    : liveUnavailable
      ? t`Live task updates are unavailable.`
      : "";
  const showEmpty = !error && ticketsQuery.isSuccess && tickets.length === 0;
  useEffect(
    () =>
      followStream(
        (signal) => queries.notifications.subscribe.call(undefined, { signal }),
        (frame) => {
          if (frame.type !== "board") return;
          setLiveUnavailable(false);
          void spaceChanged("board", queryClient);
        },
        () => setLiveUnavailable(true),
      ),
    [queryClient, queries],
  );

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header app-drag">
        {desktopBridge() ? <WindowChrome besideRail={rail} /> : null}
        <div className="flex min-w-fit items-center gap-1.5">
          <IconTooltip label={t`Back`}>
            <Link
              to="/app"
              aria-label={t`Back`}
              className={buttonVariants({
                variant: "ghost",
                size: "icon",
                className: `app-no-drag text-muted-foreground ${rail ? "md:hidden" : ""}`,
              })}
            >
              <ChevronLeft />
            </Link>
          </IconTooltip>
          <LayoutGrid className="size-4 text-primary" />
          <h1 className="text-body font-semibold">
            <Trans>任务</Trans>
          </h1>
        </div>
        <div className="rk-pill-group app-no-drag">
          {(
            [
              { value: "board", label: t`全部` },
              { value: "open", label: t`进行中` },
              { value: "archived", label: t`已归档` },
            ] as const
          ).map((item) => (
            <button
              key={item.value}
              type="button"
              className="rk-pill"
              data-active={scope === item.value || undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (item.value === "board") next.delete("tickets");
                else next.set("tickets", item.value);
                if (item.value === "archived") next.delete("triage");
                setSelectedId(null);
                setParams(next, { replace: true });
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        {scope !== "archived" ? (
          <div className="rk-pill-group app-no-drag">
            <button
              type="button"
              className="rk-pill"
              data-active={view === "kanban" || undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete("view");
                setParams(next, { replace: true });
              }}
            >
              <Columns3 className="size-3.5" />
              <Trans>看板</Trans>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={view === "table" || undefined}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("view", "table");
                setParams(next, { replace: true });
              }}
            >
              <Table2 className="size-3.5" />
              <Trans>列表</Trans>
            </button>
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <form
            className="app-no-drag flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              const next = new URLSearchParams(params);
              const value = (searchDraft ?? query).trim();
              if (value) next.set("q", value);
              else next.delete("q");
              setSearchDraft(null);
              setSelectedId(null);
              setParams(next, { replace: true });
            }}
          >
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t`Search tickets`}
                type="search"
                size="sm"
                className="w-44 pl-8 text-body-sm transition-[width] focus:w-56"
                value={searchDraft ?? query}
                onChange={(event) => setSearchDraft(event.target.value)}
                placeholder={t`Search tickets`}
                maxLength={200}
              />
            </div>
          </form>
          {scope !== "archived" ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="app-no-drag text-muted-foreground"
                onClick={() => setShowViews(true)}
              >
                <Bookmark className="size-3.5" />
                <Trans>Saved views</Trans>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="app-no-drag text-muted-foreground"
                onClick={() => setShowPlanning(true)}
              >
                <FolderKanban className="size-3.5" />
                <Trans>Projects and sprints</Trans>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t`更多看板操作`}
                      className="app-no-drag text-muted-foreground"
                    />
                  }
                >
                  <MoreHorizontal className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {workflowSettings.data?.canManage ? (
                    <DropdownMenuItem onClick={() => setShowWorkflowSettings(true)}>
                      <SlidersHorizontal className="mr-2 size-3.5" />
                      <Trans>Ticket types and stages</Trans>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => setShowImport(true)}>
                    <Upload className="mr-2 size-3.5" />
                    <Trans>Import tickets</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Link
                to={
                  workspaceId
                    ? `/app/board/settings/coordination?${new URLSearchParams({ spaceId: workspaceId })}`
                    : "/app/board/settings/coordination"
                }
                className={buttonVariants({
                  variant: "secondary",
                  size: "sm",
                  className: "app-no-drag",
                })}
              >
                <Trans>发起协同</Trans>
              </Link>
              <Button
                size="sm"
                className="app-no-drag max-w-full whitespace-normal"
                onClick={() => setSelectedId("new")}
              >
                <Plus className="size-4" />
                <Trans>New ticket</Trans>
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <div className="rk-page-subbar">
        {scope !== "archived" ? (
          <OptionSelect
            aria-label={t`Filter triage`}
            className="app-no-drag w-auto max-w-full"
            value={triage ?? "all"}
            onValueChange={(value) => {
              const next = new URLSearchParams(params);
              if (value === "all") next.delete("triage");
              else next.set("triage", value);
              setSelectedId(null);
              setParams(next, { replace: true });
            }}
            options={[
              { value: "all", label: t`Any triage state` },
              { value: "ready", label: t`Needs triage` },
              { value: "snoozed", label: t`Snoozed triage` },
            ]}
          />
        ) : null}
        <OptionSelect
          aria-label={t`Filter by owner`}
          className="app-no-drag w-auto max-w-full"
          value={mine ? "me" : unassigned ? "unassigned" : "any"}
          onValueChange={(value) => {
            const next = new URLSearchParams(params);
            if (value !== "any") next.set("owner", value);
            else next.delete("owner");
            setSelectedId(null);
            setParams(next, { replace: true });
          }}
          options={[
            { value: "any", label: t`Any owner` },
            { value: "me", label: t`My tickets` },
            { value: "unassigned", label: t`Unassigned` },
          ]}
        />
        {planningFilter ? (
          <Button
            size="sm"
            variant="secondary"
            className="app-no-drag"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("project");
              next.delete("sprint");
              setParams(next, { replace: true });
            }}
          >
            <Trans>Clear plan filter</Trans>
          </Button>
        ) : null}
        {table ? (
          <BoardTableColumnMenu
            columns={columns}
            workflow={chosen}
            onChange={(values) => {
              const next = new URLSearchParams(params);
              replaceColumns(next, values);
              setParams(next, { replace: true });
            }}
          />
        ) : null}
        {!table && groupableFields.length > 0 ? (
          <OptionSelect
            aria-label={t`看板分组方式`}
            className="app-no-drag w-auto max-w-full"
            value={groupByField?.key ?? ""}
            options={[
              { value: "", label: t`按状态 / 阶段分列` },
              ...groupableFields.map(({ key, name }) => ({
                value: key,
                label: t`按 ${name} 分列`,
              })),
            ]}
            onValueChange={(key) => {
              const next = new URLSearchParams(params);
              if (key) {
                next.set("group", key);
                if (!next.get("type") && groupWorkflow) next.set("type", groupWorkflow.id);
              } else {
                next.delete("group");
              }
              setSelectedId(null);
              setParams(next, { replace: true });
            }}
          />
        ) : null}
        {workflowSettings.data?.workflows.length ? (
          <>
            <OptionSelect
              aria-label={t`Filter by ticket type`}
              className="app-no-drag w-auto max-w-full"
              value={workflowId ?? ""}
              options={[
                { value: "", label: t`Any ticket type` },
                ...workflowSettings.data.workflows.map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
              ]}
              onValueChange={(id) => {
                const next = new URLSearchParams(params);
                if (id) next.set("type", id);
                else next.delete("type");
                next.delete("stage");
                next.delete("field");
                if (!id) next.delete("group");
                if (customColumns)
                  replaceColumns(
                    next,
                    columns.filter((column) => !column.startsWith("field:")),
                  );
                setFieldKey(null);
                setFieldDraft(undefined);
                setSelectedId(null);
                setParams(next, { replace: true });
              }}
            />
            {chosen ? (
              <OptionSelect
                aria-label={t`Filter by stage`}
                className="app-no-drag w-auto max-w-full"
                value={stageKey ?? ""}
                options={[
                  { value: "", label: t`Any stage` },
                  ...chosen.stages.map(({ key, name }) => ({ value: key, label: name })),
                ]}
                onValueChange={(key) => {
                  const next = new URLSearchParams(params);
                  if (key) next.set("stage", key);
                  else next.delete("stage");
                  setSelectedId(null);
                  setParams(next, { replace: true });
                }}
              />
            ) : null}
            {chosen?.fields.length ? (
              <OptionSelect
                aria-label={t`Filter by custom field`}
                className="app-no-drag w-auto max-w-full"
                value={fieldKey ?? field?.key ?? ""}
                options={[
                  { value: "", label: t`Any custom field` },
                  ...chosen.fields.map(({ key, name }) => ({ value: key, label: name })),
                ]}
                onValueChange={(key) => {
                  setFieldKey(key);
                  setFieldDraft(undefined);
                  if (!key) {
                    const next = new URLSearchParams(params);
                    next.delete("field");
                    setSelectedId(null);
                    setParams(next, { replace: true });
                  }
                }}
              />
            ) : null}
            {chosenField ? (
              <>
                <TicketFieldEditor
                  field={{ ...chosenField, required: false }}
                  value={fieldDraft ?? field?.value}
                  members={typeMemberOptions.data?.members.map((member) => ({
                    value: member.userId,
                    label: accountDisplay(member, t`Member`).label,
                  }))}
                  onChange={setFieldDraft}
                />
                <Button
                  variant="secondary"
                  disabled={fieldDraft === undefined || fieldDraft === null}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.set("field", JSON.stringify({ key: chosenField.key, value: fieldDraft }));
                    setSelectedId(null);
                    setParams(next, { replace: true });
                  }}
                >
                  <Trans>Apply filter</Trans>
                </Button>
              </>
            ) : null}
          </>
        ) : null}
      </div>
      {error ? (
        <Notice tone="error" className="mx-4 mt-3">
          {error}
        </Notice>
      ) : null}
      <main className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-background/40 p-4">
        {table ? (
          <TicketTable
            tickets={shownTickets}
            bots={bots}
            groups={groups}
            columns={columns}
            activeWorkflow={chosen}
            workflows={workflows}
            members={members}
            onOpen={setSelectedId}
            changing={change.pending}
            onArchive={(id, archived) => change.run({ id, archived })}
          />
        ) : (
          <BoardColumns
            tickets={shownTickets}
            bots={bots}
            groups={groups}
            workflow={chosen}
            workflows={workflows}
            groupByField={groupByField}
            onOpen={setSelectedId}
            openOnly={scope === "open"}
            changing={change.pending}
            onArchive={(id, archived) => change.run({ id, archived })}
            onMove={(id, status, stageKey) =>
              change.run({ id, status, ...(stageKey ? { stageKey } : {}) })
            }
            onCreate={() => setSelectedId("new")}
          />
        )}
        {!error && ticketsQuery.isPending ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : showEmpty ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <Empty className="pointer-events-auto max-w-md flex-none bg-background/90 backdrop-blur-xs">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SquareKanban aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>
                  {scope === "board" &&
                  !unassigned &&
                  !mine &&
                  !triage &&
                  !query &&
                  !planningFilter &&
                  !workflowId ? (
                    <Trans>还没有任务</Trans>
                  ) : (
                    <Trans>没有匹配的任务</Trans>
                  )}
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent className="flex-row flex-wrap justify-center gap-2">
                {scope === "board" &&
                !unassigned &&
                !mine &&
                !triage &&
                !query &&
                !planningFilter &&
                !workflowId ? (
                  bots.length > 0 ? (
                    <>
                      <Button onClick={() => setSelectedId("new")}>
                        <Plus data-icon="inline-start" aria-hidden="true" />
                        <Trans>新建任务</Trans>
                      </Button>
                      <AskBotButton
                        bots={bots.filter((bot) => bot.conversationMode !== "private")}
                        prompt={t`Create a task on the Tasks board for `}
                      />
                    </>
                  ) : botsQuery.isSuccess ? (
                    <Link to="/app/new" className={buttonVariants()}>
                      <Trans>创建智能体</Trans>
                    </Link>
                  ) : null
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const next = new URLSearchParams(params);
                      next.delete("tickets");
                      next.delete("owner");
                      next.delete("unassigned");
                      next.delete("triage");
                      next.delete("q");
                      next.delete("project");
                      next.delete("sprint");
                      next.delete("workflow");
                      next.delete("stage");
                      next.delete("field");
                      next.delete("type");
                      setSelectedId(null);
                      setParams(next, { replace: true });
                    }}
                  >
                    <Trans>显示全部任务</Trans>
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          </div>
        ) : null}
      </main>
      {showWorkflowSettings ? (
        <TicketWorkflowSettings onClose={() => setShowWorkflowSettings(false)} />
      ) : null}
      {showPlanning ? (
        <TicketPlanning
          onClose={() => setShowPlanning(false)}
          onFilter={(plan) => {
            const next = new URLSearchParams(params);
            next.delete("project");
            next.delete("sprint");
            next.set(plan.kind, plan.id);
            setSelectedId(null);
            setParams(next, { replace: true });
            setShowPlanning(false);
          }}
        />
      ) : null}
      {showImport ? <ImportTicketsDialog onClose={() => setShowImport(false)} /> : null}
      {showViews ? (
        <BoardViewsDialog
          filters={{
            ...listInput,
            layout: view,
            ...(table && customColumns ? { columns } : {}),
            ...(groupByField ? { groupByField: groupByField.key } : {}),
          }}
          onClose={() => setShowViews(false)}
          onApply={({
            layout,
            scope,
            assignee,
            q,
            projectId,
            sprintId,
            triage,
            workflowId,
            stageKey,
            field,
            columns,
            groupByField: nextGroupByField,
          }) => {
            const next = new URLSearchParams();
            if (scope && scope !== "board") next.set("tickets", scope);
            if (layout === "table") next.set("view", layout);
            if (assignee) next.set("owner", assignee);
            if (triage) next.set("triage", triage);
            if (workflowId) next.set("type", workflowId);
            if (stageKey) next.set("stage", stageKey);
            if (field) next.set("field", JSON.stringify(field));
            if (nextGroupByField && layout !== "table") next.set("group", nextGroupByField);
            replaceColumns(next, columns);
            setFieldKey(null);
            setFieldDraft(undefined);
            if (q) next.set("q", q);
            if (projectId) next.set("project", projectId);
            if (sprintId) next.set("sprint", sprintId);
            setSearchDraft(null);
            setSelectedId(null);
            setParams(next, { replace: true });
            setShowViews(false);
          }}
        />
      ) : null}
      {creating || selected ? (
        <TicketDialog
          key={selectedId}
          ticket={selected ?? null}
          changing={change.pending}
          onChange={change.run}
          bots={bots}
          groups={groups}
          onOpen={setSelectedId}
          onClose={() => {
            setSelectedId(null);
            if (!params.has("detail")) return;
            const next = new URLSearchParams(params);
            next.delete("detail");
            setParams(next, { replace: true });
          }}
        />
      ) : null}
    </div>
  );
}

function replaceColumns(next: URLSearchParams, values: BoardTableColumn[] | undefined) {
  next.delete("columns");
  next.delete("column");
  if (values?.length === 0) next.set("columns", "title");
  else for (const column of values ?? []) next.append("column", column);
}

function parseFieldFilter(value: string | null) {
  if (!value) return undefined;
  try {
    return ListTicketsInputSchema.shape.field.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}
