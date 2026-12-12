import { Trans, useLingui } from "@lingui/react/macro";
import type { TicketPlan } from "@rakazo/contracts";
import { Button, Field, FieldLabel, OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { IterationCcw } from "lucide-react";
import { useId } from "react";
import { Notice } from "../../../components/Notice";
import { useSpaceQueries } from "../../../lib/query/query";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";

/** Scope settings and plans to the same RPC client. An unknown switch never enables a write. */
export function useSprintAvailability(fallbackSpaceId?: string) {
  const queries = useSpaceQueries();
  const bound = useBoundSpaceId();
  const spaceId = (bound === undefined ? selectedSpaceId() : bound) ?? fallbackSpaceId ?? null;
  const settings = useQuery(
    queries.spaceTaskSettings.get.queryOptions({
      input: spaceId ? { spaceId } : undefined,
    }),
  );
  return {
    spaceId,
    settings,
    canWrite: settings.isSuccess && settings.data.sprintEnabled === true,
  };
}

type Availability = ReturnType<typeof useSprintAvailability>;

function inSpace(plan: TicketPlan, spaceId: string | null) {
  return (
    plan.kind === "sprint" && (!spaceId || plan.spaces.some((space) => space.spaceId === spaceId))
  );
}

/** Only load the plan list for navigation if the switch is off. Archived sprints count. */
export function useSprintNavigation(availability: Availability) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const { settings, canWrite } = availability;
  const plans = useQuery({
    ...queries.boards.plans.queryOptions(),
    enabled: settings.isSuccess && !canWrite,
  });
  if (settings.isPending) return null;
  if (
    !canWrite &&
    settings.isSuccess &&
    !plans.isError &&
    !plans.data?.some((plan) => inSpace(plan, availability.spaceId))
  )
    return null;
  return {
    to: "/app/board/sprints",
    icon: IterationCcw,
    label: canWrite ? t`迭代` : t`历史迭代`,
  };
}

/** Keep the plan list, filters, burn-up and linked tickets outside the write controls. */
export function SprintAvailabilityNotice({ availability }: { availability: Availability }) {
  const { settings, canWrite } = availability;
  if (canWrite || settings.isPending) return null;
  if (settings.isError) {
    return (
      <Notice tone="error">
        <Trans>未能读取迭代设置，暂时只能查看已有迭代。</Trans>{" "}
        <Button
          type="button"
          variant="link"
          size="sm"
          disabled={settings.isFetching}
          onClick={() => void settings.refetch()}
        >
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  }
  return (
    <p className="text-body-sm text-muted-foreground">
      <Trans>此空间已关闭迭代，已有迭代仅供查看。</Trans>
    </p>
  );
}

/** Use blocked to guard submit as well as the button. Never silently drop a draft assignment. */
export function sprintSelection(
  availability: Availability,
  plans: readonly TicketPlan[],
  value: string | null | undefined,
  savedId?: string | null,
) {
  const { spaceId, canWrite } = availability;
  const sprints = plans.filter((plan) => inSpace(plan, spaceId));
  const current = sprints.find((plan) => plan.id === value);
  const changed = (value ?? null) !== (savedId ?? null);
  // Clearing a saved association is allowed even after sprints have been switched off.
  const canClear = availability.settings.isSuccess && !!savedId;
  const blocked =
    changed && (value == null ? !canClear : !canWrite || !current || !!current.archivedAt);
  const choices = canWrite ? sprints.filter((plan) => !plan.archivedAt || plan.id === savedId) : [];
  return { current, choices, blocked, canClear, savedId: savedId ?? null, value: value ?? null };
}

export function SprintAvailabilityField({
  selection,
  disabled,
  onChange,
}: {
  selection: ReturnType<typeof sprintSelection>;
  disabled?: boolean;
  onChange: (value: string | null) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const { current, choices, value, savedId, blocked } = selection;
  if (blocked) {
    return (
      <Notice tone="warning">
        <Trans>迭代分配已不可用。</Trans>{" "}
        <Button
          type="button"
          size="sm"
          variant="link"
          disabled={disabled}
          onClick={() => onChange(savedId)}
        >
          <Trans>撤销本次选择</Trans>
        </Button>
      </Notice>
    );
  }
  if (!choices.length || (value && !current)) {
    if (!value) return null;
    return (
      <div className="min-w-0">
        <dl className="text-body-sm">
          <dt className="text-muted-foreground">
            <Trans>迭代</Trans>
          </dt>
          <dd className="break-words">{current?.name ?? t`原迭代不可用`}</dd>
        </dl>
        {selection.canClear ? (
          <Button
            type="button"
            size="sm"
            variant="link"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <Trans>清除迭代关联</Trans>
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        <Trans>迭代</Trans>
      </FieldLabel>
      <OptionSelect
        id={id}
        value={value ?? ""}
        disabled={disabled}
        options={[
          { value: "", label: t`不加入迭代` },
          ...choices.map((plan) => ({
            value: plan.id,
            label: plan.name,
            disabled: !!plan.archivedAt,
          })),
        ]}
        onValueChange={(next) => {
          if ((next || null) !== value) onChange(next || null);
        }}
      />
    </Field>
  );
}
