import { Trans, useLingui } from "@lingui/react/macro";
import type { Space } from "@rakazo/contracts";
import { CHANGELOG_URL } from "@rakazo/contracts";
import { Button, Disclosure, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bell,
  Blocks,
  BookOpenCheck,
  Bot,
  ChevronLeft,
  CircleDot,
  Cpu,
  FolderKanban,
  GitBranch,
  Info,
  Keyboard,
  KeyRound,
  Link2,
  Menu,
  Monitor,
  Palette,
  Plug,
  Settings2,
  SlidersHorizontal,
  Store,
  Tag,
  Tags,
  UserCircle2,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";
import { Suspense, useState } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useMatch,
  useNavigate,
} from "react-router-dom";
import { DesktopUpdateSection } from "../../components/DesktopUpdates";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { OrganizationMembersSettings } from "../../components/spaces/OrganizationMembersSettings";
import { WindowChrome } from "../../components/WindowChrome";
import { CLIENT_BUILD } from "../../lib/platform/client-build";
import { desktopBridge } from "../../lib/platform/desktop";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { useSpaceQueries } from "../../lib/query/query";
import { SpaceRpcProvider, useSpaceRpc } from "../../lib/query/space-rpc";
import { errorText } from "../../lib/query/user-error";
import { useOrganizations } from "../../lib/spaces/organizations";
import { ComputersSettings } from "../settings/center/ComputersSettings";
import { GitSettingsPage } from "../settings/center/GitSettingsPage";
import { NotificationsSettings } from "../settings/center/NotificationsSettings";
import { OrgGeneralSettings } from "../settings/center/OrgGeneralSettings";
import { PersonalTokensSettings } from "../settings/center/PersonalTokensSettings";
import { PreferencesSettings } from "../settings/center/PreferencesSettings";
import { ProfileSettings } from "../settings/center/ProfileSettings";
import { ShortcutsSettings } from "../settings/center/ShortcutsSettings";
import { TaskLabelsSettings } from "../settings/center/TaskLabelsSettings";
import { OrganizationModelsSettings } from "../settings/OrganizationModelsSettings";
import { SpacesSettingsPanel } from "../settings/SpacesSettingsPanel";
import { useAppRail, useWorkspaceTopBar } from "../shell/app-rail";
import { NewSpaceDialog } from "../shell/create-delete-dialogs";
import { OrgTaskFieldTab } from "./OrgTaskFieldTab";
import { OrgTaskLinkTab } from "./OrgTaskLinkTab";
import { OrgTaskStatusTab } from "./OrgTaskStatusTab";
import { PeopleDirectory } from "./PeopleDirectory";
import { marketplaceEntry, marketVisit, resourceType } from "./resources/MarketplacePageLinks";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { TaskTypesSettingsPage } from "./TaskTypesSettingsPage";
import "./org-task-settings.css";

const AgentManagementPage = lazyComponent(() =>
  import("./resources/AgentManagementPage").then((module) => module.AgentManagementPage),
);
const SkillManagementPage = lazyComponent(() =>
  import("./resources/SkillManagementPage").then((module) => module.SkillManagementPage),
);
const McpManagementPage = lazyComponent(() =>
  import("./resources/McpManagementPage").then((module) => module.McpManagementPage),
);
const LearningSettingsPanel = lazyComponent(() =>
  import("./resources/LearningSettingsPanel").then((module) => module.LearningSettingsPanel),
);
const CoordinationPage = lazyComponent(() =>
  import("./resources/CoordinationPage").then((module) => module.CoordinationPage),
);
const ExternalSyncSettingsPanel = lazyComponent(() =>
  import("./resources/ExternalSyncSettingsPanel").then(
    (module) => module.ExternalSyncSettingsPanel,
  ),
);
const N8nAutomationPanel = lazyComponent(() =>
  import("./resources/N8nAutomationPanel").then((module) => module.N8nAutomationPanel),
);
const ImportExportSettingsPanel = lazyComponent(() =>
  import("./resources/ImportExportSettingsPanel").then(
    (module) => module.ImportExportSettingsPanel,
  ),
);
const SETTINGS_ROOT = "/app/board/settings";

const resourcePaths = [
  "agents",
  "skills",
  "mcp",
  "coordination",
  "learning",
  "external-sync",
  "n8n",
  "import-export",
];

