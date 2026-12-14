import { Trans, useLingui } from "@lingui/react/macro";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import {
  Button,
  Disclosure,
  Field,
  FieldError,
  FieldLabel,
  FormActions,
  RadioGroup,
  RadioGroupItem,
  Textarea,
} from "@rakazo/ui-web";
import { useId, useState } from "react";
import { MarkdownContent } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import type { ExecutionProps } from "./CoordinationExecution";

type Props = Pick<ExecutionProps, "draft" | "spaceName" | "refresh">;
type Rpc = RpcClient["coordination"];
type Delivery = Awaited<ReturnType<Rpc["delivery"]>>;
type Confirm = Parameters<Rpc["confirmDelivery"]>[0];
type Reopen = Parameters<Rpc["reopenDelivery"]>[0];
type Request = Confirm | Reopen | Parameters<Rpc["delivery"]>[0];

// Provider text may contain file digests, source references or internal record identifiers.
function clean(value: string) {
  return scrubMonitoringText(value)
    .replace(/\b(?:artifact|message|comment|ticket|run|bot|node|object):[\w.-]+/gi, "…")
    .replace(/\b(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[a-z\d]{24,})\b/gi, "…")
    .replace(
      /["']?\b(?:storageKey|nodeKey|runId|botId|ticketId|artifactId|threadId|userId|reviewerId|spaceId|requestId|digest)\b["']?\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,}]+)/gi,
      "…",
    );
}

export function CoordinationDelivery({ draft, spaceName, refresh }: Props) {
  const spaceId = useBoundSpaceId();
  const user = useQueryUserId();
  if (!spaceId || !draft.execution?.rootTicketId) return null;
  return (
    <DeliveryScope
      key={JSON.stringify([user, spaceId, draft.id, draft.revision, draft.execution.rootTicketId])}
      draft={draft}
      spaceName={spaceName}
      refresh={refresh}
    />
  );
}

// A write can advance the revision before the parent finishes refreshing the draft.
function DeliveryScope(props: Props) {
  const [receipt, setReceipt] = useState<Delivery>();
  const revision = props.draft.execution?.revision;
  return (
    <DeliveryPanel
      key={revision}
      {...props}
      initial={receipt?.revision === revision ? receipt : undefined}
      onWrite={setReceipt}
    />
  );
}

function DeliveryPanel({
  draft,
  spaceName,
  refresh,
  initial,
  onWrite,
}: Props & {
  initial?: Delivery;
  onWrite: (receipt: Delivery) => void;
}) {
  const { t } = useLingui();
  const [view, setView] = useState<Delivery | undefined>(initial);
  const [revision, setRevision] = useState(draft.execution?.revision);
  const [history, setHistory] = useState<number>();
  const [changed, setChanged] = useState(false);
  const request = useSave({
    save: (input: Request, rpc) => {
      if ("digest" in input) return rpc.coordination.confirmDelivery(input);
      if ("requestId" in input) return rpc.coordination.reopenDelivery(input);
      return rpc.coordination.delivery(input);
    },
    onSaved: (next, input) => {
      const writing = "requestId" in input;
      const wanted = writing ? undefined : input.version;
      if (
        (wanted !== undefined && next.version !== wanted) ||
        (!writing && next.revision !== revision) ||
        (writing &&
          (next.revision <= input.revision ||
            ("digest" in input
              ? next.status !== "delivered"
              : next.status !== "needs_confirmation" || next.version !== input.version + 1)))
      ) {
        setChanged(true);
        setView(undefined);
        refresh(true);
        return;
      }
      setHistory(wanted);
      setView(next);
      if (writing) {
        setRevision(next.revision);
        onWrite(next);
        refresh();
      }
    },
    onFailed: (error) => {
      if (errorCode(error) === "CONFLICT") {
        setView(undefined);
        setChanged(true);
        refresh(true);
      }
    },
  });
  const busy = request.pending;
  function load(version?: number) {
    if (busy) return;
    setChanged(false);
    setView(undefined);
    request.run(version === undefined ? { id: draft.id } : { id: draft.id, version });
  }
  function confirm(input: Omit<Confirm, "requestId" | "id">) {
    if (busy || history !== undefined || view?.status !== "needs_confirmation") return;
    const prior = request.error && request.input;
    const command = { id: draft.id, ...input };
    if (
      prior &&
      "digest" in prior &&
      prior.digest === command.digest &&
      prior.reason === command.reason &&
      JSON.stringify(prior.choices) === JSON.stringify(command.choices)
    )
      request.run(prior);
    else request.run({ ...command, requestId: crypto.randomUUID() });
  }
  const canReopen =
    history === undefined &&
    view?.status === "delivered" &&
    !view.versions.some((version) => version > view.version) &&
    draft.execution?.phase === "active" &&
    !draft.execution.blocked;
  function reopen(reason: string) {
    if (!canReopen || busy || !view) return;
    const prior = request.error && request.input;
    if (
      prior &&
      "requestId" in prior &&
      !("digest" in prior) &&
      prior.version === view.version &&
      prior.revision === view.revision &&
      prior.reason === reason
    )
      request.run(prior);
    else
      request.run({
        id: draft.id,
        requestId: crypto.randomUUID(),
        revision: view.revision,
        version: view.version,
        reason,
      });
  }
  const error = request.error && !changed;
  const loading = busy && !view;
  return (
    <div className="space-y-3 wrap-anywhere" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-2">
        {view ? (
          <span
            className="me-auto flex flex-wrap items-center gap-2 text-body font-medium"
            role="status"
          >
            {history !== undefined
              ? t`历史交付`
              : view.status === "delivered"
                ? t`已交付`
                : t`交付预览`}
            <span className="text-body-sm font-normal text-muted-foreground">
              <Trans>第 {view.version} 版</Trans>
            </span>
          </span>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={() => load()}>
          {loading
            ? t`正在加载…`
            : history !== undefined
              ? t`查看当前交付`
              : view
                ? t`刷新预览`
                : t`预览交付`}
        </Button>
      </div>
      {changed ? (
        <Notice tone="warning">
          <Trans>交付依据已变更，请重新加载预览。</Trans>
        </Notice>
      ) : null}
      {error && !canReopen ? (
        <Notice tone="error">
          {view ? t`未能确认交付，请重试或刷新预览。` : t`无法加载交付内容，请重新预览。`}
        </Notice>
      ) : null}
      {view ? (
        <>
          <DeliveryView
            key={`${view.status}:${view.version}`}
            draft={draft}
            spaceName={spaceName}
            view={view}
            history={history !== undefined}
            busy={busy}
            confirm={confirm}
          />
          {canReopen ? (
            <ReopenDelivery
              spaceName={spaceName}
              version={view.version}
              busy={busy}
              failed={!!error}
              submit={reopen}
            />
          ) : null}
          {view.versions.length ? (
            <Disclosure summary={t`历史版本`} summaryClassName="text-body-sm text-muted-foreground">
              <div className="flex flex-wrap gap-2 pt-2">
                {[...new Set(view.versions)]
                  .sort((a, b) => b - a)
                  .map((version) => (
                    <Button
                      key={version}
                      size="sm"
                      variant="secondary"
                      disabled={busy || version === history}
                      onClick={() => load(version)}
                    >
                      <Trans>第 {version} 版</Trans>
                    </Button>
                  ))}
              </div>
            </Disclosure>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function DeliveryView({
  draft,
  spaceName,
  view,
  history,
  busy,
  confirm,
}: Pick<Props, "draft" | "spaceName"> & {
  view: Delivery;
  history: boolean;
  busy: boolean;
  confirm: (input: Omit<Confirm, "requestId" | "id">) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [reason, setReason] = useState("");
  const [choices, setChoices] = useState(new Map<string, number>());
  if (view.status === "stale")
    return (
      <Notice tone="warning">
        <Trans>此版本已失效，来源已变更或无法核验。请查看当前交付。</Trans>
      </Notice>
    );
  if (view.status === "blocked") {
    const reasons = new Map([
      ["paused", t`调度已暂停，恢复后再预览。`],
      ["canceled", t`调度已取消，无法交付。`],
      ["triage", t`主工单等待分拣。`],
      ["closed", t`主工单已关闭或归档。`],
      ["missing", t`主工单已不可用。`],
      ["workflow", t`主工单当前状态不允许交付。`],
      ["incomplete", t`必需节点尚未全部通过验收，请核对节点结果。`],
    ]);
    return (
      <Notice tone="warning">
        {reasons.get(view.reason ?? "") ?? t`暂时无法交付，请核对调度和验收状态。`}
      </Notice>
    );
  }
  const titles = new Map(
    draft.plan.nodes.map(({ key, title }, index) => {
      const name = clean(title).trim();
      return [key, name && name !== key && name !== "…" ? name : t`节点 ${index + 1}`];
    }),
  );
  const title = (key: string) => titles.get(key) ?? t`来源节点`;
  function label(key: string, index: number) {
    const name = clean(key.replace(/^(field|file):/, "")).trim();
    return /^(field|file):/.test(key) && name && name !== "…" ? name : t`项目 ${index + 1}`;
  }
  function value(
    key: string,
    item: Delivery["merged"][number] | Delivery["conflicts"][number]["alternatives"][number],
  ) {
    if (key.startsWith("file:")) return title(item.nodeKey);
    const display =
      typeof item.value === "boolean" ? (item.value ? t`是` : t`否`) : clean(String(item.value));
    return item.unit ? `${display} ${clean(item.unit)}` : display;
  }
  const note = reason.trim();
  const sensitive = clean(note) !== note;
  const canEdit =
    !history &&
    view.status === "needs_confirmation" &&
    draft.execution?.phase === "active" &&
    !draft.execution.blocked &&
    new Set(view.conflicts.map(({ key }) => key)).size === view.conflicts.length &&
    view.conflicts.every(({ alternatives }) => alternatives.length > 0) &&
    !!view.digest &&
    /^[a-f0-9]{64}$/.test(view.digest);
  const selected = view.conflicts.flatMap(({ key, alternatives }) => {
    const item = alternatives[choices.get(key) ?? -1];
    return item ? [{ key, nodeKey: item.nodeKey, ref: item.ref }] : [];
  });
  const ready = canEdit && !busy && note && !sensitive && selected.length === view.conflicts.length;
  return (
    <>
      <SettingsGroup>
        {view.deliverables.map((output) => (
          <SettingsRow key={output} label={clean(output)} />
        ))}
        {view.merged.map((item, index) => (
          <SettingsRow
            key={item.key}
            label={label(item.key, index)}
            description={item.key.startsWith("file:") ? undefined : title(item.nodeKey)}
            control={<span className="text-body">{value(item.key, item)}</span>}
          />
        ))}
        {view.status === "delivered" && view.reason ? (
          <SettingsRow
            label={view.conflicts.length ? t`裁决理由` : t`确认理由`}
            description={clean(view.reason)}
          />
        ) : null}
        {view.reopened ? (
          <SettingsRow label={t`重新打开原因`} description={clean(view.reopened.reason)} />
        ) : null}
      </SettingsGroup>
      {view.status === "delivered" && view.conflicts.length ? (
        <SettingsGroup title={t`争议裁决`}>
          {view.conflicts.map(({ key, alternatives }, index) => {
            const choices = view.decision?.choices.filter((choice) => choice.key === key);
            const choice = choices?.length === 1 ? choices[0] : undefined;
            const matches = alternatives.filter(
              (item) => choice && item.nodeKey === choice.nodeKey && item.ref === choice.ref,
            );
            const adopted = matches.length === 1 ? matches[0] : undefined;
            return (
              <SettingsRow
                key={key}
                label={label(key, index)}
                description={adopted ? undefined : t`无法核实采用项`}
              >
                <ul className="space-y-1 text-body-sm">
                  {alternatives.map((item) => (
                    <li
                      key={JSON.stringify([item.nodeKey, item.ref])}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <span>{value(key, item)}</span>
                      {!key.startsWith("file:") ? (
                        <span className="text-muted-foreground">{title(item.nodeKey)}</span>
                      ) : null}
                      {item === adopted ? (
                        <span className="font-medium">
                          <Trans>已采用</Trans>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      ) : null}
      {view.sources.length ? (
        <Disclosure summary={t`查看来源（${view.sources.length}）`} summaryClassName="text-body-sm">
          <SettingsGroup className="mt-2">
            {view.sources.map((source) => (
              <SettingsRow
                key={source.nodeKey}
                label={clean(source.output)}
                description={
                  <span className="flex flex-wrap gap-2">
                    <span>{title(source.nodeKey)}</span>
                    <span>
                      <Trans>第 {source.round} 轮</Trans>
                    </span>
                  </span>
                }
              >
                {source.text && (
                  <div className="mt-2 max-h-64 overflow-auto rounded-lg bg-muted/15 px-3 py-2.5">
                    <MarkdownContent text={clean(source.text)} />
                  </div>
                )}
              </SettingsRow>
            ))}
          </SettingsGroup>
        </Disclosure>
      ) : null}
      {canEdit ? (
        <>
          {view.conflicts.length ? (
            <SettingsGroup title={t`选择采用的结果`}>
              {view.conflicts.map(({ key, alternatives }, index) => (
                <SettingsRow key={key} label={label(key, index)}>
                  <RadioGroup
                    aria-label={label(key, index)}
                    className="mt-1 gap-1"
                    value={choices.has(key) ? String(choices.get(key)) : null}
                    disabled={busy}
                    onValueChange={(next) => setChoices(new Map(choices).set(key, Number(next)))}
                  >
                    {alternatives.map((item, i) => {
                      const option = `${id}-${index}-${i}`;
                      return (
                        <FieldLabel
                          key={option}
                          htmlFor={option}
                          className="w-full cursor-pointer gap-3 rounded-md px-3 py-2 hover:bg-muted/50"
                        >
                          <RadioGroupItem id={option} value={String(i)} />
                          <span className="min-w-0 text-foreground">{value(key, item)}</span>
                          {!key.startsWith("file:") ? (
                            <span className="font-normal text-muted-foreground">
                              {title(item.nodeKey)}
                            </span>
                          ) : null}
                        </FieldLabel>
                      );
                    })}
                  </RadioGroup>
                </SettingsRow>
              ))}
            </SettingsGroup>
          ) : null}
          <Field>
            <FieldLabel htmlFor={id}>
              <Trans>确认理由</Trans>
            </FieldLabel>
            <Textarea
              id={id}
              required
              maxLength={1000}
              disabled={busy}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t`说明采用这些成果的依据`}
            />
            {sensitive ? (
              <FieldError>
                <Trans>请移除敏感信息后再提交。</Trans>
              </FieldError>
            ) : null}
          </Field>
          <FormActions>
            <span className="text-body-sm text-muted-foreground">
              <Trans>仅交付到空间“{clean(spaceName)}”，不会对外发送。</Trans>
            </span>
            <Button
              disabled={!ready}
              onClick={() => {
                if (ready && view.digest)
                  confirm({
                    revision: view.revision,
                    digest: view.digest,
                    reason: note,
                    choices: selected,
                  });
              }}
            >
              {busy ? t`正在确认…` : t`确认交付`}
            </Button>
          </FormActions>
        </>
      ) : view.status === "needs_confirmation" ? (
        <Notice tone="warning">
          <Trans>此预览无法确认，请刷新当前交付。</Trans>
        </Notice>
      ) : null}
    </>
  );
}

function ReopenDelivery({
  spaceName,
  version,
  busy,
  failed,
  submit,
}: {
  spaceName: string;
  version: number;
  busy: boolean;
  failed: boolean;
  submit: (reason: string) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const note = reason.trim();
  const sensitive = clean(note) !== note;
  const ready = !busy && note.length > 0 && note.length <= 1000 && !sensitive;
  function close() {
    if (busy) return;
    setOpen(false);
    setReason("");
  }
  return (
    <>
      <Button variant="secondary" disabled={busy} onClick={() => setOpen(true)}>
        <Trans>重新打开交付</Trans>
      </Button>
      {open ? (
        <OverlayDialog
          size="md"
          title={t`重新打开交付`}
          closeDisabled={busy}
          onClose={close}
          description={t`空间“${clean(spaceName)}”将保留第 ${version} 版及其裁决记录。第 ${version + 1} 版需要重新确认后才会交付。`}
        >
          <div className="space-y-4">
            <Field>
              <FieldLabel htmlFor={id}>
                <Trans>重新打开原因</Trans>
              </FieldLabel>
              <Textarea
                id={id}
                required
                maxLength={1000}
                disabled={busy}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t`说明为什么需要重新确认交付`}
              />
              {sensitive ? (
                <FieldError>
                  <Trans>请移除敏感信息后再提交。</Trans>
                </FieldError>
              ) : null}
            </Field>
            {failed ? (
              <Notice tone="error">
                <Trans>未能重新打开交付，请重试或刷新预览。</Trans>
              </Notice>
            ) : null}
            <FormActions>
              <Button variant="ghost" disabled={busy} onClick={close}>
                <Trans>取消</Trans>
              </Button>
              <Button
                disabled={!ready}
                onClick={() => {
                  if (ready) submit(note);
                }}
              >
                {busy ? t`正在重新打开…` : t`确认重新打开`}
              </Button>
            </FormActions>
          </div>
        </OverlayDialog>
      ) : null}
    </>
  );
}
