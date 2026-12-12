import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Disclosure } from "@rakazo/ui-web";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { SettingsPageHeader } from "../../../components/settings/SettingsPageHeader";
import { SettingsGroup, SettingsRow } from "../../../components/settings/SettingsRows";
import { useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";

type Coordination = RpcClient["coordination"];
export type PlanDraft = Awaited<ReturnType<Coordination["get"]>>;
type Issues = Awaited<ReturnType<Coordination["validate"]>>;
type Plan = PlanDraft["plan"];

function references(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function PlanNodes({ plan, decisions }: PlanDraft) {
  const { t } = useLingui();
  const labels = {
    ready: t`条件满足`,
    waiting: t`待确认`,
    rejected: t`未通过`,
    skipped: t`不适用`,
    accepted: t`符合要求`,
  };
  const reasons = new Map([
    ["dependencies", t`等待前置节点的结果`],
    ["unknown_condition", t`缺少判断适用条件所需的信息`],
    ["condition_false", t`不符合适用条件`],
    ["guard_failed", t`未满足限制条件`],
    ["unknown_guard", t`限制条件尚无法核实`],
    ["inputs", t`缺少必要输入`],
    ["approval", t`需要审批确认`],
    ["approval_rejected", t`审批未通过`],
    ["stale_inputs", t`前置结果已变更`],
    ["evidence", t`验收材料不符合要求`],
  ]);
  const titles = new Map(plan.nodes.map((node) => [node.key, node.title]));
  const rules = new Map(plan.rules.map((rule) => [rule.id, rule]));
  function missingLabel(key: string) {
    const fact = plan.facts.find((entry) => entry.key === key);
    if (fact) return typeof fact.question === "string" ? fact.question : fact.source;
    const parent = plan.nodes.find((node) => key.startsWith(`${node.key}.`));
    return parent?.output ?? t`待补充的业务信息`;
  }
  return (
    <SettingsGroup title={t`计划节点`}>
      {plan.nodes.map((node) => {
        const decision = decisions[node.key];
        const dependencies = new Set([...node.needs, ...(decision?.dependencies ?? [])]);
        const related = new Map<string, string>();
        if (typeof node.condition === "string") related.set(node.condition, t`适用条件`);
        for (const id of references(node.guards)) related.set(id, t`限制条件`);
        for (const id of references(node.checks)) related.set(id, t`验收规则`);
        if (decision?.ruleId && !related.has(decision.ruleId))
          related.set(decision.ruleId, t`判断依据`);
        const reason = decision && reasons.get(decision.reason);
        return (
          <SettingsRow
            key={node.key}
            label={node.title}
            description={node.role}
            control={
              <span className="text-body-sm">{decision ? labels[decision.status] : t`待核实`}</span>
            }
          >
            <div className="mt-2 space-y-1 text-body-sm">
              <p>
                <span className="mr-2 text-muted-foreground">
                  <Trans>预期产出</Trans>
                </span>{" "}
                {node.output}
              </p>
              {dependencies.size > 0 ? (
                <p>
                  <span className="mr-2 text-muted-foreground">
                    <Trans>前置节点</Trans>
                  </span>{" "}
                  {[...dependencies].map((key) => titles.get(key) ?? t`未知节点`).join("、")}
                </p>
              ) : null}
              {node.capabilities?.length ? (
                <p>
                  <span className="mr-2 text-muted-foreground">
                    <Trans>所需能力</Trans>
                  </span>{" "}
                  {node.capabilities.join("、")}
                </p>
              ) : null}
              {[...related].map(([id, label]) => {
                const rule = rules.get(id);
                return (
                  <p key={id}>
                    <span className="mr-2 text-muted-foreground">{label}</span>{" "}
                    {rule ? (
                      <>
                        {rule.description}{" "}
                        <span className="text-muted-foreground">（{rule.source}）</span>
                      </>
                    ) : (
                      t`找不到关联规则`
                    )}
                  </p>
                );
              })}
              {typeof node.approval === "string" ? (
                <p>
                  <span className="mr-2 text-muted-foreground">
                    <Trans>审批要求</Trans>
                  </span>{" "}
                  {node.approval}
                </p>
              ) : null}
              {reason ? <p className="font-medium">{reason}</p> : null}
              {decision?.missing?.length ? (
                <p>
                  <span className="mr-2 text-muted-foreground">
                    <Trans>待补充</Trans>
                  </span>{" "}
                  {decision.missing.map(missingLabel).join("、")}
                </p>
              ) : null}
              {decision?.issues?.map((issue) => (
                <p key={issue.path + issue.code}>{issue.message}</p>
              ))}
            </div>
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

function issueLocation(plan: Plan, issue: Issues[number]) {
  const index = /^nodes\[(\d+)\]/.exec(issue.path)?.[1];
  const node = index === undefined ? undefined : plan.nodes[Number(index)];
  const rule = plan.rules.find(({ id }) => id === issue.ruleId);
  return [node?.title, rule?.description, issue.message].filter(Boolean).join("。");
}

export function CoordinationReview({ draft, onBack }: { draft: PlanDraft; onBack: () => void }) {
  const { t } = useLingui();
  const { plan } = draft;
  const [issues, setIssues] = useState<Issues>();
  const validation = useSave({
    save: (_, rpc) => rpc.coordination.validate({ plan: JSON.stringify(plan) }),
    onSaved: setIssues,
  });
  return (
    <div className="space-y-5 break-words">
      <SettingsPageHeader
        title={plan.title}
        subtitle={t`计划草案第 ${draft.revision} 版`}
        onBack={onBack}
        trailing={
          <Button
            variant="secondary"
            disabled={validation.pending}
            onClick={() => {
              setIssues(undefined);
              validation.run();
            }}
          >
            {validation.pending ? t`校验中…` : t`校验计划`}
          </Button>
        }
      />
      {validation.error ? <Notice tone="error">{errorText(validation.error)}</Notice> : null}
      {issues ? (
        issues.length ? (
          <Notice tone="warning">
            {issues.map((item) => issueLocation(plan, item)).join("；")}
          </Notice>
        ) : (
          <p role="status" className="text-body-sm">
            <Trans>计划结构校验通过</Trans>
          </p>
        )
      ) : null}
      <p className="whitespace-pre-wrap text-body">{plan.summary}</p>
      {plan.questions?.length ? (
        <Notice tone="warning">
          <span className="mr-2 text-muted-foreground">
            <Trans>待确认</Trans>
          </span>{" "}
          {plan.questions.join("；")}
        </Notice>
      ) : null}
      <PlanNodes {...draft} />
      <SettingsGroup title={t`交付要求`}>
        {plan.deliverables.map((item) => (
          <SettingsRow key={item} label={item} />
        ))}
      </SettingsGroup>
      <Disclosure
        summary={t`查看业务原文、规则与假设`}
        contentClassName="mt-3 space-y-3 whitespace-pre-wrap text-body-sm"
      >
        <p>{draft.business}</p>
        {draft.rules ? <p>{draft.rules}</p> : null}
        {plan.rules.map((rule) => (
          <p key={rule.id}>
            {rule.description}（{rule.source}）
          </p>
        ))}
        {plan.facts.map((fact) => (
          <p key={fact.key}>
            <span className="mr-2 text-muted-foreground">{fact.source}</span>{" "}
            {fact.value === null ? t`待确认` : String(fact.value)}{" "}
            {typeof fact.unit === "string" ? fact.unit : null}
          </p>
        ))}
        {plan.assumptions?.map((item) => (
          <p key={item}>
            <span className="mr-2 text-muted-foreground">
              <Trans>假设</Trans>
            </span>{" "}
            {item}
          </p>
        ))}
      </Disclosure>
    </div>
  );
}
