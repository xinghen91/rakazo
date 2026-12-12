import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  Bell,
  Blocks,
  Bot,
  ChevronLeft,
  CircleDot,
  Cpu,
  FolderKanban,
  GitBranch,
  Keyboard,
  KeyRound,
  Link2,
  Monitor,
  Search,
  Palette,
  Plug,
  Store,
  Settings2,
  SlidersHorizontal,
  Tag,
  Tags,
  UserCircle2,
  Users,
  Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { OrganizationMembersSettings } from "../../components/spaces/OrganizationMembersSettings";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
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
import { useAppRail } from "../shell/app-rail";
import { OrgTaskFieldTab } from "./OrgTaskFieldTab";
import { OrgTaskLinkTab } from "./OrgTaskLinkTab";
import { OrgTaskStatusTab } from "./OrgTaskStatusTab";
import { PeopleDirectory } from "./PeopleDirectory";
import { ExternalIntegrationsPage } from "./ExternalIntegrationsPage";
import { MarketplacePage } from "./MarketplacePage";
import { SkillsAndConnectorsDirectory } from "./SkillsAndConnectorsPage";
import { SpaceAgentsDirectory } from "./SpaceAgentsPage";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { SpacesSettingsTab } from "./SpacesSettingsTab";
import { TaskTypesSettingsPage } from "./TaskTypesSettingsPage";
import "./org-task-settings.css";

/**
 * The settings center organizes workspace configuration into grouped sections. Each group owns a route segment, so a
 * section opens directly from a link and the browser keeps the selection.
 */
const GROUPS = [
  {
    id: "management",
    label: "管理",
    items: [
      { id: "general", label: "组织设置", icon: Settings2 },
      { id: "spaces", label: "空间", icon: Blocks },
      { id: "people", label: "成员", icon: Users },
      { id: "models", label: "模型与连接", icon: Cpu },
    ],
  },
  {
    id: "agents",
    label: "Agent 和资源",
    items: [
      { id: "agents", label: "Agents", icon: Bot },
      { id: "crews", label: "小队", icon: Users },
      { id: "computers", label: "机器", icon: Monitor },
      { id: "skills", label: "技能与连接器", icon: Wrench },
      { id: "marketplace", label: "市场（Agent & Skill）", icon: Store },
      { id: "integrations", label: "外部同步（GitLab & IM）", icon: Plug },
    ],
  },
  {
    id: "defaults",
    label: "全局默认设置",
    items: [
      { id: "labels", label: "任务标签", icon: Tags },
      { id: "types", label: "任务类型", icon: Tag },
      { id: "statuses", label: "任务状态", icon: CircleDot },
      { id: "fields", label: "自定义字段", icon: SlidersHorizontal },
      { id: "links", label: "任务关联类型", icon: Link2 },
      { id: "git", label: "Git 仓库 & Git 设置", icon: GitBranch },
    ],
  },
  {
    id: "personal",
    label: "我的设置",
    items: [
      { id: "profile", label: "个人资料", icon: UserCircle2 },
      { id: "preferences", label: "偏好设置", icon: Palette },
      { id: "notifications", label: "通知", icon: Bell },
      { id: "tokens", label: "个人访问令牌", icon: KeyRound },
      { id: "shortcuts", label: "快捷键", icon: Keyboard },
    ],
  },
] as const;

const SETTINGS_ROOT = "/app/board/settings";

