import { Trans, useLingui } from "@lingui/react/macro";
import { Button, OptionSelect } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Bot,
  CheckSquare,
  FileText,
  Filter,
  FolderKanban,
  Inbox,
  Layers,
  LayoutGrid,
  Menu,
  Plus,
  Settings2,
  Sliders,
  Store,
  Users,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useReducer, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { useBoundSpaceId } from "../../lib/query/space-rpc";
import { marketplaceEntry } from "./resources/MarketplacePageLinks";
import { useSprintAvailability, useSprintNavigation } from "./sprints/SprintAvailability";
import "./workspace-shell.css";

/**
 * Unified HiFox-style workspace frame shared across Inbox, My Tickets, Board, Sprints,
 * Triage, Views, Projects, Agents, Automations, Document Library, Skills, and People.
 */
export function WorkspaceShellLayout() {
  const { t } = useLingui();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [, refreshSelection] = useReducer((value: number) => value + 1, 0);
  const queries = useSpaceQueries();
  const spacesQuery = useQuery(queries.spaces.list.queryOptions());
  const inboxStats = useQuery(queries.inbox.stats.queryOptions());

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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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
    { to: "/app/inbox", label: t`收件箱`, icon: Inbox, badge: unreadCount },
    { to: "/app/board/mine", label: t`我的任务`, icon: CheckSquare },
    { to: "/app/board/agents", label: t`全部 Agent`, icon: Bot },
    {
      to: marketplaceEntry("agents", location.pathname, activeSpaceId),
      label: t`统一市场`,
      icon: Store,
    },
    { to: "/app/board/people", label: t`成员与资源`, icon: Users },
  ];

  const spaceItems: Array<{ to: string; label: string; icon: typeof LayoutGrid; exact?: boolean }> =
    [
      { to: "/app/board", label: t`任务`, icon: LayoutGrid, exact: true },
      ...(sprintNav ? [sprintNav] : []),
      ...(settings.isSuccess && settings.data.triageEnabled
        ? [{ to: "/app/board/triage", label: t`分拣台`, icon: Filter }]
        : []),
      { to: "/app/board/views", label: t`视图`, icon: Layers },
      { to: "/app/board/projects", label: t`专项`, icon: FolderKanban },
      { to: "/app/board/inspections", label: t`组织巡检看板`, icon: Activity },
      { to: "/app/board/automations", label: t`Agent 自动化`, icon: Zap },
      { to: "/app/documents", label: t`文档库`, icon: FileText },
      { to: "/app/board/skills", label: t`技能与连接器`, icon: Wrench },
    ];

  return (
    <div className="rk-workspace-shell" data-testid="workspace-shell">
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
            <span className="rk-workspace-brand-mark">R</span>
            <span className="truncate text-body-sm font-semibold">
              {activeSpace?.name ?? t`工作空间`}
            </span>
          </div>
          <Button
            size="icon-sm"
            variant="default"
            className="app-no-drag shrink-0"
            aria-label={t`新建任务`}
            title={t`新建任务`}
            onClick={() => navigate("/app/board?detail=new")}
          >
            <Plus className="size-4" />
          </Button>
        </div>

        <nav className="rk-workspace-nav app-no-drag" aria-label={t`工作空间导航`}>
          <div className="rk-workspace-section">
            <p className="rk-workspace-section-label">
              <Trans>首页</Trans>
            </p>
            {homeItems.map(({ to, label, icon: Icon, badge }) => {
              const active = location.pathname === to;
              return (
                <NavLink
                  key={to}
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
            <div className="rk-workspace-section-label">
              <span>
                <Trans>当前空间</Trans>
              </span>
              {spaces.length > 1 ? (
                <OptionSelect
                  size="sm"
                  aria-label={t`切换空间`}
                  className="max-w-28"
                  value={activeSpaceId}
                  onValueChange={switchSpace}
                  options={spaces.map((space) => ({ value: space.id, label: space.name }))}
                />
              ) : null}
            </div>
            {spaceItems.map(({ to, label, icon: Icon, exact }) => {
              const active = exact
                ? location.pathname === to
                : location.pathname === to || location.pathname.startsWith(`${to}/`);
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
        </nav>

        <div className="rk-workspace-sidebar-footer app-no-drag">
          {activeSpaceId ? (
            <Link
              to={`/app/board/settings/spaces/${activeSpaceId}/general`}
              className="rk-workspace-nav-link"
            >
              <Sliders className="size-4 shrink-0" />
              <Trans>空间设置</Trans>
            </Link>
          ) : null}
          <Link to="/app/board/settings/general" className="rk-workspace-nav-link">
            <Settings2 className="size-4 shrink-0" />
            <Trans>全部设置</Trans>
          </Link>
        </div>
      </aside>

      <div className="rk-workspace-main">
        <Outlet key={outletKey} context={activeSpaceId} />
      </div>
    </div>
  );
}
