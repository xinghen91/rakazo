import { Trans, useLingui } from "@lingui/react/macro";
import { SectionHeading } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Link2, Settings2, SlidersHorizontal, Tag } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { WindowChrome } from "../../components/WindowChrome";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSpaceQueries } from "../../lib/query/query";
import { useAppRail } from "../shell/app-rail";
import { OrgTaskFieldTab } from "./OrgTaskFieldTab";
import { OrgTaskLinkTab } from "./OrgTaskLinkTab";
import { OrgTaskStatusTab } from "./OrgTaskStatusTab";
import "./org-task-settings.css";

const TABS = [
  { id: "statuses", icon: Tag },
  { id: "fields", icon: SlidersHorizontal },
  { id: "links", icon: Link2 },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * Organization-level task configuration: the pools of statuses, fields and link types that
 * every ticket type in the organization picks from.
 */
export function OrgTaskSettingsPage() {
  const { t } = useLingui();
  const rail = useAppRail();
  const queries = useSpaceQueries();
  const [tab, setTab] = useState<Tab>("statuses");
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const spaceName = navigation.data?.current.name;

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
          <Trans>Organization settings</Trans>
        </SectionHeading>
        {spaceName ? (
          <span className="text-xs text-muted-foreground">
            <Trans>Space</Trans>{" "}
            <span className="font-medium text-foreground">{spaceName}</span>
          </span>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="org-settings-nav" aria-label={t`Configuration sections`}>
          {TABS.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              className="org-settings-tab"
              data-active={tab === id || undefined}
              onClick={() => setTab(id)}
            >
              <Icon className="size-4" />
              {id === "statuses" ? t`Statuses` : null}
              {id === "fields" ? t`Fields` : null}
              {id === "links" ? t`Link types` : null}
            </button>
          ))}
        </nav>
        <main className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          {tab === "statuses" ? <OrgTaskStatusTab /> : null}
          {tab === "fields" ? <OrgTaskFieldTab /> : null}
          {tab === "links" ? <OrgTaskLinkTab /> : null}
        </main>
      </div>
    </div>
  );
}
