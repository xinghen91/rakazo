import { Trans, useLingui } from "@lingui/react/macro";
import type { Space, TaskLabel } from "@rakazo/contracts";
import { Button, Input, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { SpaceMembersSettings } from "../../components/spaces/SpaceMembersSettings";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId, selectSpace } from "../../lib/query/rpc";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { errorText } from "../../lib/query/user-error";
import { GitSettingsPage } from "../settings/center/GitSettingsPage";
import { STATUS_PALETTE } from "./org-task-settings-palette";
import { SpaceTaskSettingsSection } from "./SpaceTaskSettingsSection";
import { TaskTypesSettingsPage } from "./TaskTypesSettingsPage";

const ROOT = "/app/board/settings/spaces";

/**
 * One Space's settings, laid out as HiFox's are: General, Members, Tasks, Git and the danger
 * zone, each on its own route under the Space's id.
 */
export function SpaceSettingsPage({ boardEnabled }: { boardEnabled: boolean }) {
  const { spaceId } = useParams();
  const queries = useSpaceQueries();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  if (navigation.isPending) return <Spinner />;
  if (navigation.error) return <Notice tone="error">{errorText(navigation.error)}</Notice>;
  const space = navigation.data?.spaces.find((row) => row.id === spaceId);
  if (!space) {
    return (
      <Notice tone="warning">
        <Trans>This space is unavailable.</Trans>{" "}
        <Link className="underline" to={ROOT}>
          <Trans>View spaces</Trans>
        </Link>
      </Notice>
    );
  }
  function leave(activeSpaceId: string) {
    if (selectedSpaceId() === spaceId) selectSpace(activeSpaceId);
    navigate(ROOT, { replace: true });
    void queryClient.invalidateQueries({ queryKey: queries.spaces.list.key() });
  }
  return (
    <SpaceRpcProvider key={space.id} spaceId={space.id}>
      <SpaceSettings space={space} onLeft={leave} boardEnabled={boardEnabled} />
    </SpaceRpcProvider>
  );
}

