import { Trans, useLingui } from "@lingui/react/macro";
import type { BoardViewFilters, SavedBoardView, TicketListScope } from "@rakazo/contracts";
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
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Globe, Layers, Lock, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type ViewTab = "all" | "shared" | "personal";
type ViewAccess = "personal" | "shared";

function buildBoardUrl(filters: BoardViewFilters): string {
  const next = new URLSearchParams();
  if (filters.scope && filters.scope !== "board") next.set("tickets", filters.scope);
  if (filters.layout === "table") next.set("view", "table");
  if (filters.assignee) next.set("owner", filters.assignee);
  if (filters.triage) next.set("triage", filters.triage);
  if (filters.workflowId) next.set("type", filters.workflowId);
  if (filters.stageKey) next.set("stage", filters.stageKey);
  if (filters.field) next.set("field", JSON.stringify(filters.field));
  if (filters.groupByField && filters.layout !== "table") next.set("group", filters.groupByField);
  if (filters.columns) {
    if (filters.columns.length === 0) next.set("columns", "title");
    else for (const column of filters.columns) next.append("column", column);
  }
  if (filters.q) next.set("q", filters.q);
  if (filters.projectId) next.set("project", filters.projectId);
  if (filters.sprintId) next.set("sprint", filters.sprintId);
  const qs = next.toString();
  return qs ? `/app/board?${qs}` : "/app/board";
}

