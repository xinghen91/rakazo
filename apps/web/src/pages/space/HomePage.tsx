import { Trans, useLingui } from "@lingui/react/macro";
import type { Ticket, TicketPriority, TicketStatus } from "@rakazo/contracts";
import { isTicketCompletedStatus, TICKET_STATUSES } from "@rakazo/contracts";
import { BotAvatar, GroupAvatar, SectionHeading, Spinner } from "@rakazo/ui-web";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Bot,
  CheckSquare,
  ClockAlert,
  FileArchive,
  FileText,
  Inbox,
  LayoutDashboard,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryUserId, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";
import { useWorkspaceApps } from "../../lib/use-lab";
import { formatTimestamp } from "./inspections/dashboard/helpers";
import { useTicketStatusLabels } from "./tickets/ticket-status";

const STATUS_COLOR: Record<TicketStatus, string> = {
  todo: "bg-primary",
  doing: "bg-info",
  review: "bg-info",
  blocked: "bg-warning",
  done: "bg-success",
  closed: "bg-muted-foreground",
};

const PRIORITY_WEIGHT: Record<TicketPriority, number> = {
  urgent: 5,
  high: 4,
  normal: 3,
  low: 2,
  lowest: 1,
};

type Icon = typeof CheckSquare;

export function HomePage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const boardEnabled = useWorkspaceApps().some((app) => app.id === "board");
  const boundSpaceId = useBoundSpaceId();
  const statusLabels = useTicketStatusLabels();

  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const ticketsOptions = queries.tickets.list.queryOptions({ input: {} });
  const ticketsQuery = useQuery({
    ...ticketsOptions,
    queryFn: boardEnabled ? ticketsOptions.queryFn : skipToken,
  });
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());
  const inboxOptions = queries.inbox.stats.queryOptions();
  const inboxStats = useQuery({
    ...inboxOptions,
    queryFn: boardEnabled ? inboxOptions.queryFn : skipToken,
  });
  const activeSpaceId = boundSpaceId ?? selectedSpaceId() ?? spacesQuery.data?.current?.id ?? null;
  const membersOptions = queries.spaces.members.list.queryOptions({
    input: { spaceId: activeSpaceId ?? "" },
  });
  const membersQuery = useQuery({
    ...membersOptions,
    queryFn: activeSpaceId ? membersOptions.queryFn : skipToken,
  });
  const artifactsQuery = useQuery(
    queries.artifacts.listSpace.queryOptions({ input: { limit: 8 } }),
  );

  const spaceName =
    spacesQuery.data?.spaces.find((space) => space.id === activeSpaceId)?.name ??
    spacesQuery.data?.current?.name ??
    t`当前空间`;

  const tickets = ticketsQuery.data?.tickets ?? [];
  const bots = (botsQuery.data ?? []).filter((bot) => !bot.archivedAt);
  const groups = (groupsQuery.data ?? []).filter((group) => !group.archivedAt);
  const members = membersQuery.data?.members ?? [];
  const artifacts = artifactsQuery.data?.items ?? [];
  const unread = inboxStats.data?.unread ?? 0;

  const metrics = useMemo(() => {
    const open = tickets.filter((ticket) => !isTicketCompletedStatus(ticket.status));
    const today = new Date().toISOString().slice(0, 10);
    const overdue = open.filter(
      (ticket) => typeof ticket.dueDate === "string" && ticket.dueDate < today,
    ).length;
    const byStatus = Object.fromEntries(
      TICKET_STATUSES.map((status) => [
        status,
        tickets.filter((ticket) => ticket.status === status).length,
      ]),
    ) as Record<TicketStatus, number>;
    return {
      total: tickets.length,
      open: open.length,
      done: tickets.length - open.length,
      overdue,
      mine: open.filter((ticket) => ticket.assigneeUserId === userId).length,
      unassigned: open.filter(
        (ticket) => !ticket.assigneeUserId && !ticket.assigneeBotId && !ticket.assigneeGroupId,
      ).length,
      byStatus,
      completionRate: tickets.length
        ? Math.round(((tickets.length - open.length) / tickets.length) * 100)
        : 0,
    };
  }, [tickets, userId]);

  const focusTickets = useMemo(
    () =>
      tickets
        .filter((ticket) => !isTicketCompletedStatus(ticket.status))
        .sort(
          (a, b) =>
            PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority] ||
            (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"),
        )
        .slice(0, 6),
    [tickets],
  );

  const activeBots = useMemo(
    () => bots.filter((bot) => bot.status !== "idle" && bot.status !== "offline").slice(0, 5),
    [bots],
  );
  const crewsWithoutLeader = groups.filter((group) => !group.leaderBotId).length;
  const failed =
    ticketsQuery.isError || botsQuery.isError || groupsQuery.isError || artifactsQuery.isError;
  const tasksUnavailable = !boardEnabled;

  function openTicket(ticket: Ticket) {
    const destination = `/app/board?detail=${encodeURIComponent(ticket.id)}`;
    if (selectedSpaceId() === ticket.spaceId) navigate(destination);
    else if (selectSpace(ticket.spaceId)) window.location.assign(destination);
    else navigate(destination);
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
      <header className="flex flex-col gap-2 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <SectionHeading as="h1" variant="heading">
              <Trans>首页</Trans>
            </SectionHeading>
            <span className="text-body-sm text-muted-foreground">
              <Trans>空间：{spaceName}</Trans>
            </span>
          </div>
          <div className="flex items-center gap-2 text-body-sm">
            <Link to="/app/board?detail=new" className="font-medium text-primary hover:underline">
              <Trans>新建任务</Trans>
            </Link>
            <Link to="/app/board/agents" className="font-medium text-primary hover:underline">
              <Trans>管理智能体</Trans>
            </Link>
          </div>
        </div>
        <p className="text-body-sm text-muted-foreground">
          <Trans>汇总任务、智能体、智能小队、成员与资产的运行指标</Trans>
        </p>
      </header>

      {failed ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-body-sm text-destructive">
          <Trans>部分指标加载失败</Trans>
          <button
            type="button"
            className="ml-2 font-medium underline"
            onClick={() => {
              void ticketsQuery.refetch();
              void botsQuery.refetch();
              void groupsQuery.refetch();
              void artifactsQuery.refetch();
            }}
          >
            <Trans>重试</Trans>
          </button>
        </div>
      ) : null}

      <section
        aria-label={t`核心指标`}
        className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7"
      >
        <MetricCard
          label={t`任务总数`}
          value={ticketsQuery.isPending || tasksUnavailable ? null : metrics.total}
          hint={tasksUnavailable ? t`任务模块未启用` : t`未完成 ${metrics.open}`}
          icon={CheckSquare}
          onClick={() => navigate("/app/board")}
        />
        <MetricCard
          label={t`进行中`}
          value={ticketsQuery.isPending || tasksUnavailable ? null : metrics.byStatus.doing}
          hint={tasksUnavailable ? t`任务模块未启用` : t`待处理 ${metrics.byStatus.todo}`}
          icon={LayoutDashboard}
          onClick={() => navigate("/app/board")}
        />
        <MetricCard
          label={t`逾期任务`}
          value={ticketsQuery.isPending || tasksUnavailable ? null : metrics.overdue}
          hint={tasksUnavailable ? t`任务模块未启用` : t`完成率 ${metrics.completionRate}%`}
          icon={ClockAlert}
          tone="warning"
          onClick={() => navigate("/app/board")}
        />
        <MetricCard
          label={t`我的任务`}
          value={ticketsQuery.isPending || tasksUnavailable ? null : metrics.mine}
          hint={tasksUnavailable ? t`任务模块未启用` : t`未分派 ${metrics.unassigned}`}
          icon={CheckSquare}
          onClick={() => navigate("/app/board/mine")}
        />
        <MetricCard
          label={t`智能体`}
          value={botsQuery.isPending ? null : bots.length}
          hint={t`活跃 ${activeBots.length}`}
          icon={Bot}
          onClick={() => navigate("/app/board/agents")}
        />
        <MetricCard
          label={t`智能小队`}
          value={groupsQuery.isPending ? null : groups.length}
          hint={t`${crewsWithoutLeader} 个待指定队长`}
          icon={Users}
          onClick={() => navigate("/app/board/people")}
        />
        <MetricCard
          label={t`真人成员`}
          value={membersQuery.isPending ? null : members.length}
          hint={tasksUnavailable ? t`收件箱未启用` : t`收件箱未读 ${unread}`}
          icon={Users}
          onClick={() => navigate("/app/inbox")}
        />
      </section>

      <div className="grid flex-1 grid-cols-1 gap-5 xl:grid-cols-3">
        <section
          aria-label={t`任务状态分布`}
          className="rounded-lg border border-border bg-card p-4"
        >
          <SectionHeading as="h2" variant="title" className="mb-4">
            <Trans>任务状态分布</Trans>
          </SectionHeading>
          {tasksUnavailable ? (
            <EmptyText>
              <Trans>任务模块未启用</Trans>
            </EmptyText>
          ) : (
            <div className="space-y-3">
              {TICKET_STATUSES.map((status) => {
                const count = metrics.byStatus[status];
                const percent = metrics.total ? Math.round((count / metrics.total) * 100) : 0;
                return (
                  <div key={status}>
                    <div className="flex items-center justify-between text-body-sm">
                      <span className="flex items-center gap-2">
                        <span className={`size-2 rounded-full ${STATUS_COLOR[status]}`} />
                        {statusLabels[status]}
                      </span>
                      <span className="text-muted-foreground">
                        {count} <span className="text-caption">({percent}%)</span>
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className={`h-full rounded-full ${STATUS_COLOR[status]}`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section aria-label={t`优先关注`} className="rounded-lg border border-border bg-card p-4">
          <div className="mb-4 flex items-center justify-between">
            <SectionHeading as="h2" variant="title">
              <Trans>优先关注</Trans>
            </SectionHeading>
            <SectionLink to="/app/board/mine" />
          </div>
          {tasksUnavailable ? (
            <EmptyText>
              <Trans>任务模块未启用</Trans>
            </EmptyText>
          ) : ticketsQuery.isPending ? (
            <CenteredSpinner label={t`正在读取任务`} />
          ) : focusTickets.length === 0 ? (
            <EmptyText>
              <Trans>暂无未完成任务</Trans>
            </EmptyText>
          ) : (
            <ul className="space-y-2">
              {focusTickets.map((ticket) => (
                <li key={ticket.id} className="flex items-start gap-2">
                  <span
                    className={`mt-1.5 size-2 shrink-0 rounded-full ${STATUS_COLOR[ticket.status]}`}
                  />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      className="w-full truncate text-left text-body-sm font-medium hover:underline"
                      onClick={() => openTicket(ticket)}
                    >
                      {ticket.ref} {ticket.title}
                    </button>
                    <p className="text-caption text-muted-foreground">
                      {statusLabels[ticket.status]}
                      {ticket.dueDate ? (
                        <>
                          {" · "}
                          <Trans>截止 {formatTimestamp(ticket.dueDate)}</Trans>
                        </>
                      ) : null}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-label={t`活跃智能体与小队`}
          className="rounded-lg border border-border bg-card p-4"
        >
          <div className="mb-4 flex items-center justify-between">
            <SectionHeading as="h2" variant="title">
              <Trans>活跃智能体与小队</Trans>
            </SectionHeading>
            <SectionLink to="/app/board/agents" />
          </div>
          {botsQuery.isPending || groupsQuery.isPending ? (
            <CenteredSpinner label={t`正在读取智能体`} />
          ) : (
            <ul className="space-y-2">
              {activeBots.map((bot) => (
                <li key={bot.id} className="flex items-center gap-2">
                  <Link to={`/app/${bot.id}`} className="flex min-w-0 flex-1 items-center gap-2">
                    <BotAvatar
                      avatarSet={bot.avatarSet}
                      color={bot.color}
                      identity={bot.id}
                      size={22}
                    />
                    <span className="truncate text-body-sm">{bot.name}</span>
                  </Link>
                  <span className="text-caption text-muted-foreground">{bot.status}</span>
                </li>
              ))}
              {activeBots.length === 0 ? (
                <li>
                  <EmptyText>
                    <Trans>所有智能体当前空闲</Trans>
                  </EmptyText>
                </li>
              ) : null}
              {groups.slice(0, 3).map((group) => (
                <li key={group.id} className="flex items-center gap-2">
                  <Link
                    to={`/app/g/${group.id}`}
                    className="flex min-w-0 flex-1 items-center gap-2"
                  >
                    <GroupAvatar members={group.members ?? []} size={20} />
                    <span className="truncate text-body-sm">{group.name}</span>
                  </Link>
                  <span className="text-caption text-muted-foreground">
                    <Trans>{group.members.length} 名成员</Trans>
                  </span>
                </li>
              ))}
              {groups.length === 0 ? (
                <li>
                  <EmptyText>
                    <Trans>暂无小队</Trans>
                  </EmptyText>
                </li>
              ) : null}
            </ul>
          )}
        </section>
      </div>

      <div className="grid flex-1 grid-cols-1 gap-5 md:grid-cols-2">
        <section aria-label={t`最新资产`} className="rounded-lg border border-border bg-card p-4">
          <div className="mb-4 flex items-center justify-between">
            <SectionHeading as="h2" variant="title">
              <Trans>最新资产</Trans>
            </SectionHeading>
            <SectionLink to="/app/artifacts" />
          </div>
          {artifactsQuery.isPending ? (
            <CenteredSpinner label={t`正在读取资产`} />
          ) : artifacts.length === 0 ? (
            <EmptyText>
              <Trans>暂无资产</Trans>
            </EmptyText>
          ) : (
            <ul className="space-y-2">
              {artifacts.map((artifact) => (
                <li key={artifact.id} className="flex items-center gap-2">
                  <FileArchive className="size-4 shrink-0 text-muted-foreground" />
                  <Link
                    to={`/app/artifacts/${artifact.id}`}
                    className="min-w-0 flex-1 truncate text-body-sm hover:underline"
                  >
                    {artifact.name}
                  </Link>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {formatTimestamp(artifact.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-label={t`成员与快捷入口`}
          className="rounded-lg border border-border bg-card p-4"
        >
          <SectionHeading as="h2" variant="title" className="mb-3">
            <Trans>快捷入口</Trans>
          </SectionHeading>
          <div className="grid grid-cols-2 gap-2">
            <QuickLink to="/app/inbox" icon={Inbox} label={t`收件箱`} badge={unread} />
            <QuickLink to="/app/board" icon={LayoutDashboard} label={t`任务看板`} />
            <QuickLink to="/app/board/agents" icon={Bot} label={t`智能体`} />
            <QuickLink to="/app/board/people" icon={Users} label={t`成员与资源`} />
            <QuickLink to="/app/documents" icon={FileText} label={t`文档库`} />
            <QuickLink to="/app/artifacts" icon={FileArchive} label={t`产物`} />
          </div>
          {members.length > 0 ? (
            <>
              <div className="mt-5 mb-3 flex items-center justify-between">
                <SectionHeading as="h3" variant="title">
                  <Trans>真人成员</Trans>
                </SectionHeading>
                <SectionLink to="/app/board/people" />
              </div>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {members.slice(0, 6).map((member) => (
                  <li key={member.userId} className="flex items-center gap-2">
                    {member.image ? (
                      <img
                        src={member.image}
                        alt=""
                        className="size-6 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium">
                        {member.name.slice(0, 1)}
                      </span>
                    )}
                    <span className="truncate text-body-sm">{member.name}</span>
                    <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                      {member.role}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  onClick,
}: {
  label: string;
  value: number | null;
  hint: string;
  icon: Icon;
  tone?: "default" | "warning";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      <span className="flex w-full items-center justify-between text-caption font-medium text-muted-foreground">
        <span className="truncate">{label}</span>
        <Icon className="size-4 shrink-0 group-hover:text-primary" />
      </span>
      <span
        className={`text-heading2 font-semibold tabular-nums ${tone === "warning" && value ? "text-destructive" : ""}`}
      >
        {value === null ? "—" : value}
      </span>
      <span className="truncate text-caption text-muted-foreground">{hint}</span>
    </button>
  );
}

function SectionLink({ to }: { to: string }) {
  return (
    <Link
      to={to}
      className="flex shrink-0 items-center gap-1 text-caption font-medium text-muted-foreground hover:text-foreground"
    >
      <Trans>全部</Trans>
      <ArrowRight className="size-3.5" />
    </Link>
  );
}

function QuickLink({
  to,
  icon: Icon,
  label,
  badge,
}: {
  to: string;
  icon: Icon;
  label: string;
  badge?: number;
}) {
  return (
    <Link
      to={to}
      className="flex items-center gap-2 rounded-md border border-border px-3 py-2.5 text-body-sm hover:bg-accent/40"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
      {badge && badge > 0 ? (
        <span className="ml-auto rounded-full bg-destructive px-1.5 py-0.5 text-[0.65rem] font-semibold leading-none text-white">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </Link>
  );
}

function CenteredSpinner({ label }: { label: string }) {
  return (
    <div className="flex justify-center py-8">
      <Spinner aria-label={label} />
    </div>
  );
}

function EmptyText({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-body-sm text-muted-foreground">{children}</p>;
}