function SpaceSettings({
  boardEnabled,
  space,
  onLeft,
}: {
  boardEnabled: boolean;
  space: Space;
  onLeft: (activeSpaceId: string) => void;
}) {
  const { t } = useLingui();
  const root = `${ROOT}/${encodeURIComponent(space.id)}`;
  const tabs = [
    { id: "general", label: t`General` },
    { id: "members", label: t`Members` },
    { id: "tasks", label: t`Tasks` },
    { id: "git", label: t`Git` },
    { id: "danger", label: t`Danger zone` },
  ].filter(({ id }) => boardEnabled || (id !== "tasks" && id !== "general"));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <SectionHeading as="h2" variant="heading" className="break-words">
        {space.name}
      </SectionHeading>
      <nav className="flex flex-wrap gap-1 border-b pb-3" aria-label={t`Space settings sections`}>
        {tabs.map((tab) => (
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
        {boardEnabled ? (
          <>
            <Route path="general" element={<SpaceTaskSettingsSection spaceId={space.id} />} />
            <Route path="tasks" element={<SpaceTasksSection spaceId={space.id} />} />
            <Route path="task" element={<Navigate to={`${root}/tasks`} replace />} />
            <Route path="tasks/types" element={<TaskTypesSettingsPage />} />
          </>
        ) : null}
        <Route path="members" element={<SpaceMembersSettings space={space} onLeft={onLeft} />} />
        <Route path="git" element={<GitSettingsPage fixedSpaceId={space.id} />} />
        <Route path="danger" element={<SpaceDangerSection space={space} onLeft={onLeft} />} />
        <Route
          path="*"
          element={<Navigate to={`${root}/${boardEnabled ? "general" : "members"}`} replace />}
        />
      </Routes>
    </div>
  );
}

function SpaceTasksSection({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const workflows = useQuery(queries.boards.workflows.queryOptions());
  if (workflows.isPending) return <Spinner />;
  if (workflows.error) return <Notice tone="error">{errorText(workflows.error)}</Notice>;
  return (
    <section className="space-y-8">
      <SettingsGroup
        title={t`Task types`}
        action={
          workflows.data.canManage ? (
            <Button
              variant="secondary"
              render={<Link to={`${ROOT}/${encodeURIComponent(spaceId)}/tasks/types`} />}
            >
              <Trans>Configure task types</Trans>
            </Button>
          ) : null
        }
      >
        {workflows.data?.workflows.map((workflow) => (
          <SettingsRow
            key={workflow.id}
            label={workflow.name}
            description={workflow.stages.map((stage) => stage.name).join(" → ")}
            control={
              <span className="text-label text-muted-foreground">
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
      <SpaceLabels spaceId={spaceId} />
    </section>
  );
}

function SpaceLabels({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const labels = useQuery(queries.workspaceSettings.labels.list.queryOptions());
  const [draft, setDraft] = useState<{ label?: TaskLabel; name: string }>();
  const nameId = useId();
  const save = useSave({
    save: ({ label, name }: { label?: TaskLabel; name: string }, rpc) =>
      rpc.workspaceSettings.labels.save({
        id: label?.id,
        spaceId,
        groupId: label?.groupId ?? null,
        name,
        description: label?.description ?? "",
        color: label?.color ?? STATUS_PALETTE[0],
      }),
    stale: [queries.workspaceSettings.labels.list.key()],
    onSaved: () => setDraft(undefined),
    failed: t`Could not save the label.`,
  });
  if (labels.isPending) return <Spinner />;
  if (labels.error) return <Notice tone="error">{errorText(labels.error)}</Notice>;
  const available = labels.data.labels.filter(
    (label) => label.spaceId === spaceId || label.spaceId === null,
  );
  const canManage = labels.data.canManage;
  return (
    <SettingsGroup
      title={t`Task labels`}
      action={
        canManage && !draft ? (
          <Button variant="secondary" onClick={() => setDraft({ name: "" })}>
            <Plus data-icon="inline-start" />
            <Trans>Add label</Trans>
          </Button>
        ) : null
      }
    >
      {canManage && draft ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim() && !save.pending) save.run({ ...draft, name: draft.name.trim() });
          }}
        >
          <SettingsRow
            label={t`Label name`}
            labelFor={nameId}
            control={
              <>
                <Input
                  id={nameId}
                  required
                  maxLength={60}
                  value={draft.name}
                  disabled={save.pending}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  disabled={save.pending}
                  onClick={() => setDraft(undefined)}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" disabled={save.pending || !draft.name.trim()}>
                  <Trans>Save</Trans>
                </Button>
              </>
            }
          />
        </form>
      ) : null}
      {available.map((label) => (
        <SettingsRow
          key={label.id}
          label={label.name}
          description={label.description}
          control={
            label.spaceId === null ? (
              <span className="text-label text-muted-foreground">{t`Organization`}</span>
            ) : canManage && !draft ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t`Edit ${label.name}`}
                onClick={() => setDraft({ label, name: label.name })}
              >
                <Pencil />
              </Button>
            ) : null
          }
        />
      ))}
      {!draft && !available.length ? <SettingsRow label={t`No labels yet`} /> : null}
    </SettingsGroup>
  );
}

function SpaceDangerSection({
  space,
  onLeft,
}: {
  space: Space;
  onLeft: (activeSpaceId: string) => void;
}) {
  const { t } = useLingui();
  const [confirming, setConfirming] = useState(false);
  const remove = useSave({
    save: (_, rpc) => rpc.spaces.remove({ spaceId: space.id }),
    onSaved: ({ activeSpaceId }) => onLeft(activeSpaceId),
  });
  if (!space.canDelete || space.isDefault) {
    return (
      <Notice tone="warning">
        <Trans>You cannot delete this space.</Trans>
      </Notice>
    );
  }
  return (
    <section className="space-y-4">
      <SettingsGroup title={t`Danger zone`}>
        <SettingsRow
          label={<Trans>Delete this Space</Trans>}
          description={<Trans>Bots, chats, tickets and documents in it are deleted as well.</Trans>}
          control={
            <Button variant="destructive-secondary" onClick={() => setConfirming(true)}>
              <Trash2 data-icon="inline-start" />
              <Trans>Delete Space</Trans>
            </Button>
          }
        />
      </SettingsGroup>
      {confirming ? (
        <ConfirmDialog
          title={t`Delete ${space.name} and everything in it?`}
          description={t`This cannot be undone.`}
          error={remove.error ? errorText(remove.error) : null}
          busy={remove.pending}
          onConfirm={() => remove.run()}
          onCancel={() => {
            remove.reset();
            setConfirming(false);
          }}
          confirmLabel={t`Confirm deletion`}
        />
      ) : null}
    </section>
  );
}
