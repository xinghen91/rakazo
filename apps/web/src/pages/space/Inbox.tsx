import { Trans, useLingui } from "@lingui/react/macro";
import type { InboxItem } from "@rakazo/contracts";
import { Badge, Button, SectionHeading, Spinner, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Check, CheckCheck, ChevronLeft, InboxIcon, PauseCircle } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { useAppRail } from "../shell/app-rail";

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
  const rail = useAppRail();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const [params, setParams] = useSearchParams();
  const raw = params.get("filter");
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";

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

  function openSubject(item: InboxItem) {
    if (item.subjectType !== "ticket" || !item.subjectId) return;
    const destination = `/app/board?detail=${encodeURIComponent(item.subjectId)}`;
    if (selectedSpaceId() === item.spaceId) navigate(destination);
    else if (selectSpace(item.spaceId)) window.location.assign(destination);
    else toast.error(t`Could not switch spaces`);
  }

  const rows = items.data?.items ?? [];
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to="/app/board"
          aria-label={t`Board`}
          className="app-no-drag inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h1" className="mr-auto flex items-center gap-2">
          <InboxIcon className="size-5" />
          <Trans>Inbox</Trans>
        </SectionHeading>
        <Button
          variant="secondary"
          size="sm"
          className="app-no-drag"
          disabled={save.pending || !stats.data?.unread}
          onClick={() => act("readAll")}
        >
          <CheckCheck className="size-4" />
          <Trans>Mark all read</Trans>
        </Button>
      </header>
      <div className="flex flex-wrap items-center gap-1 border-b px-4 py-2">
        {FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            className={`app-no-drag rounded-md px-3 py-1 text-sm ${
              filter === value
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => {
              const next = new URLSearchParams(params);
              if (value === "all") next.delete("filter");
              else next.set("filter", value);
              setParams(next, { replace: true });
            }}
          >
            {value === "all" ? t`All` : null}
            {value === "unread" ? t`Unread` : null}
            {value === "snoozed" ? t`Snoozed` : null}
            {value === "cleared" ? t`Cleared` : null}
            {value === "unread" && stats.data ? ` (${stats.data.unread})` : ""}
          </button>
        ))}
        <span className="ml-auto flex gap-2 text-xs text-muted-foreground">
          {stats.data ? (
            <>
              <span>{t`${stats.data.unread} unread`}</span>
              <span>{t`${stats.data.snoozed} snoozed`}</span>
            </>
          ) : null}
        </span>
      </div>
      <main className="min-h-0 flex-1 overflow-auto p-4">
        {items.error ? <Notice tone="error">{errorText(items.error)}</Notice> : null}
        {items.isPending ? <Spinner /> : null}
        {!items.error && !items.isPending && !rows.length ? (
          <p className="py-10 text-center text-body text-muted-foreground">
            <Trans>No notifications</Trans>
          </p>
        ) : null}
        <ul className="space-y-2">
          {rows.map((item) => (
            <li
              key={item.id}
              className={`rounded-lg border p-3 ${item.read ? "bg-background" : "bg-muted/40"}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {label(item.type)}
                </span>
                {item.importance === "error" ? (
                  <Badge variant="destructive">{t`Error`}</Badge>
                ) : item.importance === "warning" ? (
                  <Badge>{t`Warning`}</Badge>
                ) : null}
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(item.createdAt).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                className="mt-1 text-left text-foreground hover:underline"
                onClick={() => openSubject(item)}
              >
                {item.title}
              </button>
              {item.body ? (
                <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">
                  {item.body}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-1">
                {item.read ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={save.pending}
                    onClick={() => act("unread", item.id)}
                  >
                    <Trans>Mark unread</Trans>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={save.pending}
                    onClick={() => act("read", item.id)}
                  >
                    <Check className="size-4" />
                    <Trans>Mark read</Trans>
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={save.pending}
                  onClick={() => act("snooze", item.id)}
                >
                  <PauseCircle className="size-4" />
                  <Trans>Snooze 1 hour</Trans>
                </Button>
                {item.archived ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={save.pending}
                    onClick={() => act("restore", item.id)}
                  >
                    <Trans>Restore</Trans>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={save.pending}
                    onClick={() => act("clear", item.id)}
                  >
                    <Trans>Clear</Trans>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
