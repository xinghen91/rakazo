import { useLingui } from "@lingui/react/macro";
import type { LearningKind } from "@rakazo/core";
import { SectionHeading } from "@rakazo/ui-web";
import { z } from "zod";

// Only the public fields of a redacted edition belong in the review. No source or contract IDs.
const text = z.string().trim().min(1);
const list = z.array(text);
const kinds = z.enum(["skill", "agent", "mcp", "knowledge", "experience", "memory"]);
const edition = z.object({
  title: text,
  kind: kinds,
  scope: text,
  exclusions: list,
  counterexamples: z.array(z.object({ when: text, expected: text })),
  body: z.record(z.string(), z.union([text, list])),
});
const fields: Record<LearningKind, string[]> = {
  skill: ["inputs", "steps", "outputs", "onMissing", "tests"],
  agent: ["role", "trigger", "responsibilities", "handoff", "deliverables"],
  mcp: ["intent"],
  knowledge: ["rule", "exceptions"],
  experience: ["situation", "action", "outcome", "lesson"],
  memory: ["agreement", "audience", "trigger", "invalidation"],
};

export function readEdition(raw: string | null, kind?: LearningKind) {
  const value = raw?.trim();
  if (!value) return null;
  if (!value.startsWith("{") && !value.startsWith("[")) return value;
  try {
    const result = edition.safeParse(JSON.parse(value));
    if (!result.success || (kind && result.data.kind !== kind)) return null;
    const body = result.data.body;
    if (fields[result.data.kind].some((field) => !(field in body))) return null;
    return result.data;
  } catch {
    return null;
  }
}

export function LearningAssetsEdition({
  content,
  kind,
}: {
  content: NonNullable<ReturnType<typeof readEdition>>;
  kind: LearningKind;
}) {
  const { t } = useLingui();
  if (typeof content === "string")
    return <p className="whitespace-pre-wrap break-words text-body-sm">{content}</p>;
  const names: Record<string, string> = {
    inputs: t`输入`,
    steps: t`步骤`,
    outputs: t`输出`,
    onMissing: t`缺失处理`,
    tests: t`测试`,
    role: t`角色`,
    trigger: t`触发条件`,
    responsibilities: t`职责`,
    handoff: t`交接`,
    deliverables: t`交付物`,
    intent: t`工具用途`,
    rule: t`规则`,
    exceptions: t`例外`,
    situation: t`情境`,
    action: t`做法`,
    outcome: t`结果`,
    lesson: t`经验`,
    agreement: t`约定`,
    audience: t`适用对象`,
    invalidation: t`失效条件`,
  };
  const rows: [string, string | string[] | undefined][] = [
    [t`适用范围`, content.scope],
    ...fields[kind].map((field): [string, string | string[] | undefined] => [
      names[field] ?? "",
      content.body[field],
    ]),
    [t`排除范围`, content.exclusions],
    [t`反例`, content.counterexamples.map(({ when, expected }) => t`${when}，预期${expected}`)],
  ];
  return (
    <dl className="mt-2 space-y-2 break-words text-body-sm">
      {rows.map(([label, value]) =>
        value?.length ? (
          <div key={label} className="grid gap-1 sm:grid-cols-[6rem_1fr]">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0">
              {typeof value === "string" ? (
                value
              ) : (
                <ol className="list-decimal ps-4">
                  {value.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ol>
              )}
            </dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

export function LearningEdition({ content }: { content: string }) {
  const { t } = useLingui();
  const data = readEdition(content);
  if (!data) return <p className="text-body-sm text-muted-foreground">{t`暂无可核验的脱敏内容`}</p>;
  if (typeof data === "string")
    return <p className="whitespace-pre-wrap break-words text-body-sm">{data}</p>;
  return (
    <div className="min-w-0">
      <SectionHeading as="h4" className="break-words">
        {data.title}
      </SectionHeading>
      <LearningAssetsEdition content={data} kind={data.kind} />
    </div>
  );
}
