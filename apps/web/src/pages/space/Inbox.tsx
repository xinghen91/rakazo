import { Trans, useLingui } from "@lingui/react/macro";
import type { InboxItem } from "@rakazo/contracts";
import { Badge, Button, Input, Spinner, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  ArchiveRestore,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  InboxIcon,
  MailOpen,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MarkdownContent } from "../../components/MarkdownContent";
import { Notice } from "../../components/Notice";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { InboxDiagnosticsBanner } from "./InboxDiagnosticsBanner";

type Filter = "all" | "unread" | "snoozed" | "cleared";
const FILTERS: Filter[] = ["all", "unread", "snoozed", "cleared"];

const TYPE_LABEL = {
  comment_created: "新评论",
  comment_mentioned: "有人提到了你",
  agent_blocked: "Agent 执行受阻",
  automation_failed: "自动化运行失败",
  automation_cancelled: "自动化已取消",
  status_changed: "任务状态变更",
} as const;

function label(type: InboxItem["type"]) {
  return TYPE_LABEL[type];
}

export function InboxPage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const [params, setParams] = useSearchParams();
  const raw = params.get("filter");
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";
  const [importanceFilter, setImportanceFilter] = useState<"all" | "important" | "other">("all");
  const [search, setSearch] = useState("");
  const selectedId = params.get("item");

  const items = useQuery({
    ...queries.inbox.list.queryOptions({ input: { filter } }),
    refetchOnWindowFocus: "always",
  });
  const stats = useQuery({
    ...queries.inbox.stats.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const save = useSave({
    save: async (
      input: {
        action: "read" | "unread" | "clear" | "restore" | "snooze" | "readAll";
        id?: string;
      },
      rpc,
    ) => {
      if (input.action === "read" && input.id) return rpc.inbox.read({ id: input.id });
      if (input.action === "unread" && input.id) return rpc.inbox.unread({ id: input.id });
      if (input.action === "clear" && input.id) return rpc.inbox.clear({ id: input.id });
      if (input.action === "restore" && input.id) return rpc.inbox.restore({ id: input.id });
      if (input.action === "snooze" && input.id) {
        return rpc.inbox.snooze({
          id: input.id,
          until: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      return rpc.inbox.readAll();
    },
    stale: [queries.inbox.list.key(), queries.inbox.stats.key()],
    failed: t`Could not update the notification`,
  });

  function act(
    action: "read" | "unread" | "clear" | "restore" | "snooze" | "readAll",
    id?: string,
  ) {
    save.run({ action, ...(id ? { id } : {}) });
  }

  function openTicket(item: InboxItem) {
    if (item.subjectType !== "ticket" || !item.subjectId) return;
    const destination = `/app/board?detail=${encodeURIComponent(item.subjectId)}`;
    if (selectedSpaceId() === item.spaceId) navigate(destination);
    else if (selectSpace(item.spaceId)) window.location.assign(destination);
    else toast.error(t`Could not switch spaces`);
  }

  function selectItem(item: InboxItem) {
    const next = new URLSearchParams(params);
    next.set("item", item.id);
    setParams(next, { replace: true });
    if (!item.read) act("read", item.id);
  }

  function closeDetail() {
    const next = new URLSearchParams(params);
    next.delete("item");
    setParams(next, { replace: true });
  }

  const setFilter = (value: Filter) => {
    const next = new URLSearchParams(params);
    if (value === "all") next.delete("filter");
    else next.set("filter", value);
    setParams(next, { replace: true });
  };

  const allRows = items.data?.items ?? [];
  const needle = search.trim().toLowerCase();
  const rows = allRows.filter((item) => {
    const isImportant =
      item.importance === "error" ||
      item.importance === "warning" ||
      item.type === "comment_mentioned" ||
      item.type === "agent_blocked";
    if (importanceFilter === "important" && !isImportant) return false;
    if (importanceFilter === "other" && isImportant) return false;
    if (!needle) return true;
    return (
      item.title.toLowerCase().includes(needle) || (item.body ?? "").toLowerCase().includes(needle)
    );
  });
  const selected = selectedId ? (allRows.find((item) => item.id === selectedId) ?? null) : null;
  useEffect(() => {
    if (!selectedId || !items.isSuccess) return;
    if (!allRows.some((item) => item.id === selectedId)) closeDetail();
  }, [selectedId, items.isSuccess, allRows]);

  const unreadCount = stats.data?.unread ?? 0;
  const snoozedCount = stats.data?.snoozed ?? 0;
  const clearedCount = stats.data?.cleared ?? 0;
  const isPrimaryTab = filter === "all" || filter === "unread";

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <div className="rk-inbox-tabs">
        <button
          type="button"
          className="rk-inbox-tab"
          data-active={isPrimaryTab || undefined}
          onClick={() => setFilter("all")}
        >
          <InboxIcon className="size-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="text-body-sm font-semibold">
              <Trans>收件箱</Trans>
            </div>
            <div className="text-caption text-muted-foreground">
              {unreadCount} <Trans>条未读</Trans>
            </div>
          </div>
        </button>
        <button
          type="button"
          className="rk-inbox-tab"
          data-active={filter === "snoozed" || undefined}
          onClick={() => setFilter("snoozed")}
        >
          <Clock className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="text-body-sm font-semibold">
              <Trans>稍后</Trans>
            </div>
            <div className="text-caption text-muted-foreground">
              {snoozedCount} <Trans>条</Trans>
            </div>
          </div>
        </button>
        <button
          type="button"
          className="rk-inbox-tab"
          data-active={filter === "cleared" || undefined}
          onClick={() => setFilter("cleared")}
        >
          <CheckCheck className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="text-body-sm font-semibold">
              <Trans>已清理</Trans>
            </div>
            <div className="text-caption text-muted-foreground">
              {clearedCount} <Trans>条</Trans>
            </div>
          </div>
        </button>
      </div>

      <InboxDiagnosticsBanner className="mx-4 mt-3" />

      <div className="rk-page-subbar">
        {isPrimaryTab ? (
          <div className="rk-pill-group">
            <button
              type="button"
              className="rk-pill"
              data-active={filter === "all" || undefined}
              onClick={() => setFilter("all")}
            >
              <Trans>全部</Trans>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={filter === "unread" || undefined}
              onClick={() => setFilter("unread")}
            >
              <Trans>仅未读</Trans> {unreadCount > 0 ? `(${unreadCount})` : ""}
            </button>
          </div>
        ) : null}
        <div className="rk-pill-group">
          {(
            [
              { value: "all", label: t`全部类型` },
              { value: "important", label: t`重要` },
              { value: "other", label: t`其他` },
            ] as const
          ).map((item) => (
            <button
              key={item.value}
              type="button"
              className="rk-pill"
              data-active={importanceFilter === item.value || undefined}
              onClick={() => setImportanceFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              size="sm"
              className="w-44 pl-8 text-body-sm"
              placeholder={t`搜索收件箱...`}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="app-no-drag"
            disabled={save.pending || !unreadCount}
            onClick={() => act("readAll")}
          >
            <CheckCheck className="size-3.5" />
            <Trans>Mark all read</Trans>
          </Button>
        </div>
      </div>

      <main className="grid min-h-0 flex-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_minmax(320px,38%)]">
        <section className="min-h-0 overflow-auto border-r border-border/60">
          {items.error ? (
            <Notice tone="error" className="m-4">
              {errorText(items.error)}
            </Notice>
          ) : null}
          {items.isPending ? (
            <div className="flex justify-center py-12">
              <Spinner />
            </div>
          ) : null}
          {!items.error && !items.isPending && !rows.length ? (
            <p className="py-12 text-center text-body-sm text-muted-foreground">
              <Trans>No notifications</Trans>
            </p>
          ) : null}
          <div className="divide-y">
            {rows.map((item) => (
              <div
                key={item.id}
                className="rk-list-row group"
                data-unread={!item.read || undefined}
                data-selected={item.id === selectedId || undefined}
              >
                <span
                  aria-hidden
                  className={`size-2 shrink-0 rounded-full ${item.read ? "bg-transparent" : "bg-primary"}`}
                />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 text-left"
                  onClick={() => selectItem(item)}
                >
                  <span
                    className={`truncate text-body-sm ${item.read ? "font-normal text-muted-foreground" : "font-semibold text-foreground"}`}
                  >
                    {item.title}
                  </span>
                  {item.importance === "error" ? (
                    <Badge variant="destructive">{t`执行异常`}</Badge>
                  ) : item.importance === "warning" ? (
                    <Badge variant="secondary">{label(item.type)}</Badge>
                  ) : (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground">
                      {label(item.type)}
                    </span>
                  )}
                  {item.body ? (
                    <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                      {item.body}
                    </span>
                  ) : null}
                </button>
                <span className="shrink-0 text-caption text-muted-foreground">
                  {formatRelativeTime(item.createdAt)}
                </span>
                <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                  {item.read ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t`标为未读`}
                      aria-label={t`Mark unread`}
                      disabled={save.pending}
                      onClick={() => act("unread", item.id)}
                    >
                      <MailOpen className="size-3.5" />
                    </Button>
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t`标为已读`}
                      aria-label={t`Mark read`}
                      disabled={save.pending}
                      onClick={() => act("read", item.id)}
                    >
                      <Check className="size-3.5" />
                    </Button>
                  )}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={t`稍后处理（1 小时）`}
                    aria-label={t`Snooze 1 hour`}
                    disabled={save.pending}
                    onClick={() => act("snooze", item.id)}
                  >
                    <Clock className="size-3.5" />
                  </Button>
                  {item.archived ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t`恢复`}
                      aria-label={t`Restore`}
                      disabled={save.pending}
                      onClick={() => act("restore", item.id)}
                    >
                      <ArchiveRestore className="size-3.5" />
                    </Button>
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t`清理`}
                      aria-label={t`Clear`}
                      disabled={save.pending}
                      onClick={() => act("clear", item.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {selected ? (
          <aside
            className="hidden min-h-0 flex-col overflow-hidden bg-card lg:flex"
            data-testid="inbox-detail"
            aria-label={t`通知详情`}
          >
            <header className="flex items-start gap-3 border-b border-border/60 px-5 py-4">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground">
                    {label(selected.type)}
                  </span>
                  {selected.importance === "error" ? (
                    <Badge variant="destructive">{t`执行异常`}</Badge>
                  ) : selected.importance === "warning" ? (
                    <Badge variant="secondary">{t`需关注`}</Badge>
                  ) : null}
                  <time
                    dateTime={selected.createdAt}
                    className="text-caption text-muted-foreground"
                  >
                    {formatRelativeTime(selected.createdAt)}
                  </time>
                </div>
                <h2 className="text-body font-semibold break-words text-foreground">
                  {selected.title}
                </h2>
              </div>
              <Button size="icon-sm" variant="ghost" aria-label={t`关闭详情`} onClick={closeDetail}>
                <X className="size-4" />
              </Button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
              {selected.body.trim() ? (
                <MarkdownContent text={selected.body} className="text-body-sm" />
              ) : (
                <p className="text-body-sm text-muted-foreground">
                  <Trans>此通知没有更多内容。</Trans>
                </p>
              )}
            </div>
            {selected.subjectType === "ticket" && selected.subjectId ? (
              <footer className="flex flex-wrap items-center gap-2 border-t border-border/60 px-5 py-3">
                <Button size="sm" onClick={() => openTicket(selected)}>
                  <ExternalLink className="size-3.5" />
                  <Trans>打开关联任务</Trans>
                </Button>
              </footer>
            ) : null}
          </aside>
        ) : null}
      </main>
    </div>
  );
}
