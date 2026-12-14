import { Trans, useLingui } from "@lingui/react/macro";
import type { CustomField, OrgTaskStatus, TicketWorkflow } from "@rakazo/contracts";
import { SaveTicketTypeStatusesInput, taskStatusIdForStage } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { SettingsCard, SettingsGroup } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { useCategoryLabels, useFieldKindLabels } from "./org-task-settings-shared";

/**
 * Recommended task types, as HiFox's page offers them. Each template names the statuses and
 * fields a type of its kind usually needs, matched against the organization's pools by name.
 */
const TEMPLATES = [
  {
    id: "bug",
    name: "Bug",
    category: "Engineering",
    description: "A defect in shipped work.",
    statuses: ["Triage", "Backlog", "In progress", "Done", "Duplicate"],
    fields: ["Priority", "Severity"],
  },
  {
    id: "feature",
    name: "Feature",
    category: "Engineering",
    description: "A new capability to build.",
    statuses: ["Backlog", "In progress", "In review", "Done"],
    fields: ["Priority", "Estimate"],
  },
  {
    id: "design",
    name: "Design task",
    category: "Engineering",
    description: "A design change that precedes implementation.",
    statuses: ["Backlog", "In progress", "In review", "Done"],
    fields: ["Priority"],
  },
  {
    id: "campaign",
    name: "Campaign",
    category: "Marketing",
    description: "A marketing campaign and its creative work.",
    statuses: ["Planning", "In progress", "In review", "Done"],
    fields: ["Channel", "Budget"],
  },
  {
    id: "content",
    name: "Content",
    category: "Marketing",
    description: "An article, post or asset to produce.",
    statuses: ["Backlog", "In progress", "In review", "Done"],
    fields: ["Channel"],
  },
  {
    id: "deal",
    name: "Deal",
    category: "Sales",
    description: "A sales opportunity being worked.",
    statuses: ["Lead", "Qualified", "Proposal", "Won", "Lost"],
    fields: ["Amount", "Close date"],
  },
  {
    id: "customer",
    name: "Customer",
    category: "Sales",
    description: "An account and its health.",
    statuses: ["Active", "At risk", "Churned"],
    fields: ["Tier"],
  },
  {
    id: "lead",
    name: "Lead",
    category: "Sales",
    description: "Someone who may become a customer.",
    statuses: ["New", "Contacted", "Qualified", "Converted"],
    fields: ["Source"],
  },
  {
    id: "person",
    name: "Person",
    category: "Operations",
    description: "A person the team works with.",
    statuses: ["Active", "Inactive"],
    fields: ["Role"],
  },
  {
    id: "resource",
    name: "Resource",
    category: "Operations",
    description: "An asset the team maintains.",
    statuses: ["Available", "In use", "Retired"],
    fields: ["Owner"],
  },
] as const;

type Template = {
  id: string;
  name: string;
  category: string;
  description: string;
  statuses: readonly string[];
  fields: readonly string[];
};
type TypeDraft = NonNullable<SaveTicketTypeStatusesInput["settings"]>;

export function TaskTypesSettingsPage() {
  const queries = useSpaceQueries();
  return <TaskTypes key={JSON.stringify(queries.boards.workflows.key())} queries={queries} />;
}

