import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Notice } from "../../../components/Notice";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorCode } from "../../../lib/query/user-error";

type Learning = RpcClient["learning"];
type Command = Parameters<Learning["configureAutomation"]>[0];
type Policy = NonNullable<Awaited<ReturnType<Learning["get"]>>>;
type Source = Awaited<ReturnType<Learning["automation"]>>["sources"][number];

export function LearningAutomation({
  policy,
  model,
  refreshing,
  changed,
  reloadPolicy,
}: {
  policy: Policy;
  model: string | undefined;
  refreshing: boolean;
  changed: (error?: Error) => void;
  reloadPolicy: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const expectedRevision = policy.revision;
  const options = queries.learning.automation.queryOptions({ input: { expectedRevision } });
  const state = useQuery({
    ...options,
    enabled: !refreshing,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    staleTime: 0,
    retry: false,
  });
  const [failure, setFailure] = useState(false);
  const save = useSave({
    save: (input: Command, rpc) => rpc.learning.configureAutomation(input),
    stale: [options.queryKey],
    onSaved: (result, input) => setFailure(result.enabled !== input.enabled),
    onFailed: (error) => {
      if (
        ["FORBIDDEN", "UNAUTHORIZED", "CONFLICT", "NOT_FOUND"].includes(String(errorCode(error)))
      ) {
        changed(error);
        return;
      }
      setFailure(true);
      void state.refetch();
    },
  });
  const allowed = {
    conversation: policy.conversations,
    document: policy.documents,
    memory: policy.memories,
  };
  const sources = state.data?.sources.filter(({ kind }) => allowed[kind]);
  const mismatch = state.data !== undefined && state.data.revision !== expectedRevision;
  const denied = ["FORBIDDEN", "UNAUTHORIZED"].includes(String(errorCode(state.error)));
  const stale = mismatch || ["CONFLICT", "NOT_FOUND"].includes(String(errorCode(state.error)));
  const busy = refreshing || state.isFetching || save.pending;
  return (
    <SettingsGroup
      title={t`自动生成待审候选`}
      action={
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => {
            setFailure(false);
            if (stale || denied) reloadPolicy();
            void state.refetch();
          }}
        >
          <Trans>刷新自动生成设置</Trans>
        </Button>
      }
    >
      <SettingsRow
        label={model ? t`已授权模型「${model}」` : t`原模型连接不可用，暂时无法开启自动生成。`}
        description={t`各来源默认关闭。开启后，已采集的历史内容和新增内容会发送给授权模型，可能产生费用。只生成当前空间的待审候选，不自动发布。授权变更后需重新开启。`}
      />
      {refreshing || state.isPending || state.isFetching ? (
        <SettingsRow label={t`正在读取自动生成设置…`} />
      ) : denied ? (
        <Notice tone="warning">
          <Trans>当前没有管理自动生成的权限，请刷新授权。</Trans>
        </Notice>
      ) : stale ? (
        <Notice tone="warning">
          <Trans>授权版本已变化，请刷新后重新核对。</Trans>
        </Notice>
      ) : state.isError ? (
        <Notice tone="error">
          <Trans>无法读取自动生成设置，请刷新重试。</Trans>
        </Notice>
      ) : !sources?.length ? (
        <SettingsRow label={t`暂无可配置的授权来源`} />
      ) : (
        sources.map((source) => (
          <AutomationSource
            key={JSON.stringify([source.kind, source.enabled, source.enabledAt])}
            source={source}
            model={model}
            busy={busy}
            configure={(enabled) => {
              if (busy || enabled === source.enabled || (enabled && !model)) return;
              setFailure(false);
              save.run({ expectedRevision, kind: source.kind, enabled, confirmed: true });
            }}
          />
        ))
      )}
      {failure ? (
        <Notice tone="warning">
          <Trans>未能确认设置是否生效，请刷新并核对开关。</Trans>
        </Notice>
      ) : null}
    </SettingsGroup>
  );
}

function AutomationSource({
  source,
  model,
  busy,
  configure,
}: {
  source: Source;
  model: string | undefined;
  busy: boolean;
  configure: (enabled: boolean) => void;
}) {
  const { t, i18n } = useLingui();
  const [confirm, setConfirm] = useState(false);
  const labels = { conversation: t`工作会话`, document: t`知识文档`, memory: t`共享记忆` };
  const { kind, enabled, enabledAt, completed, captured } = source;
  const label = labels[kind];
  const since =
    enabled && enabledAt
      ? i18n.date(new Date(enabledAt), { dateStyle: "medium", timeStyle: "short" })
      : null;
  const disabled = busy || (!enabled && !model);
  return (
    <SettingsSwitchRow
      label={t`${label}自动生成`}
      checked={enabled}
      disabled={disabled}
      onCheckedChange={(next) => {
        if (!disabled && next !== enabled) setConfirm(true);
      }}
      description={
        <>
          {since ? t`开启于 ${since}` : enabled ? t`已开启` : t`已关闭`}
          <span className="block wrap-anywhere">
            <Trans>
              已处理 {completed} 条，共采集 {captured} 条
            </Trans>
          </span>
        </>
      }
    >
      {confirm ? (
        <ConfirmDialog
          title={enabled ? t`关闭${label}自动生成？` : t`开启${label}自动生成？`}
          description={
            enabled
              ? t`关闭后停止该来源的自动生成。已发送给模型的请求无法撤回，仍可能产生费用。`
              : t`将把「${label}」已采集的历史内容及后续新增内容发送给已授权的组织模型「${model}」，可能产生费用。只生成当前空间的待审候选，不自动发布。授权变更后需重新开启。`
          }
          variant="default"
          confirmLabel={enabled ? t`确认关闭` : t`确认开启`}
          confirmDisabled={disabled}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            if (disabled) return;
            setConfirm(false);
            configure(!enabled);
          }}
        />
      ) : null}
    </SettingsSwitchRow>
  );
}
