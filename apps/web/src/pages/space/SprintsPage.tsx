import { Trans, useLingui } from "@lingui/react/macro";
import type { SaveTicketPlanInput, TicketPlan, TicketPlanState } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  Archive,
  CalendarRange,
  ExternalLink,
  IterationCcw,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { MarkdownContent } from "../../components/MarkdownContent";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { SprintAvailabilityNotice, useSprintAvailability } from "./sprints/SprintAvailability";
import { TicketDialog } from "./tickets/TicketDialog";
import { SprintBurnupChart } from "./tickets/TicketPlans";
import { useTicketPriorityLabels } from "./tickets/ticket-priority";
import { useTicketStatusLabels } from "./tickets/ticket-status";
import { useTicketChange } from "./tickets/use-ticket-change";

type StateFilter = "all" | TicketPlanState | "archived";

export function SprintsPage() {
  const availability = useSprintAvailability();
  return <SpaceSprints key={availability.spaceId} availability={availability} />;
}

function SpaceSprints({
  availability,
}: {
  availability: ReturnType<typeof useSprintAvailability>;
}) {
  const { canWrite, settings: taskSettingsQuery } = availability;
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const formId = useId();

  const [filter, setStateFilter] = useState<StateFilter | null>(null);
  const [selectedSprintId, setSelectedSprintId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SaveTicketPlanInput | null>(null);
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);

  const plansQuery = useQuery(queries.boards.plans.queryOptions());
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const activeSpaceId = availability.spaceId ?? spacesQuery.data?.current?.id;
  const sprints = useMemo(
    () => (plansQuery.data ?? []).filter((plan) => plan.kind === "sprint"),
    [plansQuery.data],
  );

  const stateFilter =
    filter ?? (sprints.length && sprints.every((plan) => plan.archivedAt) ? "archived" : "all");
  const filtered = useMemo(() => {
    return sprints.filter((sprint) => {
      if (stateFilter === "archived") return Boolean(sprint.archivedAt);
      if (sprint.archivedAt) return false;
      if (stateFilter === "all") return true;
      return sprint.state === stateFilter;
    });
  }, [sprints, stateFilter]);

  const activeSprint =
    filtered.find((item) => item.id === selectedSprintId) ??
    filtered.find((item) => item.state === "active") ??
    filtered[0] ??
    null;

  const listInput = activeSprint ? { sprintId: activeSprint.id } : undefined;
  const ticketsQuery = useQuery(
    queries.tickets.list.queryOptions({
      input: listInput ?? skipToken,
    }),
  );
  const change = useTicketChange("board", listInput ?? {});

  const save = useSave({
    save: (input: SaveTicketPlanInput, rpc) => rpc.boards.savePlan(input),
    stale: [queries.boards.plans.key()],
    failed: t`保存迭代失败`,
    onSaved: (saved) => {
      setDraft(null);
      setSelectedSprintId(saved.id);
    },
  });

  const reconcile = useSave({
    save: (_input, rpc) => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      return rpc.boards.sprints.reconcile({ timeZone });
    },
    stale: [queries.boards.plans.key(), queries.tickets.list.key()],
    failed: t`同步迭代失败`,
    onSaved: (result) => {
      if (!result.enabled) return;
      if (result.activeSprintId) setSelectedSprintId(result.activeSprintId);
      const rolledOverCount = result.rolledOver.length;
      const createdCount = result.createdSprintIds.length;
      if (rolledOverCount > 0 || createdCount > 0 || result.completedSprintIds.length > 0) {
        toast.success(
          t`迭代已同步：顺延 ${rolledOverCount} 个未完成任务，新建 ${createdCount} 个迭代`,
        );
      } else {
        toast.success(t`迭代状态已是最新`);
      }
    },
  });

  const stateLabels: Record<TicketPlanState, string> = {
    planned: t`计划中`,
    active: t`进行中`,
    completed: t`已完成`,
    canceled: t`已取消`,
  };

  function openEditor(plan?: TicketPlan) {
    if (!canWrite) return;
    if (plan) {
      setDraft({
        id: plan.id,
        kind: "sprint",
        name: plan.name,
        description: plan.description,
        state: plan.state,
        startsOn: plan.startsOn,
        endsOn: plan.endsOn,
      });
    } else {
      const today = new Date().toISOString().slice(0, 10);
      const twoWeeks = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      setDraft({
        kind: "sprint",
        name: "",
        description: null,
        state: "planned",
        startsOn: today,
        endsOn: twoWeeks,
      });
    }
  }

  const invalidRange = Boolean(draft?.startsOn && draft.endsOn && draft.endsOn < draft.startsOn);
  const sprintTickets = ticketsQuery.data?.tickets ?? [];
  const selectedTicket =
    openTicketId && openTicketId !== "new"
      ? (sprintTickets.find((item) => item.id === openTicketId) ?? null)
      : null;

  const filterTabs: Array<{ value: StateFilter; label: string }> = [
    { value: "all", label: t`全部` },
    { value: "active", label: t`进行中` },
    { value: "planned", label: t`计划中` },
    { value: "completed", label: t`已完成` },
    { value: "archived", label: t`已归档` },
  ];

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header">
        <div className="flex items-center gap-2">
          <IterationCcw className="size-4 text-primary" />
          <SectionHeading as="h1">
            <Trans>迭代</Trans>
          </SectionHeading>
        </div>
        <div className="rk-pill-group">
          {filterTabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className="rk-pill"
              data-active={stateFilter === tab.value || undefined}
              onClick={() => setStateFilter(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {canWrite && taskSettingsQuery.data ? (
            <Badge variant="outline" className="hidden sm:inline-flex">
              {taskSettingsQuery.data.sprintMode === "auto"
                ? t`每 ${taskSettingsQuery.data.sprintLengthDays} 天一个周期`
                : t`手动迭代模式`}
            </Badge>
          ) : null}
          {activeSpaceId ? (
            <Link
              to={`/app/board/settings/spaces/${encodeURIComponent(activeSpaceId)}/general`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-caption font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Settings2 className="size-3.5" />
              <Trans>迭代配置</Trans>
            </Link>
          ) : null}
          {canWrite ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={reconcile.pending}
              onClick={() => reconcile.run()}
            >
              <RefreshCw className={`size-3.5 ${reconcile.pending ? "animate-spin" : ""}`} />
              <Trans>同步顺延</Trans>
            </Button>
          ) : null}
          {canWrite ? (
            <Button size="sm" onClick={() => openEditor()}>
              <Plus className="size-4" />
              <Trans>新建迭代</Trans>
            </Button>
          ) : null}
        </div>
      </header>

      {!canWrite ? (
        <div className="mx-4 mt-3">
          <SprintAvailabilityNotice availability={availability} />
        </div>
      ) : null}
      {plansQuery.error ? (
        <Notice tone="error" className="mx-4 mt-3">
          {errorText(plansQuery.error)}
        </Notice>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-[340px_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
        <aside className="max-h-52 min-h-0 overflow-y-auto p-3 lg:max-h-none">
          {plansQuery.isPending ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
              <p>
                <Trans>当前筛选下暂无迭代</Trans>
              </p>
              {canWrite ? (
                <Button size="sm" variant="secondary" className="mt-3" onClick={() => openEditor()}>
                  <Trans>创建第一个迭代</Trans>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((sprint) => {
                const pct =
                  sprint.tickets > 0 ? Math.round((sprint.completed / sprint.tickets) * 100) : 0;
                const isSelected = activeSprint?.id === sprint.id;
                return (
                  <button
                    key={sprint.id}
                    type="button"
                    className="rk-surface-card flex w-full flex-col gap-2 p-3 text-left"
                    data-selected={isSelected || undefined}
                    onClick={() => setSelectedSprintId(sprint.id)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-body-sm font-semibold">{sprint.name}</span>
                      <Badge variant={sprint.state === "active" ? "default" : "secondary"}>
                        {sprint.archivedAt ? t`已归档` : stateLabels[sprint.state]}
                      </Badge>
                    </div>
                    {sprint.startsOn || sprint.endsOn ? (
                      <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
                        <CalendarRange className="size-3.5 shrink-0" />
                        <span>
                          {sprint.startsOn ?? "—"} ~ {sprint.endsOn ?? "—"}
                        </span>
                      </div>
                    ) : null}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-caption text-muted-foreground">
                        <span>
                          {sprint.completed}/{sprint.tickets} <Trans>已完成</Trans>
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="rk-progress-track">
                        <div className="rk-progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <main className="min-h-0 overflow-y-auto p-5">
          {activeSprint ? (
            <div className="mx-auto max-w-4xl space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SectionHeading as="h2">{activeSprint.name}</SectionHeading>
                    <Badge variant={activeSprint.state === "active" ? "default" : "secondary"}>
                      {activeSprint.archivedAt ? t`已归档` : stateLabels[activeSprint.state]}
                    </Badge>
                  </div>
                  {activeSprint.description ? (
                    <MarkdownContent
                      text={activeSprint.description}
                      className="text-muted-foreground"
                    />
                  ) : null}
                  <p className="text-caption text-muted-foreground">
                    {activeSprint.startsOn ?? "—"} ~ {activeSprint.endsOn ?? "—"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/app/board?sprint=${encodeURIComponent(activeSprint.id)}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-caption font-medium text-foreground hover:bg-accent"
                  >
                    <ExternalLink className="size-3.5" />
                    <Trans>在看板查看</Trans>
                  </Link>
                  {canWrite ? (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => openEditor(activeSprint)}
                      >
                        <Pencil className="size-3.5" />
                        <Trans>编辑</Trans>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={save.pending}
                        onClick={() =>
                          save.run({
                            id: activeSprint.id,
                            kind: "sprint",
                            name: activeSprint.name,
                            description: activeSprint.description,
                            state: activeSprint.state,
                            startsOn: activeSprint.startsOn,
                            endsOn: activeSprint.endsOn,
                            archived: !activeSprint.archivedAt,
                          })
                        }
                      >
                        <Archive className="size-3.5" />
                        {activeSprint.archivedAt ? <Trans>恢复</Trans> : <Trans>归档</Trans>}
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>

              <SprintBurnupChart sprintId={activeSprint.id} />

              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <SectionHeading as="h3">
                    <Trans>迭代任务</Trans> ({sprintTickets.length})
                  </SectionHeading>
                </div>
                {ticketsQuery.isPending ? (
                  <Spinner />
                ) : sprintTickets.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                    <Trans>该迭代暂未关联任务，可在任务详情中将任务分配到此迭代。</Trans>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border">
                    {sprintTickets.map((ticket) => {
                      const ownerName =
                        botsQuery.data?.find((b) => b.id === ticket.assigneeBotId)?.name ??
                        groupsQuery.data?.find((g) => g.id === ticket.assigneeGroupId)?.name ??
                        t`未指派`;
                      return (
                        <button
                          key={ticket.id}
                          type="button"
                          className="rk-list-row w-full text-left"
                          onClick={() => setOpenTicketId(ticket.id)}
                        >
                          <span className="shrink-0 font-mono text-caption text-muted-foreground">
                            {ticket.ref}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-body-sm font-medium">
                            {ticket.title}
                          </span>
                          <Badge variant="secondary">{statuses[ticket.status]}</Badge>
                          {ticket.priority !== "normal" ? (
                            <Badge
                              variant="outline"
                              className={
                                ticket.priority === "lowest" ? "text-muted-foreground" : undefined
                              }
                            >
                              {priorities[ticket.priority]}
                            </Badge>
                          ) : null}
                          <span className="shrink-0 text-caption text-muted-foreground">
                            {ownerName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-body-sm text-muted-foreground">
              <Trans>选择迭代以查看燃尽图和任务进度</Trans>
            </div>
          )}
        </main>
      </div>

      {canWrite && draft ? (
        <Dialog open onOpenChange={(open) => !open && !save.pending && setDraft(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {draft.id ? <Trans>编辑迭代</Trans> : <Trans>新建迭代</Trans>}
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (canWrite && draft.name.trim() && !invalidRange) save.run(draft);
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-name`}>
                  <Trans>迭代名称</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-name`}
                  value={draft.name}
                  maxLength={120}
                  required
                  onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-desc`}>
                  <Trans>目标说明</Trans>
                </FieldLabel>
                <Textarea
                  id={`${formId}-desc`}
                  value={draft.description ?? ""}
                  maxLength={4_000}
                  onChange={(event) =>
                    setDraft({ ...draft, description: event.currentTarget.value || null })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-state`}>
                  <Trans>状态</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${formId}-state`}
                  value={draft.state}
                  options={[
                    { value: "planned", label: t`计划中` },
                    { value: "active", label: t`进行中` },
                    { value: "completed", label: t`已完成` },
                    { value: "canceled", label: t`已取消` },
                  ]}
                  onValueChange={(state) => setDraft({ ...draft, state })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor={`${formId}-start`}>
                    <Trans>开始日期</Trans>
                  </FieldLabel>
                  <Input
                    id={`${formId}-start`}
                    type="date"
                    value={draft.startsOn ?? ""}
                    onChange={(event) =>
                      setDraft({ ...draft, startsOn: event.currentTarget.value || null })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${formId}-end`}>
                    <Trans>结束日期</Trans>
                  </FieldLabel>
                  <Input
                    id={`${formId}-end`}
                    type="date"
                    value={draft.endsOn ?? ""}
                    min={draft.startsOn ?? undefined}
                    onChange={(event) =>
                      setDraft({ ...draft, endsOn: event.currentTarget.value || null })
                    }
                  />
                </Field>
              </div>
              {invalidRange ? (
                <Notice tone="error">
                  <Trans>结束日期不能早于开始日期。</Trans>
                </Notice>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={save.pending}
                  onClick={() => setDraft(null)}
                >
                  <Trans>取消</Trans>
                </Button>
                <Button type="submit" disabled={save.pending || invalidRange || !draft.name.trim()}>
                  <Trans>保存</Trans>
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {selectedTicket ? (
        <TicketDialog
          key={selectedTicket.id}
          ticket={selectedTicket}
          changing={change.pending}
          onChange={(input) => change.run(input)}
          bots={botsQuery.data ?? []}
          groups={groupsQuery.data ?? []}
          onClose={() => setOpenTicketId(null)}
          onOpen={setOpenTicketId}
        />
      ) : null}
    </div>
  );
}
