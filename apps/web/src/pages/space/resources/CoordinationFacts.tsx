import { Trans, useLingui } from "@lingui/react/macro";
import type { CoordinationFact, CoordinationPlan } from "@rakazo/core";
import { parseCoordinationPlan, planFactAmendment } from "@rakazo/core";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import {
  Button,
  Field,
  FieldLabel,
  FormActions,
  Input,
  OptionSelect,
  Textarea,
} from "@rakazo/ui-web";
import { useId, useMemo, useState } from "react";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode } from "../../../lib/query/user-error";
import type { ExecutionProps } from "./CoordinationExecution";

type Amend = RpcClient["coordination"]["amendFacts"];
type Command = Parameters<Amend>[0];
type Receipt = Awaited<ReturnType<Amend>>["amendment"];
type Props = Pick<ExecutionProps, "draft" | "spaceName" | "refreshing" | "refresh" | "update">;
type Execution = NonNullable<Props["draft"]["execution"]> & { factVersion: number };
type Scope = Pick<Receipt, "direct" | "affected">;
function label(fact: CoordinationFact) {
  return scrubMonitoringText([fact.question ?? fact.source, fact.unit].filter(Boolean).join(" / "));
}
function unsafe(value: string) {
  return value.includes("\u0000") || scrubMonitoringText(value) !== value;
}

function Impact({
  draft,
  scope,
}: {
  draft: Props["draft"];
  scope: Scope & Partial<Pick<Receipt, "newlyReady">>;
}) {
  const { t } = useLingui();
  const names = new Map(draft.plan.nodes.map((n) => [n.key, scrubMonitoringText(n.title)]));
  function list(keys: string[]) {
    return keys.map((key) => names.get(key) ?? t`计划节点`).join("、") || t`无`;
  }
  return (
    <SettingsGroup title={t`受影响范围`}>
      <SettingsRow label={t`直接影响`} description={list(scope.direct)} />
      <SettingsRow
        label={t`受影响的后继`}
        description={list(scope.affected.filter((key) => !scope.direct.includes(key)))}
      />
      {scope.newlyReady ? (
        <SettingsRow label={t`新就绪节点`} description={list(scope.newlyReady)} />
      ) : null}
    </SettingsGroup>
  );
}

export function CoordinationFacts(props: Props) {
  const user = useQueryUserId();
  const space = useBoundSpaceId();
  const { draft } = props;
  const execution = draft.execution;
  if (
    !space ||
    !execution ||
    execution.factVersion === undefined ||
    !Number.isSafeInteger(execution.factVersion) ||
    execution.factVersion < 0
  )
    return null;
  return (
    <FactPanel
      key={JSON.stringify([user, space, draft.id, draft.revision])}
      {...props}
      execution={{ ...execution, factVersion: execution.factVersion }}
    />
  );
}

function FactPanel({ execution, ...props }: Props & { execution: Execution }) {
  const { t } = useLingui();
  const { draft } = props;
  const [receipt, setReceipt] = useState<Receipt>();
  const { revision, factVersion, phase, blocked, rootTicketId } = execution;
  const missing = draft.plan.facts.some((f) => f.value === null);
  const current = receipt?.revision === revision && receipt.factVersion === factVersion;
  if (!missing && !factVersion && !current) return null;
  const editable =
    missing && rootTicketId && !blocked && (phase === "active" || phase === "paused");
  const snapshot = JSON.stringify([
    revision,
    factVersion,
    phase,
    rootTicketId,
    execution.assignments.map((a) => a.nodeKey),
  ]);
  return (
    <div className="space-y-3 wrap-anywhere">
      <SettingsGroup title={t`计划资料`}>
        <SettingsRow
          label={t`资料版本 ${factVersion}`}
          description={t`计划版本 ${draft.revision} / 调度版本 ${revision}`}
          control={
            editable ? (
              <FactEditor key={snapshot} {...props} execution={execution} saved={setReceipt} />
            ) : null
          }
        />
      </SettingsGroup>
      {current ? (
        <div role="status" className="space-y-2 text-body-sm">
          <p>
            {receipt.changedKeys.length
              ? t`已补录 ${receipt.changedKeys.length} 项资料。就绪节点仍需满足派工条件。`
              : t`资料未变化。`}
          </p>
          <Impact draft={draft} scope={receipt} />
        </div>
      ) : null}
    </div>
  );
}

