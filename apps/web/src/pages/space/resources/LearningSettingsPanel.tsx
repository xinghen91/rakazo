import { Trans, useLingui } from "@lingui/react/macro";
import type { EnableLearning, LearningSelection } from "@rakazo/contracts";
import { organizationOfSpace } from "@rakazo/core";
import {
  Button,
  Input,
  OptionSelect,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useOrganizations } from "../../../lib/spaces/organizations";
import { useEventListener } from "../../../lib/use-event-listener";
import { LearningAssetsPanel } from "./LearningAssetsPanel";
import { LearningAutomation } from "./LearningAutomation";
import { LearningCompilePreview } from "./LearningCompilePreview";
import { LearningEvolutionPanel } from "./LearningEvolutionPanel";
import { LearningExtractCandidates } from "./LearningExtractCandidates";
import { LearningRolloutPanel } from "./LearningRolloutPanel";

type Learning = RpcClient["learning"];
type Policy = Awaited<ReturnType<Learning["get"]>>;
type Preview = Awaited<ReturnType<Learning["preview"]>>;
type Available = Awaited<ReturnType<RpcClient["models"]["organizationConnections"]["available"]>>;
type Draft = Omit<LearningSelection, "startsAt" | "retentionDays" | "purpose"> & {
  start: string;
  days: string;
};

export function LearningSettingsPanel({
  spaceId,
  organizationId,
}: {
  spaceId?: string;
  organizationId?: string;
} = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const followSelection = spaceId === undefined && bound === undefined;
  const listener = followSelection ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const target = spaceId ?? (bound === undefined ? selected : bound);
  const queries = useSpaceQueries();
  const navigation = useQuery({ ...queries.spaces.list.queryOptions(), enabled: !target });
  const space = target ?? navigation.data?.current.id;
  const { organizations, activeOrganizationId } = useOrganizations();
  const owner = organizationOfSpace(organizations, space);
  if (owner && (owner.role === "member" || (organizationId && organizationId !== owner.id))) {
    return (
      <Notice tone="warning">
        <Trans>当前组织或权限不允许管理此空间的提炼授权。</Trans>
      </Notice>
    );
  }
  if (!space) {
    if (navigation.isPending) return <Spinner />;
    return (
      <Notice tone="warning">
        <Trans>无法确认目标空间，请重新选择空间。</Trans>
      </Notice>
    );
  }
  return (
    <SpaceRpcProvider
      spaceId={space}
      key={JSON.stringify([user, space, organizationId, owner?.id, activeOrganizationId])}
    >
      <LearningAccess />
    </SpaceRpcProvider>
  );
}