function SettingsNavigation({
  spaces,
  boardEnabled,
  target,
  onNavigate,
}: {
  onNavigate: () => void;
  spaces: Space[];
  boardEnabled: boolean;
  target?: string;
}) {
  const { t } = useLingui();
  const location = useLocation();
  const spacePath = useMatch(`${SETTINGS_ROOT}/spaces/:spaceId/*`);
  const groups = [
    {
      id: "management",
      label: t`管理`,
      items: [
        { id: "general", label: t`组织设置`, icon: Settings2 },
        { id: "spaces", label: t`空间`, icon: Blocks },
        { id: "people", label: t`成员`, icon: Users },
        { id: "models", label: t`模型与连接`, icon: Cpu },
        { id: "learning", label: t`能力提炼授权`, icon: BookOpenCheck },
        { id: "external-sync", label: t`外部同步与通道`, icon: Link2 },
        { id: "n8n", label: t`n8n 流程自动化`, icon: Workflow },
        { id: "import-export", label: t`导入与导出`, icon: ArrowLeftRight },
      ],
    },
    {
      id: "agents",
      label: t`Agent 和资源`,
      items: [
        { id: "marketplace", label: t`统一市场`, icon: Store },
        { id: "agents", label: t`Agent 配置`, icon: Bot },
        { id: "skills", label: t`Skill 配置`, icon: Wrench },
        { id: "mcp", label: t`MCP 配置`, icon: Plug },
        { id: "crews", label: t`小队`, icon: Users },
        { id: "computers", label: t`机器`, icon: Monitor },
        ...(boardEnabled ? [{ id: "coordination", label: t`行业与调度`, icon: Workflow }] : []),
      ],
    },
    {
      id: "my-spaces",
      label: t`我的空间`,
      items: spaces.map((space) => ({ id: space.id, label: space.name, icon: FolderKanban })),
    },
    {
      id: "defaults",
      label: t`全局默认设置`,
      items: [
        { id: "labels", label: t`任务标签`, icon: Tags },
        { id: "types", label: t`任务类型`, icon: Tag },
        { id: "statuses", label: t`任务状态`, icon: CircleDot },
        { id: "fields", label: t`自定义字段`, icon: SlidersHorizontal },
        { id: "links", label: t`任务关联类型`, icon: Link2 },
        { id: "git", label: t`Git 仓库与 Git 设置`, icon: GitBranch },
      ].filter(({ id }) => boardEnabled || id === "git"),
    },
    {
      id: "personal",
      label: t`我的设置`,
      items: [
        { id: "profile", label: t`个人资料`, icon: UserCircle2 },
        { id: "preferences", label: t`偏好设置`, icon: Palette },
        { id: "notifications", label: t`通知`, icon: Bell },
        { id: "tokens", label: t`个人访问令牌`, icon: KeyRound },
        { id: "shortcuts", label: t`快捷键`, icon: Keyboard },
      ],
    },
    { id: "other", label: t`其他`, items: [{ id: "about", label: t`关于与服务状态`, icon: Info }] },
  ];
  return (
    <nav className="org-settings-nav app-no-drag" aria-label={t`Settings sections`}>
      {groups.map((group) => (
        <Disclosure
          key={group.id}
          defaultOpen
          className="org-settings-group shrink-0"
          summary={group.label}
          summaryClassName="org-settings-group-label w-full justify-between"
        >
          {group.items.map(({ id, label, icon: Icon }) => {
            const isSpace = group.id === "my-spaces";
            const to =
              group.id === "agents" && id === "marketplace"
                ? marketplaceEntry(
                    resourceType(location.pathname.split("/").at(-1) ?? null),
                    location.pathname,
                    target,
                  )
                : isSpace
                  ? `${SETTINGS_ROOT}/spaces/${encodeURIComponent(id)}/general`
                  : `${SETTINGS_ROOT}/${id}`;
            const active = isSpace
              ? spacePath?.params.spaceId === id
              : location.pathname.replace(/\/$/, "") === to;
            const scoped = !isSpace && target && resourcePaths.includes(id);
            return (
              <Link
                key={id}
                onClick={onNavigate}
                to={scoped ? `${to}?spaceId=${encodeURIComponent(target)}` : to}
                className="org-settings-tab"
                data-active={active || undefined}
                aria-current={active ? "page" : undefined}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
              </Link>
            );
          })}
          {!group.items.length ? (
            <Link to={`${SETTINGS_ROOT}/spaces`} onClick={onNavigate} className="org-settings-tab">
              <Trans>View spaces</Trans>
            </Link>
          ) : null}
        </Disclosure>
      ))}
    </nav>
  );
}

