import { Trans, useLingui } from "@lingui/react/macro";
import {
  BotAvatar,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  GroupAvatar,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Bot,
  Brain,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FileArchive,
  FileText,
  FolderKanban,
  Home,
  Inbox,
  LayoutGrid,
  Link2,
  Mail,
  Menu,
  MessagesSquare,
  PanelLeftClose,
  Plus,
  Settings2,
  Sliders,
  Store,
  Table2,
  Users,
  Workflow,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useReducer, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";
import { useWorkspaceApps } from "../../lib/use-lab";
import { useWorkspaceSidebarState, useWorkspaceTopBar } from "../shell/app-rail";
import { marketplaceEntry, marketplacePath } from "./resources/MarketplacePageLinks";
import { useSprintAvailability, useSprintNavigation } from "./sprints/SprintAvailability";
import "./workspace-shell.css";

/**
 * Unified HiFox-style workspace frame shared across Inbox, My Tickets, Board, Sprints,
 * Triage, Views, Projects, Agents, Automations, Document Library, Skills, People,
 * Marketplace, Mail, Calendar, CRM, and Artifacts.
 */
export function WorkspaceShellLayout() {
  const { t } = useLingui();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [, refreshSelection] = useReducer((value: number) => value + 1, 0);
  const queries = useSpaceQueries();
  const workspaceApps = useWorkspaceApps();
  const hasTopBar = useWorkspaceTopBar();
  const { collapsed: sidebarCollapsed, setCollapsed: setSidebarCollapsed } =
    useWorkspaceSidebarState();
  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const inboxStats = useQuery(queries.inbox.stats.queryOptions());
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const groupsQuery = useQuery(queries.groups.list.queryOptions());

  const spaces = spacesQuery.data?.spaces ?? [];
  const bound = useBoundSpaceId();
  const activeSpaceId =
    (bound === undefined ? selectedSpaceId() : bound) ??
    spacesQuery.data?.current?.id ??
    spaces[0]?.id ??
    "";
  const availability = useSprintAvailability(activeSpaceId);
  const { settings } = availability;
  const sprintNav = useSprintNavigation(availability);
  const activeSpace =
    spaces.find((space) => space.id === activeSpaceId) ?? spacesQuery.data?.current;
  const unreadCount = inboxStats.data?.unread ?? 0;
  const activeBots = (Array.isArray(botsQuery.data) ? botsQuery.data : []).filter(
    (bot) => !bot.archivedAt,
  );
  const activeGroups = (Array.isArray(groupsQuery.data) ? groupsQuery.data : []).filter(
    (group) => !group.archivedAt,
  );
  const mailEnabled = workspaceApps.some((app) => app.id === "mail");
  const calendarEnabled = workspaceApps.some((app) => app.id === "calendar");
  const collectionsEnabled = workspaceApps.some((app) => app.id === "collections");
  const memoryEnabled = workspaceApps.some((app) => app.id === "memory");

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(true);
  const [appsOpen, setAppsOpen] = useState(true);
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [orgOpen, setOrgOpen] = useState(true);
  const [tasksNavOpen, setTasksNavOpen] = useState(true);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, activeSpaceId]);
  const [outletSpace, setOutletSpace] = useState(() => ({
    spaceId: activeSpaceId,
    epoch: 0,
  }));
  if (activeSpaceId && activeSpaceId !== outletSpace.spaceId) {
    setOutletSpace({
      spaceId: activeSpaceId,
      // Remount the workspace route only when switching between two resolved spaces.
      // Initial resolution from "" to the default space keeps open dialogs and in-flight queries intact.
      epoch: outletSpace.spaceId ? outletSpace.epoch + 1 : outletSpace.epoch,
    });
  }
  const outletKey = `space-epoch-${outletSpace.epoch}`;

  function switchSpace(nextSpaceId: string) {
    if (!nextSpaceId || nextSpaceId === activeSpaceId) return;
    if (!selectSpace(nextSpaceId)) return;
    // Empty boards in two different spaces can have identical cached data.
    // A selection must still refresh the shell and reset space-specific forms.
    refreshSelection();
    void queryClient.invalidateQueries();
  }

  const homeItems = [
    { to: "/app/home", matchPath: "/app/home", label: t`首页`, icon: Home },
    {
      to: "/app/inbox",
      matchPath: "/app/inbox",
      label: t`收件箱`,
      icon: Inbox,
      badge: unreadCount,
    },
    { to: "/app/board/mine", matchPath: "/app/board/mine", label: t`我的任务`, icon: CheckSquare },
    { to: "/app/board/agents", matchPath: "/app/board/agents", label: t`全部 Agent`, icon: Bot },
    {
      to: marketplaceEntry("agents", location.pathname, activeSpaceId),
      matchPath: marketplacePath,
      label: t`统一市场`,
      icon: Store,
    },
    { to: "/app/board/people", matchPath: "/app/board/people", label: t`成员与资源`, icon: Users },
  ];

  const webAppItems = [
    ...(mailEnabled ? [{ to: "/app/mail", label: t`邮件`, icon: Mail }] : []),
    ...(calendarEnabled ? [{ to: "/app/calendar", label: t`日历`, icon: Calendar }] : []),
    ...(collectionsEnabled ? [{ to: "/app/collections", label: t`CRM`, icon: Table2 }] : []),
    ...(memoryEnabled ? [{ to: "/app/memory", label: t`记忆库`, icon: Brain }] : []),
    { to: "/app/artifacts", label: t`产物`, icon: FileArchive },
  ];

  const taskSubItems: Array<{ to: string; label: string }> = [
    ...(sprintNav ? [{ to: sprintNav.to, label: sprintNav.label }] : []),
    ...(settings.isSuccess && settings.data.triageEnabled
      ? [{ to: "/app/board/triage", label: t`分拣台` }]
      : []),
    { to: "/app/board/views", label: t`视图` },
    { to: "/app/board/projects", label: t`专项` },
  ];

  const spaceSecondaryItems: Array<{ to: string; label: string; icon: typeof LayoutGrid }> = [
    { to: "/app/board/inspections", label: t`组织巡检看板`, icon: Activity },
    { to: "/app/board/automations", label: t`Agent 自动化`, icon: Zap },
    { to: "/app/documents", label: t`文档库`, icon: FileText },
    { to: "/app/board/skills", label: t`技能与连接器`, icon: Wrench },
  ];

  function renderSpaceTree() {
    const boardActive = location.pathname === "/app/board";
    return (
      <div className="rk-workspace-space-tree">
        <div className="rk-workspace-task-row">
          <NavLink
            to="/app/board"
            className="rk-workspace-nav-link min-w-0 flex-1"
            data-active={boardActive || undefined}
          >
            <LayoutGrid className="size-4 shrink-0" />
            <span className="truncate">
              <Trans>任务</Trans>
            </span>
          </NavLink>
          <button
            type="button"
            className="rk-workspace-icon-action"
            aria-label={tasksNavOpen ? t`收起任务导航` : t`展开任务导航`}
            aria-expanded={tasksNavOpen}
            onClick={() => setTasksNavOpen((open) => !open)}
          >
            {tasksNavOpen ? (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
        {tasksNavOpen ? (
          <div className="rk-workspace-sublist">
            {taskSubItems.map(({ to, label }) => {
              const active = location.pathname === to || location.pathname.startsWith(`${to}/`);
              return (
                <NavLink
                  key={to}
                  to={to}
                  className="rk-workspace-nav-link rk-workspace-nav-sublink"
                  data-active={active || undefined}
                >
                  <span className="truncate">{label}</span>
                </NavLink>
              );
            })}
          </div>
        ) : null}
        {spaceSecondaryItems.map(({ to, label, icon: Icon }) => {
          const active = location.pathname === to || location.pathname.startsWith(`${to}/`);
          return (
            <NavLink
              key={to}
              to={to}
              className="rk-workspace-nav-link"
              data-active={active || undefined}
            >
              <Icon className="size-4 shrink-0" />
              <span className="truncate">{label}</span>
            </NavLink>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="rk-workspace-shell"
      data-testid="workspace-shell"
      data-rakazo-surface="workspace"
      data-topbar={hasTopBar || undefined}
    >
      {!sidebarCollapsed ? (
        <aside
          className="rk-workspace-sidebar app-drag"
          data-mobile-open={mobileMenuOpen || undefined}
        >
          <div className="rk-workspace-sidebar-head">
            <Button
              size="icon-sm"
              variant="ghost"
              className="rk-workspace-mobile-toggle app-no-drag shrink-0"
              aria-label={mobileMenuOpen ? t`收起工作空间导航` : t`展开工作空间导航`}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
            </Button>
            <div className="rk-workspace-brand">
              {!hasTopBar ? <span className="rk-workspace-brand-mark">R</span> : null}
              <span className="truncate text-body-sm font-semibold">
                {hasTopBar ? t`首页` : (activeSpace?.name ?? t`首页`)}
              </span>
            </div>
            <div className="app-no-drag flex shrink-0 items-center gap-1">
              {hasTopBar ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="hidden text-muted-foreground md:inline-flex"
                  aria-label={t`收起侧边栏`}
                  title={t`收起侧边栏`}
                  onClick={() => setSidebarCollapsed(true)}
                >
                  <PanelLeftClose className="size-4" />
                </Button>
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="default"
                      className="shrink-0"
                      aria-label={t`新建任务或对话`}
                      title={t`新建任务或对话`}
                    />
                  }
                >
                  <Plus className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="app-no-drag min-w-44">
                  <DropdownMenuItem onClick={() => navigate("/app/board?detail=new")}>
                    <Plus className="size-4" />
                    <Trans>新建任务</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate("/app")}>
                    <MessagesSquare className="size-4" />
                    <Trans>发起对话</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate("/app/board/settings/spaces")}>
                    <FolderKanban className="size-4" />
                    <Trans>管理空间</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <nav className="rk-workspace-nav app-no-drag" aria-label={t`工作空间导航`}>
            <div className="rk-workspace-section">
              {homeItems.map(({ to, matchPath: targetPath, label, icon: Icon, badge }) => {
                const active = location.pathname === targetPath;
                return (
                  <NavLink
                    key={targetPath}
                    to={to}
                    className="rk-workspace-nav-link"
                    data-active={active || undefined}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{label}</span>
                    {badge && badge > 0 ? (
                      <span className="rk-workspace-badge">{badge > 99 ? "99+" : badge}</span>
                    ) : null}
                  </NavLink>
                );
              })}
            </div>

            <div className="rk-workspace-section">
              <button
                type="button"
                className="rk-workspace-section-toggle"
                aria-expanded={chatsOpen}
                onClick={() => setChatsOpen((open) => !open)}
              >
                <span>
                  <Trans>对话</Trans>
                </span>
                {chatsOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
              {chatsOpen ? (
                <div className="rk-workspace-section-body">
                  {activeBots.slice(0, 5).map((bot) => (
                    <Link key={bot.id} to={`/app/${bot.id}`} className="rk-workspace-chat-row">
                      <BotAvatar
                        avatarSet={bot.avatarSet}
                        color={bot.color}
                        identity={bot.id}
                        size={20}
                      />
                      <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                    </Link>
                  ))}
                  {activeGroups.slice(0, 3).map((group) => (
                    <Link
                      key={group.id}
                      to={`/app/g/${group.id}`}
                      className="rk-workspace-chat-row"
                    >
                      <GroupAvatar members={group.members ?? []} size={20} />
                      <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    </Link>
                  ))}
                  <Link to="/app" className="rk-workspace-nav-link rk-workspace-more-link">
                    <MessagesSquare className="size-3.5 shrink-0" />
                    <span className="truncate">
                      <Trans>进入全部对话</Trans>
                    </span>
                  </Link>
                </div>
              ) : null}
            </div>

            <div className="rk-workspace-section">
              <button
                type="button"
                className="rk-workspace-section-toggle"
                aria-expanded={appsOpen}
                onClick={() => setAppsOpen((open) => !open)}
              >
                <span>
                  <Trans>Web 应用</Trans>
                </span>
                {appsOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
              {appsOpen ? (
                <div className="rk-workspace-section-body">
                  {webAppItems.map(({ to, label, icon: Icon }) => {
                    const active =
                      location.pathname === to || location.pathname.startsWith(`${to}/`);
                    return (
                      <NavLink
                        key={to}
                        to={to}
                        className="rk-workspace-nav-link"
                        data-active={active || undefined}
                      >
                        <Icon className="size-4 shrink-0" />
                        <span className="truncate">{label}</span>
                      </NavLink>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="rk-workspace-section">
              <button
                type="button"
                className="rk-workspace-section-toggle"
                aria-expanded={spacesOpen}
                onClick={() => setSpacesOpen((open) => !open)}
              >
                <span>
                  <Trans>我的空间</Trans>
                </span>
                {spacesOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
              {spacesOpen ? (
                <div className="rk-workspace-section-body">
                  {spaces.length > 0
                    ? spaces.map((space) => {
                        const isCurrent = space.id === activeSpaceId;
                        return (
                          <div key={space.id} className="rk-workspace-space-group">
                            <div
                              className="rk-workspace-space-header"
                              data-active={isCurrent || undefined}
                            >
                              <button
                                type="button"
                                className="rk-workspace-space-trigger"
                                aria-expanded={isCurrent}
                                onClick={() => switchSpace(space.id)}
                              >
                                <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate">{space.name}</span>
                              </button>
                              <div className="rk-workspace-space-actions">
                                <button
                                  type="button"
                                  className="rk-workspace-icon-action"
                                  aria-label={t`在 ${space.name} 新建任务`}
                                  title={t`在此新建任务`}
                                  onClick={() => {
                                    if (!isCurrent) switchSpace(space.id);
                                    navigate("/app/board?detail=new");
                                  }}
                                >
                                  <Plus className="size-3.5" />
                                </button>
                                <Link
                                  to={`/app/board/settings/spaces/${space.id}/general`}
                                  className="rk-workspace-icon-action"
                                  aria-label={t`${space.name} 空间设置`}
                                  title={t`空间设置`}
                                >
                                  <Sliders className="size-3.5" />
                                </Link>
                              </div>
                            </div>
                            {isCurrent ? renderSpaceTree() : null}
                          </div>
                        );
                      })
                    : renderSpaceTree()}
                </div>
              ) : null}
            </div>

            <div className="rk-workspace-section">
              <button
                type="button"
                className="rk-workspace-section-toggle"
                aria-expanded={orgOpen}
                onClick={() => setOrgOpen((open) => !open)}
              >
                <span>
                  <Trans>组织</Trans>
                </span>
                {orgOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
              {orgOpen ? (
                <div className="rk-workspace-section-body">
                  <Link to="/app/board/settings/external-sync" className="rk-workspace-nav-link">
                    <Link2 className="size-4 shrink-0" />
                    <span className="truncate">
                      <Trans>外部应用集成</Trans>
                    </span>
                  </Link>
                  <Link to="/app/board/settings/n8n" className="rk-workspace-nav-link">
                    <Workflow className="size-4 shrink-0" />
                    <span className="truncate">
                      <Trans>n8n 流程自动化</Trans>
                    </span>
                  </Link>
                  {activeSpaceId ? (
                    <Link
                      to={`/app/board/settings/spaces/${activeSpaceId}/general`}
                      className="rk-workspace-nav-link"
                    >
                      <Sliders className="size-4 shrink-0" />
                      <span className="truncate">
                        <Trans>空间设置</Trans>
                      </span>
                    </Link>
                  ) : null}
                  <Link to="/app/board/settings/general" className="rk-workspace-nav-link">
                    <Settings2 className="size-4 shrink-0" />
                    <span className="truncate">
                      <Trans>全部设置</Trans>
                    </span>
                  </Link>
                </div>
              ) : null}
            </div>
          </nav>
        </aside>
      ) : null}

      <div className="rk-workspace-main">
        <Outlet key={outletKey} context={activeSpaceId} />
      </div>
    </div>
  );
}
