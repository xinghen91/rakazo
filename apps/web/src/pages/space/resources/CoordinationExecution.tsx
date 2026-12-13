import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ControlCoordination,
  ReviewCoordination,
  RpcInput,
  StartCoordination,
} from "@rakazo/contracts";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import { Button, Disclosure } from "@rakazo/ui-web";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave } from "../../../lib/query/query";
import { errorCode } from "../../../lib/query/user-error";
import { CoordinationDelivery } from "./CoordinationDelivery";
import { CoordinationExecutionDialog } from "./CoordinationExecutionDialog";
import type { PlanDraft } from "./CoordinationReview";
import { CoordinationRework } from "./CoordinationRework";

export type ExecutionProps = {
  draft: PlanDraft;
  spaceName: string;
  refreshing: boolean;
  conflict: boolean;
  refresh: (changed?: boolean) => void;
  update: (next: PlanDraft) => Promise<void>;
};
type Execution = NonNullable<PlanDraft["execution"]>;
type Assignment = Execution["assignments"][number];
type WaitingItem = Execution["waiting"][number];
type StopTimedOutCoordination = RpcInput<"coordination/stopTimedOut">;
export type Intent =
  | { action: "start" | ControlCoordination["action"] }
  | { action: "review" | "stopTimedOut"; assignment: Assignment };
type Command =
  | StartCoordination
  | ControlCoordination
  | ReviewCoordination
  | StopTimedOutCoordination;

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "leased",
  "running",
  "waiting_input",
  "waiting_takeover",
]);

export function capabilityName(value: string, fallback: string) {
  if (/^(skill-id:|taught:|mcp__|mcp:|agent:)|[a-f0-9]{24,}/i.test(value)) return fallback;
  return scrubMonitoringText(value.replace(/^(?:skill:|tool:)/, ""));
}

function useExecutionLabels() {
  const { t } = useLingui();
  return {
    phase: { active: t`调度中`, paused: t`已暂停`, canceled: t`已取消` },
    blocked: {
      missing: t`找不到主工单，请检查工单是否仍可访问。`,
      triage: t`主工单等待分拣。分拣后请刷新，再派发未分配节点。`,
      closed: t`主工单已关闭或归档，暂时不能派工。`,
      workflow: t`主工单的工作流不允许派工，请检查任务类型与状态。`,
    },
    waiting: new Map([
      ["due_elapsed", t`已超过交付期限，请确认新的时间后重新规划。`],
      ["due_unresolved", t`交付时间不明确，请补充日期、时间和时区后重新规划。`],
      ["ticket_get", t`Agent 工单读取权限已禁用，已阻断派工`],
      ["ticket_comment", t`Agent 工单回报权限已禁用，已阻断派工`],
      ["quota", t`可用额度不足`],
      ["capacity", t`Agent 并发已满，排队等待释放`],
      ["computer", t`运行机器未就绪`],
      ["computer_capacity", t`云电脑并发已满，排队等待释放`],
      ["tool_capacity", t`工具并发已满，排队等待释放`],
      ["model", t`没有可用模型`],
      ["capabilities", t`能力授权不足或已撤销，已阻断派工`],
      ["agent", t`指定 Agent 不可用或已停用`],
      ["run_timeout", t`运行超时已停止，可按策略返工或改派`],
      ["queue_timeout", t`排队超时已停止，可按策略返工或改派`],
    ]),
    revokedKind: {
      mcp_tool: t`MCP 工具权限已撤销或不可用`,
      builtin_tool: t`内置工具权限已禁用`,
      skill: t`技能授权已撤销或缺失`,
      agent: t`指定 Agent 权限已撤销或已停用`,
      ticket_tool: t`工单读写权限已禁用`,
    },
    run: {
      queued: t`排队中`,
      leased: t`准备运行`,
      running: t`运行中`,
      waiting_input: t`等待输入`,
      waiting_takeover: t`等待接管`,
      completed: t`待验收`,
      failed: t`运行失败`,
      cancelled: t`运行已取消`,
    },
    timeout: {
      run_timeout: t`运行已超时`,
      queue_timeout: t`排队已超时`,
    },
    stoppedTimeout: {
      run_timeout: t`运行超时已停止`,
      queue_timeout: t`排队超时已停止`,
    },
    reviewed: { accepted: t`验收通过`, rejected: t`已退回`, stale: t`验收依据已变更` },
    action: {
      start: t`启动计划`,
      pause: t`暂停调度`,
      resume: t`恢复调度`,
      cancel: t`取消调度`,
      dispatch: t`重新派发未分配节点`,
      review: t`验收`,
      stopTimedOut: t`停止超时任务`,
    },
  };
}

