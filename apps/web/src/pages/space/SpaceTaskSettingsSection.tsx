import { Trans, useLingui } from "@lingui/react/macro";
import type { SaveSpaceTaskSettings } from "@rakazo/contracts";
import {
  Button,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Switch,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

const ESTIMATE_UNITS = [
  { value: "week", label: "Week" },
  { value: "day", label: "Day" },
  { value: "hour", label: "Hour" },
  { value: "minute", label: "Minute" },
] as const;

const WEEKDAYS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
] as const;

/**
 * A Space's task configuration, as HiFox's Space settings page shows it: the identifier and
 * access, triage, estimates and sprint cadence.
 */
export function SpaceTaskSettingsSection() {
  const query = useQuery(useSpaceQueries().spaceTaskSettings.get.queryOptions());
  if (query.isPending) {
    return (
      <div className="flex items-center gap-2 py-10 text-body-sm text-muted-foreground">
        <Spinner />
        <Trans>Loading</Trans>
      </div>
    );
  }
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  return <SpaceTaskSettingsForm initial={query.data} />;
}

function SpaceTaskSettingsForm({
  initial,
}: {
  initial: SaveSpaceTaskSettings & { canManage: boolean };
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const id = useId();
  const [draft, setDraft] = useState<SaveSpaceTaskSettings>(stripManage(initial));
  const save = useSave({
    save: (input: SaveSpaceTaskSettings, rpc) => rpc.spaceTaskSettings.save(input),
    stale: [queries.spaceTaskSettings.get.key()],
    failed: t`Could not save space settings`,
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(stripManage(initial));
  const locked = !initial.canManage || save.pending;

  return (
    <form
      className="max-w-2xl space-y-8"
      data-testid="space-task-settings"
      onSubmit={(event) => {
        event.preventDefault();
        void save.run(draft);
      }}
    >
      <section className="space-y-4">
        <SectionHeading as="h2" variant="heading">
          <Trans>General</Trans>
        </SectionHeading>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${id}-identifier`}>
              <Trans>Identifier</Trans>
            </FieldLabel>
            <Input
              id={`${id}-identifier`}
              value={draft.identifier ?? ""}
              maxLength={7}
              placeholder={t`MARKET`}
              disabled={locked}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  identifier: event.target.value ? event.target.value.toUpperCase() : null,
                })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-purpose`}>
              <Trans>Purpose</Trans>
            </FieldLabel>
            <Input
              id={`${id}-purpose`}
              value={draft.purpose}
              maxLength={200}
              placeholder={t`Marketing`}
              disabled={locked}
              onChange={(event) => setDraft({ ...draft, purpose: event.target.value })}
            />
          </Field>
        </div>
        <Field orientation="horizontal">
          <Switch
            id={`${id}-public`}
            checked={draft.isPublic}
            disabled={locked}
            onCheckedChange={(isPublic) => setDraft({ ...draft, isPublic })}
          />
          <FieldLabel htmlFor={`${id}-public`}>
            <Trans>Visible to everyone in the organization</Trans>
          </FieldLabel>
        </Field>
      </section>

      <section className="space-y-4">
        <SectionHeading as="h2" variant="heading">
          <Trans>Tasks</Trans>
        </SectionHeading>
        <Field orientation="horizontal">
          <Switch
            id={`${id}-triage`}
            checked={draft.triageEnabled}
            disabled={locked}
            onCheckedChange={(triageEnabled) => setDraft({ ...draft, triageEnabled })}
          />
          <FieldLabel htmlFor={`${id}-triage`}>
            <Trans>Enable triage</Trans>
          </FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <Switch
            id={`${id}-assignees`}
            checked={draft.allowMultipleAssignees}
            disabled={locked}
            onCheckedChange={(allowMultipleAssignees) =>
              setDraft({ ...draft, allowMultipleAssignees })
            }
          />
          <FieldLabel htmlFor={`${id}-assignees`}>
            <Trans>Allow multiple assignees</Trans>
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel>
            <Trans>Estimate unit</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${id}-estimate`}
            value={draft.estimateUnit}
            disabled={locked}
            options={ESTIMATE_UNITS.map((unit) => ({
              value: unit.value,
              label: t({ id: unit.label, message: unit.label }),
            }))}
            onValueChange={(estimateUnit) => setDraft({ ...draft, estimateUnit })}
          />
        </Field>
        <div className="space-y-3 rounded-lg border p-4">
          <Field orientation="horizontal">
            <Switch
              id={`${id}-sprints`}
              checked={draft.sprintEnabled}
              disabled={locked}
              onCheckedChange={(sprintEnabled) => setDraft({ ...draft, sprintEnabled })}
            />
            <FieldLabel htmlFor={`${id}-sprints`}>
              <Trans>Enable sprints</Trans>
            </FieldLabel>
          </Field>
          {draft.sprintEnabled ? (
            <>
              <Field>
                <FieldLabel>
                  <Trans>Sprint mode</Trans>
                </FieldLabel>
                <OptionSelect
                  id={`${id}-sprint-mode`}
                  value={draft.sprintMode}
                  disabled={locked}
                  options={[
                    { value: "manual", label: t`Manual` },
                    { value: "auto", label: t`Automatic cadence` },
                  ]}
                  onValueChange={(sprintMode) => setDraft({ ...draft, sprintMode })}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={`${id}-sprint-length`}>
                    <Trans>Sprint length (days)</Trans>
                  </FieldLabel>
                  <Input
                    id={`${id}-sprint-length`}
                    type="number"
                    min={1}
                    max={90}
                    value={draft.sprintLengthDays}
                    disabled={locked}
                    onChange={(event) =>
                      setDraft({ ...draft, sprintLengthDays: Number(event.target.value) })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-sprint-cooldown`}>
                    <Trans>Cooldown (days)</Trans>
                  </FieldLabel>
                  <Input
                    id={`${id}-sprint-cooldown`}
                    type="number"
                    min={0}
                    max={90}
                    value={draft.sprintCooldownDays}
                    disabled={locked}
                    onChange={(event) =>
                      setDraft({ ...draft, sprintCooldownDays: Number(event.target.value) })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-sprint-auto`}>
                    <Trans>Auto-create sprints</Trans>
                  </FieldLabel>
                  <Input
                    id={`${id}-sprint-auto`}
                    type="number"
                    min={0}
                    max={10}
                    value={draft.sprintAutoCreate}
                    disabled={locked}
                    onChange={(event) =>
                      setDraft({ ...draft, sprintAutoCreate: Number(event.target.value) })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>
                    <Trans>Sprints start on</Trans>
                  </FieldLabel>
                  <OptionSelect
                    id={`${id}-sprint-weekday`}
                    value={String(draft.sprintStartWeekday)}
                    disabled={locked}
                    options={WEEKDAYS.map((day) => ({
                      value: day.value,
                      label: t({ id: day.label, message: day.label }),
                    }))}
                    onValueChange={(sprintStartWeekday) =>
                      setDraft({ ...draft, sprintStartWeekday: Number(sprintStartWeekday) })
                    }
                  />
                </Field>
              </div>
            </>
          ) : null}
        </div>
      </section>

      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      {initial.canManage ? (
        <div className="flex items-center gap-2">
          <Button type="submit" disabled={save.pending || !dirty}>
            <Trans>Save changes</Trans>
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={save.pending || !dirty}
            onClick={() => {
              setDraft(stripManage(initial));
              save.reset();
            }}
          >
            <Trans>Reset</Trans>
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function stripManage(
  settings: SaveSpaceTaskSettings & { canManage: boolean },
): SaveSpaceTaskSettings {
  const { canManage: _canManage, ...rest } = settings;
  return rest;
}
