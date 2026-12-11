import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Routine, RoutineRun, RoutineRunCursor } from "@rakazo/contracts";
import {
  formatCompactDuration,
  formatRoutineRunAt,
  isOneShotRoutineCrons,
  routineHistoryPage,
  routineRunAt,
} from "@rakazo/core";
import { runStatusLabel } from "@rakazo/i18n/activity";
import {
  Badge,
  Button,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  SectionHeading,
  Spinner,
  Switch,
  toast,
} from "@rakazo/ui-web";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  GitBranch,
  Globe,
  Mail,
  MessageSquare,
  Plus,
  Repeat,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { statusTone } from "./ActivityList";

type Filter = "all" | "running" | "paused";
const FILTERS: Filter[] = ["all", "running", "paused"];

/** Trigger tags for a row, in the order the routine editor lists them. */
function triggerTags(routine: Routine) {
  const tags: { key: string; label: string; Icon: typeof Clock }[] = [];
  if (routine.crons.length > 0) tags.push({ key: "schedule", label: t`Schedule`, Icon: Clock });
  if (routine.watch) tags.push({ key: "watch", label: t`Changes`, Icon: Eye });
  if (routine.messageProvider)
    tags.push({ key: "message", label: t`Message`, Icon: MessageSquare });
  if (routine.emailSenders) tags.push({ key: "email", label: t`Email`, Icon: Mail });
  if (routine.webhookEnabled) tags.push({ key: "webhook", label: t`Webhook`, Icon: Globe });
  if (routine.githubEnabled) tags.push({ key: "github", label: t`GitHub`, Icon: GitBranch });
  return tags;
}

/** A one-shot that already ran cannot run again, so it has no switch to turn back on. */
function finishedOneShot(routine: Routine) {
  return (
    !routine.active &&
    isOneShotRoutineCrons(routine.crons) &&
    !routine.nextRunAt &&
    Boolean(routine.lastRunAt)
  );
}

/** How long a run took, from its start to its end. */
function runDuration(run: RoutineRun) {
  const start = run.startedAt ? Date.parse(run.startedAt) : null;
  const end = run.completedAt ? Date.parse(run.completedAt) : null;
  if (start === null || end === null) return null;
  return formatCompactDuration(end - start);
}

function chatPath(run: RoutineRun) {
  if (!run.messageId) return null;
  const message = encodeURIComponent(run.messageId);
  return run.groupId
    ? `/app/g/${encodeURIComponent(run.groupId)}?m=${message}`
    : `/app/${encodeURIComponent(run.botId)}?m=${message}`;
}

