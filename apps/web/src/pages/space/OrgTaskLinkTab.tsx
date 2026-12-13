import { Trans, useLingui } from "@lingui/react/macro";
import type { OrgTaskLinkType } from "@rakazo/contracts";
import { SaveTaskLinkTypeInput } from "@rakazo/contracts";
import {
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
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Archive, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { LinkDraft } from "./org-task-settings-shared";
import {
  EmptyRow,
  ROW_ACTION_CLASS,
  SettingsTable,
  SimpleArchiveDialog,
  TabHeader,
} from "./org-task-settings-shared";

function emptyLinkDraft(): LinkDraft {
  return { linkKey: "", name: "", outwardDescription: "", inwardDescription: "" };
}

export function OrgTaskLinkTab() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.boards.linkTypes.queryOptions());
  const [editor, setEditor] = useState<{ row?: OrgTaskLinkType; draft: LinkDraft }>();
  const [archiving, setArchiving] = useState<OrgTaskLinkType>();
  const save = useSave({
    save: (input: SaveTaskLinkTypeInput, rpc) => rpc.boards.saveLinkType(input),
    stale: [queries.boards.linkTypes.key(), queries.tickets.list.key()],
    failed: t`Could not save link type`,
    onSaved: () => {
      setEditor(undefined);
      toast.success(t`Link type saved`);
    },
  });
  const archive = useSave({
    save: (id: string, rpc) => rpc.boards.archiveLinkType({ id }),
    stale: [queries.boards.linkTypes.key(), queries.tickets.list.key()],
    failed: t`Could not archive link type`,
    onSaved: () => setArchiving(undefined),
  });
  const rows = query.data?.linkTypes ?? [];
  const busy = save.pending || archive.pending;

  return (
    <div>
      <TabHeader
        title={t`Link types`}
        description={t`Link types describe how two tickets relate, read in both directions.`}
        action={
          query.data?.canManage ? (
            <Button disabled={busy} onClick={() => setEditor({ draft: emptyLinkDraft() })}>
              <Plus className="size-4" />
              <Trans>Add link type</Trans>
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
          <Trans>No link types yet</Trans>
        </EmptyRow>
      ) : null}
      {rows.length ? (
        <SettingsTable
          headers={[
            <Trans key="name">Name</Trans>,
            <Trans key="key">Key</Trans>,
            <Trans key="outward">Outward description</Trans>,
            <Trans key="inward">Inward description</Trans>,
            <span key="actions" className="sr-only">
              <Trans>Actions</Trans>
            </span>,
          ]}
        >
          {rows.map((row) => (
            <tr key={row.id} className="group border-t transition-colors hover:bg-accent">
              <td className="px-3 py-2.5 pl-4">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{row.name}</span>
                  {row.isBuiltin ? (
                    <Badge variant="secondary">
                      <Trans>Built-in</Trans>
                    </Badge>
                  ) : null}
                </div>
              </td>
              <td className="px-3 py-2.5 font-mono text-label text-muted-foreground">
                {row.linkKey}
              </td>
              <td className="max-w-64 px-3 py-2.5 text-muted-foreground">
                {row.outwardDescription}
              </td>
              <td className="max-w-64 px-3 py-2.5 text-muted-foreground">
                {row.inwardDescription}
              </td>
              <td className="px-3 py-2.5 pr-4">
                {query.data?.canManage ? (
                  <div className={`flex items-center justify-end gap-0.5 ${ROW_ACTION_CLASS}`}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t`Edit link type`}
                      disabled={busy}
                      onClick={() =>
                        setEditor({
                          row,
                          draft: {
                            linkKey: row.linkKey,
                            name: row.name,
                            outwardDescription: row.outwardDescription,
                            inwardDescription: row.inwardDescription,
                          },
                        })
                      }
                    >
                      <Pencil />
                    </Button>
                    {row.isBuiltin ? null : (
                      <Button
                        variant="destructive-ghost"
                        size="icon-sm"
                        aria-label={t`Delete link type`}
                        disabled={busy}
                        onClick={() => setArchiving(row)}
                      >
                        <Archive />
                      </Button>
                    )}
                  </div>
                ) : null}
              </td>
            </tr>
          ))}
        </SettingsTable>
      ) : null}
      {editor ? (
        <LinkDialog
          row={editor.row}
          draft={editor.draft}
          onChange={(draft) => setEditor({ ...editor, draft })}
          save={save}
          onClose={() => setEditor(undefined)}
        />
      ) : null}
      {archiving ? (
        <SimpleArchiveDialog
          title={t`Delete ${archiving.name}?`}
          description={t`Existing links between tickets keep their key. This cannot be undone.`}
          pending={archive.pending}
          error={archive.error}
          blocked={false}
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

function LinkDialog({
  row,
  draft,
  onChange,
  save,
  onClose,
}: {
  row?: OrgTaskLinkType;
  draft: LinkDraft;
  onChange: (draft: LinkDraft) => void;
  save: ReturnType<typeof useSave<SaveTaskLinkTypeInput, OrgTaskLinkType>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const parsed = SaveTaskLinkTypeInput.safeParse({ id: row?.id, ...draft });
  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{row ? t`Edit link type` : t`Add link type`}</DialogTitle>
          <DialogDescription>
            <Trans>
              Outward reads from the ticket that carries the link, inward from the ticket it points
              to.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.success) void save.run(parsed.data);
          }}
        >
          <fieldset disabled={save.pending} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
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
              <Field>
                <FieldLabel htmlFor={`${id}-key`}>
                  <Trans>Key</Trans>
                </FieldLabel>
                <Input
                  id={`${id}-key`}
                  value={draft.linkKey}
                  maxLength={80}
                  required
                  className="font-mono"
                  disabled={row?.isBuiltin}
                  onChange={(event) => onChange({ ...draft, linkKey: event.target.value })}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`${id}-outward`}>
                <Trans>Outward description</Trans>
              </FieldLabel>
              <Input
                id={`${id}-outward`}
                value={draft.outwardDescription}
                maxLength={120}
                placeholder={t`blocks`}
                onChange={(event) => onChange({ ...draft, outwardDescription: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-inward`}>
                <Trans>Inward description</Trans>
              </FieldLabel>
              <Input
                id={`${id}-inward`}
                value={draft.inwardDescription}
                maxLength={120}
                placeholder={t`blocked by`}
                onChange={(event) => onChange({ ...draft, inwardDescription: event.target.value })}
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

/** Archiving removes the status from its ticket types, so name every space that loses tickets. */
