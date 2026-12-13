import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { ReworkCoordination } from "@rakazo/contracts";
import { coordinationDueBlock } from "@rakazo/core";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import {
  Button,
  Field,
  FieldLabel,
  FormActions,
  OptionSelect,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import type { ExecutionProps } from "./CoordinationExecution";

type Props = Pick<ExecutionProps, "draft" | "spaceName" | "refresh">;
type Execution = NonNullable<Props["draft"]["execution"]>;
type Assignment = Execution["assignments"][number];
type Candidate = {
  item: Assignment;
  cause: ReworkCoordination["cause"];
  title: string;
  ambiguous: boolean;
  due?: string;
};

function currentFailures(draft: Props["draft"]) {
  const latest = new Map<string, Assignment>();
  const ambiguous = new Set<string>();
  // Find the latest round before filtering outcomes. A newer success supersedes an old failure.
  for (const item of draft.execution?.assignments ?? []) {
    const prior = latest.get(item.nodeKey);
    if (!prior || prior.round < item.round) {
      latest.set(item.nodeKey, item);
      ambiguous.delete(item.nodeKey);
    } else if (prior.round === item.round) ambiguous.add(item.nodeKey);
  }
  const candidates: Candidate[] = [];
  for (const item of latest.values()) {
    const stoppedForTimeout =
      item.status === "cancelled" &&
      (item.stopped?.reason === "run_timeout" || item.stopped?.reason === "queue_timeout");
    const cause =
      item.review === "rejected" || item.review === "stale"
        ? item.review
        : (item.status === "failed" || stoppedForTimeout) && !item.review
          ? "failed"
          : null;
    if (!cause) continue;
    const node = draft.plan.nodes.find((n) => n.key === item.nodeKey);
    candidates.push({
      item,
      cause,
      title: scrubMonitoringText(node?.title ?? ""),
      due: typeof node?.due === "string" ? node.due : undefined,
      ambiguous: !node || ambiguous.has(item.nodeKey),
    });
  }
  return candidates;
}

export function CoordinationRework({ draft, spaceName, refresh }: Props) {
  const user = useQueryUserId();
  const spaceId = useBoundSpaceId();
  const execution = draft.execution;
  const candidates = currentFailures(draft);
  if (!execution || !candidates.length) return null;
  const snapshot = JSON.stringify([
    user,
    spaceId,
    draft.id,
    draft.revision,
    execution.revision,
    execution.phase,
    execution.blocked,
    execution.rootTicketId,
    execution.retryPolicy,
    execution.resourceLimits,
    candidates.map(({ item, title, ambiguous, due }) => [
      item.nodeKey,
      item.ticketId,
      item.runId,
      item.round,
      item.botId,
      item.botName,
      item.status,
      item.stopped,
      item.review,
      item.filesInvalid,
      item.evidence?.version,
      title,
      due,
      ambiguous,
    ]),
  ]);
  return (
    <ReworkPanel
      key={snapshot}
      draft={draft}
      spaceName={spaceName}
      refresh={refresh}
      execution={execution}
      candidates={candidates}
      spaceId={spaceId}
    />
  );
}

function ReworkPanel({
  draft,
  spaceName,
  refresh,
  execution,
  candidates,
  spaceId,
}: Props & {
  execution: Execution;
  candidates: Candidate[];
  spaceId: string | null | undefined;
}) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const updating =
    useIsFetching({ queryKey: queries.coordination.get.queryKey({ input: { id: draft.id } }) }) > 0;
  const policy = execution.retryPolicy;
  const deadline = Date.parse(policy?.deadline ?? "");
  const [checkedAt, setCheckedAt] = useState(Date.now);
  const expired = checkedAt >= deadline;
  const nextCheck = Math.min(
    ...[deadline, ...candidates.map(({ due }) => Date.parse(due ?? ""))].filter(
      (at) => Number.isFinite(at) && at > checkedAt,
    ),
  );
  useTimeout(
    () => setCheckedAt(Date.now()),
    !Number.isFinite(nextCheck) || expired
      ? null
      : Math.min(Math.max(0, nextCheck - Date.now()), 2_147_483_647),
    checkedAt,
  );

  const [selected, setSelected] = useState<Candidate>();
  const [done, setDone] = useState(false);
  const [conflict, setConflict] = useState(false);
  const labels = { failed: t`运行失败`, rejected: t`已退回`, stale: t`验收依据已变更` };
  const latestByNode = new Map<string, Assignment>();
  for (const assignment of execution.assignments) {
    const prior = latestByNode.get(assignment.nodeKey);
    if (!prior || prior.round < assignment.round) latestByNode.set(assignment.nodeKey, assignment);
  }
  const totalRetriesUsed = [...latestByNode.values()].reduce(
    (sum, assignment) => sum + Math.max(0, assignment.round - 1),
    0,
  );
  function refusal({ item, cause, ambiguous, due }: Candidate) {
    if (!spaceId) return t`无法确认当前空间，请重新打开计划。`;
    if (item.filesInvalid) return t`附件无法核验，请刷新调度详情。`;
    if (execution.phase !== "active") return t`调度未运行，不能发起新一轮。`;
    if (execution.blocked || !execution.rootTicketId)
      return t`主工单暂时无法派工，请核对工单状态。`;
    if (
      !policy ||
      !Number.isSafeInteger(policy.maxRetries) ||
      policy.maxRetries < 0 ||
      !Number.isFinite(deadline)
    )
      return t`缺少有效的重试策略，请人工处理。`;
    if (expired || Date.now() >= deadline) return t`已超过重试截止时间，请人工处理。`;
    const blockedByDate = coordinationDueBlock(due);
    if (blockedByDate === "due_elapsed") return t`已超过交付期限，请重新规划。`;
    if (blockedByDate === "due_unresolved") return t`交付时间不明确，请补充日期、时间和时区。`;
    // The first attempt is round one, before any retries have been used.
    if (item.round > policy.maxRetries) return t`已达到重试上限，请人工处理。`;
    const maxTotalRetries = execution.resourceLimits?.maxTotalRetries;
    if (
      typeof maxTotalRetries === "number" &&
      Number.isSafeInteger(maxTotalRetries) &&
      totalRetriesUsed >= maxTotalRetries
    )
      return t`已达到总重试预算上限，请人工处理。`;
    if (
      ambiguous ||
      !item.runId ||
      !item.botId ||
      !Number.isSafeInteger(item.round) ||
      item.round < 1 ||
      (cause !== "failed" && (item.status !== "completed" || !item.evidence)) ||
      (item.evidence && !/^[a-f0-9]{64}$/.test(item.evidence.version))
    )
      return t`当前轮次或验收依据不完整，请刷新调度详情。`;
    return null;
  }
  const bots = useQuery({
    ...queries.bots.list.queryOptions(),
    enabled: !!spaceId && !!selected && !refusal(selected),
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    retry: false,
  });
  const [target, setTarget] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<{ botId: string; name: string; reason: string }>();
  const id = useId();
  const note = reason.trim();
  const sensitive = scrubMonitoringText(note) !== note || note.includes("\u0000");
  const options = (bots.data ?? [])
    .filter(
      (bot) =>
        bot.spaceId === spaceId &&
        !bot.archivedAt &&
        (bot.id === selected?.item.botId || policy?.allowReassignment === true),
    )
    .map((bot) => ({ value: bot.id, label: scrubMonitoringText(bot.name) }));
  const chosen = options.find((option) => option.value === target);
  const reassigned = target !== selected?.item.botId;
  const changed =
    review && (!chosen || review.botId !== chosen.value || review.name !== chosen.label);
  const submit = useSave({
    save: (input: ReworkCoordination, rpc) => rpc.coordination.rework(input),
    onSaved: (next, input) => {
      setSelected(undefined);
      if (
        next.id !== input.id ||
        next.revision !== input.planVersion ||
        !next.execution ||
        next.execution.revision <= input.revision
      ) {
        setConflict(true);
        refresh(true);
        return;
      }
      setDone(true);
      toast.success(input.action === "reassign" ? t`已改派` : t`已安排返工`);
      refresh();
    },
    onFailed: (error) => {
      if (errorCode(error) === "CONFLICT" || errorCode(error) === "COORDINATION_REWORK_BLOCKED") {
        setSelected(undefined);
        setConflict(true);
        refresh(true);
      }
    },
  });
  function close() {
    setSelected(undefined);
    setTarget(null);
    setReason("");
    setReview(undefined);
    submit.reset();
  }
  const blocked = selected && refusal(selected);
  const disabled =
    !!blocked ||
    updating ||
    submit.pending ||
    done ||
    !bots.isSuccess ||
    bots.isFetching ||
    !chosen ||
    !note ||
    sensitive ||
    note.length > 1000 ||
    !!changed;
  function confirm() {
    if (disabled || !selected || !review || !chosen || refusal(selected) || review.reason !== note)
      return;
    const { item, cause } = selected;
    if (!item.runId || !item.botId || (reassigned && !policy?.allowReassignment)) return;
    const command: ReworkCoordination = {
      id: draft.id,
      revision: execution.revision,
      planVersion: draft.revision,
      nodeKey: item.nodeKey,
      round: item.round,
      runId: item.runId,
      cause,
      version: item.evidence?.version ?? null,
      action: reassigned ? "reassign" : "rework",
      botId: chosen.value,
      confirmed: true,
      reason: note,
      requestId: crypto.randomUUID(),
    };
    const prior = submit.error && submit.input;
    submit.run(prior && prior.botId === command.botId && prior.reason === note ? prior : command);
  }
  return (
    <SettingsGroup title={t`返工与改派`}>
      {candidates.map((candidate) => {
        const { item, cause, title } = candidate;
        const message = refusal(candidate);
        const causeLabel =
          item.stopped?.reason === "queue_timeout"
            ? t`排队超时已停止`
            : item.stopped?.reason === "run_timeout"
              ? t`运行超时已停止`
              : labels[cause];
        return (
          <SettingsRow
            key={item.nodeKey}
            label={title || t`计划节点`}
            description={
              <>
                {causeLabel}
                <span className="ms-3">
                  <Trans>第 {item.round} 轮</Trans>
                </span>
                {item.botName ? (
                  <span className="ms-3">{scrubMonitoringText(item.botName)}</span>
                ) : null}
                {message ? <span className="mt-1 block">{message}</span> : null}
              </>
            }
            control={
              <Button
                variant="secondary"
                disabled={!!message || done || updating || submit.pending}
                onClick={() => {
                  if (!refusal(candidate)) {
                    close();
                    setConflict(false);
                    setSelected(candidate);
                  }
                }}
              >
                {policy?.allowReassignment ? t`返工或改派` : t`安排返工`}
              </Button>
            }
          />
        );
      })}
      {conflict ? (
        <Notice tone="warning">
          <Trans>未能派工，请核对最新轮次、重试限制和 Agent 能力后再操作。</Trans>
        </Notice>
      ) : null}
      {selected ? (
        <OverlayDialog
          size="md"
          title={review ? t`核对派工` : t`安排下一轮`}
          onClose={close}
          closeDisabled={submit.pending}
        >
          <div className="space-y-4 wrap-anywhere">
            <SettingsGroup>
              <SettingsRow
                label={selected.title}
                description={
                  <>
                    {scrubMonitoringText(spaceName)} / {labels[selected.cause]}
                  </>
                }
                control={<Trans>第 {selected.item.round + 1} 轮</Trans>}
              />
              <SettingsRow
                label={t`原 Agent`}
                description={
                  selected.item.botName
                    ? scrubMonitoringText(selected.item.botName)
                    : t`原 Agent 不可用`
                }
              />
              {review ? (
                <SettingsRow
                  label={reassigned ? t`改派给` : t`返工 Agent`}
                  description={review.name}
                />
              ) : null}
              {review ? (
                <SettingsRow
                  label={t`派工原因`}
                  description={<span className="whitespace-pre-wrap">{review.reason}</span>}
                />
              ) : null}
            </SettingsGroup>
            {blocked ? (
              <Notice tone="warning">{blocked}</Notice>
            ) : bots.isError ? (
              <Notice tone="error">
                <Trans>无法读取当前空间的 Agent。</Trans>
                <Button variant="text" onClick={() => void bots.refetch()}>
                  <Trans>重试</Trans>
                </Button>
              </Notice>
            ) : bots.isPending ? (
              <Spinner aria-label={t`正在读取 Agent`} />
            ) : changed ? (
              <Notice tone="warning">
                <Trans>所选 Agent 已变化，请返回修改。</Trans>
              </Notice>
            ) : !options.length ? (
              <Notice tone="warning">
                {policy?.allowReassignment
                  ? t`当前空间没有可选的 Agent。`
                  : t`原 Agent 不可用，当前策略不允许改派。`}
              </Notice>
            ) : !review ? (
              <>
                <Field>
                  <FieldLabel htmlFor={id}>
                    {policy?.allowReassignment ? t`目标 Agent` : t`返工 Agent（仅限原 Agent）`}
                  </FieldLabel>
                  <OptionSelect
                    id={id}
                    placeholder={t`选择 Agent`}
                    value={chosen?.value ?? null}
                    options={options}
                    onValueChange={setTarget}
                    disabled={bots.isFetching}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-reason`}>
                    <Trans>派工原因</Trans>
                  </FieldLabel>
                  <Textarea
                    id={`${id}-reason`}
                    required
                    maxLength={1000}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
                {sensitive ? (
                  <Notice tone="warning">
                    <Trans>请移除敏感信息后再提交。</Trans>
                  </Notice>
                ) : null}
              </>
            ) : null}
            {!blocked && options.length ? (
              <p className="text-body-sm text-muted-foreground">
                <Trans>原因将写入工单，有权查看工单的成员可见。</Trans>
                {policy ? (
                  <span className="block">
                    <Trans>重试截止时间</Trans>{" "}
                    {i18n.date(new Date(deadline), { dateStyle: "medium", timeStyle: "medium" })}
                  </span>
                ) : null}
              </p>
            ) : null}
            {submit.error && review ? (
              <Notice tone="error">
                <Trans>派工结果未确认，请刷新状态或重试。</Trans>
              </Notice>
            ) : null}
            <FormActions>
              <Button
                variant="ghost"
                disabled={submit.pending}
                onClick={() => (review && !blocked ? setReview(undefined) : close())}
              >
                {review && !blocked ? t`返回修改` : t`取消`}
              </Button>
              {review ? (
                <Button disabled={disabled} onClick={confirm}>
                  {reassigned ? t`确认改派` : t`确认返工`}
                </Button>
              ) : (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    if (chosen && !disabled)
                      setReview({ botId: chosen.value, name: chosen.label, reason: note });
                  }}
                >
                  <Trans>核对派工</Trans>
                </Button>
              )}
            </FormActions>
          </div>
        </OverlayDialog>
      ) : null}
    </SettingsGroup>
  );
}
