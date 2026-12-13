import { Trans, useLingui } from "@lingui/react/macro";
import type { OrgTaskStatus } from "@rakazo/contracts";
import { SaveTaskStatusInput, TASK_STATUS_CATEGORIES } from "@rakazo/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArrowDown, ArrowUp, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { STATUS_PALETTE } from "./org-task-settings-palette";
import type { Category, StatusDraft } from "./org-task-settings-shared";
import { categoryLabel, EmptyRow, ROW_ACTION_CLASS, TabHeader } from "./org-task-settings-shared";

export function OrgTaskStatusTab() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.boards.taskStatuses.queryOptions());
  const [editor, setEditor] = useState<{ row?: OrgTaskStatus; draft: StatusDraft }>();
  const [archiving, setArchiving] = useState<OrgTaskStatus>();
  const save = useSave({
    save: (input: SaveTaskStatusInput, rpc) => rpc.boards.saveTaskStatus(input),
    stale: [
      queries.boards.taskStatuses.key(),
      queries.boards.workflows.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not save status`,
    onSaved: () => {
      setEditor(undefined);
      toast.success(t`Status saved`);
    },
  });
  const reorder = useSave({
    save: (statusIds: string[], rpc) => rpc.boards.reorderTaskStatuses({ statusIds }),
    stale: [queries.boards.taskStatuses.key(), queries.boards.workflows.key()],
    failed: t`Could not reorder statuses`,
  });
  const archive = useSave({
    save: (id: string, rpc) => rpc.boards.archiveTaskStatus({ id }),
    stale: [
      queries.boards.taskStatuses.key(),
      queries.boards.workflows.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not archive status`,
    onSaved: () => setArchiving(undefined),
  });
  const rows = query.data?.statuses.filter((row) => !row.archivedAt) ?? [];
  const busy = save.pending || reorder.pending || archive.pending;

  function move(index: number, offset: number) {
    const target = index + offset;
    if (!rows[index] || !rows[target] || reorder.pending) return;
    const moving = rows[index];
    const swapping = rows[target];
    const next = [...rows];
    next[index] = swapping;
    next[target] = moving;
    void reorder.run(next.map(({ id }) => id));
  }

  return (
    <div>
      <TabHeader
        title={t`Statuses`}
        description={t`Shared by every ticket type in the organization. Board columns follow this order.`}
        action={
          query.data?.canManage ? (
            <Button disabled={busy} onClick={() => setEditor({ draft: emptyStatusDraft() })}>
              <Plus className="size-4" />
              <Trans>Add status</Trans>
            </Button>
          ) : null
        }
      />
      {query.error ? <Notice tone="error">{errorText(query.error)}</Notice> : null}
      {query.isPending ? (
        <div className="flex items-center gap-2 py-10 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : null}
      {!query.isPending && !query.error && !rows.length ? (
        <EmptyRow>
          <Trans>No statuses yet</Trans>
        </EmptyRow>
      ) : null}
      {rows.length
        ? TASK_STATUS_CATEGORIES.map((category) => {
            const inCategory = rows.filter((row) => row.category === category);
            if (!inCategory.length && !query.data?.canManage) return null;
            return (
              <section key={category} className="mt-6 first:mt-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <SectionHeading as="h3" variant="heading" className="text-body font-semibold">
                      {categoryLabel(t, category)}
                    </SectionHeading>
                    <CategoryDescription category={category} />
                  </div>
                  {query.data?.canManage ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => setEditor({ draft: { ...emptyStatusDraft(), category } })}
                    >
                      <Plus className="size-4" />
                      <Trans>Add status</Trans>
                    </Button>
                  ) : null}
                </div>
                {inCategory.length ? (
                  <ul className="mt-3 space-y-1">
                    {inCategory.map((row) => {
                      const index = rows.indexOf(row);
                      return (
                        <li
                          key={row.id}
                          className="group flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2.5 transition-colors hover:bg-accent"
                        >
                          <span
                            aria-hidden
                            className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10"
                            style={{ background: row.color }}
                          />
                          <span className="font-medium">{row.name}</span>
                          {row.isDefault ? (
                            <Badge variant="secondary">
                              <Trans>Default</Trans>
                            </Badge>
                          ) : null}
                          <span className="text-label text-muted-foreground">
                            {t`${row.typeUsageCount} types`}
                          </span>
                          {row.description ? (
                            <span className="basis-full truncate text-label text-muted-foreground">
                              {row.description}
                            </span>
                          ) : null}
                          {query.data?.canManage ? (
                            <span
                              className={`ml-auto flex items-center gap-0.5 ${ROW_ACTION_CLASS}`}
                            >
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t`Move up`}
                                disabled={busy || index === 0}
                                onClick={() => move(index, -1)}
                              >
                                <ArrowUp />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t`Move down`}
                                disabled={busy || index === rows.length - 1}
                                onClick={() => move(index, 1)}
                              >
                                <ArrowDown />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t`Edit status`}
                                disabled={busy}
                                onClick={() => setEditor({ row, draft: statusDraft(row) })}
                              >
                                <Pencil />
                              </Button>
                              <Button
                                variant="destructive-ghost"
                                size="icon-sm"
                                aria-label={t`Archive status`}
                                disabled={busy || row.isDefault}
                                onClick={() => setArchiving(row)}
                              >
                                <Archive />
                              </Button>
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mt-2 text-body-sm text-muted-foreground">
                    <Trans>No statuses in this category</Trans>
                  </p>
                )}
              </section>
            );
          })
        : null}
      {editor ? (
        <StatusDialog
          row={editor.row}
          draft={editor.draft}
          onChange={(draft) => setEditor({ ...editor, draft })}
          save={save}
          onClose={() => setEditor(undefined)}
        />
      ) : null}
      {archiving ? (
        <StatusArchiveDialog
          row={archiving}
          pending={archive.pending}
          error={archive.error}
          onConfirm={() => void archive.run(archiving.id)}
          onClose={() => {
            archive.reset();
            setArchiving(undefined);
          }}
        />
      ) : null}
    </div>
  );
}

function CategoryDescription({ category }: { category: Category }) {
  switch (category) {
    case "triage":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>New work waiting for review before it enters the regular views.</Trans>
        </p>
      );
    case "backlog":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Ideas and deferred work before active planning.</Trans>
        </p>
      );
    case "unstarted":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Work that is ready but has not started.</Trans>
        </p>
      );
    case "started":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Work that is being pushed forward now.</Trans>
        </p>
      );
    case "completed":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Work that has been finished.</Trans>
        </p>
      );
    case "canceled":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Work that was closed without being finished.</Trans>
        </p>
      );
    case "duplicate":
      return (
        <p className="mt-0.5 text-body-sm text-muted-foreground">
          <Trans>Work that another ticket already covers.</Trans>
        </p>
      );
  }
}