function FactEditor({
  execution,
  draft,
  spaceName,
  refreshing,
  refresh,
  update,
  saved,
}: Props & { execution: Execution; saved: (receipt: Receipt) => void }) {
  const { t } = useLingui();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(new Map<string, string>());
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<Scope>();
  const [blocked, setBlocked] = useState(false);
  const { revision, factVersion, assignments } = execution;
  const planVersion = draft.revision;
  const plan = useMemo(() => {
    try {
      return parseCoordinationPlan(draft.plan);
    } catch {
      return null;
    }
  }, [draft.plan]);
  const { fields, excluded } = useMemo(() => {
    const missing = plan?.facts.filter((f) => f.value === null) ?? [];
    if (!plan || !open || !assignments.length) return { fields: missing, excluded: [] };
    const fields: CoordinationFact[] = [];
    const excluded: CoordinationFact[] = [];
    for (const fact of missing) {
      // Assignment locks depend on which facts are read, never their values. Probe
      // the shared graph locally without adding these values to the form or request.
      const value = fact.type === "boolean" ? false : fact.type === "number" ? 0 : "—";
      try {
        planFactAmendment(
          { plan, planVersion, factVersion, state: {}, assignments },
          { planVersion, factVersion, changes: [{ key: fact.key, unit: fact.unit, value }] },
        );
        fields.push(fact);
      } catch {
        excluded.push(fact);
      }
    }
    return { fields, excluded };
  }, [plan, open, assignments, planVersion, factVersion]);
  const changes: Command["changes"] = [];
  let invalid = false;
  for (const { key, type, unit } of fields) {
    const raw = values.get(key)?.trim();
    if (!raw) continue;
    const value = type === "number" ? Number(raw) : type === "boolean" ? raw === "yes" : raw;
    if (
      unsafe(raw) ||
      (type === "number" &&
        (!Number.isFinite(value) || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)))
    )
      invalid = true;
    changes.push({ key, value, ...(unit ? { unit } : {}) });
  }
  const note = reason.trim();
  const command = useSave({
    save: async (input: Command, rpc) => {
      const { amendment, ...next } = await rpc.coordination.amendFacts(input);
      if (
        next.id !== draft.id ||
        next.revision !== planVersion ||
        amendment.planVersion !== planVersion ||
        amendment.revision !== revision + 1 ||
        amendment.factVersion !== factVersion + Number(amendment.changedKeys.length > 0) ||
        !next.execution ||
        next.execution.revision < amendment.revision ||
        next.execution.factVersion === undefined ||
        next.execution.factVersion < amendment.factVersion
      )
        throw new Error("Unexpected amendment revision");
      return { amendment, next };
    },
    onSaved: ({ amendment, next }) => {
      setOpen(false);
      setBlocked(true);
      saved(amendment);
      return update(next);
    },
    onFailed: (error) => {
      const code = errorCode(error);
      if (
        code === "CONFLICT" ||
        code === "COORDINATION_CHANGED" ||
        code === "COORDINATION_FACT_LOCKED" ||
        code === "COORDINATION_FACT_VERSION"
      ) {
        command.reset();
        clearForm();
        refresh(true);
      } else if (code === "FORBIDDEN" || code === "NOT_FOUND" || code === "UNAUTHORIZED") {
        setBlocked(true);
        clearForm();
        refresh();
      }
    },
  });
  const disabled =
    blocked ||
    refreshing ||
    command.pending ||
    invalid ||
    !note ||
    unsafe(note) ||
    note.length > 1000 ||
    !changes.length ||
    changes.length > 256;
  const [locked, setLocked] = useState(false);
  function check(plan: CoordinationPlan) {
    if (disabled) return;
    try {
      // Only the dependency graph is known locally. Readiness comes from the server receipt.
      const { direct, affected } = planFactAmendment(
        { plan, planVersion, factVersion, state: {}, assignments },
        { planVersion, factVersion, changes },
      );
      setReview({ direct, affected });
    } catch {
      setLocked(true);
    }
  }
  function submit() {
    if (disabled || !review) return;
    const prior = command.input;
    const input = {
      id: draft.id,
      revision,
      planVersion,
      factVersion,
      changes,
      reason: note,
      requestId: prior?.requestId ?? crypto.randomUUID(),
    };
    if (prior && JSON.stringify(prior) !== JSON.stringify(input))
      input.requestId = crypto.randomUUID();
    command.run(input);
  }
  function close() {
    if (command.pending) return;
    clearForm();
  }
  function clearForm() {
    setOpen(false);
    setReview(undefined);
    setValues(new Map());
    setReason("");
    setLocked(false);
  }
  function edit(key: string, value: string) {
    if (command.error) command.reset();
    setValues(new Map(values).set(key, value));
    setLocked(false);
  }
  if (!plan)
    return (
      <Notice tone="warning">
        <Trans>资料声明不完整，请刷新计划。</Trans>
      </Notice>
    );
  if (blocked)
    return (
      <span className="text-body-sm">
        <Trans>请刷新并核对计划与权限</Trans>
      </span>
    );
  return (
    <>
      <Button variant="secondary" disabled={refreshing} onClick={() => setOpen(true)}>
        <Trans>补资料</Trans>
      </Button>
      {open ? (
        <OverlayDialog
          title={review ? t`核对补录资料` : t`补资料`}
          size="md"
          onClose={close}
          closeDisabled={command.pending}
        >
          <div className="space-y-4 wrap-anywhere">
            <p className="text-body-sm text-muted-foreground">
              {scrubMonitoringText(spaceName)} / {scrubMonitoringText(plan.title)}
              <br />
              <Trans>
                计划版本 {planVersion} / 调度版本 {revision} / 资料版本 {factVersion}
              </Trans>
            </p>
            {review ? (
              <>
                <SettingsGroup title={t`本次补录`}>
                  {changes.map(({ key, value }) => (
                    <SettingsRow
                      key={key}
                      label={label(fields.find((f) => f.key === key)!)}
                      description={
                        typeof value === "boolean" ? (value ? t`是` : t`否`) : String(value)
                      }
                    />
                  ))}
                  <SettingsRow label={t`纠偏原因`} description={note} />
                </SettingsGroup>
                <Impact draft={draft} scope={review} />
                <Notice tone="warning">
                  {execution.phase === "paused"
                    ? t`调度已暂停。补录后不会启动新派工。`
                    : t`补录后，满足条件的节点可能立即派工。`}
                </Notice>
                {command.error ? (
                  <Notice tone="error">
                    <Trans>未能确认补录结果，请刷新或重试。</Trans>
                  </Notice>
                ) : null}
              </>
            ) : (
              <>
                <p className="text-body-sm">
                  <Trans>
                    只补录缺失的事实，留空的项目不变。已绑定派工或决策的资料不能补录。请勿填写密钥等敏感信息。
                  </Trans>
                </p>
                {excluded.length ? (
                  <Notice tone="warning">
                    <Trans>当前无法补录</Trans> {excluded.map(label).join("、")}
                  </Notice>
                ) : null}
                {fields.map((fact, index) => {
                  const fieldId = id + index;
                  const value = values.get(fact.key) ?? "";
                  return (
                    <Field key={fact.key}>
                      <FieldLabel htmlFor={fieldId}>{label(fact)}</FieldLabel>
                      {fact.type === "boolean" ? (
                        <OptionSelect
                          id={fieldId}
                          value={value || "skip"}
                          options={[
                            { value: "skip", label: t`暂不补录` },
                            { value: "yes", label: t`是` },
                            { value: "no", label: t`否` },
                          ]}
                          onValueChange={(v) => edit(fact.key, v === "skip" ? "" : v)}
                        />
                      ) : (
                        <Input
                          id={fieldId}
                          inputMode={fact.type === "number" ? "decimal" : "text"}
                          placeholder={fact.type === "number" ? t`填写数字` : t`填写文字`}
                          value={value}
                          onChange={(e) => edit(fact.key, e.target.value)}
                        />
                      )}
                    </Field>
                  );
                })}
                {fields.length ? (
                  <Field>
                    <FieldLabel htmlFor={id}>
                      <Trans>纠偏原因</Trans>
                    </FieldLabel>
                    <Textarea
                      required
                      id={id}
                      maxLength={1000}
                      value={reason}
                      onChange={(e) => {
                        if (command.error) command.reset();
                        setReason(e.target.value);
                      }}
                    />
                  </Field>
                ) : null}
                {invalid || unsafe(note) ? (
                  <Notice tone="warning">
                    <Trans>请检查数字格式并移除敏感信息。</Trans>
                  </Notice>
                ) : null}
                {locked ? (
                  <Notice tone="warning">
                    <Trans>
                      无法补录这组资料。请检查受影响节点是否已派工，移除相关填写项后重试。
                    </Trans>
                  </Notice>
                ) : null}
              </>
            )}
            <FormActions>
              <Button
                variant="ghost"
                disabled={command.pending}
                onClick={() => (review ? setReview(undefined) : close())}
              >
                {review ? t`返回修改` : t`取消`}
              </Button>
              {review ? (
                <Button disabled={disabled} onClick={submit}>
                  {command.pending ? t`提交中…` : command.error ? t`重试补录` : t`确认补录`}
                </Button>
              ) : (
                <Button disabled={disabled || locked} onClick={() => check(plan)}>
                  <Trans>核对影响范围</Trans>
                </Button>
              )}
            </FormActions>
          </div>
        </OverlayDialog>
      ) : null}
    </>
  );
}
