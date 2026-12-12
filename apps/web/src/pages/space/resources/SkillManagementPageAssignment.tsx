import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AgentSkillAssignment,
  AgentSkillCatalogEntry,
  AssignAgentSkillInput,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  Button,
  Checkbox,
  Empty,
  EmptyTitle,
  Field,
  FieldGroup,
  FieldLabel,
  FormActions,
  Input,
  OptionSelect,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorCode, errorText } from "../../../lib/query/user-error";

export type SkillAssignment = AgentSkillAssignment;

export function hasSkillAssignment(skill: AgentSkillCatalogEntry) {
  return skill.source !== "builtin" && !skill.id.startsWith("builtin:");
}

export function assignmentChange(
  original: SkillAssignment,
  mode: SkillAssignment["mode"],
  selected: ReadonlySet<string>,
): AssignAgentSkillInput {
  return {
    skillId: original.skillId,
    expectedRevision: original.revision,
    mode,
    botIds: mode === "selected" ? [...selected] : [],
  };
}

function sameAgents(ids: readonly string[], selected: ReadonlySet<string>) {
  return ids.length === selected.size && ids.every((id) => selected.has(id));
}

export function SkillAssignmentDialog({
  suggestedAgent,
  skill,
  spaceName,
  onClose,
}: {
  suggestedAgent?: string;
  skill: AgentSkillCatalogEntry;
  spaceName: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const options = queries.agentSkills.assignment.queryOptions({ input: { skillId: skill.id } });
  const assignment = useQuery({
    ...options,
    enabled: hasSkillAssignment(skill),
    refetchOnMount: "always",
    retry: false,
  });
  const [reset, setReset] = useState(0);
  const save = useSave({
    save: async (input: AssignAgentSkillInput, rpc) => {
      const updated = await rpc.agentSkills.assign(input);
      if (
        updated.skillId !== input.skillId ||
        updated.mode !== input.mode ||
        updated.revision !== input.expectedRevision + 1 ||
        !sameAgents(updated.botIds, new Set(input.botIds))
      ) {
        throw new ClientError("CONFLICT", t`无法核实保存结果，请重新读取授权。`);
      }
      return updated;
    },
    stale: [queries.agentSkills.list.key()],
    failed: t`无法保存技能授权`,
    onSaved: (updated) => {
      const latest = queryClient.setQueryData(options.queryKey, (previous) =>
        previous?.skillId === updated.skillId && previous.revision > updated.revision
          ? previous
          : updated,
      );
      if (latest && latest.revision > updated.revision)
        toast.info(t`授权已有更新，已显示最新结果。`);
      else toast.success(t`技能授权已保存`);
      onClose();
    },
  });
  if (!hasSkillAssignment(skill)) return null;
  const current = assignment.data?.skillId === skill.id ? assignment.data : undefined;
  const invalid = assignment.isSuccess && !current;
  return (
    <OverlayDialog
      title={t`Agent 授权`}
      description={
        <>
          {skill.name}
          <span className="ms-2">{spaceName}</span>
        </>
      }
      size="md"
      closeDisabled={save.pending}
      onClose={onClose}
      testId="skill-assignment"
    >
      {assignment.error || invalid ? (
        <Notice tone="error">
          {errorText(assignment.error, t`无法核实此技能的授权，请重试。`)}
        </Notice>
      ) : null}
      {current ? (
        <AssignmentEditor
          suggestedAgent={reset === 0 ? suggestedAgent : undefined}
          key={reset}
          current={current}
          busy={save.pending || assignment.isFetching}
          disabled={assignment.isError}
          conflict={errorCode(save.error) === "CONFLICT"}
          failed={Boolean(save.error)}
          onReload={async () => {
            const fresh = await assignment.refetch();
            if (!fresh.isSuccess || fresh.data.skillId !== skill.id) return;
            save.reset();
            setReset((value) => value + 1);
          }}
          onSave={save.run}
          onClose={onClose}
        />
      ) : assignment.isPending || assignment.isFetching ? (
        <Spinner aria-label={t`正在加载授权`} />
      ) : (
        <Button variant="secondary" onClick={() => void assignment.refetch()}>
          <Trans>重试</Trans>
        </Button>
      )}
    </OverlayDialog>
  );
}

function AssignmentEditor({
  suggestedAgent,
  current,
  busy,
  disabled,
  conflict,
  failed,
  onReload,
  onSave,
  onClose,
}: {
  suggestedAgent?: string;
  current: SkillAssignment;
  busy: boolean;
  disabled: boolean;
  conflict: boolean;
  failed: boolean;
  onReload: () => void;
  onSave: (change: ReturnType<typeof assignmentChange>) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const fieldId = useId();
  const [draft, setDraft] = useState<{
    original: SkillAssignment;
    mode: SkillAssignment["mode"];
    selected: Set<string>;
  }>();
  const suggested = current.agents.find((agent) => agent.id === suggestedAgent);
  const { original, mode, selected } = draft ?? {
    original: current,
    mode: suggested ? "selected" : current.mode,
    selected: new Set(suggested ? [...current.botIds, suggested.id] : current.botIds),
  };
  const [search, setSearch] = useState("");
  const stale = conflict || original.revision !== current.revision;
  const changed =
    mode !== original.mode || (mode === "selected" && !sameAgents(original.botIds, selected));
  const locked = busy || disabled || stale;
  const agents = current.agents.filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const missing = [...selected].some((id) => !current.agents.some((agent) => agent.id === id));
  return (
    <FieldGroup>
      {suggestedAgent && !suggested ? (
        <Notice tone="warning">
          <Trans>目标 Agent 不可用，请重新选择。</Trans>
        </Notice>
      ) : null}
      {suggested && !draft && current.mode !== "selected" ? (
        <Notice tone="warning">{t`保存后仅选中的 Agent 能使用此技能，请确认 ${suggested.name} 的授权范围。`}</Notice>
      ) : null}
      <Field>
        <FieldLabel htmlFor={fieldId}>
          <Trans>使用范围</Trans>
        </FieldLabel>
        <OptionSelect
          id={fieldId}
          value={mode}
          disabled={locked}
          onValueChange={(mode) => setDraft({ original, mode, selected })}
          options={[
            { value: "inherit", label: t`继承空间权限` },
            { value: "selected", label: t`仅指定的 Agent` },
            { value: "disabled", label: t`在此空间停用` },
          ]}
        />
      </Field>
      {mode === "selected" ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Input
              value={search}
              aria-label={t`搜索 Agent`}
              placeholder={t`搜索 Agent`}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button
              variant="secondary"
              disabled={locked || !selected.size}
              onClick={() => setDraft({ original, mode, selected: new Set() })}
            >
              <Trans>全部取消</Trans>
            </Button>
          </div>
          <div className="max-h-64 space-y-3 overflow-y-auto p-1">
            {agents.map((agent, index) => (
              <Field key={agent.id} orientation="horizontal">
                <Checkbox
                  id={`${fieldId}-${index}`}
                  checked={selected.has(agent.id)}
                  disabled={locked}
                  onCheckedChange={(checked) => {
                    const next = new Set(selected);
                    if (checked) next.add(agent.id);
                    else next.delete(agent.id);
                    setDraft({ original, mode, selected: next });
                  }}
                />
                <FieldLabel htmlFor={`${fieldId}-${index}`}>{agent.name}</FieldLabel>
              </Field>
            ))}
            {!agents.length ? (
              <Empty>
                <EmptyTitle>
                  <Trans>没有匹配的 Agent</Trans>
                </EmptyTitle>
              </Empty>
            ) : null}
          </div>
          {!selected.size ? (
            <Notice tone="warning">
              <Trans>未指定任何 Agent，保存后无人可用。</Trans>
            </Notice>
          ) : missing ? (
            <Notice tone="warning">
              <Trans>部分已选 Agent 不再可见。请清空并重新选择。</Trans>
            </Notice>
          ) : null}
        </div>
      ) : null}
      {stale ? (
        <Notice tone="warning">
          <Trans>授权版本或保存结果需要核对。重新读取将替换当前选择。</Trans>
        </Notice>
      ) : null}
      <FormActions>
        {stale || failed || disabled ? (
          <Button variant="secondary" disabled={busy} onClick={onReload}>
            <Trans>重新读取</Trans>
          </Button>
        ) : null}
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          <Trans>取消</Trans>
        </Button>
        <Button
          disabled={locked || !changed || (mode === "selected" && missing)}
          onClick={() => onSave(assignmentChange(original, mode, selected))}
        >
          {busy ? <Spinner /> : null}
          <Trans>保存授权</Trans>
        </Button>
      </FormActions>
    </FieldGroup>
  );
}