function emptyStatusDraft(): StatusDraft {
  return {
    name: "",
    category: "unstarted",
    color: STATUS_PALETTE[1],
    description: "",
  };
}

function statusDraft(row: OrgTaskStatus): StatusDraft {
  return {
    name: row.name,
    category: row.category,
    color: row.color,
    description: row.description,
  };
}

function StatusDialog({
  row,
  draft,
  onChange,
  save,
  onClose,
}: {
  row?: OrgTaskStatus;
  draft: StatusDraft;
  onChange: (draft: StatusDraft) => void;
  save: ReturnType<typeof useSave<SaveTaskStatusInput, OrgTaskStatus>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const parsed = SaveTaskStatusInput.safeParse({ id: row?.id, ...draft });
  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{row ? t`Edit status` : t`Add status`}</DialogTitle>
          <DialogDescription>
            <Trans>Every ticket type that offers this status shows the change at once.</Trans>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.success) void save.run(parsed.data);
          }}
        >
          <fieldset disabled={save.pending} className="space-y-4">
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id={`${id}-name`}
                value={draft.name}
                maxLength={80}
                required
                onChange={(event) => onChange({ ...draft, name: event.target.value })}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${id}-category`}>
                  <Trans>Category</Trans>
                </FieldLabel>
                <OptionSelect<Category>
                  id={`${id}-category`}
                  value={draft.category}
                  options={TASK_STATUS_CATEGORIES.map((value) => ({
                    value,
                    label: categoryLabel(t, value),
                  }))}
                  onValueChange={(category) => onChange({ ...draft, category })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-color`}>
                  <Trans>Color</Trans>
                </FieldLabel>
                <div className="flex h-9 items-center gap-1.5">
                  {STATUS_PALETTE.slice(0, 8).map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={t`Use color ${color}`}
                      aria-pressed={draft.color === color}
                      className="org-settings-swatch"
                      style={{ background: color }}
                      onClick={() => onChange({ ...draft, color })}
                    />
                  ))}
                  <Field orientation="horizontal" className="org-settings-color w-auto gap-2">
                    <input
                      id={`${id}-custom-color`}
                      type="color"
                      aria-label={t`Custom color`}
                      value={draft.color}
                      onChange={(event) => onChange({ ...draft, color: event.target.value })}
                    />
                    <FieldLabel htmlFor={`${id}-custom-color`} className="font-normal">
                      {draft.color}
                    </FieldLabel>
                  </Field>
                </div>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`${id}-description`}>
                <Trans>Description</Trans>
              </FieldLabel>
              <Textarea
                id={`${id}-description`}
                value={draft.description}
                maxLength={400}
                rows={3}
                onChange={(event) => onChange({ ...draft, description: event.target.value })}
              />
            </Field>
            {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.pending}>
                <Trans>Cancel</Trans>
              </Button>
              <Button type="submit" disabled={!parsed.success || save.pending}>
                <Trans>Save</Trans>
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StatusArchiveDialog({
  row,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  row: OrgTaskStatus;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const usage = row.spaceUsage.filter(({ count }) => count > 0);
  const affected = usage.reduce((sum, { count }) => sum + count, 0);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>
            <Trans>Archive {row.name}?</Trans>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {usage.length
              ? t`The status is removed from its ticket types. Move the tickets below to another status before archiving.`
              : t`The status is removed from its ticket types. This cannot be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {usage.length ? (
          <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-body-sm">
            {usage.map(({ spaceId, spaceName, count }) => (
              <li key={spaceId}>
                {spaceName}
                <span className="ml-1 text-muted-foreground">
                  {t`${count} ticket${count === 1 ? "" : "s"}`}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <Notice tone="error">{errorText(error)}</Notice> : null}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose} disabled={pending}>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
            disabled={pending || affected > 0}
          >
            <Trans>Archive</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
