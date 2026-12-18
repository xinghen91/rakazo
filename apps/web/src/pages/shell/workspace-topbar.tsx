import { Trans, useLingui } from "@lingui/react/macro";
import type { WorkspaceAppDescriptor } from "@rakazo/contracts";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
} from "@rakazo/ui-web";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  MessagesSquare,
  Monitor,
  Palette,
  PanelLeftOpen,
  RotateCw,
  Search,
  Settings2,
  UserCircle2,
} from "lucide-react";
import type { RefObject } from "react";
import { Suspense, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { IconTooltip } from "../../components/IconTooltip";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge, windowChromeKind } from "../../lib/platform/desktop";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { queryClient, useQueryUserId } from "../../lib/query/query";
import {
  organizationsQuery,
  type Organization,
} from "../../lib/spaces/organizations";
import { switchOrganization } from "../../lib/spaces/organizations";
import { useEventListener } from "../../lib/use-event-listener";
import "../space/workspace-shell.css";
import { isApplePlatform } from "./shell-shortcuts";

const WorkspaceQuickSearch = lazyComponent(() =>
  import("./workspace-quick-search").then((module) => module.WorkspaceQuickSearch),
);

type OpenSpaceChat = (spaceId: string, path: string) => void;

export type TopBarUser = {
  name?: string | null;
  email?: string | null;
} | null;

function initialOf(value: string | null | undefined, fallback: string) {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  return Array.from(trimmed)[0]?.toUpperCase() ?? fallback;
}

export function WorkspaceTopBar({
  apps,
  organizations,
  activeOrganizationId,
  openSpaceChat,
  user,
  sidebarCollapsed,
  onExpandSidebar,
  showSidebarRestore,
}: {
  apps: readonly WorkspaceAppDescriptor[];
  organizations: Organization[];
  activeOrganizationId: string | null;
  openSpaceChat: RefObject<OpenSpaceChat | undefined>;
  user?: TopBarUser;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  showSidebarRestore: boolean;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const userId = useQueryUserId();
  function refreshOrganizations() {
    void queryClient.invalidateQueries({ queryKey: organizationsQuery(userId).queryKey });
  }
  const hasWindowChrome = windowChromeKind(desktopBridge()) !== "none";
  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const activeOrg =
    organizations.find((organization) => organization.id === activeOrganizationId) ??
    organizations[0];
  const orgLabel = activeOrg?.name ?? t`工作空间`;
  const userLabel = user?.name?.trim() || user?.email?.trim() || t`账户`;
  const userInitial = initialOf(user?.name ?? user?.email, "R");
  const isChatRoute =
    pathname === "/app" ||
    pathname.startsWith("/app/g/") ||
    (/^\/app\/[^/]+$/.test(pathname) &&
      !["board", "inbox", "mail", "calendar", "collections", "documents", "artifacts"].includes(
        pathname.slice("/app/".length),
      ));

  useEventListener(typeof window === "undefined" ? null : window, "keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== "k") return;
    if (isChatRoute) return;
    event.preventDefault();
    setSearchOpen((current) => !current);
  });

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <div
        className="rk-topbar app-drag"
        data-testid="workspace-topbar"
        role="toolbar"
        aria-label={t`全局导航`}
      >
        <div className="rk-topbar-left">
          {hasWindowChrome ? <WindowChrome className="me-1" /> : null}
          <DropdownMenu onOpenChange={(open) => open && refreshOrganizations()}>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rk-topbar-org app-no-drag gap-1.5 px-2"
                  aria-label={t`组织菜单，${orgLabel}`}
                />
              }
            >
              <span className="rk-topbar-org-badge" aria-hidden="true">
                {initialOf(activeOrg?.name, "R")}
              </span>
              <span className="max-w-36 truncate text-body-sm font-medium">{orgLabel}</span>
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="app-no-drag min-w-52">
              {organizations.map((organization) => {
                const current = organization.id === activeOrg?.id;
                return (
                  <DropdownMenuItem
                    key={organization.id}
                    onClick={() => {
                      if (!current) {
                        void switchOrganization(userId, organization, openSpaceChat.current);
                      }
                    }}
                  >
                    <span className="rk-topbar-org-badge" aria-hidden="true">
                      {initialOf(organization.name, "R")}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{organization.name}</span>
                    {current ? <Check className="size-3.5 text-primary" /> : null}
                  </DropdownMenuItem>
                );
              })}
              {organizations.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/general")}>
                <Settings2 className="size-4" />
                <Trans>组织设置</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/spaces")}>
                <Monitor className="size-4" />
                <Trans>空间管理</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {showSidebarRestore && sidebarCollapsed ? (
            <IconTooltip label={t`展开侧边栏`}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="app-no-drag text-muted-foreground"
                aria-label={t`展开侧边栏`}
                onClick={onExpandSidebar}
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </Button>
            </IconTooltip>
          ) : null}
        </div>

        <div className="rk-topbar-center app-no-drag">
          <div className="hidden items-center gap-0.5 sm:flex">
            <IconTooltip label={t`后退`}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t`后退`}
                onClick={() => navigate(-1)}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
              </Button>
            </IconTooltip>
            <IconTooltip label={t`前进`}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t`前进`}
                onClick={() => navigate(1)}
              >
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </IconTooltip>
            <IconTooltip label={t`刷新`}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t`刷新`}
                onClick={() => void handleRefresh()}
              >
                <RotateCw
                  className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
              </Button>
            </IconTooltip>
          </div>
          <button
            type="button"
            className="rk-topbar-search"
            aria-label={t`搜索`}
            data-testid="workspace-topbar-search"
            onClick={() => setSearchOpen(true)}
          >
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left text-caption text-muted-foreground">
              <Trans>搜索</Trans>
            </span>
            <Kbd className="hidden sm:inline-flex">{isApplePlatform() ? "⌘K" : "Ctrl K"}</Kbd>
          </button>
        </div>

        <div className="rk-topbar-right app-no-drag">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-full"
                  aria-label={t`用户菜单`}
                  title={userLabel}
                />
              }
            >
              <span className="rk-topbar-user-avatar" aria-hidden="true">
                {userInitial}
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="app-no-drag min-w-48">
              <div className="px-2 py-1.5">
                <p className="truncate text-body-sm font-medium">{userLabel}</p>
                {user?.email && user.email !== userLabel ? (
                  <p className="truncate text-caption text-muted-foreground">{user.email}</p>
                ) : null}
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/profile")}>
                <UserCircle2 className="size-4" />
                <Trans>个人资料</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/preferences")}>
                <Palette className="size-4" />
                <Trans>偏好设置</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/computers")}>
                <Monitor className="size-4" />
                <Trans>本地机器与服务</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/app/board/settings/general")}>
                <Settings2 className="size-4" />
                <Trans>全部设置</Trans>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/app")}>
                <MessagesSquare className="size-4" />
                <Trans>打开对话</Trans>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {searchOpen ? (
        <Suspense fallback={null}>
          <WorkspaceQuickSearch open={searchOpen} onOpenChange={setSearchOpen} apps={apps} />
        </Suspense>
      ) : null}
    </>
  );
}