export function OrgTaskSettingsPage() {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const location = useLocation();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const [navSearch, setNavSearch] = useState("");
  const spaces = navigation.data?.spaces ?? [];
  const spaceName = navigation.data?.current?.name || spaces[0]?.name;
  const visibleGroups = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    if (!q) return GROUPS;
    return GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.id.toLowerCase().includes(q) ||
          group.label.toLowerCase().includes(q),
      ),
    })).filter((group) => group.items.length > 0);
  }, [navSearch]);

  return (
    <div className="org-settings-shell" data-testid="org-settings-shell">
      <aside className="org-settings-sidebar app-drag">
        <div className="org-settings-brand">
          <span className="org-settings-brand-mark">R</span>
          <span className="org-settings-brand-name">{spaceName ?? t`工作空间`}</span>
        </div>
        <div className="px-3 pb-2 app-no-drag">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={navSearch}
              onChange={(event) => setNavSearch(event.target.value)}
              placeholder={t`筛选设置项...`}
              aria-label={t`筛选设置项`}
              className="w-full rounded-md border border-border bg-background py-1.5 pl-8 pr-2.5 text-caption text-foreground outline-none focus:border-primary"
            />
          </div>
        </div>
        <nav className="org-settings-nav app-no-drag" aria-label={t`Settings sections`}>
          {visibleGroups.map((group) => (
            <div key={group.id} className="org-settings-group">
              <p className="org-settings-group-label">{group.label}</p>
              {group.items.map(({ id, label, icon: Icon }) => (
                <NavLink
                  key={id}
                  to={`${SETTINGS_ROOT}/${id}`}
                  className="org-settings-tab"
                  data-active={location.pathname === `${SETTINGS_ROOT}/${id}` ? true : undefined}
                >
                  <Icon className="size-4" />
                  {label}
                </NavLink>
              ))}
              {group.id === "agents" && spaces.length > 0 ? (
                <div className="org-settings-group org-settings-spaces-group">
                  <p className="org-settings-group-label">
                    <Trans>我的空间</Trans>
                  </p>
                  {spaces.map((space) => (
                    <NavLink
                      key={space.id}
                      to={`${SETTINGS_ROOT}/spaces/${space.id}/general`}
                      className="org-settings-tab"
                      data-active={
                        location.pathname.startsWith(`${SETTINGS_ROOT}/spaces/${space.id}`)
                          ? true
                          : undefined
                      }
                    >
                      <FolderKanban className="size-4 shrink-0" />
                      <span className="truncate">{space.name}</span>
                    </NavLink>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </nav>
        <div className="org-settings-sidebar-footer app-no-drag">
          <Link
            to="/app/board"
            className="org-settings-tab org-settings-back"
            aria-label={t`Back to board`}
          >
            <ChevronLeft className="size-4" />
            <Trans>返回工作空间</Trans>
          </Link>
        </div>
      </aside>
      <div className="org-settings-main app-no-drag">
        <header className="org-settings-topbar">
          <div>
            <h1 className="text-heading font-semibold">
              <Trans>全部设置</Trans>
            </h1>
            <p className="mt-0.5 text-caption text-muted-foreground">
              <Trans>管理组织、空间、Agent 与个人偏好。</Trans>
            </p>
          </div>
          {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        </header>
        <main className="org-settings-content">
          <Routes>
            <Route path="spaces/:spaceId/*" element={<SpaceSettingsPage />} />
            <Route path="spaces" element={<SpacesSettingsTab />} />
            <Route path="models" element={<ModelsSettingsSection />} />
            <Route path="agents" element={<SpaceAgentsDirectory embedded />} />
            <Route path="crews" element={<PeopleDirectory embedded initialCategory="crews" />} />
            <Route path="skills" element={<SkillsAndConnectorsDirectory embedded />} />
            <Route path="general" element={<OrgGeneralSettings />} />
            <Route path="people" element={<PeopleSettingsSection />} />
            <Route path="computers" element={<ComputersSettings />} />
            <Route path="labels" element={<TaskLabelsSettings />} />
            <Route path="git" element={<GitSettingsPage />} />
            <Route path="marketplace" element={<MarketplacePage embedded />} />
            <Route path="integrations" element={<ExternalIntegrationsPage embedded />} />
            <Route path="profile" element={<ProfileSettings />} />
            <Route path="preferences" element={<PreferencesSettings />} />
            <Route path="notifications" element={<NotificationsSettings />} />
            <Route path="tokens" element={<PersonalTokensSettings />} />
            <Route path="shortcuts" element={<ShortcutsSettings />} />
            <Route path="types" element={<TaskTypesSettingsPage />} />
            <Route path="statuses" element={<OrgTaskStatusTab />} />
            <Route path="fields" element={<OrgTaskFieldTab />} />
            <Route path="links" element={<OrgTaskLinkTab />} />
            <Route path="*" element={<Navigate to={`${SETTINGS_ROOT}/general`} replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function PeopleSettingsSection() {
  const { organizations, activeOrganizationId } = useOrganizations();
  const organization = organizations.find((candidate) => candidate.id === activeOrganizationId);
  if (!organization) return null;
  return <OrganizationMembersSettings organization={organization} onBack={() => undefined} />;
}

function ModelsSettingsSection() {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-3xl">
      <OrganizationModelsSettings onBack={() => navigate(`${SETTINGS_ROOT}/general`)} />
    </div>
  );
}