export function ViewsPage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const formId = useId();

  const [tab, setTab] = useState<ViewTab>("all");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<ViewAccess>("personal");
  const [layout, setLayout] = useState<"kanban" | "table">("kanban");
  const [scope, setScope] = useState<TicketListScope>("board");
  const [assignee, setAssignee] = useState<"" | "me" | "unassigned">("");
  const [keyword, setKeyword] = useState("");
  const [workflowId, setWorkflowId] = useState<string>("");
  const [groupByField, setGroupByField] = useState<string>("");

  const personalQuery = useQuery(queries.boards.views.queryOptions());
  const sharedQuery = useQuery(queries.boards.sharedViews.queryOptions());
  const workflowsQuery = useQuery(queries.boards.workflows.queryOptions());
  const workflows = workflowsQuery.data?.workflows ?? [];
  const selectedWorkflow =
    workflows.find((wf) => wf.id === workflowId) ??
    workflows.find((wf) => wf.isDefault) ??
    workflows[0];
  const groupableFields =
    selectedWorkflow?.fields.filter((f) => f.kind === "select" && f.options?.length) ?? [];
  const canManageShared = sharedQuery.data?.canManage ?? false;

  const stale = [queries.boards.views.key(), queries.boards.sharedViews.key()];

  const save = useSave({
    save: (input: { name: string; access: ViewAccess; filters: BoardViewFilters }, rpc) =>
      input.access === "shared"
        ? rpc.boards.saveSharedView({ name: input.name, filters: input.filters })
        : rpc.boards.saveView({ name: input.name, filters: input.filters }),
    stale,
    failed: t`保存视图失败`,
    onSaved: () => {
      setCreating(false);
      setName("");
      setKeyword("");
      setGroupByField("");
      toast.success(t`已保存视图`);
    },
  });

  const remove = useSave({
    save: ({ id, access }: { id: string; access: ViewAccess }, rpc) =>
      access === "shared" ? rpc.boards.removeSharedView({ id }) : rpc.boards.removeView({ id }),
    stale,
    failed: t`删除视图失败`,
  });

  const personalViews = (personalQuery.data ?? []).map((view) => ({
    ...view,
    access: "personal" as const,
  }));
  const sharedViews = (sharedQuery.data?.views ?? []).map((view) => ({
    ...view,
    access: "shared" as const,
  }));

  const visible =
    tab === "shared"
      ? sharedViews
      : tab === "personal"
        ? personalViews
        : [...sharedViews, ...personalViews];

  function describeFilters(filters: BoardViewFilters): string[] {
    const tags: string[] = [];
    tags.push(filters.layout === "table" ? t`表格视图` : t`看板视图`);
    const wf = filters.workflowId
      ? workflows.find((item) => item.id === filters.workflowId)
      : undefined;
    if (filters.groupByField) {
      const fieldName =
        wf?.fields.find((f) => f.key === filters.groupByField)?.name ?? filters.groupByField;
      tags.push(t`按 ${fieldName} 分列`);
    }
    if (wf) tags.push(wf.name);
    if (filters.scope === "open") tags.push(t`未完成`);
    else if (filters.scope === "archived") tags.push(t`已归档`);
    if (filters.assignee === "me") tags.push(t`指派给我`);
    else if (filters.assignee === "unassigned") tags.push(t`未指派`);
    if (filters.triage === "ready") tags.push(t`待分拣`);
    else if (filters.triage === "snoozed") tags.push(t`稍后分拣`);
    if (filters.columns?.length) tags.push(t`${filters.columns.length} 列`);
    if (filters.q) tags.push(`${t`关键词`}: ${filters.q}`);
    return tags;
  }

  function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const resolvedWorkflowId =
      workflowId || (groupByField ? selectedWorkflow?.id : undefined);
    const filters: BoardViewFilters = {
      layout,
      ...(scope !== "board" ? { scope } : {}),
      ...(assignee ? { assignee } : {}),
      ...(resolvedWorkflowId ? { workflowId: resolvedWorkflowId } : {}),
      ...(layout === "kanban" && groupByField ? { groupByField } : {}),
      ...(keyword.trim() ? { q: keyword.trim() } : {}),
    };
    save.run({
      name: trimmed,
      access: canManageShared ? access : "personal",
      filters,
    });
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header">
        <div className="flex items-center gap-2">
          <Layers className="size-4 text-primary" />
          <SectionHeading as="h1" variant="heading" className="text-body font-semibold">
            <Trans>视图</Trans>
          </SectionHeading>
        </div>
        <div className="rk-pill-group">
          <button
            type="button"
            className="rk-pill"
            data-active={tab === "all" || undefined}
            onClick={() => setTab("all")}
          >
            <Trans>全部</Trans> ({sharedViews.length + personalViews.length})
          </button>
          <button
            type="button"
            className="rk-pill"
            data-active={tab === "shared" || undefined}
            onClick={() => setTab("shared")}
          >
            <Trans>共享视图</Trans> ({sharedViews.length})
          </button>
          <button
            type="button"
            className="rk-pill"
            data-active={tab === "personal" || undefined}
            onClick={() => setTab("personal")}
          >
            <Trans>个人视图</Trans> ({personalViews.length})
          </button>
        </div>
        <div className="ml-auto">
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            <Trans>新建视图</Trans>
          </Button>
        </div>
      </header>

      {personalQuery.error || sharedQuery.error ? (
        <Notice tone="error" className="mx-4 mt-3">
          {errorText(personalQuery.error ?? sharedQuery.error)}
        </Notice>
      ) : null}

      <main className="min-h-0 flex-1 overflow-y-auto p-5">
        {personalQuery.isPending || sharedQuery.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : visible.length === 0 ? (
          <div className="mx-auto my-8 max-w-md rounded-xl border border-dashed p-8 text-center">
            <p className="text-body font-medium">
              <Trans>暂无保存的视图</Trans>
            </p>
            <p className="mt-1.5 text-body-sm text-muted-foreground">
              <Trans>将常用筛选组合保存为个人或空间共享视图，随时一键切换到对应任务列表。</Trans>
            </p>
            <Button size="sm" className="mt-4" onClick={() => setCreating(true)}>
              <Plus className="size-4" />
              <Trans>创建视图</Trans>
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visible.map((view: SavedBoardView & { access: ViewAccess }) => {
              const tags = describeFilters(view.filters);
              const canDelete = view.access === "personal" || canManageShared;
              return (
                <div
                  key={`${view.access}-${view.id}`}
                  className="rk-surface-card flex flex-col justify-between gap-3 p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <SectionHeading
                        as="h2"
                        variant="label"
                        className="line-clamp-2 min-w-0 text-body-sm font-semibold leading-snug text-foreground"
                      >
                        {view.name}
                      </SectionHeading>
                      <Badge variant="secondary" className="shrink-0">
                        {view.access === "shared" ? (
                          <>
                            <Globe className="mr-1 size-3" />
                            <Trans>共享</Trans>
                          </>
                        ) : (
                          <>
                            <Lock className="mr-1 size-3" />
                            <Trans>个人</Trans>
                          </>
                        )}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t pt-2.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => navigate(buildBoardUrl(view.filters))}
                    >
                      <ExternalLink className="size-3.5" />
                      <Trans>打开视图</Trans>
                    </Button>
                    {canDelete ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t`删除视图`}
                        disabled={remove.pending}
                        onClick={() => remove.run({ id: view.id, access: view.access })}
                      >
                        <Trash2 className="size-3.5 text-muted-foreground" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {creating ? (
        <Dialog open onOpenChange={(open) => !open && !save.pending && setCreating(false)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <Trans>新建自定义视图</Trans>
              </DialogTitle>
            </DialogHeader>
            <form className="space-y-4" onSubmit={handleCreate}>
              <Field>
                <FieldLabel htmlFor={`${formId}-name`}>
                  <Trans>视图名称</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-name`}
                  value={name}
                  maxLength={80}
                  required
                  placeholder={t`例如：本周待办高优任务`}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor={`${formId}-layout`}>
                    <Trans>展现形式</Trans>
                  </FieldLabel>
                  <OptionSelect
                    id={`${formId}-layout`}
                    value={layout}
                    options={[
                      { value: "kanban", label: t`看板` },
                      { value: "table", label: t`表格` },
                    ]}
                    onValueChange={(next) => {
                      setLayout(next);
                      if (next === "table") setGroupByField("");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${formId}-scope`}>
                    <Trans>任务范围</Trans>
                  </FieldLabel>
                  <OptionSelect<TicketListScope>
                    id={`${formId}-scope`}
                    value={scope}
                    options={[
                      { value: "board", label: t`全部任务` },
                      { value: "open", label: t`仅未完成` },
                      { value: "archived", label: t`已归档` },
                    ]}
                    onValueChange={setScope}
                  />
                </Field>
              </div>
              {workflows.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${formId}-workflow`}>
                      <Trans>任务类型 / 流程</Trans>
                    </FieldLabel>
                    <OptionSelect
                      id={`${formId}-workflow`}
                      value={workflowId}
                      options={[
                        { value: "", label: t`任意类型` },
                        ...workflows.map((wf) => ({ value: wf.id, label: wf.name })),
                      ]}
                      onValueChange={(next) => {
                        setWorkflowId(next);
                        setGroupByField("");
                      }}
                    />
                  </Field>
                  {layout === "kanban" && groupableFields.length > 0 ? (
                    <Field>
                      <FieldLabel htmlFor={`${formId}-group`}>
                        <Trans>分列维度</Trans>
                      </FieldLabel>
                      <OptionSelect
                        id={`${formId}-group`}
                        value={groupByField}
                        options={[
                          { value: "", label: t`按状态 / 阶段分列` },
                          ...groupableFields.map((field) => ({
                            value: field.key,
                            label: t`按 ${field.name} 分列`,
                          })),
                        ]}
                        onValueChange={setGroupByField}
                      />
                    </Field>
                  ) : null}
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor={`${formId}-owner`}>
                    <Trans>负责人筛选</Trans>
                  </FieldLabel>
                  <OptionSelect<"" | "me" | "unassigned">
                    id={`${formId}-owner`}
                    value={assignee}
                    options={[
                      { value: "", label: t`任意负责人` },
                      { value: "me", label: t`指派给我` },
                      { value: "unassigned", label: t`未指派` },
                    ]}
                    onValueChange={setAssignee}
                  />
                </Field>
                {canManageShared ? (
                  <Field>
                    <FieldLabel htmlFor={`${formId}-access`}>
                      <Trans>可见范围</Trans>
                    </FieldLabel>
                    <OptionSelect<ViewAccess>
                      id={`${formId}-access`}
                      value={access}
                      options={[
                        { value: "personal", label: t`仅自己可见` },
                        { value: "shared", label: t`空间成员共享` },
                      ]}
                      onValueChange={setAccess}
                    />
                  </Field>
                ) : null}
              </div>
              <Field>
                <FieldLabel htmlFor={`${formId}-q`}>
                  <Trans>搜索关键词（可选）</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-q`}
                  value={keyword}
                  maxLength={120}
                  placeholder={t`匹配任务标题或编号`}
                  onChange={(event) => setKeyword(event.currentTarget.value)}
                />
              </Field>
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={save.pending}
                  onClick={() => setCreating(false)}
                >
                  <Trans>取消</Trans>
                </Button>
                <Button type="submit" disabled={save.pending || !name.trim()}>
                  <Trans>保存视图</Trans>
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