function TaskTypes({ queries }: { queries: ReturnType<typeof useSpaceQueries> }) {
  const { t } = useLingui();
  const types = useQuery(queries.boards.workflows.queryOptions());
  const statusPool = useQuery(queries.boards.taskStatuses.queryOptions());
  const fieldPool = useQuery(queries.boards.customFields.queryOptions());
  const [editing, setEditing] = useState<{ row?: TicketWorkflow; template?: Template } | null>(
    null,
  );
  const [templateCategory, setTemplateCategory] = useState("All");
  const save = useSave({
    save: (input: SaveTicketTypeStatusesInput, rpc) => rpc.boards.saveTypeStatuses(input),
    stale: [
      queries.boards.workflows.key(),
      queries.boards.taskStatuses.key(),
      queries.tickets.list.key(),
    ],
    failed: t`Could not save task type`,
    onSaved: () => {
      setEditing(null);
      toast.success(t`Task type saved`);
    },
  });
  const canManage = types.data?.canManage ?? false;
  const poolError = statusPool.error ?? fieldPool.error;
  const busy = save.pending || !statusPool.data || !fieldPool.data || Boolean(poolError);
  const statuses = statusPool.data?.statuses.filter(({ archivedAt }) => !archivedAt) ?? [];
  const fields = fieldPool.data?.fields.filter(({ archivedAt }) => !archivedAt) ?? [];
  const categories = ["All", ...new Set(TEMPLATES.map((template) => template.category))];
  const visibleTemplates = TEMPLATES.filter(
    (template) => templateCategory === "All" || template.category === templateCategory,
  );

  return (
    <div className="max-w-4xl space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <SectionHeading as="h2" variant="heading">
            <Trans>Task types</Trans>
          </SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>
              Each type picks the statuses and fields its tickets offer. Status order follows the
              organization pool.
            </Trans>
          </p>
        </div>
        {canManage ? (
          <Button variant="secondary" disabled={busy} onClick={() => setEditing({})}>
            <Plus data-icon="inline-start" />
            <Trans>Add task type</Trans>
          </Button>
        ) : null}
      </div>

      {types.error ? <Notice tone="error">{errorText(types.error)}</Notice> : null}
      {poolError ? <Notice tone="error">{errorText(poolError)}</Notice> : null}
      {types.isPending ? (
        <div className="flex items-center gap-2 py-10 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : null}

      {types.data?.workflows.length ? (
        <SettingsGroup as="ul">
          {types.data.workflows.map((workflow) => (
            <li key={workflow.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-words font-medium">{workflow.name}</span>
                  {workflow.isDefault ? (
                    <Badge variant="secondary">
                      <Trans>Default</Trans>
                    </Badge>
                  ) : null}
                  {!workflow.active ? (
                    <Badge variant="outline">
                      <Trans>Inactive</Trans>
                    </Badge>
                  ) : null}
                </div>
                {workflow.description ? (
                  <p className="mt-0.5 break-words text-body-sm text-muted-foreground">
                    {workflow.description}
                  </p>
                ) : null}
                <p className="mt-1 flex flex-wrap gap-x-3 text-label text-muted-foreground">
                  <span>{t`${workflow.stages.length} statuses`}</span>
                  <span>{t`${workflow.fields.length} fields`}</span>
                </p>
              </div>
              {canManage ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t`Edit task type ${workflow.name}`}
                  disabled={busy}
                  onClick={() => setEditing({ row: workflow })}
                >
                  <Pencil />
                </Button>
              ) : null}
            </li>
          ))}
        </SettingsGroup>
      ) : null}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeading as="h3" variant="heading">
            <Sparkles className="mr-2 inline size-4 text-muted-foreground" />
            <Trans>Recommended</Trans>
          </SectionHeading>
          <div className="flex flex-wrap gap-1">
            {categories.map((category) => (
              <Button
                key={category}
                aria-pressed={templateCategory === category}
                variant={templateCategory === category ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setTemplateCategory(category)}
              >
                {category === "All" ? t`All` : category}
              </Button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {visibleTemplates.map((template) => (
            <SettingsCard key={template.id}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{template.name}</p>
                  <p className="mt-0.5 text-body-sm text-muted-foreground">
                    {template.description}
                  </p>
                  <ol className="mt-2 flex flex-wrap gap-x-3 text-label text-muted-foreground">
                    {template.statuses.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ol>
                </div>
                {canManage ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={t`Add ${template.name}`}
                    disabled={busy}
                    onClick={() => setEditing({ template })}
                  >
                    <Trans>Add</Trans>
                  </Button>
                ) : null}
              </div>
            </SettingsCard>
          ))}
        </div>
      </section>

      {editing ? (
        <TaskTypeDialog
          row={editing.row}
          template={editing.template}
          statuses={statuses}
          fields={fields}
          save={save}
          onClose={() => {
            save.reset();
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function TaskTypeDialog({
  row,
  template,
  statuses,
  fields,
  save,
  onClose,
}: {
  row?: TicketWorkflow;
  template?: Template;
  statuses: OrgTaskStatus[];
  fields: CustomField[];
  save: ReturnType<typeof useSave<SaveTicketTypeStatusesInput, { saved: true }>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const categoryLabels = useCategoryLabels();
  const fieldKindLabels = useFieldKindLabels();
  const id = useId();
  const bound = row?.stages.map((stage) => taskStatusIdForStage(stage, statuses));
  const conflicts =
    row?.stages.filter((stage, index) => {
      const statusId = bound?.[index];
      return (
        !statusId ||
        bound?.indexOf(statusId) !== bound?.lastIndexOf(statusId) ||
        row.stages.some((other, i) => i !== index && other.key === stage.key)
      );
    }) ?? [];
  const [statusIds, setStatusIds] = useState(() =>
    statuses
      .filter((status) =>
        bound ? bound.includes(status.id) : !template || template.statuses.includes(status.name),
      )
      .map((status) => status.id),
  );
  const [preferred, setPreferred] = useState(() =>
    row ? bound?.[row.stages.findIndex(({ key }) => key === row.defaultStage)] : undefined,
  );
  const selected = statuses.filter((status) => statusIds.includes(status.id));
  const defaultStatusId =
    selected.find((status) => status.id === preferred)?.id ??
    selected.find((status) => status.isDefault)?.id ??
    selected[0]?.id;
  const [draft, setDraft] = useState<TypeDraft>(() => {
    if (row) {
      return {
        name: row.name,
        description: row.description,
        active: row.active,
        isDefault: row.isDefault,
      };
    }
    return {
      name: template?.name ?? "",
      description: template?.description ?? "",
      active: true,
      isDefault: false,
      fields: template
        ? fields
            .filter((field) => template.fields.includes(field.name))
            .map((field) => ({
              key: field.key,
              name: field.name,
              kind: field.kind,
              required: field.required,
              ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
              ...(field.options?.length ? { options: field.options } : {}),
            }))
        : [],
    };
  });
  const visibleFields = row?.fields ?? draft.fields ?? [];
  const parsed = SaveTicketTypeStatusesInput.safeParse({
    taskTypeId: row?.id,
    settings: draft,
    statusIds,
    defaultStatusId,
  });
  const unavailable = conflicts.length > 0 || selected.length !== statusIds.length;

  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{row ? t`Edit task type` : t`New task type`}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.success && !unavailable && !save.pending) save.run(parsed.data);
          }}
        >
          <Tabs defaultValue="basics" className="gap-4">
            <TabsList>
              <TabsTrigger value="basics">
                <Trans>Basics</Trans>
              </TabsTrigger>
              <TabsTrigger value="statuses">
                <Trans>Statuses</Trans>
              </TabsTrigger>
              <TabsTrigger value="fields">
                <Trans>Fields</Trans>
              </TabsTrigger>
            </TabsList>
            <TabsContent value="basics" className="space-y-4">
              <Field>
                <FieldLabel htmlFor={`${id}-name`}>
                  <Trans>Name</Trans>
                </FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={draft.name}
                  maxLength={80}
                  required
                  disabled={save.pending}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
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
                  disabled={save.pending}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </Field>
              <Field orientation="horizontal">
                <Checkbox
                  id={`${id}-active`}
                  checked={draft.active}
                  disabled={save.pending}
                  onCheckedChange={(active) =>
                    setDraft({
                      ...draft,
                      active,
                      isDefault: active && draft.isDefault,
                    })
                  }
                />
                <FieldLabel htmlFor={`${id}-active`}>
                  <Trans>Available for new tickets</Trans>
                </FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <Checkbox
                  id={`${id}-default`}
                  checked={draft.isDefault}
                  disabled={save.pending || !draft.active}
                  onCheckedChange={(isDefault) => setDraft({ ...draft, isDefault })}
                />
                <FieldLabel htmlFor={`${id}-default`}>
                  <Trans>Default task type</Trans>
                </FieldLabel>
              </Field>
            </TabsContent>
            <TabsContent value="fields" className="space-y-2">
              {visibleFields.length ? (
                visibleFields.map((field) => (
                  <div
                    key={field.key}
                    className="flex items-center justify-between rounded-md border px-3 py-2"
                  >
                    <span className="font-medium">{field.name}</span>
                    <span className="text-label text-muted-foreground">
                      {fieldKindLabels[field.kind]}
                    </span>
                  </div>
                ))
              ) : (
                <p className="py-6 text-center text-body-sm text-muted-foreground">
                  <Trans>No fields yet</Trans>
                </p>
              )}
            </TabsContent>
            <TabsContent value="statuses" className="space-y-3">
              {defaultStatusId ? (
                <Field>
                  <FieldLabel htmlFor={`${id}-stage`}>
                    <Trans>Default stage</Trans>
                  </FieldLabel>
                  <OptionSelect
                    id={`${id}-stage`}
                    value={defaultStatusId}
                    options={selected.map((status) => ({ value: status.id, label: status.name }))}
                    onValueChange={setPreferred}
                    disabled={save.pending}
                  />
                </Field>
              ) : null}
              <div className="max-h-60 space-y-1 overflow-y-auto">
                {statuses.map((status) => (
                  <Field
                    key={status.id}
                    orientation="horizontal"
                    className="gap-3 rounded-md px-2 py-1.5 hover:bg-accent"
                  >
                    <Checkbox
                      id={`${id}-status-${status.id}`}
                      checked={statusIds.includes(status.id)}
                      disabled={save.pending}
                      onCheckedChange={(checked) =>
                        setStatusIds((current) =>
                          checked
                            ? [...current, status.id]
                            : current.filter((value) => value !== status.id),
                        )
                      }
                    />
                    <FieldLabel
                      htmlFor={`${id}-status-${status.id}`}
                      className="flex flex-1 items-center gap-2 font-normal"
                    >
                      <span className="min-w-0 flex-1 truncate">{status.name}</span>
                      <span className="text-label text-muted-foreground">
                        {categoryLabels[status.category]}
                      </span>
                    </FieldLabel>
                  </Field>
                ))}
              </div>
            </TabsContent>
          </Tabs>
          {unavailable ? (
            <Notice tone="warning">
              <Trans>Review missing or ambiguous organization statuses before saving.</Trans>
              {conflicts.length ? (
                <ul className="mt-1 list-disc ps-4">
                  {[...new Set(conflicts.map(({ name }) => name))].map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              ) : null}
            </Notice>
          ) : !statuses.length ? (
            <Notice tone="warning">
              <Trans>Add an organization status first.</Trans>
            </Notice>
          ) : !statusIds.length || statusIds.length > 30 ? (
            <Notice tone="warning">
              <Trans>Choose 1 to 30 statuses on the Statuses tab.</Trans>
            </Notice>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={save.pending}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!parsed.success || unavailable || save.pending}>
              <Trans>Save</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
