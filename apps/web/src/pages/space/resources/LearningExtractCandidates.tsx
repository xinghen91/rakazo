import { Trans, useLingui } from "@lingui/react/macro";
import { Button, OptionSelect } from "@rakazo/ui-web";
import type { ComponentProps } from "react";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Notice } from "../../../components/Notice";
import { SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import type { LearningCompilePreview } from "./LearningCompilePreview";

type ExtractRpc = RpcClient["learning"]["extract"];
type Input = Parameters<ExtractRpc>[0];
type Receipt = Awaited<ReturnType<ExtractRpc>>;
type Props = ComponentProps<typeof LearningCompilePreview> & { onCreated: () => void };

/** Mounted by the manager-only authorization panel with the current policy's eligible sources. */
export function LearningExtractCandidates(props: Props) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const space = bound === undefined ? selectedSpaceId() : bound;
  if (!props.sources.length || !props.model.trim()) return null;
  return (
    <ExtractForm
      key={JSON.stringify([
        user,
        space,
        props.revision,
        props.model,
        props.sources.map((source) => source.value),
      ])}
      {...props}
    />
  );
}

function ExtractForm({ sources, model, revision, refreshing, changed, onCreated }: Props) {
  const { t } = useLingui();
  const [kind, setKind] = useState(sources[0]?.value);
  const [audience, setAudience] = useState<Input["audience"]>("space");
  const [confirm, setConfirm] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const source = sources.find((item) => item.value === kind);
  const recipients = { space: t`当前空间`, organization: t`当前组织` };
  const extract = useSave({
    save: (input: Input, rpc) => rpc.learning.extract(input),
    onSaved: (page, input) => {
      if (page.revision !== input.expectedRevision || page.kind !== input.kind) {
        setBlocked(true);
        changed();
        return;
      }
      setReceipt(page);
      if (page.created > 0 || page.supplemented > 0) onCreated();
    },
    onFailed: (error) => {
      if (
        ["CONFLICT", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(String(errorCode(error)))
      ) {
        setBlocked(true);
        changed(error);
      }
    },
  });
  if (!source) return null;
  if (blocked)
    return (
      <Notice tone="warning">
        <Trans>授权、模型或权限已变更，请重新读取授权。</Trans>
        <Button type="button" variant="text" onClick={() => changed()}>
          <Trans>重新读取</Trans>
        </Button>
      </Notice>
    );
  const retry =
    extract.error || receipt?.status === "invalid" || receipt?.status === "pending_extraction";
  const cursor = retry ? extract.input?.cursor : receipt?.nextCursor;
  const busy = refreshing || extract.pending;
  function reset() {
    extract.reset();
    setReceipt(undefined);
    setConfirm(false);
  }
  return (
    <SettingsRow
      label={t`生成候选资产`}
      description={t`有效片段将发送给已授权的组织模型「${model}」。调用模型会产生费用。生成的候选需人工审核，不会自动发布。`}
    >
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <OptionSelect
          aria-label={t`候选来源`}
          className="max-w-40"
          value={source.value}
          options={sources}
          disabled={busy || confirm}
          onValueChange={(value) => {
            if (value !== kind) {
              reset();
              setKind(value);
            }
          }}
        />
        <OptionSelect<Input["audience"]>
          aria-label={t`候选受众`}
          className="max-w-40"
          value={audience}
          disabled={busy || confirm}
          options={[
            { value: "space", label: recipients.space },
            { value: "organization", label: recipients.organization },
          ]}
          onValueChange={(value) => {
            if (value !== audience) {
              reset();
              setAudience(value);
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          className="ml-auto"
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          {extract.pending
            ? t`正在生成…`
            : retry
              ? t`重试本页`
              : cursor
                ? t`生成下一页`
                : receipt
                  ? t`重新生成`
                  : t`生成候选`}
        </Button>
      </div>
      {confirm ? (
        <ConfirmDialog
          title={retry ? t`确认重试本页？` : cursor ? t`确认生成下一页？` : t`确认生成候选？`}
          description={t`将「${source.label}」的有效片段发送给已授权的组织模型「${model}」，调用会产生费用。拟发布范围为${recipients[audience]}。本次只保存候选，不会发布。`}
          variant="default"
          confirmLabel={t`确认发送并生成`}
          confirmDisabled={busy}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            if (busy) return;
            setConfirm(false);
            setReceipt(undefined);
            extract.run({
              kind: source.value,
              audience,
              expectedRevision: revision,
              confirmed: true,
              ...(cursor ? { cursor } : {}),
            });
          }}
        />
      ) : null}
      {extract.error ? (
        <Notice tone="error" className="mt-3">
          <Trans>未能确认生成结果。请先核对候选列表，重试可能再次计费。</Trans>
        </Notice>
      ) : null}
      {receipt ? <ExtractionReceipt receipt={receipt} /> : null}
    </SettingsRow>
  );
}

function ExtractionReceipt({ receipt }: { receipt: Receipt }) {
  const { t, i18n } = useLingui();
  const statuses = {
    compiled: t`本页提炼完成，候选尚未发布。`,
    evidence: t`本页已处理补充证据。`,
    unchanged: t`本页内容没有变化。`,
    empty: t`本页没有可提炼的片段。`,
    pending_extraction: t`片段尚待提取，请稍后重试。`,
    invalid: t`本页结果未通过校验，请核对来源后重试。`,
  };
  const counts = [
    [t`新增候选`, receipt.created],
    [t`未变化`, receipt.unchanged],
    [t`已补证`, receipt.supplemented],
    [t`受限`, receipt.restricted],
  ] as const;
  return (
    <div role="status" className="mt-3 space-y-2 text-body-sm">
      <p>{statuses[receipt.status]}</p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {counts.map(([label, count]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{i18n.number(count)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
