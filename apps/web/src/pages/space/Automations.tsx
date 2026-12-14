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
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Switch,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckSquare,
  ChevronDown,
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
import { useId, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { statusTone } from "./ActivityList";

type Filter = "all" | "running" | "paused";
const FILTERS: Filter[] = ["all", "running", "paused"];

/** Trigger tags for a row, in the order the routine editor lists them. */
function triggerTags(routine: Routine) {
  const tags: { key: string; label: string; Icon: typeof Clock }[] = [];
  if (routine.crons.length > 0) tags.push({ key: "schedule", label: t`Schedule`, Icon: Clock });
  if (routine.taskEvents) {
    const kinds = routine.eventFilters?.task?.where?.kind ?? [];
    const taskLabel = kinds.includes("commented")
      ? t`任务新评论`
      : kinds.includes("status_changed")
        ? t`任务状态变更`
        : t`任务事件`;
    tags.push({ key: "task", label: taskLabel, Icon: CheckSquare });
  }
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
  const formId = useId();
  const [params, setParams] = useSearchParams();
  const raw = params.get("filter");
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : "all";
  const [expanded, setExpanded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftPrompt, setDraftPrompt] = useState("");
  const [draftBotId, setDraftBotId] = useState("");
  const [draftTrigger, setDraftTrigger] = useState<
    "schedule" | "task_status" | "task_comment" | "webhook"
  >("schedule");
  const [draftCron, setDraftCron] = useState("0 9 * * *");
  const [draftNotify, setDraftNotify] = useState(true);

  const routines = useQuery({
    ...queries.routines.listSpace.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const bots = useQuery(queries.bots.list.queryOptions());
  const botId = bots.data?.[0]?.id;

  const createAutomation = useSave({
    save: (
      input: {
        botId: string;
        name: string;
        prompt: string;
        trigger: "schedule" | "task_status" | "task_comment" | "webhook";
        cron: string;
        notify: boolean;
      },
      rpc,
    ) =>
      rpc.routines.create({
        botId: input.botId,
        name: input.name,
        prompt: input.prompt,
        crons: input.trigger === "schedule" ? [input.cron.trim() || "0 9 * * *"] : [],
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
        active: true,
        notify: input.notify,
        webhookEnabled: input.trigger === "webhook",
        taskEvents: input.trigger === "task_status" || input.trigger === "task_comment",
        eventFilters:
          input.trigger === "task_status"
            ? { task: { where: { kind: ["status_changed"] } } }
            : input.trigger === "task_comment"
              ? { task: { where: { kind: ["commented"] } } }
              : {},
      }),
    stale: [queries.routines.listSpace.key()],
    failed: t`创建自动化失败`,
    onSaved: () => {
      setCreating(false);
      setDraftName("");
      setDraftPrompt("");
      toast.success(t`已创建自动化规则`);
    },
  });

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
    setDraftBotId((prev) => prev || botId || "");
    setCreating(true);
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header app-drag">
        <div className="flex items-center gap-2">
          <Repeat className="size-4 text-primary" aria-hidden />
          <SectionHeading as="h1" variant="heading" className="text-body font-semibold">
            <Trans>Automations</Trans>
          </SectionHeading>
        </div>
        <div className="rk-pill-group app-no-drag">
          {FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              className="rk-pill"
              data-active={filter === value || undefined}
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
        <div className="ml-auto">
          <Button size="sm" className="app-no-drag" disabled={!botId} onClick={create}>
            <Plus className="size-4" />
            <Trans>New automation</Trans>
          </Button>
        </div>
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
      {creating ? (
        <Dialog
          open
          onOpenChange={(open) => !open && !createAutomation.pending && setCreating(false)}
        >
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <Trans>新建自动化规则</Trans>
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                const targetBotId = draftBotId || botId;
                if (!targetBotId || !draftName.trim() || !draftPrompt.trim()) return;
                createAutomation.run({
                  botId: targetBotId,
                  name: draftName.trim(),
                  prompt: draftPrompt.trim(),
                  trigger: draftTrigger,
                  cron: draftCron,
                  notify: draftNotify,
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-name`}>
                  <Trans>自动化名称</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-name`}
                  value={draftName}
                  required
                  placeholder={t`例如：每日巡检阻塞任务并汇总`}
                  onChange={(event) => setDraftName(event.currentTarget.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-bot`}>
                  <Trans>执行 Agent</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${formId}-bot`}
                  value={draftBotId || botId || ""}
                  options={(bots.data ?? []).map((bot) => ({ value: bot.id, label: bot.name }))}
                  onValueChange={setDraftBotId}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-trigger`}>
                  <Trans>触发方式</Trans>
                </FieldLabel>
                <OptionSelect<"schedule" | "task_status" | "task_comment" | "webhook">
                  id={`${formId}-trigger`}
                  value={draftTrigger}
                  options={[
                    { value: "schedule", label: t`定时运行（Cron）` },
                    { value: "task_status", label: t`任务状态变更` },
                    { value: "task_comment", label: t`任务有新的评论` },
                    { value: "webhook", label: t`Webhook 外部触发` },
                  ]}
                  onValueChange={setDraftTrigger}
                />
              </Field>
              {draftTrigger === "schedule" ? (
                <Field>
                  <FieldLabel htmlFor={`${formId}-cron`}>
                    <Trans>执行频率（Cron 表达式）</Trans>
                  </FieldLabel>
                  <Input
                    id={`${formId}-cron`}
                    value={draftCron}
                    placeholder="0 9 * * *"
                    onChange={(event) => setDraftCron(event.currentTarget.value)}
                  />
                </Field>
              ) : null}
              <Field>
                <FieldLabel htmlFor={`${formId}-prompt`}>
                  <Trans>执行提示词</Trans>
                </FieldLabel>
                <Textarea
                  id={`${formId}-prompt`}
                  className="min-h-24"
                  value={draftPrompt}
                  required
                  placeholder={t`描述自动化触发后希望 Agent 完成的任务步骤和输出格式...`}
                  onChange={(event) => setDraftPrompt(event.currentTarget.value)}
                />
              </Field>
              <div className="flex items-center justify-between rounded-lg border px-3 py-2 text-body-sm">
                <FieldLabel htmlFor={`${formId}-notify`} className="cursor-pointer">
                  <Trans>运行完成后发送收件箱通知</Trans>
                </FieldLabel>
                <Switch
                  id={`${formId}-notify`}
                  checked={draftNotify}
                  onCheckedChange={setDraftNotify}
                />
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={createAutomation.pending}
                  onClick={() => setCreating(false)}
                >
                  <Trans>取消</Trans>
                </Button>
                <Button
                  type="submit"
                  disabled={createAutomation.pending || !draftName.trim() || !draftPrompt.trim()}
                >
                  <Trans>创建并启用</Trans>
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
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
        <span className="w-28 shrink-0 truncate text-body-sm text-muted-foreground" dir="auto">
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
        <span className="hidden w-20 shrink-0 text-body-sm text-muted-foreground md:block">
          {routine.lastRunAt ? formatRelativeTime(routine.lastRunAt) : <Trans>Never</Trans>}
        </span>
        <span className="hidden w-24 shrink-0 truncate text-body-sm text-muted-foreground lg:block">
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
            <p className="text-body-sm text-muted-foreground">
              <Spinner aria-label={t`Loading…`} />
            </p>
          ) : history.isError ? (
            <Notice tone="error">
              <Trans>Could not load run history</Trans>
            </Notice>
          ) : runs.length === 0 ? (
            <p className="text-body-sm text-muted-foreground">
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
  const at = routineRunAt(run);
  const duration = runDuration(run);
  const chatTo = chatPath(run);
  const failed = run.status === "failed";
  return (
    <li data-testid="automation-run-row" className="flex min-h-8 items-center gap-3 text-body-sm">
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
