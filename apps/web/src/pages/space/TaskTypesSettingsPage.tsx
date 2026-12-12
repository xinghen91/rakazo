import { Trans, useLingui } from "@lingui/react/macro";
import type { CustomField, OrgTaskStatus, TicketWorkflow } from "@rakazo/contracts";
import { SaveTicketWorkflow } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

/**
 * Recommended task types, as Rakazo's page offers them. Each template names the statuses and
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
type TypeDraft = SaveTicketWorkflow["settings"];

/** The key the API mints for an organization status, so a stage keeps one key across saves. */
function statusKey(name: string) {
  return `status_${name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_")
    .replace(/^_|_$/g, "")}`;
}

/** Board columns still group by the six legacy categories. */
const LEGACY_CATEGORY = {
  triage: "todo",
  backlog: "todo",
  unstarted: "todo",
  started: "doing",
  completed: "done",
  canceled: "closed",
  duplicate: "closed",
} as const;

export function TaskTypesSettingsPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const types = useQuery(queries.boards.workflows.queryOptions());
  const statusPool = useQuery(queries.boards.taskStatuses.queryOptions());
  const fieldPool = useQuery(queries.boards.customFields.queryOptions());
  const [editing, setEditing] = useState<{ row?: TicketWorkflow; template?: Template } | null>(
    null,
  );
  const [templateCategory, setTemplateCategory] = useState("All");
  const save = useSave({
    save: (input: { settings: TypeDraft; statusIds: string[] }, rpc) =>
      rpc.boards.saveWorkflow({ settings: input.settings }).then(async (workflow) => {
        await rpc.boards.saveTypeStatuses({
          taskTypeId: workflow.id,
          statusIds: input.statusIds,
        });
        return workflow;
      }),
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
          <Button disabled={save.pending} onClick={() => setEditing({})}>
            <Plus className="size-4" />
            <Trans>Add task type</Trans>
          </Button>
        ) : null}
      </div>

      {types.error ? <Notice tone="error">{errorText(types.error)}</Notice> : null}
      {types.isPending ? (
        <div className="flex items-center gap-2 py-10 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : null}

      {types.data?.workflows.length ? (
        <div className="overflow-hidden rounded-lg border bg-card">
          {types.data.workflows.map((workflow) => (
            <div
              key={workflow.id}
              className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{workflow.name}</span>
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
                  <p className="mt-0.5 text-xs text-muted-foreground">{workflow.description}</p>
                ) : null}
                <p className="mt-1 text-xs text-muted-foreground">
                  {t`${workflow.stages.length} statuses`} · {t`${workflow.fields.length} fields`}
                </p>
              </div>
              {canManage ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Edit task type`}
                  disabled={save.pending}
                  onClick={() => setEditing({ row: workflow })}
                >
                  <Pencil />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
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
            <div key={template.id} className="rounded-lg border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{template.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{template.description}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {template.statuses.join(" · ")}
                  </p>
                </div>
                {canManage ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={save.pending}
                    onClick={() => setEditing({ template })}
                  >
                    <Trans>Add</Trans>
                  </Button>
                ) : null}
              </div>
            </div>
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
  save: ReturnType<typeof useSave<{ settings: TypeDraft; statusIds: string[] }, TicketWorkflow>>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [tab, setTab] = useState<"basics" | "fields" | "statuses">("basics");
  const [draft, setDraft] = useState<TypeDraft>(() => {
    if (row) {
      return {
        name: row.name,
        description: row.description,
        active: row.active,
        isDefault: row.isDefault,
        defaultStage: row.defaultStage,
        stages: row.stages,
        fields: row.fields,
      };
    }
    const templateStatuses = template
      ? statuses.filter((status) => template.statuses.includes(status.name))
      : statuses;
    const stages = templateStatuses.map((status) => ({
      key: statusKey(status.name),
      name: status.name,
      category: LEGACY_CATEGORY[status.category],
    }));
    return {
      name: template?.name ?? "",
      description: template?.description ?? "",
      active: true,
      isDefault: false,
      defaultStage: stages[0]?.key ?? "",
      stages,
      fields: template
        ? fields
            .filter((field) => template.fields.includes(field.name))
            .map((field) => ({
              key: field.key,
              name: field.name,
              kind: field.kind,
              required: false,
              ...(field.options?.length ? { options: field.options } : {}),
            }))
        : [],
    };
  });
  const parsed = SaveTicketWorkflow.safeParse({ id: row?.id, settings: draft });
  const statusIds = statuses
    .filter((status) => draft.stages.some((stage) => stage.name === status.name))
    .map(({ id: statusId }) => statusId);

  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{row ? t`Edit task type` : t`New task type`}</DialogTitle>
          <DialogDescription>
            <Trans>
              Status order follows the organization pool. Drag there to reorder every type at once.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-1 border-b pb-2">
          {(
            [
              ["basics", t`Basics`],
              ["fields", t`Fields`],
              ["statuses", t`Statuses`],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              variant={tab === value ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setTab(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        {tab === "basics" ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (parsed.success) void save.run({ settings: parsed.data.settings, statusIds });
            }}
          >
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
              <input
                id={`${id}-active`}
                type="checkbox"
                className="size-4"
                checked={draft.active}
                disabled={save.pending}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    active: event.target.checked,
                    isDefault: event.target.checked && draft.isDefault,
                  })
                }
              />
              <FieldLabel htmlFor={`${id}-active`}>
                <Trans>Available for new tickets</Trans>
              </FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <input
                id={`${id}-default`}
                type="checkbox"
                className="size-4"
                checked={draft.isDefault}
                disabled={save.pending || !draft.active}
                onChange={(event) => setDraft({ ...draft, isDefault: event.target.checked })}
              />
              <FieldLabel htmlFor={`${id}-default`}>
                <Trans>Default task type</Trans>
              </FieldLabel>
            </Field>
            {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.pending}>
                <Trans>Cancel</Trans>
              </Button>
              <Button type="submit" disabled={!parsed.success || save.pending}>
                <Trans>Save</Trans>
              </Button>
            </div>
          </form>
        ) : tab === "fields" ? (
          <div className="space-y-2">
            {draft.fields.length ? (
              draft.fields.map((field) => (
                <div
                  key={field.key}
                  className="flex items-center justify-between rounded-md border px-3 py-2"
                >
                  <span className="font-medium">{field.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{field.key}</span>
                </div>
              ))
            ) : (
              <p className="py-6 text-center text-body-sm text-muted-foreground">
                <Trans>No fields yet</Trans>
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-label text-muted-foreground">
              <Trans>
                Order follows the organization statuses. Change it in organization settings.
              </Trans>
            </p>
            {draft.stages.length ? (
              draft.stages.map((stage) => (
                <div
                  key={stage.key}
                  className="flex items-center justify-between rounded-md border px-3 py-2"
                >
                  <span className="font-medium">{stage.name}</span>
                  <span className="text-xs text-muted-foreground">{stage.category}</span>
                </div>
              ))
            ) : (
              <p className="py-6 text-center text-body-sm text-muted-foreground">
                <Trans>No statuses yet</Trans>
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
