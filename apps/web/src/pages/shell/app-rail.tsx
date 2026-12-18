import { Trans, useLingui } from "@lingui/react/macro";
import type { WorkspaceAppDescriptor, WorkspaceAppId } from "@rakazo/contracts";
import { workspaceAppLabel } from "@rakazo/i18n/workspace-apps";
import { Button, buttonVariants, cn, TooltipProvider } from "@rakazo/ui-web";
import {
  Brain,
  Calendar,
  Home,
  Mail,
  MessagesSquare,
  Monitor,
  Settings2,
  SquareKanban,
  Table2,
  Users,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { createContext, Suspense, use, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, matchPath, Outlet, useLocation } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { PageLoading } from "../../components/PageLoading";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge, windowChromeKind } from "../../lib/platform/desktop";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { useQueryUserId } from "../../lib/query/query";
import type { Organization } from "../../lib/spaces/organizations";
import { switchOrganization, useOrganizations } from "../../lib/spaces/organizations";
import type { TopBarUser } from "./workspace-topbar";

const WorkspaceTopBar = lazyComponent(() =>
  import("./workspace-topbar").then((module) => module.WorkspaceTopBar),
);

type OpenSpaceChat = (spaceId: string, path: string) => void;

const WORKSPACE_SIDEBAR_STORAGE_KEY = "rakazo:workspace:sidebar-collapsed";

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(WORKSPACE_SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const AppRailContext = createContext<{
  shown: boolean;
  topBar: boolean;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  openSpaceChat: RefObject<OpenSpaceChat | undefined>;
} | null>(null);

/** True when the rail is on screen from the md breakpoint up and holds the window controls there. */
export function useAppRail() {
  return use(AppRailContext)?.shown ?? false;
}

/** True when the HiFox-style global top bar is active and owns the desktop window controls. */
export function useWorkspaceTopBar() {
  return use(AppRailContext)?.topBar ?? false;
}

/** Shared collapse state for the workspace sidebar so the top bar can restore it. */
export function useWorkspaceSidebarState() {
  const context = use(AppRailContext);
  return {
    collapsed: context?.sidebarCollapsed ?? false,
    setCollapsed: context?.setSidebarCollapsed ?? (() => undefined),
  };
}

/** Lets the rail switch organizations in place while this shell is open. */
export function useRailSpaceSwitch(openSpaceChat: OpenSpaceChat) {
  const rail = use(AppRailContext);
  useLayoutEffect(() => {
    if (!rail) return;
    rail.openSpaceChat.current = openSpaceChat;
    return () => {
      if (rail.openSpaceChat.current === openSpaceChat) rail.openSpaceChat.current = undefined;
    };
  }, [rail, openSpaceChat]);
}

/**
 * Chats and workspace apps share one frame, so switching between them keeps the rail in place.
 * The rail shows when at least one workspace app is enabled, or for someone in more than one
 * organization.
 */
export function AppRailLayout({
  apps,
  topBar = false,
  user,
}: {
  apps: readonly WorkspaceAppDescriptor[];
  topBar?: boolean;
  user?: TopBarUser;
}) {
  const { pathname } = useLocation();
  const { organizations, activeOrganizationId } = useOrganizations();
  const showOrganizations = organizations.length > 1;
  const shown = apps.length > 0 || showOrganizations;
  const showTopBar = topBar && shown;
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(readSidebarCollapsed);
  const setSidebarCollapsed = (collapsed: boolean) => {
    setSidebarCollapsedState(collapsed);
    try {
      window.localStorage.setItem(WORKSPACE_SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // Ignore restricted storage environments.
    }
  };
  const openSpaceChat = useRef<OpenSpaceChat | undefined>(undefined);
  const context = useMemo(
    () => ({
      shown,
      topBar: showTopBar,
      sidebarCollapsed,
      setSidebarCollapsed,
      openSpaceChat,
    }),
    [shown, showTopBar, sidebarCollapsed],
  );
  const isChatPath =
    pathname === "/app" ||
    pathname.startsWith("/app/g/") ||
    (/^\/app\/[^/]+$/.test(pathname) &&
      !["board", "inbox", "mail", "calendar", "collections", "documents", "artifacts"].includes(
        pathname.slice("/app/".length),
      ));
  const isSettingsPath =
    matchPath({ path: "/app/board/settings/*", end: false }, pathname) !== null;
  const standaloneRail = showTopBar && !isChatPath && !isSettingsPath && sidebarCollapsed;
  // The same tree either way, so the rail appearing never remounts the page beside it.
  return (
    <AppRailContext value={context}>
      <div className={`flex h-full min-w-0 flex-col ${showTopBar ? "bg-sidebar" : ""}`}>
        {showTopBar ? (
          <Suspense fallback={<div className="app-drag h-11 shrink-0 bg-sidebar" />}>
            <WorkspaceTopBar
              apps={apps}
              organizations={organizations}
              activeOrganizationId={activeOrganizationId}
              openSpaceChat={openSpaceChat}
              user={user}
              sidebarCollapsed={sidebarCollapsed}
              onExpandSidebar={() => setSidebarCollapsed(false)}
              showSidebarRestore={!isChatPath && !isSettingsPath}
            />
          </Suspense>
        ) : null}
        <div className={`flex min-h-0 min-w-0 flex-1 ${showTopBar ? "px-2 pb-2" : ""}`}>
          {shown ? (
            <AppRail
              apps={apps}
              topBar={showTopBar}
              standalone={standaloneRail}
              organizations={!showTopBar && showOrganizations ? organizations : []}
              activeOrganizationId={activeOrganizationId}
              openSpaceChat={openSpaceChat}
            />
          ) : null}
          <div className={`h-full min-h-0 min-w-0 flex-1 ${standaloneRail ? "ps-2" : ""}`}>
            <div
              className={
                showTopBar && isChatPath
                  ? "h-full min-h-0 min-w-0 overflow-hidden rounded-e-xl border border-border bg-card shadow-xs"
                  : "h-full min-h-0 min-w-0"
              }
            >
              {/* A page still loading leaves the rail on screen instead of blanking the window. */}
              <Suspense fallback={shown ? null : <PageLoading />}>
                <Outlet />
              </Suspense>
            </div>
          </div>
        </div>
      </div>
    </AppRailContext>
  );
}

/** Shorter than the app-wide delay so icon-only navigation reveals its labels promptly. */
export const SIDEBAR_TOOLTIP_DELAY_MS = 100;

/** Matches the sidebar header's 36px icon controls so the top row aligns across rail and sidebar. */
const RAIL_TILE = "app-no-drag size-9 rounded-lg focus-visible:ring-inset";

/** Only frameless DOM window controls widen the rail to 72px; macOS and web share the 52px rail. */
export function isWideAppRail(desktop = desktopBridge()) {
  return windowChromeKind(desktop) === "controls";
}

/** Narrow icon rail; on macOS the native traffic lights span past its border, while frameless controls widen it to fit. */
function AppRail({
  apps,
  topBar,
  standalone,
  organizations,
  activeOrganizationId,
  openSpaceChat,
}: {
  apps: readonly WorkspaceAppDescriptor[];
  topBar: boolean;
  standalone: boolean;
  organizations: Organization[];
  activeOrganizationId: string | null;
  openSpaceChat: RefObject<OpenSpaceChat | undefined>;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const { pathname } = useLocation();
  const desktop = desktopBridge();
  const hasWindowChrome = windowChromeKind(desktop) !== "none";
  const railOwnsChrome = hasWindowChrome && !topBar;
  const hasApps = apps.length > 0;
  const boardEnabled = apps.some((app) => app.id === "board");
  const appMeta: Record<WorkspaceAppId, { label: string; icon: ReactNode }> = {
    mail: { label: workspaceAppLabel("mail"), icon: <Mail strokeWidth={1.75} /> },
    calendar: { label: workspaceAppLabel("calendar"), icon: <Calendar strokeWidth={1.75} /> },
    board: { label: workspaceAppLabel("board"), icon: <SquareKanban strokeWidth={1.75} /> },
    collections: { label: workspaceAppLabel("collections"), icon: <Table2 strokeWidth={1.75} /> },
    memory: { label: workspaceAppLabel("memory"), icon: <Brain strokeWidth={1.75} /> },
  };
  const isSettingsPath =
    matchPath({ path: "/app/board/settings/*", end: false }, pathname) !== null;
  const isComputersPath =
    matchPath({ path: "/app/board/settings/computers", end: false }, pathname) !== null;
  const isHomePath =
    topBar &&
    boardEnabled &&
    (matchPath({ path: "/app/home", end: false }, pathname) !== null ||
      matchPath({ path: "/app/inbox", end: false }, pathname) !== null ||
      matchPath({ path: "/app/board/mine", end: false }, pathname) !== null);
  const isPeoplePath =
    topBar &&
    boardEnabled &&
    matchPath({ path: "/app/board/people", end: false }, pathname) !== null;
  const isBoardAuxiliaryPath =
    matchPath({ path: "/app/inbox", end: false }, pathname) !== null ||
    matchPath({ path: "/app/documents", end: false }, pathname) !== null ||
    matchPath({ path: "/app/artifacts", end: false }, pathname) !== null;
  const activeAppId =
    isSettingsPath || isHomePath || isPeoplePath
      ? null
      : (apps.find((app) => matchPath({ path: app.webPath, end: false }, pathname) !== null)?.id ??
        (isBoardAuxiliaryPath ? "board" : null));
  const isChatsActive = activeAppId === null && !isSettingsPath && !isHomePath && !isPeoplePath;
  const railSizing = topBar
    ? standalone
      ? "w-13 rounded-xl border border-border bg-card pt-2.5 shadow-2xs"
      : "w-13 rounded-s-xl border-y border-s border-border bg-card pt-2.5 shadow-2xs"
    : isWideAppRail(desktop)
      ? "w-18 border-e border-sidebar-border bg-sidebar pt-5"
      : railOwnsChrome
        ? "w-13 border-e border-sidebar-border bg-sidebar pt-5"
        : "w-13 border-e border-sidebar-border bg-sidebar pt-2";
  return (
    <TooltipProvider delay={SIDEBAR_TOOLTIP_DELAY_MS}>
      <nav
        data-testid="app-rail"
        aria-label={t`Sections`}
        className={`app-drag hidden shrink-0 flex-col items-center gap-1.5 overflow-y-auto pb-3 md:flex ${railSizing}`}
      >
        {railOwnsChrome ? <WindowChrome className="mb-2" inRail /> : null}
        {topBar ? (
          <IconTooltip label={t`首页`} side="inline-end">
            <Link
              to={boardEnabled ? "/app/home" : "/app"}
              aria-label={t`Rakazo 首页`}
              className="app-no-drag mb-2 flex size-8 items-center justify-center rounded-lg bg-primary text-body-sm font-semibold text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
            >
              R
            </Link>
          </IconTooltip>
        ) : null}
        {organizations.map((organization) => (
          <OrganizationButton
            key={organization.id}
            organization={organization}
            current={organization.id === activeOrganizationId}
            onSwitch={() => void switchOrganization(userId, organization, openSpaceChat.current)}
          />
        ))}
        {organizations.length > 0 && hasApps ? (
          <div className="my-1 w-9 border-t border-sidebar-border" />
        ) : null}
        {hasApps ? (
          <>
            {topBar && boardEnabled ? (
              <RailLink to="/app/home" label={t`首页`} active={isHomePath}>
                <Home strokeWidth={1.75} />
              </RailLink>
            ) : null}
            <RailLink to="/app" label={t`Chats`} active={isChatsActive}>
              <MessagesSquare strokeWidth={1.75} />
            </RailLink>
            {topBar && boardEnabled ? (
              <RailLink to="/app/board/people" label={t`成员`} active={isPeoplePath}>
                <Users strokeWidth={1.75} />
              </RailLink>
            ) : null}
            {topBar ? <div className="my-0.5 w-6 border-t border-sidebar-border" /> : null}
            {apps.map((app) => {
              const meta = appMeta[app.id as WorkspaceAppId];
              return (
                <RailLink
                  key={app.id}
                  to={app.webPath}
                  label={meta.label}
                  active={activeAppId === app.id}
                >
                  {meta.icon}
                </RailLink>
              );
            })}
            <div className="mt-auto flex flex-col items-center gap-1.5 pt-2">
              {topBar && boardEnabled ? (
                <RailLink
                  to="/app/board/settings/computers"
                  label={t`本地机器与服务`}
                  active={isComputersPath}
                >
                  <span className="relative flex items-center justify-center">
                    <Monitor strokeWidth={1.75} className="size-4" />
                    <span className="rk-rail-status-dot" aria-hidden="true" />
                  </span>
                </RailLink>
              ) : null}
              <RailLink
                to="/app/board/settings/general"
                label={t`设置`}
                active={isSettingsPath && !isComputersPath}
              >
                <Settings2 strokeWidth={1.75} />
              </RailLink>
            </div>
          </>
        ) : null}
      </nav>
    </TooltipProvider>
  );
}

function OrganizationButton({
  organization,
  current,
  onSwitch,
}: {
  organization: Organization;
  current: boolean;
  onSwitch: () => void;
}) {
  const unread = !current && organization.hasUnread === true;
  return (
    <IconTooltip label={organization.name} side="inline-end">
      <Button
        variant="ghost"
        size="icon-lg"
        aria-current={current ? "true" : undefined}
        className={`${RAIL_TILE} relative ${current ? "bg-sidebar-accent" : ""}`}
        onClick={current ? undefined : onSwitch}
      >
        <span
          aria-hidden="true"
          className={`flex size-7 items-center justify-center rounded-md text-body-sm font-medium ${current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
        >
          {Array.from(organization.name.trim())[0]?.toUpperCase() ?? ""}
        </span>
        <span className="sr-only">{organization.name}</span>
        {unread ? (
          <>
            <span
              aria-hidden="true"
              data-organization-unread-dot
              className="absolute end-1.5 top-1.5 size-2 rounded-full bg-unread ring-2 ring-sidebar"
            />
            <span className="sr-only">
              <Trans> (unread)</Trans>
            </span>
          </>
        ) : null}
      </Button>
    </IconTooltip>
  );
}

function RailLink({
  to,
  label,
  active,
  children,
}: {
  to: string;
  label: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <IconTooltip label={label} side="inline-end">
      <Link
        to={to}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        className={cn(
          buttonVariants({ variant: "ghost", size: "icon-lg" }),
          RAIL_TILE,
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {children}
      </Link>
    </IconTooltip>
  );
}