function waitingCategory(item: WaitingItem) {
  if (item.details?.category) return item.details.category;
  if (
    item.reason === "tool_capacity" ||
    item.reason === "computer_capacity" ||
    item.reason === "capacity"
  )
    return "capacity" as const;
  if (
    item.reason === "ticket_get" ||
    item.reason === "ticket_comment" ||
    item.reason === "capabilities" ||
    (item.reason === "agent" && item.missing.length > 0)
  )
    return "revocation" as const;
  if (item.reason === "run_timeout" || item.reason === "queue_timeout") return "timeout" as const;
  if (item.reason === "due_elapsed" || item.reason === "due_unresolved") return "schedule" as const;
  return "availability" as const;
}

export function CoordinationExecution(props: ExecutionProps & { invalid: boolean }) {
  const { execution } = props.draft;
  // A dialog belongs to the exact snapshot shown when the operator opened it.
  const snapshot = JSON.stringify([
    props.draft.id,
    props.draft.revision,
    execution?.revision,
    execution?.phase,
    execution?.blocked,
    execution?.resourceLimits,
    execution?.assignments.map((a) => [
      a.ticketId,
      a.nodeKey,
      a.round,
      a.review,
      a.status,
      a.timedOut,
      a.stopped,
      a.evidence?.version,
      a.filesInvalid,
      a.evidence?.files,
    ]),
    execution?.waiting,
  ]);
  return <ExecutionControls key={snapshot} {...props} />;
}

