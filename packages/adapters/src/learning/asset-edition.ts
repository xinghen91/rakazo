import type { LearningCandidate } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import { containsRandomToken, looksLikeCredential } from "@rakazo/core/agent-import";
import { scrubMonitoringText } from "@rakazo/logging/monitoring";
import * as z from "zod";

function unsafeEdition(): never {
  throw new ClientError(
    "BAD_REQUEST",
    "Remove private details before sharing this edition.",
    "UNSAFE_LEARNING_EDITION",
  );
}

const text = z
  .string()
  .min(1)
  .max(2000)
  .refine((value) => {
    const normalized = value.normalize("NFKC");
    return (
      !!value.trim() &&
      !looksLikeCredential(normalized) &&
      !containsRandomToken(normalized) &&
      scrubMonitoringText(normalized) === normalized &&
      !/(?:\p{Cc}|\p{Cf}|@|:\/\/|\b[\da-f]{64}\b|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\d{11,}|(?:bearer|basic)\s+\S+|(?:token|password|secret|cookie|authorization|api[-_]?key|密码|密钥|令牌|口令)\s*[:=：])/iu.test(
        normalized.replace(/[\n\r\t]/g, " "),
      )
    );
  });
const list = z.array(text).max(64);
// Explicit field order at every level. Never copy an implementation or contract reference.
const bodies = {
  skill: z.object({ inputs: list, steps: list, outputs: list, onMissing: text, tests: list }),
  agent: z.object({
    role: text,
    trigger: text,
    responsibilities: list,
    handoff: text,
    deliverables: list,
  }),
  mcp: z.object({ intent: text }),
  knowledge: z.object({ rule: text, exceptions: list }),
  experience: z.object({ situation: text, action: text, outcome: text, lesson: text }),
  memory: z.object({ agreement: text, audience: text, trigger: text, invalidation: text }),
};

/** The exact UTF-8 bytes shared by ingestion, review and the catalog digest. */
export function buildLearningEdition(candidate: LearningCandidate): string {
  const { title, kind, scope, exclusions, body, counterexamples, validFrom, validUntil } =
    candidate;
  if (!Object.hasOwn(bodies, kind)) unsafeEdition();
  const edition = z
    .object({
      title: text,
      kind: z.literal(kind),
      scope: text,
      exclusions: list,
      body: bodies[kind],
      counterexamples: z.array(z.object({ when: text, expected: text })).max(32),
      validFrom: z.iso.date().nullable(),
      validUntil: z.iso.date().nullable(),
    })
    .safeParse({ title, kind, scope, exclusions, body, counterexamples, validFrom, validUntil });
  if (!edition.success) unsafeEdition();
  const content = JSON.stringify(edition.data);
  const references = [
    candidate.topicKey,
    candidate.baseRevisionId,
    candidate.contract?.id,
    ...candidate.dependencyIds,
    ...candidate.sourceIds,
    ...candidate.conflictIds,
    ...counterexamples.flatMap((example) => example.sourceIds),
  ];
  if (
    references.some(
      (ref) =>
        ref &&
        (content.includes(JSON.stringify(ref)) || (ref.length >= 8 && content.includes(ref))),
    )
  )
    unsafeEdition();
  return content;
}
