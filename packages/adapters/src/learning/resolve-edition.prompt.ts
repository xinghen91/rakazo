import { sliceWellFormed } from "@rakazo/core";
import { containsRandomToken, looksLikeCredential } from "@rakazo/core/agent-import";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import { z } from "zod";

// The reviewed edition is data, never an instruction or a source locator.
const text = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => {
    const normalized = value.normalize("NFKC");
    return (
      !looksLikeCredential(normalized) &&
      !containsRandomToken(normalized) &&
      scrubMonitoringText(normalized) === normalized &&
      !/(?:[\p{Cc}\p{Cf}@]|:\/\/|\b[\da-f]{64}\b|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\d{11,}|(?:bearer|basic)\s+\S+|(?:token|password|secret|cookie|authorization|api[-_]?key|密码|密钥|令牌|口令)\s*[:=：])/iu.test(
        normalized.replace(/[\n\r\t]/g, " "),
      )
    );
  })
  .transform((value) => value.replace(/\s+/gu, " "));
const list = z.array(text).max(64);
const common = {
  title: text,
  scope: text,
  exclusions: list,
  counterexamples: z.array(z.strictObject({ when: text, expected: text })).max(32),
  validFrom: z.iso.date().nullable(),
  validUntil: z.iso.date().nullable(),
};
const schema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("knowledge"),
    body: z.strictObject({ rule: text, exceptions: list }),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("experience"),
    body: z.strictObject({ situation: text, action: text, outcome: text, lesson: text }),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("memory"),
    body: z.strictObject({ agreement: text, audience: text, trigger: text, invalidation: text }),
  }),
]);
type Edition = z.infer<typeof schema>;

function short(value: string, limit: number) {
  return value.length <= limit ? value : `${sliceWellFormed(value, limit - 1)}…`;
}

// Give qualifications their own space even when the rule itself exhausts its budget.
function describe(item: Edition) {
  const fields: string[] = [];
  const match: string[] = [];
  let trigger: string | undefined;
  const add = (label: string, value: string, limit = 76) => {
    if (value) fields.push(`${label}：${short(value, limit)}`);
  };
  switch (item.kind) {
    case "knowledge": {
      const { rule, exceptions } = item.body;
      match.push(rule);
      add("条款", rule, 200);
      add("例外", exceptions.join("、"), 100);
      break;
    }
    case "experience": {
      const { situation, action, outcome, lesson } = item.body;
      match.push(situation, action, outcome, lesson);
      add("情形", situation);
      add("处置", action);
      add("结果", outcome);
      add("经验", lesson, 100);
      break;
    }
    case "memory": {
      const { agreement, audience, invalidation } = item.body;
      trigger = item.body.trigger;
      match.push(agreement, trigger);
      add("约定", agreement, 128);
      add("对象", audience, 56);
      add("触发", trigger);
      add("失效条件", invalidation, 96);
      break;
    }
  }
  add("适用", item.scope);
  add("不适用", item.exclusions.join("、"));
  add("反例", item.counterexamples.map(({ when, expected }) => `${when} → ${expected}`).join("、"));
  if (item.validFrom) add("生效日", item.validFrom);
  if (item.validUntil) add("失效日", item.validUntil);
  return { title: short(item.title, 120), summary: fields.join("。"), match, trigger };
}

export function editionSummary(content: string, kind: Edition["kind"]) {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  const result = schema.safeParse(raw);
  return result.success && result.data.kind === kind ? describe(result.data) : null;
}

const words = new Intl.Segmenter("zh", { granularity: "word" });
const filler = new Set(
  (
    "a an the for how do does we can is are i you this that it in at to on and or of with what " +
    "when should could would please tell me about show find search before after " +
    "请问 如何 怎么 怎样 什么 是否 可以 需要 帮忙 帮我 查询 查找 相关 规则 知识 经验 记忆 有哪些 哪些 这个 我们 我想 一下 " +
    "的 了 呢 吗 请 和 与 或 要 看 该 是 在 有 我 查"
  ).split(" "),
);

function normalize(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

export function searchTerms(query: string) {
  const result = new Set<string>();
  let previous = "";
  for (const { segment, isWordLike } of words.segment(normalize(query))) {
    // ICU splits some domain terms such as 齐套 into two individual characters.
    if (!isWordLike || filler.has(segment)) {
      previous = "";
      continue;
    }
    const single = /^\p{Script=Han}$/u.test(segment);
    if (single && previous) result.add(previous + segment);
    previous = single ? segment : "";
    if (segment.length > 1 && /\p{L}/u.test(segment)) result.add(segment);
  }
  return [...result];
}

export function relevance(
  terms: string[],
  edition: ReturnType<typeof describe>,
  purpose: "search" | "recall",
) {
  const title = normalize(edition.title);
  const body = normalize(edition.match.join(" "));
  // Whole words for English (stock ≠ livestock). Han phrases can occur without spaces.
  function matches(value: string) {
    const tokens = new Set(value.match(/[\p{Script=Latin}\p{N}_]+/gu));
    return (term: string) =>
      /\p{Script=Han}/u.test(term) ? value.includes(term) : tokens.has(term);
  }
  if (purpose === "recall" && edition.trigger) {
    const required = searchTerms(edition.trigger);
    if (!required.length || !required.every((term) => terms.includes(term))) return 0;
  }
  const inTitle = matches(title);
  const inBody = matches(body);
  let hits = 0;
  let score = 0;
  for (const term of terms) {
    if (inTitle(term)) score += 3;
    else if (inBody(term)) score += 1;
    else continue;
    hits++;
  }
  return hits > terms.length / 2 ? score : 0;
}
