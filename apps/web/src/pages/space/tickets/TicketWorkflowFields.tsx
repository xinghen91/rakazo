import { Trans, useLingui } from "@lingui/react/macro";
import type {
  Ticket,
  TicketField,
  TicketFieldValue,
  TicketFieldValues,
  UpdateTicketInput,
} from "@rakazo/contracts";
import {
  Button,
  Checkbox,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";

export type WorkflowDraft = Pick<UpdateTicketInput, "workflowId" | "stageKey" | "fieldValues">;
type Choice = { value: string; label: string };

export function TicketFieldEditor({
  field,
  value,
  onChange,
  members = [],
}: {
  field: TicketField;
  value: TicketFieldValue | undefined;
  onChange: (value: TicketFieldValue) => void;
  members?: Choice[];
}) {
  const { t } = useLingui();
  const id = useId();
  const options =
    field.kind === "member"
      ? members
      : (field.options ?? []).map(({ key, name }) => ({ value: key, label: name }));
  const inputType =
    field.kind === "number" || field.kind === "date" || field.kind === "url" ? field.kind : "text";
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        {field.name}
        {field.required ? " *" : ""}
      </FieldLabel>
      {field.kind === "boolean" ? (
        <OptionSelect
          id={id}
          value={value == null ? "" : String(value)}
          options={[
            { value: "", label: t`None` },
            { value: "true", label: t`Yes` },
            { value: "false", label: t`No` },
          ]}
          onValueChange={(next) => onChange(next === "" ? null : next === "true")}
        />
      ) : field.kind === "select" || field.kind === "member" ? (
        <OptionSelect
          id={id}
          value={typeof value === "string" ? value : ""}
          options={[{ value: "", label: t`None` }, ...options]}
          onValueChange={(next) => onChange(next || null)}
        />
      ) : field.kind === "multiSelect" ? (
        <div id={id} className="flex flex-wrap gap-3">
          {options.map((option) => {
            const values = Array.isArray(value) ? value : [];
            return (
              <Field orientation="horizontal" className="w-auto gap-1" key={option.value}>
                <Checkbox
                  id={`${id}-${option.value}`}
                  checked={values.includes(option.value)}
                  onCheckedChange={(checked) =>
                    onChange(
                      checked
                        ? [...values, option.value]
                        : values.filter((entry) => entry !== option.value),
                    )
                  }
                />
                <FieldLabel htmlFor={`${id}-${option.value}`}>{option.label}</FieldLabel>
              </Field>
            );
          })}
        </div>
      ) : field.kind === "richText" ? (
        <Textarea
          id={id}
          maxLength={10_000}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || null)}
        />
      ) : (
        <Input
          id={id}
          type={inputType}
          step={field.kind === "number" ? "any" : undefined}
          maxLength={10_000}
          value={typeof value === "number" || typeof value === "string" ? value : ""}
          onChange={(event) => {
            const next = event.target.value;
            onChange(
              next === "" ? null : field.kind === "number" ? event.target.valueAsNumber : next,
            );
          }}
        />
      )}
    </Field>
  );
}

export function TicketWorkflowFields({
  ticket,
  draft,
  onChange,
  members,
}: {
  ticket: Ticket | null;
  draft: WorkflowDraft;
  onChange: (draft: WorkflowDraft) => void;
  members: Choice[];
}) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const settings = useQuery(queries.boards.workflows.queryOptions());
  const [expanded, setExpanded] = useState(false);
  const workflowId =
    draft.workflowId !== undefined
      ? draft.workflowId
      : ticket
        ? ticket.workflowId
        : settings.data?.workflows.find((item) => item.isDefault)?.id;
  const workflows = settings.data?.workflows ?? [];
  const workflow = workflows.find((item) => item.id === workflowId);
  const values = useQuery(
    queries.tickets.fields.queryOptions({
      input: ticket?.workflowId && expanded ? { ticketId: ticket.id } : skipToken,
    }),
  );
  const save = useSave({
    save: (draft: WorkflowDraft, rpc) => {
      if (!ticket) throw new Error(t`Ticket not found.`);
      return rpc.tickets.update({ id: ticket.id, ...draft });
    },
    stale: [queries.tickets.list.key(), queries.tickets.get.key(), queries.tickets.fields.key()],
    onSaved: () => onChange({}),
    failed: t`Could not save ticket fields`,
  });
  const same = Boolean(ticket && workflowId === ticket.workflowId);
  const fieldValues: TicketFieldValues = same ? (values.data ?? {}) : {};
  if (!workflows.length) return null;

  return (
    <div className="space-y-3">
      {ticket ? (
        <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Trans>Ticket type</Trans>
          {workflow ? <span className="text-muted-foreground">{workflow.name}</span> : null}
        </Button>
      ) : null}
      {!ticket || expanded ? (
        <fieldset disabled={save.pending} className="space-y-3">
          <Field>
            <FieldLabel htmlFor={id}>
              <Trans>Ticket type</Trans>
            </FieldLabel>
            <OptionSelect
              id={id}
              value={workflowId ?? ""}
              options={[
                { value: "", label: t`No ticket type` },
                ...workflows
                  .filter((item) => item.active || item.id === ticket?.workflowId)
                  .map(({ id, name }) => ({ value: id, label: name })),
              ]}
              onValueChange={(next) => onChange({ workflowId: next || null })}
            />
          </Field>
          {same && values.isPending ? <Spinner /> : null}
          {workflow && (!same || values.isSuccess) ? (
            <>
              <Field>
                <FieldLabel htmlFor={`${id}-stage`}>
                  <Trans>Stage</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${id}-stage`}
                  value={
                    draft.stageKey ?? (same ? ticket?.stageKey : null) ?? workflow.defaultStage
                  }
                  options={workflow.stages.map(({ key, name }) => ({ value: key, label: name }))}
                  onValueChange={(stageKey) => onChange({ ...draft, stageKey })}
                />
              </Field>
              {workflow.fields.map((field) => (
                <TicketFieldEditor
                  key={field.key}
                  field={field}
                  members={members}
                  value={
                    draft.fieldValues && Object.hasOwn(draft.fieldValues, field.key)
                      ? draft.fieldValues[field.key]
                      : same
                        ? fieldValues[field.key]
                        : field.defaultValue
                  }
                  onChange={(value) =>
                    onChange({
                      ...draft,
                      fieldValues: { ...draft.fieldValues, [field.key]: value },
                    })
                  }
                />
              ))}
            </>
          ) : null}
          {values.error ? <Notice tone="error">{errorText(values.error)}</Notice> : null}
          {ticket && Object.keys(draft).length ? (
            <Button disabled={save.pending} onClick={() => save.run(draft)}>
              <Trans>Save ticket fields</Trans>
            </Button>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
