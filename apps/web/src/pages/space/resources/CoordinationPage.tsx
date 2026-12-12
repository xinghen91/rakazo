import { Trans, useLingui } from "@lingui/react/macro";
import type { ProposeCoordination, Space } from "@rakazo/contracts";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import {
  Button,
  Field,
  FieldLabel,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsListRow,
  SettingsRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import type { PlanDraft } from "./CoordinationReview";
import { CoordinationReview } from "./CoordinationReview";

export function CoordinationPage({ spaces, spaceId }: { spaces: Space[]; spaceId: string }) {
  const { t } = useLingui();
  const user = useQueryUserId();
  const [, setSearch] = useSearchParams();
  const space = spaces.find((item) => item.id === spaceId);
  if (!space)
    return (
      <Notice tone="warning">
        <Trans>This space is unavailable.</Trans>
      </Notice>
    );
  return (
    <section className={`mx-auto space-y-6 ${SETTINGS_CONTENT_WIDTH}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionHeading as="h2" variant="heading">
          <Trans>行业与调度</Trans>
        </SectionHeading>
        {spaces.length > 1 ? (
          <OptionSelect
            aria-label={t`目标空间`}
            value={spaceId}
            className="max-w-52"
            options={spaces.map(({ id, name }) => ({ value: id, label: name }))}
            onValueChange={(id) => setSearch({ spaceId: id })}
          />
        ) : (
          <span className="text-body-sm text-muted-foreground">{space.name}</span>
        )}
      </div>
      <SpaceRpcProvider key={`${user}:${spaceId}`} spaceId={spaceId}>
        <PlanningWorkspace spaceName={space.name} />
      </SpaceRpcProvider>
    </section>
  );
}

function PlanningWorkspace({ spaceName }: { spaceName: string }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries().coordination;
  const history = useQuery(queries.list.queryOptions());
  const client = useQueryClient();
  const [selected, select] = useState<PlanDraft | string>();
  const [business, setBusiness] = useState("");
  const [rules, setRules] = useState("");
  const id = useId();
  const propose = useSave({
    save: (input: ProposeCoordination, rpc) => rpc.coordination.propose(input),
    stale: [queries.list.key()],
    onSaved: (draft) => {
      const key = queries.get.queryKey({ input: { id: draft.id } });
      client.setQueryData(key, (current) => (current && older(draft, current) ? current : draft));
      select(draft);
    },
  });
  const brief = { business: business.trim(), rules: rules.trim() || undefined };
  const retry =
    propose.error &&
    propose.input?.business === brief.business &&
    propose.input.rules === brief.rules
      ? propose.input
      : undefined;
  if (selected) {
    const back = () => select(undefined);
    return <SavedPlan selected={selected} onBack={back} spaceName={spaceName} />;
  }
  return (
    <>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (brief.business) propose.run(retry ?? { ...brief, requestId: crypto.randomUUID() });
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-business`}>
            <Trans>业务描述</Trans>
          </FieldLabel>
          <Textarea
            id={`${id}-business`}
            name="business"
            rows={5}
            required
            maxLength={24000}
            placeholder={t`说明行业、业务目标、现有条件和需要交付的结果`}
            value={business}
            disabled={propose.pending}
            onChange={(event) => setBusiness(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-rules`}>
            <Trans>业务规则（可选）</Trans>
          </FieldLabel>
          <Textarea
            id={`${id}-rules`}
            name="rules"
            rows={4}
            maxLength={24000}
            placeholder={t`列出适用条件、限制、审批要求和规则来源`}
            value={rules}
            disabled={propose.pending}
            onChange={(event) => setRules(event.target.value)}
          />
        </Field>
        {retry && propose.error ? (
          <Notice tone="error">
            {scrubMonitoringText(errorText(propose.error, t`生成失败，请重试。`))}
          </Notice>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-body-sm text-muted-foreground">
            <Trans>生成草案后，需确认启动才会派工。</Trans>
          </span>
          <Button type="submit" disabled={!brief.business || propose.pending}>
            {propose.pending ? t`正在生成…` : retry ? t`重试生成` : t`生成计划`}
          </Button>
        </div>
      </form>
      <SettingsGroup title={t`最近的计划`}>
        {history.isPending ? <SettingsRow label={<Spinner />} /> : null}
        {history.error ? (
          <SettingsRow
            label={scrubMonitoringText(errorText(history.error))}
            control={
              <Button variant="secondary" onClick={() => void history.refetch()}>
                <Trans>重试</Trans>
              </Button>
            }
          />
        ) : null}
        {history.data?.length === 0 ? <SettingsRow label={t`暂无计划`} /> : null}
        {history.data?.map((draft) => (
          <SettingsListRow
            key={draft.id}
            label={scrubMonitoringText(draft.title)}
            disabled={propose.pending}
            onClick={() => select(draft.id)}
          >
            <span className="text-body-sm text-muted-foreground">
              {i18n.date(new Date(draft.updatedAt), { dateStyle: "medium", timeStyle: "short" })}
            </span>
          </SettingsListRow>
        ))}
      </SettingsGroup>
    </>
  );
}

function SavedPlan({
  selected,
  spaceName,
  onBack,
}: {
  selected: string | PlanDraft;
  spaceName: string;
  onBack: () => void;
}) {
  const queries = useSpaceQueries().coordination;
  const client = useQueryClient();
  const id = typeof selected === "string" ? selected : selected.id;
  const options = queries.get.queryOptions({ input: { id } });
  const [conflict, setConflict] = useState(false);
  const draft = useQuery({
    ...options,
    initialData: typeof selected === "string" ? undefined : selected,
    refetchOnMount: typeof selected === "string" ? "always" : false,
    refetchOnWindowFocus: "always",
    queryFn: async ({ signal }) => {
      const next = await queries.get.call({ id }, { signal });
      const current = client.getQueryData(options.queryKey);
      if (next.id !== id) throw new Error("Unexpected plan");
      return current && older(next, current) ? current : next;
    },
  });
  async function update(next: PlanDraft) {
    if (next.id !== id) return;
    setConflict(false);
    await client.cancelQueries({ queryKey: options.queryKey });
    client.setQueryData(options.queryKey, (current) =>
      current && older(next, current) ? current : next,
    );
    void client.invalidateQueries({ queryKey: queries.list.key() });
  }
  if (draft.error)
    return (
      <div className="space-y-3">
        <Notice tone="error">{scrubMonitoringText(errorText(draft.error))}</Notice>
        <Button variant="ghost" onClick={onBack}>
          <Trans>返回</Trans>
        </Button>
        <Button variant="secondary" onClick={() => void draft.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </div>
    );
  if (draft.isPending) return <Spinner />;
  return (
    <CoordinationReview
      key={draft.data.revision}
      draft={draft.data}
      onBack={onBack}
      spaceName={spaceName}
      refreshing={draft.isFetching}
      conflict={conflict}
      refresh={(changed = false) => {
        setConflict(changed);
        void draft.refetch();
      }}
      update={update}
    />
  );
}

function older(next: PlanDraft, current: PlanDraft) {
  return (
    next.revision < current.revision ||
    (next.revision === current.revision &&
      (next.execution?.revision ?? 0) < (current.execution?.revision ?? 0))
  );
}
