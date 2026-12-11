import { Trans, useLingui } from "@lingui/react/macro";
import type { CustomField } from "@rakazo/contracts";
import { SaveCustomFieldInput, TicketFieldKind } from "@rakazo/contracts";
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
  Checkbox,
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
  Spinner,
  TableCell,
  TableRow,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Archive, Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { FieldDraft, FieldKind } from "./org-task-settings-shared";
import {
  EmptyRow,
  fieldKindLabel,
  ROW_ACTION_CLASS,
  SettingsTable,
  SimpleArchiveDialog,
  TabHeader,
} from "./org-task-settings-shared";

function emptyFieldDraft(): FieldDraft {
  return { key: "", name: "", kind: "text", description: "", required: false, options: [] };
}

function fieldDraft(row: CustomField): FieldDraft {
  return {
    key: row.key,
    name: row.name,
    kind: row.kind,
    description: row.description,
    required: row.required,
    options: (row.options ?? []).map((option) => ({ ...option })),
  };
}

export function OrgTaskFieldTab() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const query = useQuery(queries.boards.customFields.queryOptions());
  const [editor, setEditor] = useState<{ row?: CustomField; draft: FieldDraft }>();
  const [archiving, setArchiving] = useState<CustomField>();
  const save = useSave({
    save: (input: SaveCustomFieldInput, rpc) => rpc.boards.saveCustomField(input),
    stale: [
      queries.boards.customFields.key(),
      queries.boards.workflows.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not save field`,
    onSaved: () => {
      setEditor(undefined);
      toast.success(t`Field saved`);
    },
  });
  const archive = useSave({
    save: (id: string, rpc) => rpc.boards.archiveCustomField({ id }),
    stale: [
      queries.boards.customFields.key(),
      queries.boards.workflows.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not archive field`,
    onSaved: () => setArchiving(undefined),
  });
  const rows = query.data?.fields.filter((row) => !row.archivedAt) ?? [];
  const busy = save.pending || archive.pending;

  return (
    <div>
      <TabHeader
        title={t`Fields`}
        description={t`Define fields once, then bind them to ticket types. Each type sets its own required flag.`}
        action={
          query.data?.canManage ? (
            <Button disabled={busy} onClick={() => setEditor({ draft: emptyFieldDraft() })}>
              <Plus className="size-4" />
              <Trans>Add field</Trans>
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
          <Trans>No fields yet</Trans>
        </EmptyRow>
      ) : null}
      {rows.length ? (
        <SettingsTable
          headers={[
            <Trans key="name">Name</Trans>,
            <Trans key="type">Type</Trans>,
            <Trans key="key">Key</Trans>,
            <Trans key="usage">Ticket types</Trans>,
            <span key="actions" className="sr-only">
              <Trans>Actions</Trans>
            </span>,
          ]}
        >
          {rows.map((row) => (
            <tr key={row.id} className="group border-t transition-colors hover:bg-accent">
              <td className="px-3 py-2.5 pl-4">
                <span className="font-medium">{row.name}</span>
                {row.description ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.description}</p>
                ) : null}
              </td>
              <td className="px-3 py-2.5">
                <Badge variant="outline">{fieldKindLabel(row.kind)}</Badge>
              </td>
              <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{row.key}</td>
              <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                {t`${row.typeUsageCount} types`}
              </td>
              <td className="px-3 py-2.5 pr-4">
                {query.data?.canManage ? (
                  <div className={`flex items-center justify-end gap-0.5 ${ROW_ACTION_CLASS}`}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t`Edit field`}
                      disabled={busy}
                      onClick={() => setEditor({ row, draft: fieldDraft(row) })}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="destructive-ghost"
                      size="icon-sm"
                      aria-label={t`Archive field`}
                      disabled={busy}
                      onClick={() => setArchiving(row)}
                    >
                      <Archive />
                    </Button>
                  </div>
                ) : null}
              </td>
            </tr>
          ))}
        </SettingsTable>
      ) : null}
      {editor ? (
        <FieldDialog
          row={editor.row}
          draft={editor.draft}
          onChange={(draft) => setEditor({ ...editor, draft })}
          save={save}
          onClose={() => setEditor(undefined)}
        />
      ) : null}
      {archiving ? (
        <SimpleArchiveDialog
          title={t`Archive ${archiving.name}?`}
          description={t`Unbind the field from its ticket types before archiving it.`}
          pending={archive.pending}
          error={archive.error}
          blocked={archiving.typeUsageCount > 0}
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

function FieldDialog({
  row,
  draft,
  onChange,
  save,
  onClose,
}: {
  row?: CustomField;
  draft: FieldDraft;
  onChange: (draft: FieldDraft) => void;
  save: ReturnType<typeof useSave<SaveCustomFieldInput, CustomField>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const usesOptions = draft.kind === "select" || draft.kind === "multiSelect";
  const parsed = SaveCustomFieldInput.safeParse({
    id: row?.id,
    key: draft.key,
    name: draft.name,
    kind: draft.kind,
    description: draft.description,
    required: draft.required,
    options: usesOptions ? draft.options : undefined,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{row ? t`Edit field` : t`Add field`}</DialogTitle>
          <DialogDescription>
            <Trans>Changing the key or type affects every ticket type that binds this field.</Trans>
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
                  value={draft.key}
                  maxLength={160}
                  required
                  className="font-mono"
                  onChange={(event) => onChange({ ...draft, key: event.target.value })}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`${id}-kind`}>
                <Trans>Type</Trans>
              </FieldLabel>
              <OptionSelect<FieldKind>
                id={`${id}-kind`}
                value={draft.kind}
                options={TicketFieldKind.options.map((value) => ({
                  value,
                  label: fieldKindLabel(value),
                }))}
                onValueChange={(kind) => onChange({ ...draft, kind })}
              />
            </Field>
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
            {usesOptions ? (
              <Field>
                <FieldLabel htmlFor={`${id}-options`}>
                  <Trans>Options</Trans>
                </FieldLabel>
                <ul className="space-y-2">
                  {draft.options.map((option, index) => (
                    <li key={option.key} className="flex items-center gap-2">
                      <Input
                        aria-label={t`Option name`}
                        value={option.name}
                        maxLength={80}
                        onChange={(event) =>
                          onChange({
                            ...draft,
                            options: draft.options.map((entry, at) =>
                              at === index ? { ...entry, name: event.target.value } : entry,
                            ),
                          })
                        }
                      />
                      <Button
                        type="button"
                        variant="destructive-ghost"
                        size="icon-sm"
                        aria-label={t`Remove option`}
                        onClick={() =>
                          onChange({
                            ...draft,
                            options: draft.options.filter(({ key }) => key !== option.key),
                          })
                        }
                      >
                        <Archive />
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={draft.options.length >= 40}
                  onClick={() =>
                    onChange({
                      ...draft,
                      options: [...draft.options, { key: crypto.randomUUID(), name: "" }],
                    })
                  }
                >
                  <Trans>Add option</Trans>
                </Button>
              </Field>
            ) : null}
            <Field orientation="horizontal" className="w-auto">
              <Checkbox
                id={`${id}-required`}
                checked={draft.required}
                onCheckedChange={(required) => onChange({ ...draft, required: Boolean(required) })}
              />
              <FieldLabel htmlFor={`${id}-required`}>
                <Trans>Required</Trans>
              </FieldLabel>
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