export function AutomationsPage() {
  const { t, i18n } = useLingui();
  const locale = i18n.locale || "en";
  const navigate = useNavigate();
  const client = useQueryClient();
  const queries = useSpaceQueries();
  const [params, setParams] = useSearchParams();
  const raw = params.get("filter");
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";
  const [expanded, setExpanded] = useState<string | null>(null);

  const routines = useQuery({
    ...queries.routines.listSpace.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const bots = useQuery(queries.bots.list.queryOptions());
  const botId = bots.data?.[0]?.id;

  async function toggle(routine: Routine, active: boolean) {
    try {
      await queries.routines.update.call({ routineId: routine.id, active });
      await client.invalidateQueries({ queryKey: queries.routines.listSpace.key() });
    } catch (error) {
      toast.error(errorText(error, t`Could not update automation`));
    }
  }

  function open(routine: Routine) {
    navigate(`/app/${encodeURIComponent(routine.botId)}?routine=${encodeURIComponent(routine.id)}`);
  }

  const rows = (routines.data ?? []).filter((routine) => {
    if (filter === "running") return routine.active;
    if (filter === "paused") return !routine.active;
    return true;
  });

  const create = () => {
    if (botId) navigate(`/app/${encodeURIComponent(botId)}?routine=new`);
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        <Link
          to="/app/board"
          aria-label={t`Back to board`}
          className="app-no-drag inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft aria-hidden />
        </Link>
        <SectionHeading as="h1" className="mr-auto flex items-center gap-2">
          <Repeat className="size-5 text-muted-foreground" aria-hidden />
          <Trans>Automations</Trans>
        </SectionHeading>
        <div className="app-no-drag flex items-center gap-1">
          {FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              className={`rounded-full px-3 py-1 text-sm transition-colors ${
                filter === value
                  ? "bg-accent font-medium text-primary"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (value === "all") next.delete("filter");
                else next.set("filter", value);
                setParams(next, { replace: true });
              }}
            >
              {value === "all" ? <Trans>All</Trans> : null}
              {value === "running" ? <Trans>Running</Trans> : null}
              {value === "paused" ? <Trans>Paused</Trans> : null}
            </button>
          ))}
        </div>
        <Button className="app-no-drag" disabled={!botId} onClick={create}>
          <Plus />
          <Trans>New automation</Trans>
        </Button>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4">
        {bots.error ? <Notice tone="error">{errorText(bots.error)}</Notice> : null}
        {routines.isError ? <Notice tone="error">{errorText(routines.error)}</Notice> : null}
        {routines.isPending ? (
          <div className="grid place-items-center py-10">
            <Spinner aria-label={t`Loading…`} />
          </div>
        ) : null}
        {!routines.isPending && !routines.isError && rows.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Repeat />
              </EmptyMedia>
              <EmptyTitle>
                {filter === "all" ? (
                  <Trans>No automations yet</Trans>
                ) : (
                  <Trans>No automations match this filter</Trans>
                )}
              </EmptyTitle>
              <p className="text-body text-muted-foreground">
                {filter === "all" ? (
                  <Trans>
                    Give an agent a schedule or an event to react to, and it runs on its own.
                  </Trans>
                ) : (
                  <Trans>Try another filter to see the rest of the space's automations.</Trans>
                )}
              </p>
            </EmptyHeader>
            {filter === "all" ? (
              <Button variant="outline" disabled={!botId} onClick={create}>
                <Plus />
                <Trans>New automation</Trans>
              </Button>
            ) : null}
          </Empty>
        ) : null}
        {rows.length > 0 ? (
          <ul className="overflow-hidden rounded-lg border">
            {rows.map((routine) => (
              <AutomationRow
                key={routine.id}
                routine={routine}
                botName={bots.data?.find((bot) => bot.id === routine.botId)?.name ?? ""}
                expanded={expanded === routine.id}
                locale={locale}
                onExpand={() =>
                  setExpanded((current) => (current === routine.id ? null : routine.id))
                }
                onOpen={() => open(routine)}
                onToggle={(active) => void toggle(routine, active)}
              />
            ))}
          </ul>
        ) : null}
      </main>
    </div>
  );
}

function AutomationRow({
  routine,
  botName,
  expanded,
  locale,
  onExpand,
  onOpen,
  onToggle,
}: {
  routine: Routine;
  botName: string;
  expanded: boolean;
  locale: string;
  onExpand: () => void;
  onOpen: () => void;
  onToggle: (active: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const history = useInfiniteQuery({
    ...queries.routines.history.infiniteOptions({
      input: (before: RoutineRunCursor | null) => routineHistoryPage(routine.id, before),
      initialPageParam: null as RoutineRunCursor | null,
      getNextPageParam: (page) => page.nextCursor,
    }),
    enabled: expanded,
    refetchOnWindowFocus: "always",
  });
  const runs = history.data?.pages.flatMap((page) => page.runs) ?? [];
  const next = routine.active ? routine.nextRunAt : null;

  return (
    <li className="border-b last:border-b-0">
      <div className="flex min-h-10 items-center gap-3 px-3 py-2 hover:bg-accent">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t`Recent runs of ${routine.name}`}
          onClick={onExpand}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary"
        >
          {expanded ? (
            <ChevronDown className="size-4" aria-hidden />
          ) : (
            <ChevronRight className="size-4" aria-hidden />
          )}
        </button>
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-start">
          <span className="block truncate font-medium text-foreground" dir="auto">
            {routine.name}
          </span>
        </button>
        <span className="w-28 shrink-0 truncate text-sm text-muted-foreground" dir="auto">
          {botName || <Trans>Unknown agent</Trans>}
        </span>
        <span className="hidden min-w-0 flex-1 flex-wrap items-center gap-1 sm:flex">
          {triggerTags(routine).map(({ key, label, Icon }) => (
            <span
              key={key}
              className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-label text-muted-foreground"
            >
              <Icon className="size-3" aria-hidden />
              {label}
            </span>
          ))}
        </span>
        <span className="hidden w-20 shrink-0 text-sm text-muted-foreground md:block">
          {routine.lastRunAt ? formatRelativeTime(routine.lastRunAt) : <Trans>Never</Trans>}
        </span>
        <span className="hidden w-24 shrink-0 truncate text-sm text-muted-foreground lg:block">
          {next ? formatRelativeTime(next) : "—"}
        </span>
        <Switch
          checked={routine.active}
          disabled={finishedOneShot(routine)}
          aria-label={t`Turn ${routine.name} on or off`}
          onCheckedChange={onToggle}
        />
      </div>
      {expanded ? (
        <div className="border-t bg-surface px-3 py-2 sm:pl-11">
          {history.isPending ? (
            <p className="text-sm text-muted-foreground">
              <Spinner aria-label={t`Loading…`} />
            </p>
          ) : history.isError ? (
            <Notice tone="error">
              <Trans>Could not load run history</Trans>
            </Notice>
          ) : runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>No runs yet</Trans>
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {runs.map((run) => (
                <RunRow key={run.id} run={run} locale={locale} />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </li>
  );
}

function RunRow({ run, locale }: { run: RoutineRun; locale: string }) {
  const { t } = useLingui();
  const at = routineRunAt(run);
  const duration = runDuration(run);
  const chatTo = chatPath(run);
  const failed = run.status === "failed";
  return (
    <li data-testid="automation-run-row" className="flex min-h-8 items-center gap-3 text-sm">
      <time dateTime={at} title={new Date(at).toLocaleString(locale)} className="w-32 shrink-0">
        {formatRoutineRunAt(run, locale)}
      </time>
      {failed ? (
        <Badge variant="destructive">{runStatusLabel(run.status)}</Badge>
      ) : (
        <span className={`shrink-0 font-medium ${statusTone(run.status)}`}>
          {runStatusLabel(run.status)}
        </span>
      )}
      <span className="text-muted-foreground">{duration ?? "—"}</span>
      {failed ? (
        <Link
          to={chatTo ?? `/app/${encodeURIComponent(run.botId)}`}
          className="ml-auto text-destructive underline-offset-2 hover:underline"
        >
          <Trans>View log</Trans>
        </Link>
      ) : null}
    </li>
  );
}
