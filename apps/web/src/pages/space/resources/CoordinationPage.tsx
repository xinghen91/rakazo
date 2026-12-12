import { Trans, useLingui } from "@lingui/react/macro";
import type { ProposeCoordination, RpcOutput, Space } from "@rakazo/contracts";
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
  const [search, setSearch] = useSearchParams();
  const ticketId = search.get("ticketId");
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
      <SpaceRpcProvider key={JSON.stringify([user, spaceId, ticketId])} spaceId={spaceId}>
        {ticketId === null ? (
          <PlanningWorkspace spaceName={space.name} />
        ) : ticketId && search.get("spaceId") === spaceId ? (
          <TicketWorkspace
            spaceName={space.name}
            id={ticketId}
            onBack={() => setSearch({ spaceId })}
          />
        ) : (
          <Notice tone="warning">
            <Trans>请从任务所在的空间重新打开协同。</Trans>
          </Notice>
        )}
      </SpaceRpcProvider>
    </section>
  );
}

type TicketSource = RpcOutput<"coordination/ticket">;

function TicketWorkspace({
  spaceName,
  id,
  onBack,
}: {
  spaceName: string;
  id: string;
  onBack: () => void;
}) {
  const queries = useSpaceQueries().coordination;
  const ticket = useQuery({
    ...queries.ticket.queryOptions({ input: { id } }),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (ticket.isPending || (!ticket.isFetchedAfterMount && ticket.isFetching)) return <Spinner />;
  const source = ticket.data;
  if (ticket.error || !source || source.id !== id)
    return (
      <Notice tone="error">
        <Trans>无法核对原工单，请确认创建人、空间和任务状态。</Trans>
        <Button variant="text" onClick={() => void ticket.refetch()}>
          <Trans>重试</Trans>
        </Button>
      </Notice>
    );
  if (source.planId)
    return <SavedPlan selected={source.planId} onBack={onBack} spaceName={spaceName} />;
  return <PlanningWorkspace spaceName={spaceName} source={source} />;
}

function PlanningWorkspace({ spaceName, source }: { spaceName: string; source?: TicketSource }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries().coordination;
  const history = useQuery({ ...queries.list.queryOptions(), enabled: !source });
  const client = useQueryClient();
  const [selected, select] = useState<PlanDraft | string>();
  const [business, setBusiness] = useState(() =>
    source ? [source.title, source.description].filter(Boolean).join("\n\n") : "",
  );
  const [original] = useState(source);
  const [rules, setRules] = useState("");
  const id = useId();
  const propose = useSave({
    save: async (input: ProposeCoordination, rpc) => {
      const value = await rpc.coordination.propose(input);
      if (
        input.ticket &&
        (value.ticket?.id !== input.ticket.id || value.ticket.updatedAt !== input.ticket.updatedAt)
      )
        throw new Error(t`工单版本已变化，请重新打开任务。`);
      return value;
    },
    stale: [queries.list.key()],
    onSaved: (draft) => {
      const key = queries.get.queryKey({ input: { id: draft.id } });
      client.setQueryData(key, (current) => (current && older(draft, current) ? current : draft));
      select(draft);
    },
  });
  const brief = {
    business: business.trim(),
    rules: rules.trim() || undefined,
    ...(original ? { ticket: { id: original.id, updatedAt: original.updatedAt } } : {}),
  };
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
          if (brief.business && business.length <= 24000 && !propose.pending)
            propose.run(retry ?? { ...brief, requestId: crypto.randomUUID() });
        }}
      >
        {original ? (
          <Notice tone="warning">
            <Trans>确认启动后沿用工单 {original.ref}。修改业务描述不会改写原工单。</Trans>
            {original.triage ? <Trans>工单待分拣，暂不派工。</Trans> : null}
          </Notice>
        ) : null}
        {business.length > 24000 ? (
          <Notice tone="warning">
            <Trans>请将业务描述缩短至 24000 个字符以内。</Trans>
          </Notice>
        ) : null}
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
          <Button
            type="submit"
            disabled={!brief.business || business.length > 24000 || propose.pending}
          >
            {propose.pending ? t`正在生成…` : retry ? t`重试生成` : t`生成计划`}
          </Button>
        </div>
      </form>
      {!source ? (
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
      ) : null}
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
    if (next.ticket && next.execution?.rootTicketId === next.ticket.id) {
      const source = queries.ticket.queryKey({ input: { id: next.ticket.id } });
      client.setQueryData(source, (prior) =>
        prior && prior.id === next.ticket?.id ? { ...prior, planId: next.id } : prior,
      );
    }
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