export function OrgTaskSettingsPage({ boardEnabled }: { boardEnabled: boolean }) {
  const { t } = useLingui();
  const rail = useAppRail();
  const hasTopBar = useWorkspaceTopBar();
  const [menuOpen, setMenuOpen] = useState(false);
  const queries = useSpaceQueries();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const spaces = navigation.data?.spaces ?? [];
  const section = useMatch(`${SETTINGS_ROOT}/:section`)?.params.section?.toLowerCase();
  const { search, state, key } = useLocation();
  const resourceSpace =
    section && resourcePaths.includes(section)
      ? (new URLSearchParams(search).get("spaceId") ?? undefined)
      : undefined;
  const target = useMatch(`${SETTINGS_ROOT}/spaces/:spaceId/*`)?.params.spaceId ?? resourceSpace;
  const targetSpace = spaces.find(({ id }) => id === target);
  const visit = marketVisit(
    section,
    navigation.isSuccess ? targetSpace?.id : undefined,
    search,
    state,
  );
  const spaceName = target !== undefined ? targetSpace?.name : navigation.data?.current?.name;

  return (
    <div
      className="org-settings-shell"
      data-testid="org-settings-shell"
      data-rakazo-surface="settings"
      data-topbar={hasTopBar || undefined}
    >
      <aside id="settings-menu" className="org-settings-sidebar app-drag" data-open={menuOpen}>
        <div className="org-settings-brand">
          <span className="org-settings-brand-mark">R</span>
          <span className="org-settings-brand-name">{spaceName ?? t`工作空间`}</span>
        </div>
        <SettingsNavigation
          spaces={spaces}
          boardEnabled={boardEnabled}
          target={target}
          onNavigate={() => setMenuOpen(false)}
        />
        <div className="org-settings-sidebar-footer app-no-drag">
          <Link
            to={boardEnabled ? "/app/board" : "/app"}
            className="org-settings-tab org-settings-back"
            aria-label={boardEnabled ? t`Back to board` : t`Back to chats`}
          >
            <ChevronLeft className="size-4" />
            <Trans>返回工作空间</Trans>
          </Link>
        </div>
      </aside>
      <div className="org-settings-main app-no-drag">
        <header className="org-settings-topbar">
          <Button
            className="org-settings-menu-toggle"
            variant="ghost"
            size="icon"
            aria-label={t`Settings sections`}
            aria-expanded={menuOpen}
            aria-controls="settings-menu"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <Menu />
          </Button>
          <SectionHeading as="h1" variant="heading" className="flex-1">
            <Trans>全部设置</Trans>
          </SectionHeading>
          {visit ? (
            <Link
              className="app-no-drag inline-flex items-center gap-1 text-body-sm hover:underline"
              to={visit.back}
              replace
            >
              <ChevronLeft className="size-4" />
              <Trans>返回统一市场</Trans>
            </Link>
          ) : null}
          {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        </header>
        <main className="org-settings-content">
          <Suspense fallback={<Spinner aria-label={t`Loading`} />}>
            {resourceSpace !== undefined && !targetSpace ? (
              navigation.isPending ? (
                <Spinner />
              ) : navigation.error ? (
                <Notice tone="error">{errorText(navigation.error)}</Notice>
              ) : (
                <Notice tone="warning">
                  <Trans>This space is unavailable.</Trans>
                </Notice>
              )
            ) : (
              <SpaceRpcProvider key={resourceSpace} spaceId={resourceSpace}>
                <Routes>
                  <Route
                    path="spaces/:spaceId/*"
                    element={<SpaceSettingsPage boardEnabled={boardEnabled} />}
                  />
                  <Route path="spaces" element={<SpaceDirectory />} />
                  <Route path="models" element={<ModelsSettingsSection />} />
                  <Route path="learning" element={<LearningSettingsPanel />} />
                  <Route path="external-sync" element={<ExternalSyncSettingsPanel />} />
                  <Route path="n8n" element={<N8nAutomationPanel />} />
                  <Route path="import-export" element={<ImportExportSettingsPanel />} />
                  <Route
                    path="agents"
                    element={<AgentManagementPage key={visit ? key : undefined} visit={visit} />}
                  />
                  <Route
                    path="crews"
                    element={<PeopleDirectory embedded initialCategory="crews" />}
                  />
                  <Route
                    path="skills"
                    element={<SkillManagementPage key={visit ? key : undefined} visit={visit} />}
                  />
                  <Route path="mcp" element={<McpManagementPage />} />
                  <Route path="about" element={<AboutSettings />} />
                  <Route path="general" element={<OrgGeneralSettings />} />
                  <Route path="people" element={<PeopleSettingsSection />} />
                  <Route path="computers" element={<ComputersSettings />} />
                  <Route path="git" element={<GitSettingsPage />} />
                  <Route path="profile" element={<ProfileSettings />} />
                  <Route path="preferences" element={<PreferencesSettings />} />
                  <Route path="notifications" element={<NotificationsSettings />} />
                  <Route path="tokens" element={<PersonalTokensSettings />} />
                  <Route path="shortcuts" element={<ShortcutsSettings />} />
                  {boardEnabled ? (
                    <>
                      <Route
                        path="coordination"
                        element={
                          navigation.isPending ? (
                            <Spinner />
                          ) : navigation.error ? (
                            <Notice tone="error">{errorText(navigation.error)}</Notice>
                          ) : (
                            <CoordinationPage
                              spaces={spaces}
                              spaceId={resourceSpace ?? navigation.data.current.id}
                            />
                          )
                        }
                      />
                      <Route path="labels" element={<TaskLabelsSettings />} />
                      <Route path="types" element={<TaskTypesSettingsPage />} />
                      <Route path="statuses" element={<OrgTaskStatusTab />} />
                      <Route path="fields" element={<OrgTaskFieldTab />} />
                      <Route path="links" element={<OrgTaskLinkTab />} />
                    </>
                  ) : (
                    <>
                      <Route path="coordination" element={<Spinner />} />
                      <Route path="labels" element={<Spinner />} />
                      <Route path="types" element={<Spinner />} />
                      <Route path="statuses" element={<Spinner />} />
                      <Route path="fields" element={<Spinner />} />
                      <Route path="links" element={<Spinner />} />
                    </>
                  )}
                  <Route path="*" element={<Navigate to={`${SETTINGS_ROOT}/general`} replace />} />
                </Routes>
              </SpaceRpcProvider>
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function SpaceDirectory() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const rpc = useSpaceRpc();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const [creating, setCreating] = useState(false);
  if (navigation.isPending) return <Spinner aria-label={t`Loading spaces`} />;
  if (navigation.error) return <Notice tone="error">{errorText(navigation.error)}</Notice>;
  const open = (spaceId: string) =>
    navigate(`${SETTINGS_ROOT}/spaces/${encodeURIComponent(spaceId)}/general`);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <SectionHeading as="h2" variant="heading">
        <Trans>空间</Trans>
      </SectionHeading>
      <SpacesSettingsPanel
        spaces={navigation.data.spaces}
        onOpenSpace={open}
        onNewSpace={() => setCreating(true)}
      />
      {creating ? (
        <NewSpaceDialog
          onCancel={() => setCreating(false)}
          onCreate={async (name, scoped) => (await scoped.spaces.create({ name })).id}
          loadItems={() => rpc.availability.items()}
          chooseItems={async (spaceId, items, scoped) => {
            await scoped.availability.chooseForSpace({
              spaceId,
              items: items.map(({ kind, id }) => ({ kind, id })),
            });
          }}
          onDone={async (spaceId) => {
            setCreating(false);
            await client.invalidateQueries({ queryKey: queries.spaces.list.key() });
            open(spaceId);
          }}
        />
      ) : null}
    </div>
  );
}

function AboutSettings() {
  const { t } = useLingui();
  const health = useQuery(useSpaceQueries().health.queryOptions());
  return (
    <div className="max-w-2xl space-y-8">
      <SettingsGroup title={t`关于 Rakazo`}>
        <SettingsRow
          label={t`Web 客户端`}
          description={CLIENT_BUILD || t`未提供构建版本`}
          control={
            <Button
              variant="link"
              nativeButton={false}
              render={<a href={CHANGELOG_URL} target="_blank" rel="noreferrer" />}
            >
              <Trans>Changelog</Trans>
            </Button>
          }
        />
        <SettingsRow
          label={t`API 连接`}
          description={
            health.isFetching
              ? t`正在检查`
              : health.error
                ? t`连接失败`
                : health.data?.ok
                  ? t`已连接`
                  : t`未知`
          }
          control={
            <Button
              variant="secondary"
              disabled={health.isFetching}
              onClick={() => void health.refetch()}
            >
              <Trans>重新检查</Trans>
            </Button>
          }
        />
      </SettingsGroup>
      <DesktopUpdateSection />
    </div>
  );
}

function PeopleSettingsSection() {
  const { organizations, activeOrganizationId } = useOrganizations();
  const organization = organizations.find((candidate) => candidate.id === activeOrganizationId);
  if (!organization) return null;
  return (
    <div className="mx-auto max-w-3xl">
      <OrganizationMembersSettings organization={organization} />
    </div>
  );
}

function ModelsSettingsSection() {
  return (
    <div className="mx-auto max-w-3xl">
      <OrganizationModelsSettings />
    </div>
  );
}
