import { Trans, useLingui } from "@lingui/react/macro";
import { SectionHeading } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  Blocks,
  ChevronLeft,
  CircleDot,
  Cpu,
  Link2,
  Settings2,
  SlidersHorizontal,
  Tag,
  Users,
  Wrench,
} from "lucide-react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { useAppRail } from "../shell/app-rail";
import { OrgTaskFieldTab } from "./OrgTaskFieldTab";
import { OrgTaskLinkTab } from "./OrgTaskLinkTab";
import { OrgTaskStatusTab } from "./OrgTaskStatusTab";
import { PeopleDirectory } from "./PeopleDirectory";
import { SkillsAndConnectorsDirectory } from "./SkillsAndConnectorsPage";
import { SpaceAgentsDirectory } from "./SpaceAgentsPage";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { SpacesSettingsTab } from "./SpacesSettingsTab";
import { TaskTypesSettingsPage } from "./TaskTypesSettingsPage";
import "./org-task-settings.css";

/**
 * The settings center mirrors HiFox's six groups. Each group owns a route segment, so a
 * section opens directly from a link and the browser keeps the selection.
 */
const GROUPS = [
  {
    id: "management",
    label: "Management",
    items: [
      { id: "general", label: "Organization settings", icon: Settings2 },
      { id: "spaces", label: "Spaces", icon: Blocks },
      { id: "people", label: "People", icon: Users },
    ],
  },
  {
    id: "agents",
    label: "Agents and resources",
    items: [
      { id: "agents", label: "Agents", icon: CircleDot },
      { id: "crews", label: "Crews", icon: Users },
      { id: "computers", label: "Computers", icon: Cpu },
      { id: "skills", label: "Skills & Connectors", icon: Wrench },
    ],
  },
  {
    id: "defaults",
    label: "Global defaults",
    items: [
      { id: "types", label: "Task types", icon: Tag },
      { id: "statuses", label: "Task statuses", icon: Tag },
      { id: "fields", label: "Custom fields", icon: SlidersHorizontal },
      { id: "links", label: "Link types", icon: Link2 },
      { id: "git", label: "Git settings", icon: Wrench },
    ],
  },
  {
    id: "personal",
    label: "My settings",
    items: [
      { id: "preferences", label: "Preferences", icon: SlidersHorizontal },
      { id: "notifications", label: "Notifications", icon: CircleDot },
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
  const spaceName =
    navigation.data?.spaces.length === 1 ? navigation.data.spaces[0]?.name : undefined;

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="app-drag flex flex-wrap items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-4">
        {desktopBridge() ? <WindowChrome className={rail ? "md:hidden" : undefined} /> : null}
        <Link
          to="/app/board"
          aria-label={t`Back to board`}
          className="app-no-drag inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft />
        </Link>
        <SectionHeading as="h1" className="mr-auto flex items-center gap-2">
          <Settings2 className="size-5" />
          <Trans>All settings</Trans>
        </SectionHeading>
        {spaceName ? (
          <span className="text-xs text-muted-foreground">
            <Trans>Space</Trans> <span className="font-medium text-foreground">{spaceName}</span>
          </span>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="org-settings-nav" aria-label={t`Settings sections`}>
          {GROUPS.map((group) => (
            <div key={group.id} className="org-settings-group">
              <p className="org-settings-group-label">{group.label}</p>
              {group.items.map(({ id, label, icon: Icon }) => (
                <NavLink
                  key={id}
                  to={`${SETTINGS_ROOT}/${id}`}
                  className="org-settings-tab"
                  data-active={location.pathname === `${SETTINGS_ROOT}/${id}` || undefined}
                >
                  <Icon className="size-4" />
                  {label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <main className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          <Routes>
            <Route path={`${SETTINGS_ROOT}/spaces/:spaceId/*`} element={<SpaceSettingsPage />} />
            <Route path={`${SETTINGS_ROOT}/spaces`} element={<SpacesSettingsTab />} />
            <Route
              path={`${SETTINGS_ROOT}/people`}
              element={<PeopleDirectory embedded initialCategory="people" />}
            />
            <Route path={`${SETTINGS_ROOT}/agents`} element={<SpaceAgentsDirectory embedded />} />
            <Route
              path={`${SETTINGS_ROOT}/crews`}
              element={<PeopleDirectory embedded initialCategory="crews" />}
            />
            <Route
              path={`${SETTINGS_ROOT}/computers`}
              element={<PeopleDirectory embedded initialCategory="computers" />}
            />
            <Route
              path={`${SETTINGS_ROOT}/skills`}
              element={<SkillsAndConnectorsDirectory embedded />}
            />
            <Route path={`${SETTINGS_ROOT}/types`} element={<TaskTypesSettingsPage />} />
            <Route path={`${SETTINGS_ROOT}/statuses`} element={<OrgTaskStatusTab />} />
            <Route path={`${SETTINGS_ROOT}/fields`} element={<OrgTaskFieldTab />} />
            <Route path={`${SETTINGS_ROOT}/links`} element={<OrgTaskLinkTab />} />
            <Route
              path={`${SETTINGS_ROOT}/:section`}
              element={
                <p className="py-10 text-body-sm text-muted-foreground">
                  <Trans>This section is being built.</Trans>
                </p>
              }
            />
            <Route path="*" element={<Navigate to={`${SETTINGS_ROOT}/statuses`} replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
