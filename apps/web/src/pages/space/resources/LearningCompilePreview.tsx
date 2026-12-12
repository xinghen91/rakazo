import { Trans, useLingui } from "@lingui/react/macro";
import { Button, OptionSelect } from "@rakazo/ui-web";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Notice } from "../../../components/Notice";
import { SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorCode } from "../../../lib/query/user-error";

type Compile = RpcClient["learning"]["compile"];
type Result = Awaited<ReturnType<Compile>>;
type Source = { value: Result["kind"]; label: string };

export function LearningCompilePreview({
  sources,
  revision,
  model,
  refreshing,
  changed,
}: {
  sources: Source[];
  revision: number;
  model: string;
  refreshing: boolean;
  changed: (error?: Error) => void;
}) {
  const { t } = useLingui();
  const [kind, setKind] = useState(sources[0]?.value);
  const source = sources.find((item) => item.value === kind);
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<Result>();
  const compile = useSave({
    save: (input: Parameters<Compile>[0], rpc) => rpc.learning.compile(input),
    onSaved: (page, input) => {
      if (
        page.revision !== input.expectedRevision ||
        page.kind !== input.kind ||
        page.issues.some((issue) => issue.code === "stale_revision")
      ) {
        changed();
        return;
      }
      setResult(page);
    },
    onFailed: (error) => {
      if (["CONFLICT", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND"].includes(String(errorCode(error))))
        changed(error);
    },
  });
  if (!source) return null;
  // Only the server supplies a continuation. Retrying the page also needs confirmation.
  const cursor = compile.error ? compile.input?.cursor : result?.nextCursor;
  const busy = refreshing || compile.pending;
  return (
    <SettingsRow
      label={t`手动提炼预览`}
      description={t`使用当前授权的组织模型「${model}」，可能产生费用。预览不保存成品，也不发布。`}
    >
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {sources.length > 1 ? (
          <OptionSelect
            aria-label={t`提炼来源`}
            className="max-w-48"
            value={source.value}
            options={sources}
            disabled={busy || confirm}
            onValueChange={(next) => {
              if (next === kind) return;
              setKind(next);
              setResult(undefined);
              compile.reset();
            }}
          />
        ) : (
          <span className="text-body-sm">{source.label}</span>
        )}
        <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirm(true)}>
          {compile.pending
            ? t`正在提炼…`
            : compile.error
              ? t`重试预览`
              : cursor
                ? t`预览下一页`
                : result
                  ? t`重新预览`
                  : t`预览提炼结果`}
        </Button>
      </div>
      {confirm ? (
        <ConfirmDialog
          title={cursor ? t`确认预览下一页？` : t`确认提炼预览？`}
          description={t`本次仅将「${source.label}」的有效片段发送至已授权的组织模型「${model}」，可能产生费用。预览不保存成品，也不发布。`}
          confirmLabel={t`确认发送并预览`}
          variant="default"
          confirmDisabled={busy}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            if (busy) return;
            setConfirm(false);
            setResult(undefined);
            compile.run({
              kind: source.value,
              confirmed: true,
              expectedRevision: revision,
              ...(cursor ? { cursor } : {}),
            });
          }}
        />
      ) : null}
      {compile.error ? (
        <Notice tone="error" className="mt-3">
          <Trans>未能获取预览结果。重试会再次调用模型，可能产生费用。</Trans>
        </Notice>
      ) : null}
      {result ? <CompileSummary result={result} /> : null}
    </SettingsRow>
  );
}

function CompileSummary({ result }: { result: Result }) {
  const { t } = useLingui();
  const kinds = {
    skill: t`技能`,
    agent: t`Agent`,
    mcp: t`MCP 工具`,
    experience: t`经验`,
    knowledge: t`知识`,
    memory: t`记忆`,
  };
  const states = {
    draft: t`草稿`,
    needs_evidence: t`需补充证据`,
    conflict: t`存在冲突`,
    requirement: t`待确认需求`,
  };
  const summaries = {
    compiled: result.candidates.length ? t`候选内容均需审核。` : t`本页没有候选内容。`,
    evidence: t`本页仅补充证据，未生成新成品。`,
    unchanged: t`本页没有需要更新的内容。`,
    empty: t`本页没有可提炼的内容。`,
    pending_extraction: t`片段仍待提取，请稍后重试。`,
    invalid: t`本次结果未通过校验，请检查来源后重试。`,
  };
  const issues = {
    invalid_response: t`模型返回的格式无效`,
    invalid_candidate: t`候选内容未通过校验`,
    duplicate_candidate: t`候选内容重复`,
    unknown_source: t`无法确认来源`,
    invalid_support: t`支持材料无效`,
    unavailable_dependency: t`依赖不可用`,
    unapproved_contract: t`工具契约未经批准`,
    insufficient_evidence: t`需补充独立案例作为证据`,
    pending_extraction: t`片段待提取`,
    stale_revision: t`授权版本已变化`,
  };
  const reasons = [...new Set(result.issues.map((issue) => issues[issue.code]))];
  return (
    <div className="mt-3 space-y-2 text-body-sm" aria-live="polite">
      <p>{summaries[result.status]}</p>
      {result.status !== "invalid" && result.candidates.length ? (
        <ul className="divide-y divide-border">
          {result.candidates.map(({ kind, status, independentCases }, index) => (
            <li key={index} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{kinds[kind]}</span>
              <span>{states[status]}</span>
              <span className="text-muted-foreground">{t`独立案例 ${independentCases} 个`}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {reasons.length ? <p className="text-muted-foreground">{reasons.join("、")}</p> : null}
    </div>
  );
}
