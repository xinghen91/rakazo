import { Trans, useLingui } from "@lingui/react/macro";
import type {
  SaveTicketPlanInput,
  SprintBurnupPoint,
  Ticket,
  TicketPlan,
  TicketPlanKind,
} from "@rakazo/contracts";
import {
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
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import {
  SprintAvailabilityField,
  SprintAvailabilityNotice,
  sprintSelection,
  useSprintAvailability,
} from "../sprints/SprintAvailability";

type PlanningProps = {
  onClose: () => void;
  onFilter: (plan: TicketPlan) => void;
};

export function TicketPlanning(props: PlanningProps) {
  const availability = useSprintAvailability();
  return <SpacePlanning key={availability.spaceId} {...props} availability={availability} />;
}

function SpacePlanning({
  onClose,
  onFilter,
  availability,
}: PlanningProps & {
  availability: ReturnType<typeof useSprintAvailability>;
}) {
  const { canWrite } = availability;
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const plans = useQuery(queries.boards.plans.queryOptions());
  const spaces = useQuery(queries.spaces.list.queryOptions());
  const [draft, setDraft] = useState<SaveTicketPlanInput | null>(null);
  const [burnupFor, setBurnupFor] = useState<string | null>(null);
  const [spaceDraft, setSpaceDraft] = useState<Set<string>>(new Set());
  const formId = useId();
  const save = useSave({
    save: async (input: SaveTicketPlanInput, rpc) => {
      const saved = await rpc.boards.savePlan(input);
      // A project's spaces follow its own save, so an unsaved project has an id first.
      if (input.kind === "project" && spaceDraft.size) {
        await rpc.boards.saveProjectSpaces({ projectId: saved.id, spaceIds: [...spaceDraft] });
      }
      return saved;
    },
    stale: [queries.boards.plans.key()],
    failed: t`Could not save plan`,
    onSaved: () => {
      setDraft(null);
    },
  });
  const kinds: Array<{ value: TicketPlanKind; label: string }> = [
    { value: "project", label: t`Project` },
    ...(canWrite ? [{ value: "sprint" as const, label: t`Sprint` }] : []),
  ];
  const states = [
    { value: "planned", label: t`Planned` },
    { value: "active", label: t`In progress` },
    { value: "completed", label: t`Completed` },
    { value: "canceled", label: t`Canceled` },
  ] as const;
  function begin(plan?: TicketPlan) {
    if (plan?.kind === "sprint" && !canWrite) return;
    if (plan) {
      const { id, kind, name, description, state, startsOn, endsOn } = plan;
      setDraft({ id, kind, name, description, state, startsOn, endsOn });
      setSpaceDraft(new Set(plan.spaces.map((space) => space.spaceId)));
    } else {
      setDraft({
        kind: "project",
        name: "",
        description: null,
        state: "planned",
        startsOn: null,
        endsOn: null,
      });
      setSpaceDraft(new Set());
    }
  }
  const invalidRange = Boolean(draft?.startsOn && draft.endsOn && draft.endsOn < draft.startsOn);

  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            <Trans>Projects and sprints</Trans>
          </DialogTitle>
        </DialogHeader>
        {draft?.kind === "sprint" && !canWrite ? (
          <>
            <SprintAvailabilityNotice availability={availability} />
            <Button variant="secondary" onClick={() => setDraft(null)}>
              <Trans>Back</Trans>
            </Button>
          </>
        ) : draft ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if ((draft.kind === "project" || canWrite) && draft.name.trim() && !invalidRange)
                save.run(draft);
            }}
          >
            {!draft.id && canWrite ? (
              <Field>
                <FieldLabel htmlFor={`${formId}-kind`}>
                  <Trans>Type</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${formId}-kind`}
                  value={draft.kind}
                  options={kinds}
                  onValueChange={(kind) => setDraft({ ...draft, kind })}
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-name`}
                value={draft.name}
                maxLength={120}
                required
                onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-description`}>
                <Trans>Description</Trans>
              </FieldLabel>
              <Textarea
                id={`${formId}-description`}
                value={draft.description ?? ""}
                maxLength={4_000}
                onChange={(event) =>
                  setDraft({ ...draft, description: event.currentTarget.value || null })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-state`}>
                <Trans>Status</Trans>
              </FieldLabel>
              <OptionSelect
                id={`${formId}-state`}
                value={draft.state}
                options={[...states]}
                onValueChange={(state) => setDraft({ ...draft, state })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field>
                <FieldLabel htmlFor={`${formId}-start`}>
                  <Trans>Start date</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-start`}
                  type="date"
                  value={draft.startsOn ?? ""}
                  onChange={(event) =>
                    setDraft({ ...draft, startsOn: event.currentTarget.value || null })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-end`}>
                  <Trans>End date</Trans>
                </FieldLabel>
                <Input
                  id={`${formId}-end`}
                  type="date"
                  value={draft.endsOn ?? ""}
                  min={draft.startsOn ?? undefined}
                  onChange={(event) =>
                    setDraft({ ...draft, endsOn: event.currentTarget.value || null })
                  }
                />
              </Field>
            </div>
            {invalidRange ? (
              <Notice tone="error">
                <Trans>End date must be on or after the start date.</Trans>
              </Notice>
            ) : null}
            {draft.kind === "project" ? (
              <Field>
                <FieldLabel>
                  <Trans>Spaces in this project</Trans>
                </FieldLabel>
                <p className="text-body-sm text-muted-foreground">
                  <Trans>
                    Gather tickets from several spaces into one project. Only spaces in this
                    organization can join.
                  </Trans>
                </p>
                <div className="mt-2 space-y-2">
                  {spaces.data?.spaces.map((space) => (
                    <Field orientation="horizontal" key={space.id} className="w-auto gap-2">
                      <Checkbox
                        id={`${formId}-space-${space.id}`}
                        checked={spaceDraft.has(space.id)}
                        onCheckedChange={(checked) => {
                          const next = new Set(spaceDraft);
                          if (checked) next.add(space.id);
                          else next.delete(space.id);
                          setSpaceDraft(next);
                        }}
                      />
                      <FieldLabel htmlFor={`${formId}-space-${space.id}`} className="font-normal">
                        {space.name}
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
              </Field>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={save.pending}
                onClick={() => setDraft(null)}
              >
                <Trans>Back</Trans>
              </Button>
              <Button type="submit" disabled={save.pending || invalidRange || !draft.name.trim()}>
                <Trans>Save</Trans>
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-3">
            {plans.isPending ? <Spinner /> : null}
            {plans.error ? <Notice tone="error">{errorText(plans.error)}</Notice> : null}
            {plans.data?.map((plan) => (
              <div key={plan.id} className="border-b py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Button variant="ghost" size="sm" onClick={() => onFilter(plan)}>
                      {plan.name}
                    </Button>
                    <div className="flex flex-wrap gap-x-2 text-label text-muted-foreground">
                      <span>{plan.kind === "project" ? t`Project` : t`Sprint`}</span>
                      <span>
                        {plan.archivedAt
                          ? t`Archived`
                          : states.find((state) => state.value === plan.state)?.label}
                      </span>
                      <span>
                        <Trans>
                          {plan.completed}/{plan.tickets} complete
                        </Trans>
                      </span>
                    </div>
                    {plan.kind === "project" && plan.spaces.length > 1 ? (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {plan.spaces.map((space) => (
                          <span
                            key={space.spaceId}
                            className="rounded-full bg-muted px-2 py-0.5 text-label text-muted-foreground"
                          >
                            {space.name} {space.tickets}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex gap-1">
                    {plan.kind === "sprint" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={burnupFor === plan.id}
                        onClick={() => setBurnupFor(burnupFor === plan.id ? null : plan.id)}
                      >
                        {burnupFor === plan.id ? (
                          <Trans>Hide burn-up</Trans>
                        ) : (
                          <Trans>Burn-up</Trans>
                        )}
                      </Button>
                    ) : null}
                    {plan.kind === "project" || canWrite ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={save.pending}
                          onClick={() => begin(plan)}
                        >
                          <Trans>Edit</Trans>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={save.pending}
                          onClick={() => {
                            const {
                              id,
                              kind,
                              name,
                              description,
                              state,
                              startsOn,
                              endsOn,
                              archivedAt,
                            } = plan;
                            save.run({
                              id,
                              kind,
                              name,
                              description,
                              state,
                              startsOn,
                              endsOn,
                              archived: !archivedAt,
                            });
                          }}
                        >
                          {plan.archivedAt ? t`Restore` : t`Archive`}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
                {plan.kind === "sprint" && burnupFor === plan.id ? (
                  <div className="mt-2">
                    <SprintBurnupChart sprintId={plan.id} />
                  </div>
                ) : null}
              </div>
            ))}
            <Button onClick={() => begin()} disabled={save.pending}>
              <Trans>Add plan</Trans>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function TicketPlanFields({ ticket }: { ticket: Ticket }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const formId = useId();
  const availability = useSprintAvailability();
  const [opened, setOpened] = useState(Boolean(ticket.projectId || ticket.sprintId));
  const plans = useQuery({ ...queries.boards.plans.queryOptions(), enabled: opened });
  const assign = useSave({
    save: (input: { kind: TicketPlanKind; planId: string | null }, rpc) =>
      rpc.boards.assignPlan({ ...input, id: ticket.id }),
    stale: [queries.tickets.list.key(), queries.tickets.get.key(), queries.boards.plans.key()],
    failed: t`Could not update ticket plan`,
  });
  if (!opened) {
    return (
      <Button type="button" variant="ghost" onClick={() => setOpened(true)}>
        {availability.canWrite ? (
          <Trans>Assign to a project or sprint</Trans>
        ) : (
          <Trans>Assign to a project</Trans>
        )}
      </Button>
    );
  }
  if (plans.isPending) return <Spinner />;
  if (plans.error) return <Notice tone="error">{errorText(plans.error)}</Notice>;
  const selection = sprintSelection(availability, plans.data, ticket.sprintId, ticket.sprintId);
  return (
    <div className="grid grid-cols-2 gap-2">
      <Field>
        <FieldLabel htmlFor={`${formId}-project`}>
          <Trans>Project</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${formId}-project`}
          value={ticket.projectId ?? ""}
          disabled={assign.pending}
          options={[
            { value: "", label: t`Unassigned` },
            ...plans.data
              .filter(
                (plan) =>
                  plan.kind === "project" && (!plan.archivedAt || plan.id === ticket.projectId),
              )
              .map((plan) => ({ value: plan.id, label: plan.name })),
          ]}
          onValueChange={(value) => {
            if ((value || null) !== (ticket.projectId ?? null))
              assign.run({ kind: "project", planId: value || null });
          }}
        />
      </Field>
      <SprintAvailabilityField
        selection={selection}
        disabled={assign.pending}
        onChange={(planId) => {
          if (planId === (ticket.sprintId ?? null)) return;
          if (sprintSelection(availability, plans.data, planId, ticket.sprintId).blocked) return;
          assign.run({ kind: "sprint", planId });
        }}
      />
    </div>
  );
}

const BURNUP_WIDTH = 520;
const BURNUP_HEIGHT = 168;
const BURNUP_PADDING = { top: 12, right: 16, bottom: 26, left: 40 };

/** A sprint's burn-up as two lines, done so far and all work, over its days. */
export function SprintBurnupChart({ sprintId }: { sprintId: string }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const burnup = useQuery(queries.boards.sprintBurnup.queryOptions({ input: { sprintId } }));
  const chartId = useId();
  const dateLabel = new Intl.DateTimeFormat(i18n.locale || undefined, {
    month: "short",
    day: "numeric",
  });
  if (burnup.isPending) return <Spinner />;
  if (burnup.error) return <Notice tone="error">{errorText(burnup.error)}</Notice>;

  const points = burnup.data.points;
  const maxX = Math.max(points.length - 1, 1);
  const maxY = Math.max(...points.map(({ total }) => total), 1);
  const plotWidth = BURNUP_WIDTH - BURNUP_PADDING.left - BURNUP_PADDING.right;
  const plotHeight = BURNUP_HEIGHT - BURNUP_PADDING.top - BURNUP_PADDING.bottom;
  const x = (index: number) => BURNUP_PADDING.left + (index / maxX) * plotWidth;
  const y = (value: number) => BURNUP_PADDING.top + plotHeight - (value / maxY) * plotHeight;
  const line = (pick: (point: SprintBurnupPoint) => number) =>
    points
      .map(
        (point, index) =>
          `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(pick(point)).toFixed(1)}`,
      )
      .join(" ");
  const completedLine = line(({ completed }) => completed);
  const totalLine = line(({ total }) => total);
  const idealLine = points
    .map((_, index) => {
      const value = Math.min(maxY, (index / maxX) * burnup.data.total);
      return `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
    })
    .join(" ");
  const labelIndexes = [
    ...new Set([
      0,
      Math.floor(maxX / 2),
      maxX,
      ...(maxX <= 10 ? points.map((_, index) => index) : []),
    ]),
  ].sort((left, right) => left - right);
  const gridLines = [0, 0.5, 1].map((share) => ({
    share,
    value: Math.round(share * maxY),
    top: y(share * maxY),
  }));
  const last = points.at(-1);

  return (
    <section aria-labelledby={`${chartId}-title`} className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionHeading as="h4" id={`${chartId}-title`}>
          <Trans>Burn-up</Trans>
        </SectionHeading>
        <div className="flex flex-wrap gap-4 text-label text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 rounded-full bg-primary" />
            <Trans>Completed</Trans>
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 rounded-full bg-muted-foreground" />
            <Trans>Scope</Trans>
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t border-dashed border-muted-foreground" />
            <Trans>Ideal</Trans>
          </span>
        </div>
      </div>
      <svg
        role="img"
        aria-label={t`Sprint burn-up chart`}
        viewBox={`0 0 ${BURNUP_WIDTH} ${BURNUP_HEIGHT}`}
        className="h-auto w-full"
      >
        <g className="stroke-border">
          {gridLines.map(({ share, top }) => (
            <line
              key={share}
              x1={BURNUP_PADDING.left}
              x2={BURNUP_WIDTH - BURNUP_PADDING.right}
              y1={top}
              y2={top}
              strokeDasharray="2 4"
            />
          ))}
        </g>
        <g className="fill-muted-foreground text-caption">
          {gridLines.map(({ share, value, top }) => (
            <text key={share} x={BURNUP_PADDING.left - 8} y={top + 4} textAnchor="end">
              {value}
            </text>
          ))}
        </g>
        <path d={idealLine} fill="none" strokeDasharray="4 4" className="stroke-muted-foreground" />
        <path d={totalLine} fill="none" strokeWidth={1.5} className="stroke-muted-foreground" />
        <path d={completedLine} fill="none" strokeWidth={2} className="stroke-primary" />
        <g className="fill-muted-foreground text-caption">
          {labelIndexes.map((index) => (
            <text
              key={index}
              x={x(index)}
              y={BURNUP_HEIGHT - 8}
              textAnchor={index === 0 ? "start" : index === maxX ? "end" : "middle"}
            >
              {points[index] ? dateLabel.format(new Date(`${points[index]!.date}T00:00:00Z`)) : ""}
            </text>
          ))}
        </g>
      </svg>
      <div className="grid grid-cols-3 gap-3 text-label">
        <div>
          <div className="text-body-lg font-medium text-foreground">{burnup.data.completed}</div>
          <div className="text-muted-foreground">
            <Trans>Completed</Trans>
          </div>
        </div>
        <div>
          <div className="text-body-lg font-medium text-foreground">{burnup.data.total}</div>
          <div className="text-muted-foreground">
            <Trans>Total</Trans>
          </div>
        </div>
        <div>
          <div className="text-body-lg font-medium text-foreground">
            {burnup.data.daysLeft === null ? "—" : burnup.data.daysLeft}
          </div>
          <div className="text-muted-foreground">
            <Trans>Days left</Trans>
          </div>
        </div>
      </div>
      {last ? (
        <p className="text-label text-muted-foreground">
          <Trans>
            {last.completed} of {last.total} tickets complete on {last.date}.
          </Trans>
        </p>
      ) : (
        <p className="text-label text-muted-foreground">
          <Trans>No tickets in this sprint yet.</Trans>
        </p>
      )}
    </section>
  );
}
