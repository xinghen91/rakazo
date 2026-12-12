import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Settings2 } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { GitSettingsPage } from "../settings/center/GitSettingsPage";
import { SpaceTaskSettingsSection } from "./SpaceTaskSettingsSection";

const ROOT = "/app/board/settings/spaces";

const TABS = [
  { id: "general", label: "General" },
  { id: "members", label: "Members" },
  { id: "tasks", label: "Tasks" },
  { id: "git", label: "Git" },
  { id: "danger", label: "Danger zone" },
] as const;

/**
 * One Space's settings, laid out as Rakazo's are: General, Members, Tasks, Git and the danger
 * zone, each on its own route under the Space's id.
 */
export function SpaceSettingsPage() {
  const { t } = useLingui();
  const { spaceId } = useParams();
  const navigation = useQuery(useSpaceQueries().spaces.list.queryOptions());
  const space = navigation.data?.spaces.find((row) => row.id === spaceId);
  const current = navigation.data?.current;
  const root = `${ROOT}/${spaceId}`;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-heading font-semibold">
            <Settings2 className="mr-2 inline size-5 text-muted-foreground" />
            {space?.name ?? current?.name ?? t`Space settings`}
          </h2>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>General settings, members, task configuration and Git for this Space.</Trans>
          </p>
        </div>
      </header>
      <nav className="flex flex-wrap gap-1 border-b pb-3" aria-label={t`Space settings sections`}>
        {TABS.map((tab) => (
          <NavLink
            key={tab.id}
            to={`${root}/${tab.id}`}
            className={({ isActive }) =>
              `rounded-md px-3 py-1.5 text-body-sm transition-colors ${
                isActive
                  ? "bg-primary/10 font-medium text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route path="general" element={<SpaceTaskSettingsSection />} />
        <Route path="members" element={<SpaceMembersSection />} />
        <Route path="tasks" element={<SpaceTasksSection />} />
        <Route path="git" element={<SpaceGitSection />} />
        <Route path="danger" element={<SpaceDangerSection />} />
        <Route path="*" element={<Navigate to={`${root}/general`} replace />} />
      </Routes>
    </div>
  );
}

function SpaceMembersSection() {
  const { t } = useLingui();
  const { spaceId } = useParams();
  const queries = useSpaceQueries();
  const query = useQuery({
    ...queries.spaces.members.list.queryOptions({ input: { spaceId: spaceId ?? "" } }),
    enabled: Boolean(spaceId),
  });
  if (query.isPending) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  return (
    <section className="space-y-4">
      <SettingsGroup title={t`Members`}>
        {query.data?.members.map((member) => (
          <SettingsRow
            key={member.userId}
            label={
              <span className="flex items-center gap-2">
                <span>{member.name}</span>
                <span className="text-xs text-muted-foreground">{member.email}</span>
              </span>
            }
            control={
              <span className="text-xs text-muted-foreground">
                {member.role === "owner" ? t`Owner` : t`Member`}
              </span>
            }
          />
        ))}
      </SettingsGroup>
      <p className="text-body-sm text-muted-foreground">
        <Trans>Invite and remove people from the Spaces page in account settings.</Trans>
      </p>
    </section>
  );
}

function SpaceTasksSection() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const workflows = useQuery(queries.boards.workflows.queryOptions());
  return (
    <section className="space-y-4">
      <SettingsGroup title={t`Task types`}>
        {workflows.data?.workflows.map((workflow) => (
          <SettingsRow
            key={workflow.id}
            label={workflow.name}
            description={workflow.description}
            control={
              <span className="text-xs text-muted-foreground">
                {t`${workflow.stages.length} statuses`}
              </span>
            }
          />
        ))}
        {!workflows.data?.workflows.length ? (
          <p className="px-4 py-3 text-body-sm text-muted-foreground">
            <Trans>No task types yet</Trans>
          </p>
        ) : null}
      </SettingsGroup>
      <Button variant="secondary" render={<Link to="/app/board/settings/types" />}>
        <Trans>Configure task types</Trans>
      </Button>
    </section>
  );
}

function SpaceGitSection() {
  const { spaceId } = useParams();
  return <GitSettingsPage fixedSpaceId={spaceId} />;
}

function SpaceDangerSection() {
  const { t } = useLingui();
  const { spaceId } = useParams();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const space = navigation.data?.spaces.find((row) => row.id === spaceId);
  const [confirming, setConfirming] = useState(false);
  const remove = useSave({
    save: (id: string, rpc) => rpc.spaces.remove({ spaceId: id }),
    stale: [queries.spaces.list.key()],
    onSaved: () => navigate("/app/board/settings/spaces"),
    failed: t`Could not delete Space.`,
  });
  if (!space) return null;
  return (
    <section className="space-y-4">
      <SettingsGroup title={t`Danger zone`}>
        <SettingsRow
          label={<Trans>Delete this Space</Trans>}
          description={<Trans>Bots, chats, tickets and documents in it are deleted as well.</Trans>}
          control={
            space.canDelete ? (
              <Button variant="destructive-secondary" onClick={() => setConfirming(true)}>
                <Trans>Delete Space</Trans>
              </Button>
            ) : null
          }
        />
      </SettingsGroup>
      {remove.error ? <Notice tone="error">{errorText(remove.error)}</Notice> : null}
      {confirming ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <p className="text-body">
            <Trans>Delete {space.name} and everything in it?</Trans>
          </p>
          <div className="mt-3 flex gap-2">
            <Button
              variant="destructive"
              disabled={remove.pending}
              onClick={() => void remove.run(space.id)}
            >
              <Trans>Confirm deletion</Trans>
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
