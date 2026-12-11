import { Trans, useLingui } from "@lingui/react/macro";
import type {
  CustomField,
  OrgTaskStatus,
  SaveTicketWorkflow,
  TaskStatusCategory,
  TicketField,
  TicketStatus,
  TicketWorkflow,
} from "@rakazo/contracts";
import { TicketWorkflowSettings as Settings } from "@rakazo/contracts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type TicketTypeSettings = SaveTicketWorkflow["settings"];
type Basics = Pick<
  TicketTypeSettings,
  "name" | "description" | "active" | "isDefault" | "defaultStage"
>;
type Binding = { required: boolean; showInTableByDefault: boolean };

/** The key the API mints for an organization status, so a stage keeps one key across saves. */
function statusKey(name: string) {
  return `status_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
}

/** Board columns still group by the six legacy categories. */
const LEGACY_CATEGORY: Record<TaskStatusCategory, TicketStatus> = {
  triage: "todo",
  backlog: "todo",
  unstarted: "todo",
  started: "doing",
  completed: "done",
  canceled: "closed",
  duplicate: "closed",
};

function matchesStatus(stage: { key: string; name: string }, status: OrgTaskStatus) {
  return (
    stage.key === statusKey(status.name) ||
    stage.name.trim().toLowerCase() === status.name.trim().toLowerCase()
  );
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id) => right.includes(id));
}

/** Which pool rows a type already offers, read back out of its legacy stage and field lists. */
function boundStatusIds(workflow: TicketWorkflow, pool: OrgTaskStatus[]) {
  return pool.filter((status) => workflow.stages.some((stage) => matchesStatus(stage, status)))
    .map((status) => status.id);
}

function boundFields(workflow: TicketWorkflow, pool: CustomField[]) {
  const bound: Record<string, Binding> = {};
  for (const field of pool) {
    const existing = workflow.fields.find(({ key }) => key === field.key);
    if (existing)
      bound[field.id] = { required: existing.required, showInTableByDefault: false };
  }
  return bound;
}

export function TicketWorkflowSettings({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const types = useQuery(queries.boards.workflows.queryOptions());
  const statusPool = useQuery(queries.boards.taskStatuses.queryOptions());
  const fieldPool = useQuery(queries.boards.customFields.queryOptions());
  const categoryLabels: Record<TaskStatusCategory, string> = {
    triage: t`Triage`,
    backlog: t`Backlog`,
    unstarted: t`Unstarted`,
    started: t`In progress`,
    completed: t`Completed`,
    canceled: t`Canceled`,
    duplicate: t`Duplicate`,
  };
  const fieldLabels: Record<TicketField["kind"], string> = {
    text: t`Text`,
    number: t`Number`,
    select: t`Single select`,
    multiSelect: t`Multiple select`,
    boolean: t`Boolean`,
    date: t`Date`,
    member: t`Member`,
    url: t`URL`,
    richText: t`Rich text`,
  };
  const id = useId();
  const [selected, setSelected] = useState<string>();
  const [previous, setPrevious] = useState<TicketWorkflow>();
  const [draft, setDraft] = useState<Basics>();
  const [statusIds, setStatusIds] = useState<string[]>([]);
  const [bindings, setBindings] = useState<Record<string, Binding>>({});
  // A late pool read fills the selection in, until the user picks something.
  const [edited, setEdited] = useState(false);

  const statuses = (statusPool.data?.statuses ?? []).filter(({ archivedAt }) => !archivedAt);
  const fields = (fieldPool.data?.fields ?? []).filter(({ archivedAt }) => !archivedAt);
  const poolReady = statusPool.data !== undefined && fieldPool.data !== undefined;

  useEffect(() => {
    if (edited || !draft || !statusPool.data) return;
    const pool = statusPool.data.statuses.filter(({ archivedAt }) => !archivedAt);
    setStatusIds(previous ? boundStatusIds(previous, pool) : pool.map(({ id }) => id));
  }, [edited, draft, previous, statusPool.data]);

  useEffect(() => {
    if (edited || !draft || !fieldPool.data) return;
    const pool = fieldPool.data.fields.filter(({ archivedAt }) => !archivedAt);
    setBindings(previous ? boundFields(previous, pool) : {});
  }, [edited, draft, previous, fieldPool.data]);

  function edit(workflow?: TicketWorkflow) {
    setEdited(false);
    setSelected(workflow?.id);
    setPrevious(workflow);
    setDraft(
      workflow
        ? {
            name: workflow.name,
            description: workflow.description,
            active: workflow.active,
            isDefault: workflow.isDefault,
            defaultStage: workflow.defaultStage,
          }
        : {
            name: "",
            description: "",
            active: true,
            isDefault: false,
            defaultStage: "",
          },
    );
  }

  /** The legacy shape every reader still uses, rebuilt from the pool picks. */
  function buildSettings(): TicketTypeSettings | null {
    if (!draft) return null;
    const chosen = statuses.filter(({ id }) => statusIds.includes(id));
    if (!chosen.length) return null;
    const stages = chosen.map((status) => {
      const kept = previous?.stages.find((stage) => matchesStatus(stage, status));
      return {
        key: kept?.key ?? statusKey(status.name),
        name: status.name,
        category: LEGACY_CATEGORY[status.category],
      };
    });
    const chosenFields = fields.flatMap((field) => {
      const binding = bindings[field.id];
      if (!binding) return [];
      return [
        {
          key: field.key,
          name: field.name,
          kind: field.kind,
          required: binding.required,
          ...(field.options?.length ? { options: field.options } : {}),
          ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
        },
      ];
    });
    const defaultStage = stages.some(({ key }) => key === draft.defaultStage)
      ? draft.defaultStage
      : stages[0]!.key;
    return { ...draft, defaultStage, stages, fields: chosenFields };
  }

  const settings = buildSettings();
  const ready = settings ? Settings.safeParse(settings) : null;
  const beforeStatusIds = previous ? boundStatusIds(previous, statuses) : undefined;
  const beforeFields = previous ? boundFields(previous, fields) : undefined;
  const nextStatusIds = statuses.filter(({ id }) => statusIds.includes(id)).map(({ id }) => id);
  const syncStatuses = !beforeStatusIds || !sameIds(beforeStatusIds, nextStatusIds);
  const syncFields =
    !beforeFields ||
    fields.some(({ id }) => {
      const was = beforeFields[id];
      const now = bindings[id];
      return (
        Boolean(was) !== Boolean(now) ||
        (was && now && was.required !== now.required)
      );
    });

  const save = useSave({
    save: async (
      input: {
        settings: TicketTypeSettings;
        statusIds: string[];
        fields: Array<Binding & { fieldId: string }>;
      },
      rpc,
    ) => {
      const workflow = await rpc.boards.saveWorkflow({ id: selected, settings: input.settings });
      // The pool bindings live in their own tables, so a new type always writes them.
      if (syncStatuses)
        await rpc.boards.saveTypeStatuses({
          taskTypeId: workflow.id,
          statusIds: input.statusIds,
        });
      if (syncFields)
        await rpc.boards.saveTypeFields({
          taskTypeId: workflow.id,
          fields: input.fields.map((field, position) => ({
            fieldId: field.fieldId,
            required: field.required,
            position,
            showInTableByDefault: field.showInTableByDefault,
          })),
        });
      return workflow;
    },
    stale: [
      queries.boards.workflows.key(),
      queries.boards.taskStatuses.key(),
      queries.boards.customFields.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not save ticket type`,
    onSaved: () => {
      setSelected(undefined);
      setPrevious(undefined);
      setDraft(undefined);
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <Trans>Ticket types and stages</Trans>
          </DialogTitle>
        </DialogHeader>
        {types.error ? <Notice tone="error">{errorText(types.error)}</Notice> : null}
        {!draft ? (
          <div className="space-y-2">
            {types.data?.workflows.map((workflow) => (
              <div key={workflow.id} className="flex flex-wrap items-center gap-2">
                {types.data?.canManage ? (
                  <Button variant="link" onClick={() => edit(workflow)}>
                    {workflow.name}
                  </Button>
                ) : (
                  <span>{workflow.name}</span>
                )}
                {workflow.isDefault ? (
                  <span className="text-muted-foreground">
                    <Trans>Default</Trans>
                  </span>
                ) : null}
                {!workflow.active ? (
                  <span className="text-muted-foreground">
                    <Trans>Inactive</Trans>
                  </span>
                ) : null}
              </div>
            ))}
            {types.data?.canManage ? (
              <Button onClick={() => edit()}>
                <Trans>Add ticket type</Trans>
              </Button>
            ) : null}
          </div>
        ) : !poolReady ? (
          <Spinner />
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready?.success || !settings) return;
              save.run({
                settings: ready.data,
                statusIds: nextStatusIds,
                fields: fields.flatMap(({ id }) =>
                  bindings[id] ? [{ fieldId: id, ...bindings[id] }] : [],
                ),
              });
            }}
          >
            <fieldset disabled={save.pending} className="space-y-5">
              <div className="grid gap-6 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                <div className="space-y-4">
                  <Field>
                    <FieldLabel htmlFor={`${id}-name`}>
                      <Trans>Type name</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-name`}
                      value={draft.name}
                      maxLength={80}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-description`}>
                      <Trans>Description</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-description`}
                      value={draft.description}
                      maxLength={400}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                  </Field>
                  <Field orientation="horizontal" className="w-auto gap-2">
                    <Checkbox
                      id={`${id}-active`}
                      checked={draft.active}
                      onCheckedChange={(active) =>
                        setDraft({
                          ...draft,
                          active: Boolean(active),
                          isDefault: Boolean(active) && draft.isDefault,
                        })
                      }
                    />
                    <FieldLabel htmlFor={`${id}-active`}>
                      <Trans>Available for new tickets</Trans>
                    </FieldLabel>
                  </Field>
                  <Field orientation="horizontal" className="w-auto gap-2">
                    <Checkbox
                      id={`${id}-default-type`}
                      checked={draft.isDefault}
                      disabled={!draft.active}
                      onCheckedChange={(isDefault) =>
                        setDraft({ ...draft, isDefault: Boolean(isDefault) })
                      }
                    />
                    <FieldLabel htmlFor={`${id}-default-type`}>
                      <Trans>Default ticket type</Trans>
                    </FieldLabel>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-default`}>
                      <Trans>Default stage</Trans>
                    </FieldLabel>
                    <OptionSelect
                      id={`${id}-default`}
                      value={settings?.defaultStage ?? ""}
                      options={(settings?.stages ?? []).map(({ key, name }) => ({
                        value: key,
                        label: name,
                      }))}
                      onValueChange={(defaultStage) => setDraft({ ...draft, defaultStage })}
                    />
                  </Field>
                </div>

                <div className="space-y-5">
                  <section className="space-y-2">
                    <SectionHeading>
                      <Trans>Available statuses</Trans>
                    </SectionHeading>
                    {statusPool.error ? (
                      <Notice tone="error">{errorText(statusPool.error)}</Notice>
                    ) : null}
                    {statuses.length ? (
                      <div className="max-h-60 space-y-0.5 overflow-y-auto rounded-md border p-1">
                        {statuses.map((status) => (
                          <Field
                            key={status.id}
                            orientation="horizontal"
                            className="gap-3 rounded-md px-2 py-1.5 hover:bg-accent"
                          >
                            <Checkbox
                              id={`${id}-status-${status.id}`}
                              checked={statusIds.includes(status.id)}
                              onCheckedChange={(next) => {
                                setEdited(true);
                                setStatusIds(
                                  next
                                    ? [...statusIds, status.id]
                                    : statusIds.filter((value) => value !== status.id),
                                );
                              }}
                            />
                            <FieldLabel
                              htmlFor={`${id}-status-${status.id}`}
                              className="flex flex-1 items-center gap-2 font-normal"
                            >
                              <span
                                aria-hidden
                                className="size-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: status.color }}
                              />
                              <span className="min-w-0 flex-1 truncate text-body">
                                {status.name}
                              </span>
                              <span className="text-label text-muted-foreground">
                                {categoryLabels[status.category]}
                              </span>
                            </FieldLabel>
                          </Field>
                        ))}
                      </div>
                    ) : (
                      <p className="text-label text-muted-foreground">
                        <Trans>No organization statuses yet.</Trans>
                      </p>
                    )}
                    <p className="text-label text-muted-foreground">
                      <Trans>
                        Order follows the organization statuses. Change it in organization
                        settings.
                      </Trans>
                    </p>
                  </section>

                  <section className="space-y-2">
                    <SectionHeading>
                      <Trans>Fields</Trans>
                    </SectionHeading>
                    {fieldPool.error ? (
                      <Notice tone="error">{errorText(fieldPool.error)}</Notice>
                    ) : null}
                    {fields.length ? (
                      <div className="max-h-60 space-y-0.5 overflow-y-auto rounded-md border p-1">
                        {fields.map((field) => {
                          const binding = bindings[field.id];
                          return (
                            <div
                              key={field.id}
                              className="rounded-md px-2 py-1.5 hover:bg-accent"
                            >
                              <Field orientation="horizontal" className="gap-3">
                                <Checkbox
                                  id={`${id}-field-${field.id}`}
                                  checked={Boolean(binding)}
                                  onCheckedChange={(next) => {
                                    setEdited(true);
                                    setBindings((current) => {
                                      if (!next) {
                                        const { [field.id]: _dropped, ...rest } = current;
                                        return rest;
                                      }
                                      return {
                                        ...current,
                                        [field.id]: {
                                          required: false,
                                          showInTableByDefault: false,
                                        },
                                      };
                                    });
                                  }}
                                />
                                <FieldLabel
                                  htmlFor={`${id}-field-${field.id}`}
                                  className="flex flex-1 flex-wrap items-center gap-2 font-normal"
                                >
                                  <span className="min-w-0 flex-1 truncate text-body">
                                    {field.name}
                                  </span>
                                  <span className="font-mono text-label text-muted-foreground">
                                    {field.key}
                                  </span>
                                  <span className="text-label text-muted-foreground">
                                    {fieldLabels[field.kind]}
                                  </span>
                                </FieldLabel>
                              </Field>
                              {binding ? (
                                <div className="mt-1.5 flex flex-wrap gap-4 pl-7">
                                  <Field orientation="horizontal" className="w-auto gap-2">
                                    <Checkbox
                                      id={`${id}-required-${field.id}`}
                                      checked={binding.required}
                                      onCheckedChange={(required) => {
                                        setEdited(true);
                                        setBindings((current) => ({
                                          ...current,
                                          [field.id]: { ...binding, required: Boolean(required) },
                                        }));
                                      }}
                                    />
                                    <FieldLabel
                                      htmlFor={`${id}-required-${field.id}`}
                                      className="font-normal"
                                    >
                                      <Trans>Required</Trans>
                                    </FieldLabel>
                                  </Field>
                                  <Field orientation="horizontal" className="w-auto gap-2">
                                    <Checkbox
                                      id={`${id}-table-${field.id}`}
                                      checked={binding.showInTableByDefault}
                                      onCheckedChange={(showInTableByDefault) => {
                                        setEdited(true);
                                        setBindings((current) => ({
                                          ...current,
                                          [field.id]: {
                                            ...binding,
                                            showInTableByDefault: Boolean(showInTableByDefault),
                                          },
                                        }));
                                      }}
                                    />
                                    <FieldLabel
                                      htmlFor={`${id}-table-${field.id}`}
                                      className="font-normal"
                                    >
                                      <Trans>Show in table by default</Trans>
                                    </FieldLabel>
                                  </Field>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-label text-muted-foreground">
                        <Trans>No organization fields yet.</Trans>
                      </p>
                    )}
                  </section>
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setDraft(undefined)}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" disabled={!ready?.success || save.pending}>
                  <Trans>Save</Trans>
                </Button>
              </div>
            </fieldset>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
