import { Trans, useLingui } from "@lingui/react/macro";
import type { Ticket, UpdateTicketInput } from "@rakazo/contracts";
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Bot,
  Check,
  Clock,
  Filter,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
} from "lucide-react";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";
import { errorCode, errorText } from "../../lib/query/user-error";
import { ticketCrewOption } from "./crews/ticket-crew-option";
import { TicketDialog } from "./tickets/TicketDialog";
import { useTicketPriorityLabels } from "./tickets/ticket-priority";
import { useTicketChange } from "./tickets/use-ticket-change";

type TriageTab = "ready" | "snoozed";

export function TriagePage() {
  const queries = useSpaceQueries();
  const bound = useBoundSpaceId();
  const spaces = useQuery(queries.spaces.list.queryOptions());
  const spaceId =
    (bound === undefined ? selectedSpaceId() : bound) ?? spaces.data?.current?.id ?? "";
  return <TriageQueue key={spaceId} activeSpaceId={spaceId} />;
}

function TriageQueue({ activeSpaceId }: { activeSpaceId: string }) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const priorities = useTicketPriorityLabels();
  const [params, setParams] = useSearchParams();

  const rawTab = params.get("tab");
  const tab: TriageTab = rawTab === "snoozed" ? "snoozed" : "ready";
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [agentBotId, setAgentBotId] = useState("");
  const [agentTitle, setAgentTitle] = useState("");
  const [agentBrief, setAgentBrief] = useState("");

  const listInput = {
    triage: tab,
    ...(search.trim() ? { q: search.trim() } : {}),
  };

  const ticketsQuery = useQuery({
    ...queries.tickets.list.queryOptions({ input: listInput }),
    refetchOnWindowFocus: "always",
  });
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const settings = useQuery(
    queries.spaceTaskSettings.get.queryOptions({
      input: activeSpaceId ? { spaceId: activeSpaceId } : undefined,
    }),
  );
  const enabled = settings.isSuccess && settings.data.triageEnabled;
  const change = useTicketChange("board", listInput);

  const act = useSave({
    save: (input: UpdateTicketInput, rpc) => rpc.tickets.update(input),
    stale: [queries.tickets.list.key(), queries.tickets.get.key()],
    failed: t`分拣操作失败`,
    onFailed: (error, input) => {
      if (input.assigneeGroupId && errorCode(error) === "CONFLICT") {
        void groupsQuery.refetch();
      }
    },
    onSaved: () => {
      toast.success(t`已更新任务分拣状态`);
    },
  });

  const createWithAgent = useSave({
    save: async (input: { botId: string; title: string; brief: string }, rpc) => {
      const created = await rpc.tickets.create({
        title: input.title,
        description: input.brief,
        triagePending: true,
      });
      const summoned = await rpc.tickets.summon({
        ticketId: created.id,
        botId: input.botId,
        message: `请结合以下需求描述协助梳理分拣任务，补充背景要点、验收标准与建议执行人：\n\n${input.brief}`,
      });
      return { ticketId: created.id, botId: summoned.botId };
    },
    stale: [queries.tickets.list.key()],
    failed: t`用 Agent 创建分拣任务失败`,
    onSaved: (res) => {
      setAgentModalOpen(false);
      setAgentTitle("");
      setAgentBrief("");
      void queryClient.invalidateQueries({ queryKey: queries.tickets.list.key() });
      toast.success(t`已创建分拣任务并唤醒 Agent 处理`);
      setSelectedId(res.ticketId);
    },
  });

  const tickets = ticketsQuery.data?.tickets ?? [];
  const bots = botsQuery.data ?? [];
  const groups = groupsQuery.data ?? [];
  const selectedTicket =
    selectedId && selectedId !== "new"
      ? (tickets.find((item) => item.id === selectedId) ?? null)
      : null;

  function setTab(nextTab: TriageTab) {
    const next = new URLSearchParams(params);
    if (nextTab === "ready") next.delete("tab");
    else next.set("tab", nextTab);
    setParams(next, { replace: true });
  }

  function assignAndAccept(ticket: Ticket, ownerValue: string) {
    if (!ownerValue) return;
    if (ownerValue.startsWith("bot:")) {
      act.run({ id: ticket.id, assigneeBotId: ownerValue.slice(4), triage: "accept" });
    } else if (ownerValue.startsWith("group:")) {
      const group = groups.find((item) => item.id === ownerValue.slice(6));
      if (!group || ticketCrewOption(group).disabled) return;
      act.run({
        id: ticket.id,
        assigneeGroupId: group.id,
        expectedLeaderBotId: group.leaderBotId ?? undefined,
        triage: "accept",
      });
    }
  }

  const ownerOptions = [
    { value: "", label: t`指派并接受...` },
    ...bots.map((bot) => ({ value: `bot:${bot.id}`, label: `${bot.name}（Agent）` })),
    ...groups.map((group) => ({ ...ticketCrewOption(group), value: `group:${group.id}` })),
  ];

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header">
        <div className="flex items-center gap-2">
          <Filter className="size-4 text-primary" />
          <SectionHeading as="h1">
            <Trans>分拣台</Trans>
          </SectionHeading>
        </div>
        <div className="rk-pill-group">
          <button
            type="button"
            className="rk-pill"
            data-active={tab === "ready" || undefined}
            onClick={() => setTab("ready")}
          >
            <Trans>待分拣</Trans>
          </button>
          <button
            type="button"
            className="rk-pill"
            data-active={tab === "snoozed" || undefined}
            onClick={() => setTab("snoozed")}
          >
            <Trans>已稍后</Trans>
          </button>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Input
            type="search"
            size="sm"
            className="w-48"
            aria-label={t`搜索待分拣任务`}
            placeholder={t`搜索待分拣任务...`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {activeSpaceId ? (
            <Link
              to={`/app/board/settings/spaces/${encodeURIComponent(activeSpaceId)}/general`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-caption font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Settings2 className="size-3.5" />
              <Trans>分拣规则</Trans>
            </Link>
          ) : null}
          {enabled && bots.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setAgentBotId((prev) => prev || bots[0]?.id || "");
                setAgentModalOpen(true);
              }}
            >
              <Sparkles className="size-3.5" />
              <Trans>用 Agent 创建</Trans>
            </Button>
          ) : null}
          {enabled ? (
            <Button size="sm" onClick={() => setSelectedId("new")}>
              <Plus className="size-4" />
              <Trans>新建任务</Trans>
            </Button>
          ) : null}
        </div>
      </header>

      {settings.error ? (
        <Notice tone="error" className="mx-4 mt-3">
          {errorText(settings.error)}
        </Notice>
      ) : settings.isSuccess && !enabled ? (
        <p className="mx-4 mt-3 text-body-sm text-muted-foreground">
          <Trans>此空间已关闭分拣，已有任务仍可接受或归档。</Trans>
        </p>
      ) : null}
      {ticketsQuery.error ? (
        <Notice tone="error" className="mx-4 mt-3">
          {errorText(ticketsQuery.error)}
        </Notice>
      ) : null}

      <main className="min-h-0 flex-1 overflow-y-auto">
        {ticketsQuery.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : tickets.length === 0 ? (
          <div className="mx-auto my-12 max-w-md rounded-xl border border-dashed p-8 text-center">
            <p className="text-body font-medium">
              {tab === "ready" ? <Trans>分拣队列已清空</Trans> : <Trans>没有稍后处理的任务</Trans>}
            </p>
            {enabled ? (
              <p className="mt-1.5 text-body-sm text-muted-foreground">
                <Trans>新建任务时可勾选“发送至分拣台”。</Trans>
              </p>
            ) : null}
          </div>
        ) : (
          <div className="divide-y">
            {tickets.map((ticket) => (
              <div key={ticket.id} className="rk-list-row flex-wrap">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                  onClick={() => setSelectedId(ticket.id)}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-caption text-muted-foreground">
                      {ticket.ref}
                    </span>
                    <span className="truncate text-body-sm font-semibold">{ticket.title}</span>
                    {ticket.priority !== "normal" ? (
                      <Badge variant="outline">{priorities[ticket.priority]}</Badge>
                    ) : null}
                    {ticket.triageSnoozedUntil ? (
                      <Badge variant="secondary">
                        <Clock className="mr-1 size-3" />
                        {formatRelativeTime(ticket.triageSnoozedUntil)}
                      </Badge>
                    ) : null}
                  </div>
                  {ticket.description ? (
                    <p className="line-clamp-1 text-caption text-muted-foreground">
                      {ticket.description}
                    </p>
                  ) : null}
                </button>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="default"
                    disabled={act.pending}
                    onClick={() => act.run({ id: ticket.id, triage: "accept" })}
                  >
                    <Check className="size-3.5" />
                    <Trans>接受</Trans>
                  </Button>
                  {ownerOptions.length > 1 ? (
                    <OptionSelect
                      aria-label={t`指派并接受`}
                      size="sm"
                      className="w-36"
                      value=""
                      disabled={act.pending}
                      options={ownerOptions}
                      onValueChange={(value) => assignAndAccept(ticket, value)}
                    />
                  ) : null}
                  {!enabled ? null : tab === "ready" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={act.pending}
                      onClick={() => act.run({ id: ticket.id, triage: "tomorrow" })}
                    >
                      <Clock className="size-3.5" />
                      <Trans>明天再看</Trans>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={act.pending}
                      onClick={() => act.run({ id: ticket.id, triage: "send" })}
                    >
                      <RotateCcw className="size-3.5" />
                      <Trans>移回待分拣</Trans>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={act.pending}
                    onClick={() => act.run({ id: ticket.id, archived: true })}
                  >
                    <Archive className="size-3.5" />
                    <Trans>拒绝</Trans>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {(enabled && selectedId === "new") || selectedTicket ? (
        <TicketDialog
          key={selectedId ?? "new"}
          ticket={selectedTicket}
          changing={change.pending}
          onChange={(input) => change.run(input)}
          bots={bots}
          groups={groups}
          onClose={() => setSelectedId(null)}
          onOpen={setSelectedId}
        />
      ) : null}
      {enabled && agentModalOpen ? (
        <Dialog
          open
          onOpenChange={(open) => !open && !createWithAgent.pending && setAgentModalOpen(false)}
        >
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Bot className="size-4 text-primary" />
                <Trans>用 Agent 创建分拣任务</Trans>
              </DialogTitle>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                const botId = agentBotId || bots[0]?.id;
                if (!botId || !agentTitle.trim() || !agentBrief.trim()) return;
                createWithAgent.run({
                  botId,
                  title: agentTitle.trim(),
                  brief: agentBrief.trim(),
                });
              }}
            >
              {createWithAgent.error ? (
                <Notice tone="error">{errorText(createWithAgent.error)}</Notice>
              ) : null}
              <Field>
                <FieldLabel htmlFor={`${formId}-agent-bot`}>
                  <Trans>协办 Agent</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${formId}-agent-bot`}
                  value={agentBotId || bots[0]?.id || ""}
                  options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
                  onValueChange={setAgentBotId}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-agent-title`}>
                  <Trans>任务主题</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-agent-title`}
                  value={agentTitle}
                  required
                  placeholder={t`例如：梳理下周发布前的接口安全检查清单`}
                  onChange={(event) => setAgentTitle(event.currentTarget.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-agent-brief`}>
                  <Trans>自然语言需求说明</Trans>
                </FieldLabel>
                <Textarea
                  id={`${formId}-agent-brief`}
                  className="min-h-28"
                  value={agentBrief}
                  required
                  placeholder={t`描述背景、目标或约束，提交后将自动进入分拣台并唤醒所选 Agent 补充结构化任务信息...`}
                  onChange={(event) => setAgentBrief(event.currentTarget.value)}
                />
              </Field>
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={createWithAgent.pending}
                  onClick={() => setAgentModalOpen(false)}
                >
                  <Trans>取消</Trans>
                </Button>
                <Button
                  type="submit"
                  disabled={createWithAgent.pending || !agentTitle.trim() || !agentBrief.trim()}
                >
                  {createWithAgent.pending ? (
                    <Trans>创建并唤醒中…</Trans>
                  ) : (
                    <Trans>创建并唤醒 Agent</Trans>
                  )}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