function LearningAccess() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const models = useQuery({
    ...queries.models.organizationConnections.available.queryOptions(),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const policy = useQuery({
    ...queries.learning.get.queryOptions(),
    enabled: models.data?.canManage === true && !models.error,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const [warning, setWarning] = useState("");
  const [denied, setDenied] = useState(false);
  const error = models.error ?? policy.error;
  const forbidden = (value: unknown) =>
    ["FORBIDDEN", "UNAUTHORIZED"].includes(String(errorCode(value)));
  function refresh() {
    void models.refetch();
    if (models.data?.canManage) void policy.refetch();
  }
  function changed(value?: Error) {
    if (forbidden(value)) {
      setDenied(true);
      return;
    }
    setWarning(
      errorCode(value) === "NOT_FOUND"
        ? t`模型连接已不可用，请重新选择并预览。`
        : t`授权或预览范围已变更，请核对最新设置并重新预览。`,
    );
    refresh();
  }
  if (denied || forbidden(error) || (models.data && !models.data.canManage)) {
    return (
      <Notice tone="warning">
        <Trans>只有组织所有者和管理员可以管理提炼授权。</Trans>
      </Notice>
    );
  }
  if (error)
    return (
      <Notice tone="error">
        {errorText(error)}{" "}
        <Button variant="text" onClick={refresh}>
          <Trans>重新读取</Trans>
        </Button>
      </Notice>
    );
  if (!models.data || policy.data === undefined) return <Spinner aria-label={t`读取提炼授权`} />;
  const available = models.data;
  return (
    <div className={`mx-auto space-y-6 ${SETTINGS_CONTENT_WIDTH}`}>
      {warning ? <Notice tone="warning">{warning}</Notice> : null}
      <LearningForm
        key={JSON.stringify([
          policy.data?.revision,
          policy.data?.connectionId,
          available.selectedId,
          available.connections,
        ])}
        policy={policy.data}
        available={available}
        refreshing={models.isFetching || policy.isFetching}
        changed={changed}
        clearWarning={() => setWarning("")}
        refresh={refresh}
      />
    </div>
  );
}

function LearningProgress({
  policy,
  model,
  refreshing,
  changed,
  reloadPolicy,
}: {
  policy: NonNullable<Policy>;
  model: string | undefined;
  refreshing: boolean;
  changed: (error?: Error) => void;
  reloadPolicy: () => void;
}) {
  const { revision } = policy;
  const client = useQueryClient();
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const options = queries.learning.progress.queryOptions();
  // The RPC takes no input. Keep a late reply for an older policy out of the new revision's cache.
  const progress = useQuery({
    ...options,
    queryKey: [...options.queryKey, revision],
    enabled: !refreshing,
    refetchOnMount: "always",
  });
  const labels = { conversation: t`工作会话`, document: t`知识文档`, memory: t`共享记忆` };
  const mismatch = progress.data != null && progress.data.revision !== revision;
  const sources = progress.data?.sources;
  const allowed = {
    conversation: policy.conversations,
    document: policy.documents,
    memory: policy.memories,
  };
  const eligible = sources
    ?.filter(({ kind, fragments }) => allowed[kind] && fragments > 0)
    .map(({ kind }) => ({ value: kind, label: labels[kind] }));
  return (
    <SettingsGroup
      title={t`采集进度`}
      action={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={refreshing || progress.isFetching}
          onClick={() => {
            if (progress.data && progress.data.revision > revision) reloadPolicy();
            else void progress.refetch();
          }}
        >
          {progress.isFetching ? t`正在刷新…` : t`刷新进度`}
        </Button>
      }
    >
      {progress.isPending ? (
        <SettingsRow label={t`正在读取采集进度…`} />
      ) : progress.isError ? (
        <Notice tone="error">
          <Trans>未能读取采集进度，请刷新重试。</Trans>
        </Notice>
      ) : mismatch ? (
        <SettingsRow label={t`采集进度与当前授权版本不一致，请刷新进度。`} />
      ) : !sources?.length ? (
        <SettingsRow label={t`当前授权暂无采集进度。`} />
      ) : (
        <Table aria-label={t`采集进度`} className="text-body-sm tabular-nums">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">
                <Trans>来源</Trans>
              </TableHead>
              <TableHead className="text-right">
                <Trans>等待处理</Trans>
              </TableHead>
              <TableHead className="text-right">
                <Trans>已处理</Trans>
              </TableHead>
              <TableHead className="pr-4 text-right">
                <Trans>有效片段</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sources.map((source) => (
              <TableRow key={source.kind}>
                <TableHead scope="row" className="pl-4 font-normal">
                  {labels[source.kind]}
                </TableHead>
                <TableCell className="text-right">{i18n.number(source.pending)}</TableCell>
                <TableCell className="text-right">{i18n.number(source.processed)}</TableCell>
                <TableCell className="pr-4 text-right">{i18n.number(source.fragments)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {progress.isSuccess && !mismatch && model && eligible?.length ? (
        <>
          <LearningCompilePreview
            key={JSON.stringify([
              revision,
              policy.connectionId,
              model,
              eligible.map((item) => item.value),
            ])}
            sources={eligible}
            revision={revision}
            model={model}
            refreshing={refreshing || progress.isFetching}
            changed={changed}
          />
          <LearningExtractCandidates
            key={policy.connectionId}
            sources={eligible}
            revision={revision}
            model={model}
            refreshing={refreshing || progress.isFetching}
            changed={changed}
            onCreated={() => void client.invalidateQueries({ queryKey: queries.assets.key() })}
          />
        </>
      ) : null}
    </SettingsGroup>
  );
}

function localStart(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function LearningForm({
  policy,
  available,
  refreshing,
  changed,
  clearWarning,
  refresh,
}: {
  policy: Policy;
  available: Available;
  refreshing: boolean;
  changed: (error?: Error) => void;
  clearWarning: () => void;
  refresh: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const client = useQueryClient();
  const queries = useSpaceQueries();
  const [draft, setDraft] = useState<Draft>(() => ({
    conversations: policy?.conversations ?? false,
    documents: policy?.documents ?? false,
    memories: policy?.memories ?? false,
    days: String(policy?.retentionDays ?? 30),
    start: policy ? localStart(policy.startsAt) : "",
    connectionId: (policy ? policy.connectionId : available.selectedId) ?? "",
  }));
  const [preview, setPreview] = useState<Preview>();
  const [showAssets, setShowAssets] = useState(false);
  const [showEvolution, setShowEvolution] = useState(false);
  const [showRollout, setShowRollout] = useState(false);
  const version = useRef(0);
  const connection = available.connections.find(({ id }) => id === draft.connectionId);
  const authorized = available.connections.find((item) => item.id === policy?.connectionId);
  const removed = policy && !authorized;
  const days = Number(draft.days);
  const validDays = Number.isInteger(days) && days >= 1 && days <= 3650;
  const start = draft.start ? new Date(draft.start) : null;
  const validStart = !start || start.getTime() <= Date.now();
  const valid =
    connection &&
    validDays &&
    validStart &&
    (draft.conversations || draft.documents || draft.memories);
  function failed(error: Error) {
    setPreview(undefined);
    if (["CONFLICT", "NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED"].includes(String(errorCode(error))))
      changed(error);
  }
  const check = useSave({
    save: ({ input }: { input: LearningSelection; version: number }, rpc) =>
      rpc.learning.preview(input),
    onSaved: (result, request) => {
      if (request.version !== version.current) return;
      if (result.revision !== (policy?.revision ?? 0)) return changed();
      setPreview(result);
    },
    onFailed: (error, request) => {
      if (request.version === version.current) failed(error);
    },
  });
  const save = useSave({
    save: (input: { expectedRevision: number } | EnableLearning, rpc) =>
      "previewKey" in input ? rpc.learning.enable(input) : rpc.learning.pause(input),
    stale: [queries.learning.get.key()],
    onSaved: (result) => {
      clearWarning();
      client.setQueryData(queries.learning.get.queryKey(), (current) =>
        current && current.revision > result.revision ? current : result,
      );
    },
    onFailed: failed,
  });
  function edit(patch: Partial<Draft>) {
    version.current++;
    setPreview(undefined);
    check.reset();
    save.reset();
    clearWarning();
    setDraft({ ...draft, ...patch });
  }
  const busy = refreshing || check.pending || save.pending;
  const error = save.error ?? (check.input?.version === version.current ? check.error : null);
  const labels = { conversations: t`工作会话`, documents: t`知识文档`, memories: t`共享记忆` };
  const fields = ["conversations", "documents", "memories"] as const;
  function requestPreview() {
    if (!valid || busy) return;
    setPreview(undefined);
    clearWarning();
    save.reset();
    const startsAt =
      policy && localStart(policy.startsAt) === draft.start
        ? policy.startsAt
        : (start?.toISOString() ?? null);
    check.run({
      version: version.current,
      input: {
        purpose: "learning",
        connectionId: draft.connectionId,
        conversations: draft.conversations,
        documents: draft.documents,
        memories: draft.memories,
        startsAt,
        retentionDays: days,
      },
    });
  }
  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t`能力提炼授权`}
        action={
          policy?.enabled ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                check.reset();
                save.run({ expectedRevision: policy.revision });
              }}
            >
              <Trans>暂停授权</Trans>
            </Button>
          ) : null
        }
      >
        <SettingsRow
          label={policy?.enabled ? t`授权已启用` : policy ? t`授权已暂停` : t`尚未授权`}
          description={t`授权仅适用于当前空间。采集到有效片段不代表已发布能力。`}
        />
        <SettingsRow
          label={t`接收数据的组织模型`}
          labelFor={available.connections.length ? `${id}-model` : undefined}
          control={
            available.connections.length ? (
              <OptionSelect
                id={`${id}-model`}
                aria-label={t`组织模型`}
                className="max-w-60"
                value={connection?.id ?? null}
                options={available.connections.map(({ id, label }) => ({ value: id, label }))}
                disabled={save.pending}
                placeholder={t`请选择模型`}
                onValueChange={(connectionId) => edit({ connectionId })}
              />
            ) : (
              <Button variant="secondary" disabled={busy} onClick={refresh}>
                <Trans>重新读取</Trans>
              </Button>
            )
          }
        >
          {!available.connections.length ? (
            <Notice tone="warning">
              <Trans>没有可用的组织模型，请先在“模型与连接”中添加连接。</Trans>
            </Notice>
          ) : removed && !connection ? (
            <Notice tone="warning">
              <Trans>原模型连接已移除，请重新选择模型。</Trans>
            </Notice>
          ) : null}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t`允许提炼的来源`}>
        {fields.map((key) => (
          <SettingsSwitchRow
            key={key}
            label={labels[key]}
            disabled={save.pending}
            checked={draft[key]}
            onCheckedChange={(value) => edit({ [key]: value })}
          />
        ))}
        <SettingsRow
          label={t`历史起点`}
          labelFor={`${id}-start`}
          description={
            validStart ? t`按本地时间填写，留空则从启用时开始。` : t`起点不能晚于当前时间。`
          }
          control={
            <Input
              id={`${id}-start`}
              type="datetime-local"
              aria-invalid={!validStart}
              value={draft.start}
              disabled={save.pending}
              onChange={(event) => edit({ start: event.target.value })}
            />
          }
        />
        <SettingsRow
          label={t`保留天数`}
          labelFor={`${id}-days`}
          description={!validDays ? t`请输入 1 至 3650 的整数。` : undefined}
          control={
            <Input
              className="w-28"
              id={`${id}-days`}
              type="number"
              min={1}
              max={3650}
              aria-invalid={!validDays}
              value={draft.days}
              disabled={save.pending}
              onChange={(event) => edit({ days: event.target.value })}
            />
          }
        />
      </SettingsGroup>
      {error && !["CONFLICT", "NOT_FOUND"].includes(String(errorCode(error))) ? (
        <Notice tone="error">{errorText(error)}</Notice>
      ) : null}
      {preview ? <PreviewSummary result={preview} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant={preview ? "secondary" : "default"}
          disabled={!valid || busy}
          onClick={requestPreview}
        >
          {check.pending ? t`正在预览…` : t`预览范围`}
        </Button>
        {preview && check.input ? (
          <Button
            disabled={!valid || busy}
            onClick={() => {
              if (!check.input || check.input.version !== version.current) return;
              save.run({
                ...check.input.input,
                expectedRevision: preview.revision,
                previewKey: preview.previewKey,
              });
              setPreview(undefined);
            }}
          >
            {policy?.enabled ? t`更新授权` : t`启用授权`}
          </Button>
        ) : null}
      </div>
      {policy?.enabled && available.canManage ? (
        <LearningProgress
          refreshing={refreshing}
          policy={policy}
          model={save.pending ? undefined : authorized?.label}
          reloadPolicy={refresh}
          changed={changed}
        />
      ) : null}
      {policy?.enabled && available.canManage && !save.pending ? (
        <LearningAutomation
          policy={policy}
          model={authorized?.label}
          refreshing={refreshing}
          changed={changed}
          reloadPolicy={refresh}
        />
      ) : null}
      {policy?.enabled && available.canManage && !removed ? (
        <>
          <SettingsGroup title={t`资产审核`}>
            <SettingsRow
              label={t`候选与版本`}
              description={t`查看提炼结果及证据。提交后由其他管理员审核，发布后才会进入公共目录。`}
            >
              <Button
                type="button"
                variant="secondary"
                disabled={refreshing || save.pending}
                aria-expanded={showAssets}
                onClick={() => setShowAssets(!showAssets)}
              >
                {showAssets ? t`收起候选` : t`查看候选`}
              </Button>
            </SettingsRow>
          </SettingsGroup>
          {showAssets && !save.pending && !refreshing ? (
            <LearningAssetsPanel key={policy.revision} />
          ) : null}
        </>
      ) : null}
      {available.canManage ? (
        <>
          <SettingsGroup title={t`自动进化与版本对比`}>
            <SettingsRow
              label={t`反馈演化提案`}
              description={t`基于实际使用反馈、纠偏与反例生成仅草稿态的新版本提案，经激活门槛与对照验证后送审发布。`}
            >
              <Button
                type="button"
                variant="secondary"
                disabled={refreshing || save.pending}
                aria-expanded={showEvolution}
                onClick={() => setShowEvolution(!showEvolution)}
              >
                {showEvolution ? t`收起进化面板` : t`打开进化面板`}
              </Button>
            </SettingsRow>
          </SettingsGroup>
          {showEvolution && !save.pending && !refreshing ? <LearningEvolutionPanel /> : null}
          <SettingsGroup title={t`灰度放量与自动回退`}>
            <SettingsRow
              label={t`版本灰度治理`}
              description={t`管理已审核公共能力的试点放量、订阅锁版策略、指标劣化自动回退与回退冷却期。`}
            >
              <Button
                type="button"
                variant="secondary"
                disabled={refreshing || save.pending}
                aria-expanded={showRollout}
                onClick={() => setShowRollout(!showRollout)}
              >
                {showRollout ? t`收起灰度面板` : t`打开灰度面板`}
              </Button>
            </SettingsRow>
          </SettingsGroup>
          {showRollout && !save.pending && !refreshing ? (
            <LearningRolloutPanel canManage={available.canManage} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function PreviewSummary({ result }: { result: Preview }) {
  const { t, i18n } = useLingui();
  const reasons = {
    private: t`私人内容`,
    generated: t`自动生成内容`,
    external: t`外部来源`,
    unsupported: t`不支持的内容`,
    expired: t`超过保留期的内容`,
  };
  return (
    <SettingsGroup title={t`历史范围预览`}>
      <SettingsRow
        label={t`有效起点`}
        description={i18n.date(new Date(result.effectiveFrom), {
          dateStyle: "medium",
          timeStyle: "short",
        })}
      />
      <SettingsRow
        label={t`会话消息 ${result.conversations} 条，文档 ${result.documents} 份，记忆版本 ${result.memories} 条`}
      />
      {result.excluded.length ? (
        <SettingsRow
          label={t`排除原因`}
          description={result.excluded.map((reason) => reasons[reason]).join("、")}
        />
      ) : null}
    </SettingsGroup>
  );
}
