import { Trans, useLingui } from "@lingui/react/macro";
import type { ReviewCoordination, StartCoordination } from "@rakazo/contracts";
import { formatFileSize } from "@rakazo/core";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import { Button, Checkbox, Field, FieldLabel, FormActions, Input, Textarea } from "@rakazo/ui-web";
import { useEffect, useId, useRef, useState } from "react";
import { MarkdownContent } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { downloadVerifiedArtifact } from "../../../lib/pages/artifact-open";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import type { Intent } from "./CoordinationExecution";
import type { PlanDraft } from "./CoordinationReview";

export function CoordinationExecutionDialog({
  intent,
  plan,
  ticketRef,
  spaceName,
  title,
  pending,
  disabled,
  error,
  close,
  submit,
}: {
  intent: Intent;
  plan: PlanDraft["plan"];
  ticketRef?: string;
  spaceName: string;
  title: string;
  pending: boolean;
  disabled: boolean;
  error: Error | null;
  close: () => void;
  submit: (
    reason: string,
    decision?: ReviewCoordination["decision"],
    retryPolicy?: StartCoordination["retryPolicy"],
    resourceLimits?: StartCoordination["resourceLimits"],
  ) => void;
}) {
  const { t, i18n } = useLingui();
  const id = useId();
  const [reason, setReason] = useState("");
  const { action } = intent;
  const [retry, setRetry] = useState(false);
  const [limit, setLimit] = useState("");
  const [budget, setBudget] = useState("");
  const [allowReassignment, setAllowReassignment] = useState(false);
  const [configureLimits, setConfigureLimits] = useState(false);
  const [toolCap, setToolCap] = useState("");
  const [computerCap, setComputerCap] = useState("");
  const [totalRetryCap, setTotalRetryCap] = useState("");
  const policy =
    action === "start" && retry
      ? { maxRetries: Number(limit), minutes: Number(budget), allowReassignment }
      : undefined;
  const invalidPolicy =
    policy &&
    (!Number.isSafeInteger(policy.maxRetries) ||
      policy.maxRetries < 1 ||
      policy.maxRetries > 100 ||
      !Number.isSafeInteger(policy.minutes) ||
      policy.minutes < 1 ||
      policy.minutes > 525600);
  const parsedLimits =
    action === "start" && configureLimits
      ? {
          ...(toolCap.trim() ? { maxToolConcurrency: Number(toolCap) } : {}),
          ...(computerCap.trim() ? { maxComputerConcurrency: Number(computerCap) } : {}),
          ...(totalRetryCap.trim() ? { maxTotalRetries: Number(totalRetryCap) } : {}),
        }
      : undefined;
  const resourceLimits =
    parsedLimits && Object.keys(parsedLimits).length > 0 ? parsedLimits : undefined;
  const invalidLimits = Boolean(
    parsedLimits &&
      ((parsedLimits.maxToolConcurrency !== undefined &&
        (!Number.isSafeInteger(parsedLimits.maxToolConcurrency) ||
          parsedLimits.maxToolConcurrency < 1 ||
          parsedLimits.maxToolConcurrency > 1000)) ||
        (parsedLimits.maxComputerConcurrency !== undefined &&
          (!Number.isSafeInteger(parsedLimits.maxComputerConcurrency) ||
            parsedLimits.maxComputerConcurrency < 1 ||
            parsedLimits.maxComputerConcurrency > 1000)) ||
        (parsedLimits.maxTotalRetries !== undefined &&
          (!Number.isSafeInteger(parsedLimits.maxTotalRetries) ||
            parsedLimits.maxTotalRetries < 0 ||
            parsedLimits.maxTotalRetries > 1000))),
  );
  const assignment = intent.action === "review" ? intent.assignment : undefined;
  const stopTarget = intent.action === "stopTimedOut" ? intent.assignment : undefined;
  const spaceId = useBoundSpaceId();
  const files = assignment?.evidence?.files ?? [];
  const [downloading, setDownloading] = useState<string>();
  const [failed, setFailed] = useState(new Set<string>());
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => () => transfer.current?.abort(), []);
  async function download(file: (typeof files)[number]) {
    if (transfer.current || disabled || !spaceId || assignment?.filesInvalid) return;
    const controller = new AbortController();
    transfer.current = controller;
    setDownloading(file.artifactId);
    let verified = false;
    try {
      verified = await downloadVerifiedArtifact(spaceId, file, controller.signal);
    } catch {
      // Network and storage errors may include internal paths. Only show a local retry prompt.
      verified = false;
    } finally {
      transfer.current = null;
      if (!controller.signal.aborted) {
        setDownloading(undefined);
        setFailed((prior) => {
          const next = new Set(prior);
          if (verified) next.delete(file.artifactId);
          else next.add(file.artifactId);
          return next;
        });
      }
    }
  }
  const unavailable = assignment?.filesInvalid || (files.length > 0 && !spaceId);
  // A file-only report can include the full checksums in its fallback text.
  const report = files.reduce(
    (text, file) => text.replaceAll(file.sha256, "…"),
    assignment?.evidence?.text ?? "",
  );
  const node = plan.nodes.find((n) => n.key === (assignment?.nodeKey ?? stopTarget?.nodeKey));
  const checks = plan.rules.filter(
    (rule) => Array.isArray(node?.checks) && node.checks.includes(rule.id),
  );
  const criteria = Array.isArray(node?.criteria)
    ? node.criteria.filter((value): value is string => typeof value === "string")
    : [];
  const description = {
    start: ticketRef
      ? t`将沿用空间“${spaceName}”的工单 ${ticketRef}，待分拣时不会派工。子工单会向有权查看的成员展示节点要求、必要输入、相关规则和前置依赖。请确认这些内容可以共享。`
      : t`将在空间“${spaceName}”的共享看板创建主工单，并为符合条件的节点派工。子工单会向有权查看的成员展示节点要求、必要输入、相关规则和前置依赖。请确认这些内容可以共享。`,
    pause: t`暂停后不再启动新派工，已派发的工作不会被强制停止。`,
    resume: t`恢复后将重新检查可用资源，并为符合条件的未分配节点派工。`,
    cancel: t`取消后不再派工，仅终止尚未开始的排队运行。已开始的工作不会被强制停止，取消后不能恢复调度。`,
    dispatch: t`重新匹配满足条件的未分配节点，已派发的节点不会重复派工。`,
    review: t`通过验收会放行满足条件的后继节点。退回后该结果不能作为后继输入。`,
    stopTimedOut: t`该任务已超过运行或排队时限。确认停止后将取消当前运行并释放占位，之后可按重试策略返工或改派。`,
  };
  const confirm = {
    start: t`确认启动`,
    pause: t`确认暂停`,
    resume: t`确认恢复`,
    cancel: t`确认取消调度`,
    dispatch: t`确认重新派发`,
    stopTimedOut: t`确认停止超时任务`,
  };
  const note = reason.trim();
  const sensitive = scrubMonitoringText(note) !== note;
  const locked =
    invalidPolicy ||
    invalidLimits ||
    disabled ||
    unavailable ||
    !!downloading ||
    failed.size > 0 ||
    (action !== "start" && (!note || sensitive));
  return (
    <OverlayDialog size="lg" onClose={close} closeDisabled={pending} title={title}>
      <div className="space-y-4 break-words">
        <p className="text-body">{scrubMonitoringText(description[action])}</p>
        {stopTarget ? (
          <SettingsGroup>
            <SettingsRow
              label={`${scrubMonitoringText(stopTarget.ref)} ${node ? scrubMonitoringText(node.title) : t`计划节点`}`}
              description={t`第 ${stopTarget.round} 轮，${stopTarget.botName ? scrubMonitoringText(stopTarget.botName) : t`Agent 不可用`}`}
            />
          </SettingsGroup>
        ) : null}
        {assignment && node ? (
          <>
            <SettingsGroup
              title={`${scrubMonitoringText(assignment.ref)} ${scrubMonitoringText(node.title)}`}
            >
              <SettingsRow label={t`预期产出`} description={scrubMonitoringText(node.output)} />
              {criteria.map((item) => (
                <SettingsRow
                  key={item}
                  label={t`验收要求`}
                  description={scrubMonitoringText(item)}
                />
              ))}
              {checks.map((rule) => (
                <SettingsRow
                  key={rule.id}
                  label={scrubMonitoringText(rule.description)}
                  description={scrubMonitoringText(rule.source)}
                />
              ))}
            </SettingsGroup>
            {report.trim() ? (
              <SettingsGroup title={t`结果原文`}>
                <div className="max-h-72 overflow-auto px-4 py-3">
                  <MarkdownContent text={scrubMonitoringText(report)} />
                </div>
              </SettingsGroup>
            ) : null}
            {unavailable ? (
              <Notice tone="warning">
                <Trans>附件无法核验，请返回并刷新调度详情。</Trans>
              </Notice>
            ) : files.length ? (
              <SettingsGroup title={t`已核验附件`}>
                {files.map((file) => (
                  <SettingsRow
                    key={file.artifactId}
                    label={<span className="wrap-anywhere">{scrubMonitoringText(file.name)}</span>}
                    description={
                      <>
                        <Trans>版本</Trans> {file.fileVersion}
                        <span className="ms-3">{formatFileSize(file.size, i18n.locale)}</span>
                      </>
                    }
                    control={
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={disabled || !!downloading}
                        onClick={() => void download(file)}
                      >
                        {downloading === file.artifactId
                          ? t`正在核验`
                          : failed.has(file.artifactId)
                            ? t`重新下载`
                            : t`下载`}
                      </Button>
                    }
                  >
                    {failed.has(file.artifactId) ? (
                      <Notice tone="error">
                        <Trans>未能核验文件，已停止下载和验收。请重试或返回刷新调度详情。</Trans>
                      </Notice>
                    ) : null}
                  </SettingsRow>
                ))}
              </SettingsGroup>
            ) : null}
          </>
        ) : !stopTarget ? (
          <p className="font-medium">{scrubMonitoringText(plan.title)}</p>
        ) : null}
        {action === "start" ? (
          <div className="space-y-3">
            <FieldLabel>
              <Checkbox
                checked={retry}
                disabled={pending}
                onCheckedChange={(value) => setRetry(value === true)}
              />
              <Trans>允许手动返工</Trans>
            </FieldLabel>
            {retry ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${id}-limit`}>
                      <Trans>每个节点最多重试次数</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-limit`}
                      name="maxRetries"
                      disabled={pending}
                      type="number"
                      min={1}
                      max={100}
                      value={limit}
                      onChange={(event) => setLimit(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-minutes`}>
                      <Trans>从启动起允许重试的分钟数</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-minutes`}
                      name="minutes"
                      disabled={pending}
                      type="number"
                      min={1}
                      max={525600}
                      value={budget}
                      onChange={(event) => setBudget(event.target.value)}
                    />
                  </Field>
                </div>
                <FieldLabel>
                  <Checkbox
                    checked={allowReassignment}
                    disabled={pending}
                    onCheckedChange={(value) => setAllowReassignment(value === true)}
                  />
                  <Trans>允许改派给其他 Agent</Trans>
                </FieldLabel>
                {invalidPolicy ? (
                  <Notice tone="warning">
                    <Trans>请填写 1 至 100 次和 1 至 525600 分钟的整数。改派也占用一次重试。</Trans>
                  </Notice>
                ) : null}
              </>
            ) : (
              <p className="text-body-sm text-muted-foreground">
                <Trans>未配置重试策略。启动后不能在调度台重试或改派。</Trans>
              </p>
            )}
            <FieldLabel>
              <Checkbox
                checked={configureLimits}
                disabled={pending}
                onCheckedChange={(value) => setConfigureLimits(value === true)}
              />
              <Trans>配置资源并发与总重试预算</Trans>
            </FieldLabel>
            {configureLimits ? (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor={`${id}-tool-cap`}>
                      <Trans>工具并发上限</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-tool-cap`}
                      name="maxToolConcurrency"
                      disabled={pending}
                      type="number"
                      min={1}
                      max={1000}
                      value={toolCap}
                      onChange={(event) => setToolCap(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-computer-cap`}>
                      <Trans>云电脑并发上限</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-computer-cap`}
                      name="maxComputerConcurrency"
                      disabled={pending}
                      type="number"
                      min={1}
                      max={1000}
                      value={computerCap}
                      onChange={(event) => setComputerCap(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-total-retries`}>
                      <Trans>总重试预算</Trans>
                    </FieldLabel>
                    <Input
                      id={`${id}-total-retries`}
                      name="maxTotalRetries"
                      disabled={pending}
                      type="number"
                      min={0}
                      max={1000}
                      value={totalRetryCap}
                      onChange={(event) => setTotalRetryCap(event.target.value)}
                    />
                  </Field>
                </div>
                {invalidLimits ? (
                  <Notice tone="warning">
                    <Trans>并发上限需为 1 至 1000 的整数，总重试预算需为 0 至 1000 的整数。</Trans>
                  </Notice>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {action !== "start" ? (
          <Field>
            <FieldLabel htmlFor={id}>
              {assignment ? t`验收意见` : stopTarget ? t`停止原因` : t`操作原因`}
            </FieldLabel>
            <Textarea
              id={id}
              name="reason"
              required
              maxLength={1000}
              disabled={pending}
              value={reason}
              placeholder={t`请填写原因，内容将记入调度历史。`}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        ) : null}
        {sensitive ? (
          <Notice tone="warning">
            <Trans>请移除敏感信息后再提交。</Trans>
          </Notice>
        ) : null}
        {error ? (
          <Notice tone="error">
            {errorCode(error) === "UNPROCESSABLE_CONTENT"
              ? t`结果未满足验收要求，请核对原文或退回。`
              : t`操作未确认，请重试或返回刷新状态。`}
          </Notice>
        ) : null}
        <FormActions>
          <Button variant="ghost" disabled={pending} onClick={close}>
            <Trans>返回</Trans>
          </Button>
          {action === "review" ? (
            <>
              <Button
                variant="destructive-secondary"
                disabled={locked}
                onClick={() => submit(note, "rejected")}
              >
                <Trans>退回</Trans>
              </Button>
              <Button disabled={locked} onClick={() => submit(note, "accepted")}>
                <Trans>通过验收</Trans>
              </Button>
            </>
          ) : (
            <Button
              variant={action === "cancel" || action === "stopTimedOut" ? "destructive" : "default"}
              disabled={locked}
              onClick={() => submit(note, undefined, policy, resourceLimits)}
            >
              {confirm[action]}
            </Button>
          )}
        </FormActions>
      </div>
    </OverlayDialog>
  );
}