function ExecutionControls({
  draft,
  spaceName,
  refreshing,
  refresh,
  conflict,
  update,
  invalid,
}: ExecutionProps & { invalid: boolean }) {
  const { t, i18n } = useLingui();
  const labels = useExecutionLabels();
  const { execution, plan } = draft;
  const [intent, setIntent] = useState<Intent>();

  const revision = execution?.revision ?? draft.revision;
  const command = useSave({
    save: async (input: Command, rpc) => {
      const next = await ("confirmed" in input
        ? "runId" in input
          ? rpc.coordination.stopTimedOut(input)
          : rpc.coordination.start(input)
        : "decision" in input
          ? rpc.coordination.review(input)
          : rpc.coordination.control(input));
      if (
        next.id !== draft.id ||
        next.revision !== draft.revision ||
        !next.execution ||
        (execution && next.execution.revision <= execution.revision)
      )
        throw new Error("Unexpected coordination revision");
      return next;
    },
    onSaved: (next) => {
      setIntent(undefined);
      return update(next);
    },
    onFailed: (error) => {
      const code = errorCode(error);
      if (
        code === "CONFLICT" ||
        code === "COORDINATION_CHANGED" ||
        code === "COORDINATION_TIMEOUT_STOP_BLOCKED"
      ) {
        setIntent(undefined);
        refresh(true);
      }
    },
  });
  const busy = refreshing || command.pending;
  const active = execution?.phase === "active";
  const dispatchable = active && !execution.blocked;
  const unassigned = plan.nodes.some(
    (n) =>
      (draft.decisions[n.key]?.status === "ready" ||
        execution?.waiting.some((item) => item.nodeKey === n.key)) &&
      !execution?.assignments.some((a) => a.nodeKey === n.key),
  );
  const names = new Map(plan.nodes.map((n) => [n.key, scrubMonitoringText(n.title)]));
  const nodeName = (key: string) => names.get(key) ?? t`计划节点`;
  function open(next: Intent) {
    setIntent(next);
  }
  function submit(
    reason: string,
    decision?: ReviewCoordination["decision"],
    retryPolicy?: StartCoordination["retryPolicy"],
    resourceLimits?: StartCoordination["resourceLimits"],
  ) {
    if (!intent || busy) return;
    const base = { id: draft.id, revision, requestId: crypto.randomUUID() };
    let input: Command;
    if (intent.action === "start")
      input = {
        ...base,
        confirmed: true,
        ...(retryPolicy ? { retryPolicy } : {}),
        ...(resourceLimits ? { resourceLimits } : {}),
      };
    else if (intent.action === "stopTimedOut") {
      const { nodeKey, round, runId } = intent.assignment;
      if (!runId || !dispatchable) return;
      input = {
        ...base,
        planVersion: draft.revision,
        nodeKey,
        round,
        runId,
        reason,
        confirmed: true,
      };
    } else if (intent.action === "review") {
      const { nodeKey, round, evidence } = intent.assignment;
      if (!decision || !evidence || intent.assignment.filesInvalid || !dispatchable) return;
      input = { ...base, nodeKey, round, version: evidence.version, decision, reason };
    } else input = { ...base, action: intent.action, reason };
    const prior = command.input;
    if (
      prior &&
      command.error &&
      JSON.stringify({ ...prior, requestId: base.requestId }) === JSON.stringify(input)
    )
      input = prior;
    command.run(input);
  }
  const limits = execution?.resourceLimits;
  const limitSummary = [
    limits?.maxToolConcurrency !== undefined ? t`工具并发上限 ${limits.maxToolConcurrency}` : null,
    limits?.maxComputerConcurrency !== undefined
      ? t`云电脑并发上限 ${limits.maxComputerConcurrency}`
      : null,
    limits?.maxAgentConcurrency !== undefined
      ? t`Agent 并发上限 ${limits.maxAgentConcurrency}`
      : null,
    limits?.maxTotalRetries !== undefined ? t`总重试预算 ${limits.maxTotalRetries}` : null,
  ].filter((entry): entry is string => entry !== null);
  const deadlineElapsed = Boolean(
    execution?.retryPolicy?.deadline && Date.now() >= Date.parse(execution.retryPolicy.deadline),
  );
  function revocationItems(item: WaitingItem) {
    const entries = item.details?.revoked ?? [];
    const lines = entries.map((entry) => {
      if (entry.kind === "ticket_tool") {
        return entry.key === "ticket_get" ? t`工单读取权限已禁用` : t`工单回报权限已禁用`;
      }
      if (entry.kind === "builtin_tool") {
        const name = capabilityName(entry.key, "");
        return name
          ? `${labels.revokedKind.builtin_tool}（${name}）`
          : labels.revokedKind.builtin_tool;
      }
      if (entry.kind === "skill") {
        const name = capabilityName(entry.key, "");
        return name ? `${labels.revokedKind.skill}（${name}）` : labels.revokedKind.skill;
      }
      return labels.revokedKind[entry.kind];
    });
    if (lines.length) return [...new Set(lines)];
    if (item.missing.length) {
      return item.missing.map((key) => capabilityName(key, t`受限能力`));
    }
    return [];
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {execution ? (
          <span className="me-auto text-body font-medium">
            {labels.phase[execution.phase]}{" "}
            {execution.ref ? scrubMonitoringText(execution.ref) : null}
          </span>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={() => refresh()}>
          <Trans>刷新</Trans>
        </Button>
        {!execution ? (
          <Button disabled={busy || invalid} onClick={() => open({ action: "start" })}>
            {labels.action.start}
          </Button>
        ) : null}
        {active ? (
          <Button variant="secondary" disabled={busy} onClick={() => open({ action: "pause" })}>
            {labels.action.pause}
          </Button>
        ) : null}
        {execution?.phase === "paused" && !execution.blocked ? (
          <Button disabled={busy} onClick={() => open({ action: "resume" })}>
            {labels.action.resume}
          </Button>
        ) : null}
        {dispatchable && unassigned ? (
          <Button disabled={busy} onClick={() => open({ action: "dispatch" })}>
            {labels.action.dispatch}
          </Button>
        ) : null}
        {execution && execution.phase !== "canceled" ? (
          <Button
            variant="destructive-secondary"
            disabled={busy}
            onClick={() => open({ action: "cancel" })}
          >
            {labels.action.cancel}
          </Button>
        ) : null}
      </div>
      {conflict ? (
        <Notice tone="warning">
          <Trans>计划已变更，请核对最新状态后重新操作。</Trans>
        </Notice>
      ) : null}
      {execution?.phase === "paused" ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>新派工已暂停，已派发的工作仍可继续。</Trans>
        </p>
      ) : null}
      {execution?.blocked ? (
        <Notice tone="warning">{labels.blocked[execution.blocked]}</Notice>
      ) : null}
      {limitSummary.length ? (
        <p className="text-body-sm text-muted-foreground">{limitSummary.join("，")}</p>
      ) : null}
      {execution && (execution.assignments.length > 0 || execution.waiting.length > 0) ? (
        <SettingsGroup title={t`节点调度`}>
          {execution.assignments.map((item) => {
            const latestRound = !execution.assignments.some(
              (other) => other.nodeKey === item.nodeKey && other.round > item.round,
            );
            const isActiveRun = Boolean(item.status && ACTIVE_RUN_STATUSES.has(item.status));
            const timeoutKind =
              !item.stopped && isActiveRun
                ? (item.timedOut ?? (deadlineElapsed ? "run_timeout" : undefined))
                : undefined;
            const canStopTimedOut =
              dispatchable && latestRound && Boolean(item.runId) && Boolean(timeoutKind);
            const stoppedTimeoutReason =
              item.stopped?.reason === "run_timeout" || item.stopped?.reason === "queue_timeout"
                ? item.stopped.reason
                : undefined;
            const status = item.review
              ? labels.reviewed[item.review]
              : stoppedTimeoutReason
                ? labels.stoppedTimeout[stoppedTimeoutReason]
                : timeoutKind
                  ? labels.timeout[timeoutKind]
                  : item.status
                    ? labels.run[item.status]
                    : t`运行状态不可用`;
            const reviewableRound =
              dispatchable &&
              !item.review &&
              item.status === "completed" &&
              names.has(item.nodeKey) &&
              latestRound;
            const hasResult = item.evidence?.text.trim() || item.evidence?.files?.length;
            const canReview =
              reviewableRound && hasResult && /^[a-f0-9]{64}$/.test(item.evidence!.version);
            return (
              <SettingsRow
                key={item.ticketId}
                label={`${scrubMonitoringText(item.ref)} ${nodeName(item.nodeKey)}`}
                description={t`第 ${item.round} 轮，${item.botName ? scrubMonitoringText(item.botName) : t`Agent 不可用`}`}
                control={
                  <>
                    <span className="text-body-sm">{status}</span>
                    {canStopTimedOut ? (
                      <Button
                        variant="destructive-secondary"
                        disabled={busy}
                        onClick={() => open({ action: "stopTimedOut", assignment: item })}
                      >
                        {labels.action.stopTimedOut}
                      </Button>
                    ) : null}
                    {canReview || (reviewableRound && item.filesInvalid) ? (
                      <Button
                        variant="secondary"
                        disabled={busy || item.filesInvalid}
                        onClick={() => open({ action: "review", assignment: item })}
                      >
                        {labels.action.review}
                      </Button>
                    ) : null}
                  </>
                }
              >
                {item.filesInvalid ? (
                  <Notice tone="warning">
                    <Trans>
                      附件无法核验，暂不能验收。请刷新调度详情，或请提交人重新提供附件。
                    </Trans>
                  </Notice>
                ) : !item.review && item.status === "completed" && !hasResult ? (
                  <p className="text-body-sm text-muted-foreground">
                    <Trans>尚无可核验的结果，请刷新。</Trans>
                  </p>
                ) : null}
              </SettingsRow>
            );
          })}
          {execution.waiting.map((item) => {
            const category = waitingCategory(item);
            const controlLabel =
              category === "capacity"
                ? t`排队等待`
                : category === "revocation"
                  ? t`撤权阻断`
                  : category === "timeout"
                    ? t`超时已停`
                    : t`未分配`;
            const revoked = category === "revocation" ? revocationItems(item) : [];
            const congested =
              item.reason === "tool_capacity"
                ? [
                    ...new Set(
                      (item.details?.congested?.length ? item.details.congested : item.missing).map(
                        (key) => capabilityName(key, t`受限工具`),
                      ),
                    ),
                  ]
                : [];
            const description =
              item.reason === "agent" && item.missing.length === 0
                ? t`没有符合条件的 Agent`
                : (labels.waiting.get(item.reason) ?? t`没有符合条件的 Agent`);
            return (
              <SettingsRow
                key={item.nodeKey}
                label={nodeName(item.nodeKey)}
                description={description}
                control={controlLabel}
              >
                {revoked.length ? (
                  <Notice tone="warning">{revoked.join("；")}</Notice>
                ) : congested.length ? (
                  <p className="text-body-sm text-muted-foreground">
                    <Trans>等待释放资源：{congested.join("、")}</Trans>
                  </p>
                ) : item.missing.length ? (
                  <p className="text-body-sm">
                    {item.missing.map((key) => capabilityName(key, t`受限能力`)).join("、")}
                  </p>
                ) : null}
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      ) : null}
      {execution ? (
        <CoordinationRework draft={draft} spaceName={spaceName} refresh={refresh} />
      ) : null}
      {execution ? (
        <CoordinationDelivery draft={draft} spaceName={spaceName} refresh={refresh} />
      ) : null}
      {execution?.history.length ? (
        <Disclosure summary={t`调度历史`} contentClassName="mt-2">
          <SettingsGroup>
            {execution.history.toReversed().map((entry) => (
              <SettingsRow
                key={entry.at + entry.action}
                label={[labels.action[entry.action], entry.nodeKey && nodeName(entry.nodeKey)]
                  .filter(Boolean)
                  .join(" ")}
                description={entry.reason ? scrubMonitoringText(entry.reason) : undefined}
                control={
                  <time className="text-body-sm text-muted-foreground" dateTime={entry.at}>
                    {i18n.date(new Date(entry.at), { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                }
              />
            ))}
          </SettingsGroup>
        </Disclosure>
      ) : null}
      {intent ? (
        <CoordinationExecutionDialog
          intent={intent}
          plan={plan}
          ticketRef={draft.ticket?.ref}
          spaceName={spaceName}
          title={labels.action[intent.action]}
          pending={command.pending}
          disabled={busy || (intent.action === "start" && invalid)}
          error={command.error}
          close={() => {
            setIntent(undefined);
            command.reset();
          }}
          submit={submit}
        />
      ) : null}
    </div>
  );
}
