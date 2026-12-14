import { Trans, useLingui } from "@lingui/react/macro";
import type { SaveTicketPlanInput, TicketPlan, TicketPlanState } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Checkbox,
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
} from "@rakazo/ui-web";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  Archive,
  CalendarRange,
  ExternalLink,
  FolderKanban,
  Link2,
  Pencil,
  Plus,
  Unlink,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { MarkdownContent } from "../../components/MarkdownContent";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { TicketDialog } from "./tickets/TicketDialog";
import { useTicketPriorityLabels } from "./tickets/ticket-priority";
import { useTicketStatusLabels } from "./tickets/ticket-status";
import { useTicketChange } from "./tickets/use-ticket-change";

type StateFilter = "all" | TicketPlanState | "archived";

export function ProjectsPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const statuses = useTicketStatusLabels();
  const priorities = useTicketPriorityLabels();
  const formId = useId();

  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SaveTicketPlanInput | null>(null);
  const [spaceDraft, setSpaceDraft] = useState<Set<string>>(new Set());
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);
  const [linkingExisting, setLinkingExisting] = useState(false);

  const plansQuery = useQuery(queries.boards.plans.queryOptions());
  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const allSpaceTicketsQuery = useQuery({
    ...queries.tickets.list.queryOptions({ input: {} }),
    enabled: linkingExisting,
  });

  const projects = useMemo(
    () => (plansQuery.data ?? []).filter((plan) => plan.kind === "project"),
    [plansQuery.data],
  );

  const filtered = useMemo(() => {
    return projects.filter((project) => {
      if (stateFilter === "archived") return Boolean(project.archivedAt);
      if (project.archivedAt) return false;
      if (stateFilter === "all") return true;
      return project.state === stateFilter;
    });
  }, [projects, stateFilter]);

  const activeProject =
    filtered.find((item) => item.id === selectedProjectId) ??
    filtered.find((item) => item.state === "active") ??
    filtered[0] ??
    null;

  const listInput = activeProject ? { projectId: activeProject.id } : undefined;
  const ticketsQuery = useQuery(
    queries.tickets.list.queryOptions({
      input: listInput ?? skipToken,
    }),
  );
  const change = useTicketChange("board", listInput ?? {});

  const save = useSave({
    save: async (input: SaveTicketPlanInput, rpc) => {
      const saved = await rpc.boards.savePlan(input);
      if (spaceDraft.size > 0) {
        await rpc.boards.saveProjectSpaces({ projectId: saved.id, spaceIds: [...spaceDraft] });
      }
      return saved;
    },
    stale: [queries.boards.plans.key()],
    failed: t`保存专项失败`,
    onSaved: (saved) => {
      setDraft(null);
      setSelectedProjectId(saved.id);
    },
  });

  const bindTicket = useSave({
    save: (input: { id: string; planId: string | null }, rpc) =>
      rpc.boards.assignPlan({ id: input.id, kind: "project", planId: input.planId }),
    stale: [queries.tickets.list.key(), queries.boards.plans.key()],
    failed: t`更新专项任务关联失败`,
  });

  const stateLabels: Record<TicketPlanState, string> = {
    planned: t`计划中`,
    active: t`进行中`,
    completed: t`已完成`,
    canceled: t`已取消`,
  };

  function openEditor(plan?: TicketPlan) {
    if (plan) {
      setDraft({
        id: plan.id,
        kind: "project",
        name: plan.name,
        description: plan.description,
        state: plan.state,
        startsOn: plan.startsOn,
        endsOn: plan.endsOn,
      });
      setSpaceDraft(new Set(plan.spaces.map((item) => item.spaceId)));
    } else {
      setDraft({
        kind: "project",
        name: "",
        description: null,
        state: "planned",
        startsOn: null,
        endsOn: null,
      });
      const currentId = spacesQuery.data?.current?.id;
      setSpaceDraft(currentId ? new Set([currentId]) : new Set());
    }
  }

  const invalidRange = Boolean(draft?.startsOn && draft.endsOn && draft.endsOn < draft.startsOn);
  const projectTickets = ticketsQuery.data?.tickets ?? [];
  const candidateTickets = (allSpaceTicketsQuery.data?.tickets ?? []).filter(
    (ticket) => ticket.projectId !== activeProject?.id,
  );
  const statusBreakdown = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ticket of projectTickets) {
      const label = statuses[ticket.status] ?? ticket.status;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [projectTickets, statuses]);
  const ownerBreakdown = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ticket of projectTickets) {
      const ownerName =
        botsQuery.data?.find((b) => b.id === ticket.assigneeBotId)?.name ??
        groupsQuery.data?.find((g) => g.id === ticket.assigneeGroupId)?.name ??
        t`未指派`;
      counts.set(ownerName, (counts.get(ownerName) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [projectTickets, botsQuery.data, groupsQuery.data, t]);
  const selectedTicket =
    openTicketId && openTicketId !== "new"
      ? (projectTickets.find((item) => item.id === openTicketId) ?? null)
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
          <FolderKanban className="size-4 text-primary" />
          <SectionHeading as="h1" variant="heading" className="text-body font-semibold">
            <Trans>专项</Trans>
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
        <div className="ml-auto">
          <Button size="sm" onClick={() => openEditor()}>
            <Plus className="size-4" />
            <Trans>新建专项</Trans>
          </Button>
        </div>
      </header>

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
                <Trans>当前筛选下暂无专项</Trans>
              </p>
              <Button size="sm" variant="secondary" className="mt-3" onClick={() => openEditor()}>
                <Trans>创建第一个专项</Trans>
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((project) => {
                const pct =
                  project.tickets > 0 ? Math.round((project.completed / project.tickets) * 100) : 0;
                const isSelected = activeProject?.id === project.id;
                return (
                  <button
                    key={project.id}
                    type="button"
                    className="rk-surface-card flex w-full flex-col gap-2 p-3 text-left"
                    data-selected={isSelected || undefined}
                    onClick={() => setSelectedProjectId(project.id)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-body-sm font-semibold">{project.name}</span>
                      <Badge variant={project.state === "active" ? "default" : "secondary"}>
                        {project.archivedAt ? t`已归档` : stateLabels[project.state]}
                      </Badge>
                    </div>
                    {project.description ? (
                      <p className="line-clamp-2 text-caption text-muted-foreground">
                        {project.description}
                      </p>
                    ) : null}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-caption text-muted-foreground">
                        <span>
                          {project.completed}/{project.tickets} <Trans>已完成</Trans>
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
          {activeProject ? (
            <div className="mx-auto max-w-4xl space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <SectionHeading as="h2">{activeProject.name}</SectionHeading>
                    <Badge variant={activeProject.state === "active" ? "default" : "secondary"}>
                      {activeProject.archivedAt ? t`已归档` : stateLabels[activeProject.state]}
                    </Badge>
                  </div>
                  {activeProject.description ? (
                    <MarkdownContent
                      text={activeProject.description}
                      className="text-muted-foreground"
                    />
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
                    {activeProject.startsOn || activeProject.endsOn ? (
                      <span className="inline-flex items-center gap-1">
                        <CalendarRange className="size-3.5" />
                        {activeProject.startsOn ?? "—"} ~ {activeProject.endsOn ?? "—"}
                      </span>
                    ) : null}
                    {activeProject.spaces.map((space) => (
                      <span
                        key={space.spaceId}
                        className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-caption"
                      >
                        <span>{space.name}</span>
                        <span className="tabular-nums text-muted-foreground">{space.tickets}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/app/board?project=${encodeURIComponent(activeProject.id)}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-caption font-medium text-foreground hover:bg-accent"
                  >
                    <ExternalLink className="size-3.5" />
                    <Trans>在看板查看</Trans>
                  </Link>
                  <Button size="sm" variant="secondary" onClick={() => openEditor(activeProject)}>
                    <Pencil className="size-3.5" />
                    <Trans>编辑</Trans>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={save.pending}
                    onClick={() =>
                      save.run({
                        id: activeProject.id,
                        kind: "project",
                        name: activeProject.name,
                        description: activeProject.description,
                        state: activeProject.state,
                        startsOn: activeProject.startsOn,
                        endsOn: activeProject.endsOn,
                        archived: !activeProject.archivedAt,
                      })
                    }
                  >
                    <Archive className="size-3.5" />
                    {activeProject.archivedAt ? <Trans>恢复</Trans> : <Trans>归档</Trans>}
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="rk-surface-card p-3.5">
                  <p className="text-caption text-muted-foreground">
                    <Trans>已完成任务</Trans>
                  </p>
                  <p className="mt-1 text-heading2 font-semibold">{activeProject.completed}</p>
                </div>
                <div className="rk-surface-card p-3.5">
                  <p className="text-caption text-muted-foreground">
                    <Trans>任务总数</Trans>
                  </p>
                  <p className="mt-1 text-heading2 font-semibold">{activeProject.tickets}</p>
                </div>
                <div className="rk-surface-card p-3.5">
                  <p className="text-caption text-muted-foreground">
                    <Trans>关联空间</Trans>
                  </p>
                  <p className="mt-1 text-heading2 font-semibold">
                    {activeProject.spaces.length || 1}
                  </p>
                </div>
              </div>

              {projectTickets.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rk-surface-card space-y-2.5 p-4">
                    <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                      <Trans>按状态分布</Trans>
                    </p>
                    {statusBreakdown.map(([label, count]) => {
                      const share = Math.round((count / projectTickets.length) * 100);
                      return (
                        <div key={label} className="space-y-1">
                          <div className="flex justify-between text-caption">
                            <span>{label}</span>
                            <span className="text-muted-foreground">
                              {count} ({share}%)
                            </span>
                          </div>
                          <div className="rk-progress-track">
                            <div className="rk-progress-fill" style={{ width: `${share}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="rk-surface-card space-y-2.5 p-4">
                    <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                      <Trans>按执行者分布</Trans>
                    </p>
                    {ownerBreakdown.map(([label, count]) => {
                      const share = Math.round((count / projectTickets.length) * 100);
                      return (
                        <div key={label} className="space-y-1">
                          <div className="flex justify-between text-caption">
                            <span className="truncate">{label}</span>
                            <span className="text-muted-foreground">
                              {count} ({share}%)
                            </span>
                          </div>
                          <div className="rk-progress-track">
                            <div className="rk-progress-fill" style={{ width: `${share}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SectionHeading as="h3">
                    <Trans>专项任务</Trans> ({projectTickets.length})
                  </SectionHeading>
                  <Button size="sm" variant="secondary" onClick={() => setLinkingExisting(true)}>
                    <Link2 className="size-3.5" />
                    <Trans>关联已有任务</Trans>
                  </Button>
                </div>
                {ticketsQuery.isPending ? (
                  <Spinner />
                ) : projectTickets.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-body-sm text-muted-foreground">
                    <Trans>该专项暂未关联任务，可在任务详情中选择此专项。</Trans>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border">
                    {projectTickets.map((ticket) => {
                      const ownerName =
                        botsQuery.data?.find((b) => b.id === ticket.assigneeBotId)?.name ??
                        groupsQuery.data?.find((g) => g.id === ticket.assigneeGroupId)?.name ??
                        t`未指派`;
                      return (
                        <div key={ticket.id} className="rk-list-row">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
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
                              <Badge variant="outline">{priorities[ticket.priority]}</Badge>
                            ) : null}
                            <span className="shrink-0 text-caption text-muted-foreground">
                              {ownerName}
                            </span>
                          </button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            title={t`移出专项`}
                            aria-label={t`移出专项`}
                            disabled={bindTicket.pending}
                            onClick={() => bindTicket.run({ id: ticket.id, planId: null })}
                          >
                            <Unlink className="size-3.5 text-muted-foreground" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-body-sm text-muted-foreground">
              <Trans>选择或新建一个专项以查看进度和跨空间任务</Trans>
            </div>
          )}
        </main>
      </div>

      {draft ? (
        <Dialog open onOpenChange={(open) => !open && !save.pending && setDraft(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {draft.id ? <Trans>编辑专项</Trans> : <Trans>新建专项</Trans>}
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (draft.name.trim() && !invalidRange) save.run(draft);
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-name`}>
                  <Trans>专项名称</Trans>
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
                  <Trans>专项说明</Trans>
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
              {spacesQuery.data?.spaces.length ? (
                <Field>
                  <FieldLabel>
                    <Trans>关联空间</Trans>
                  </FieldLabel>
                  <div className="mt-1.5 space-y-2">
                    {spacesQuery.data.spaces.map((space) => (
                      <Field orientation="horizontal" key={space.id} className="w-auto gap-2">
                        <Checkbox
                          id={`${formId}-space-${space.id}`}
                          checked={spaceDraft.has(space.id)}
                          onCheckedChange={(checked) => {
                            const next = new Set(spaceDraft);
                            if (checked) next.add(space.id);
                            else next.delete(space.id);
                            setSpaceDraft(next);
                          }}
                        />
                        <FieldLabel htmlFor={`${formId}-space-${space.id}`} className="font-normal">
                          {space.name}
                        </FieldLabel>
                      </Field>
                    ))}
                  </div>
                </Field>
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

      {linkingExisting && activeProject ? (
        <Dialog open onOpenChange={(open) => !open && setLinkingExisting(false)}>
          <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle className="pr-8">
                <Trans>关联已有任务到「{activeProject.name}」</Trans>
              </DialogTitle>
            </DialogHeader>
            {allSpaceTicketsQuery.isPending ? (
              <Spinner />
            ) : candidateTickets.length === 0 ? (
              <p className="py-6 text-center text-body-sm text-muted-foreground">
                <Trans>当前空间没有更多可关联的未绑定任务。</Trans>
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {candidateTickets.map((ticket) => (
                  <div
                    key={ticket.id}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <span className="mr-2 font-mono text-caption text-muted-foreground">
                        {ticket.ref}
                      </span>
                      <span className="text-body-sm font-medium">{ticket.title}</span>
                    </div>
                    <Button
                      className="shrink-0"
                      size="sm"
                      variant="secondary"
                      disabled={bindTicket.pending}
                      onClick={() => bindTicket.run({ id: ticket.id, planId: activeProject.id })}
                    >
                      <Trans>关联</Trans>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
