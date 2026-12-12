import { isText } from "./contract.js";
import { evaluateCoordinationPlan } from "./evaluate.js";
import type { CoordinationPlan, CoordinationState, CoordinationValue } from "./types.js";

// A projection of inspectArtifactEvidence. No storage handles, message bodies or free-form summaries.
type FileEvidence = {
  ref: string;
  name: string;
  version: string;
  fileVersion: number;
  sha256: string;
  size: number;
};

type Output = {
  runId: string;
  message?: { ref: string; version: string };
  files: readonly FileEvidence[] | null;
};

type Source = Output & { nodeKey: string; round: number };
type Choice = { key: string; nodeKey: string; ref: string };
type Confirmation = {
  digest: string;
  decision: "confirmed" | "rejected";
  reviewerId: string;
  reason: string;
  choices: readonly Choice[];
};
type Receipt = {
  rootTicketId: string;
  planVersion: number;
  deliveryVersion: number;
  publicationKey: string;
};

/** Verified server state only. Authorization of the human decision belongs to the caller. */
export type CoordinationDeliveryInput = {
  plan: CoordinationPlan;
  state: CoordinationState;
  rootTicketId: string;
  planVersion: number;
  /** Starts at one. Only an explicit reopen advances this number. */
  deliveryVersion: number;
  previous?: Receipt;
  sources: readonly Source[];
  requireConfirmation?: boolean;
  confirmation?: Confirmation;
};

const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hashPattern = /^[a-f0-9]{64}$/;

// Only canonical projections constructed here are hashed. Keep the core browser-compatible.
async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function project({ message, files, runId }: Output) {
  if (!isText(runId)) return null;
  if (!files || (!message && !files.length)) return null;
  if (
    message &&
    (!/^(message|comment):[\w-]+$/.test(message.ref) || !hashPattern.test(message.version))
  )
    return null;
  const seen = new Set<string>();
  const details = [];
  for (const { ref, name, version, fileVersion, sha256, size } of files) {
    if (
      !/^artifact:[\w-]+$/.test(ref) ||
      seen.has(ref) ||
      !isText(name) ||
      !hashPattern.test(version) ||
      !hashPattern.test(sha256) ||
      !positive(fileVersion) ||
      !positive(size)
    )
      return null;
    seen.add(ref);
    details.push({ ref, name, version, fileVersion, sha256, size });
  }
  details.sort((a, b) => compare(a.ref, b.ref));
  return {
    runId,
    message: message ? { ref: message.ref, version: message.version } : null,
    files: details,
  };
}

async function outputVersion(output: NonNullable<ReturnType<typeof project>>) {
  if (!output.files.length) return output.message!.version;
  // Preserve the review digest already stored by inspectAssignments. Each file version
  // includes its immutable identifiers, display metadata and verified content hash.
  return digest([
    output.runId,
    output.message?.version ?? null,
    output.files.map((item) => item.version),
  ]);
}

/** Pin the exact set at review time. No files preserves existing message/comment versions. */
export async function coordinationOutputVersion(output: Output): Promise<string | null> {
  const safe = project(output);
  return safe && outputVersion(safe);
}

type Contribution = {
  nodeKey: string;
  ref: string;
  authorId: string;
  value: CoordinationValue;
  unit: string | null;
};

type Conflict = { key: string; alternatives: Contribution[] };

function collect(sources: readonly Accepted[]) {
  const groups = new Map<string, Contribution[]>();
  function add(key: string, item: Contribution) {
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  for (const { nodeKey, authorId, fields, files, ref } of sources) {
    for (const { key, value, unit } of fields)
      add(`field:${key}`, { nodeKey, authorId, ref, value, unit });
    for (const file of files)
      add(`file:${file.name.normalize("NFC").trim().toLowerCase()}`, {
        nodeKey,
        authorId,
        ref: file.ref,
        value: file.sha256,
        unit: null,
      });
  }
  const conflicts: Conflict[] = [];
  const merged = [];
  for (const [key, alternatives] of groups) {
    const first = alternatives[0]!;
    if (alternatives.some((entry) => entry.value !== first.value || entry.unit !== first.unit))
      conflicts.push({ key, alternatives });
    else merged.push({ key, ...first });
  }
  return { merged, conflicts };
}

function confirm(conflicts: Conflict[], expected: string, decision: Confirmation) {
  if (
    decision.digest !== expected ||
    decision.decision !== "confirmed" ||
    !isText(decision.reviewerId) ||
    !isText(decision.reason) ||
    !Array.isArray(decision.choices) ||
    decision.choices.length !== conflicts.length
  )
    return null;
  const selected = [];
  const choices = new Map(decision.choices.map((choice) => [choice.key, choice]));
  for (const { key, alternatives } of conflicts) {
    const choice = choices.get(key);
    const item = alternatives.find(
      (entry) => entry.nodeKey === choice?.nodeKey && entry.ref === choice.ref,
    );
    if (!item) return null;
    selected.push({ key, ...item });
  }
  return {
    reviewerId: decision.reviewerId.trim(),
    reason: decision.reason.trim(),
    selected,
  };
}

type Accepted = {
  nodeKey: string;
  output: string;
  runId: string;
  round: number;
  authorId: string;
  reviewerId: string;
  approval: string | null;
  inputVersions: [string, string][];
  ref: string;
  version: string;
  files: FileEvidence[];
  fields: { key: string; value: CoordinationValue; unit: string | null }[];
};

async function inspect(input: CoordinationDeliveryInput) {
  const { plan, state, sources } = input;
  // Missing predecessor pins must not silently opt a reviewed result out of stale-input checks.
  const nodes = Object.fromEntries(
    Object.entries(state.nodes ?? {}).map(([key, node]) => [
      key,
      node.status === "accepted" ? { ...node, inputVersions: node.inputVersions ?? {} } : node,
    ]),
  );
  const evaluation = evaluateCoordinationPlan(plan, { ...state, nodes });
  const checklist = [];
  const accepted: Accepted[] = [];
  const usedRuns = new Set<string>();
  let complete = evaluation.complete;
  for (const node of plan.nodes) {
    const nodeKey = node.key;
    const { status, reason } = evaluation.decisions[nodeKey]!;
    if (status !== "accepted") {
      checklist.push({ nodeKey, status, reason });
      continue;
    }
    const current = nodes[nodeKey]!;
    const evidence = current.evidence;
    const matches = sources.filter((source) => source.nodeKey === nodeKey);
    const source = matches.length === 1 ? matches[0] : undefined;
    const output = source && project(source);
    if (
      !source ||
      !output ||
      !positive(source.round) ||
      !isText(source.runId) ||
      usedRuns.has(source.runId) ||
      !evidence ||
      !isText(evidence.authorId) ||
      !evidence.review ||
      current.expectedVersion !== evidence.version ||
      evidence.ref !== (output.message?.ref ?? output.files[0]?.ref) ||
      evidence.version !== (await outputVersion(output))
    ) {
      complete = false;
      checklist.push({ nodeKey, status: "rejected", reason: "unverified_source" });
      continue;
    }
    usedRuns.add(source.runId);
    accepted.push({
      nodeKey,
      output: node.output,
      runId: source.runId,
      round: source.round,
      authorId: evidence.authorId,
      reviewerId: evidence.review.reviewerId,
      approval: node.approval ?? null,
      inputVersions: Object.entries(current.inputVersions ?? {}).sort(([a], [b]) => compare(a, b)),
      ref: evidence.ref,
      version: evidence.version,
      files: output.files,
      fields: (node.fields ?? [])
        .map(({ key, unit }) => ({
          key,
          unit: unit ?? null,
          value: evidence.fields![key]!,
        }))
        .sort((a, b) => compare(a.key, b.key)),
    });
    checklist.push({ nodeKey, status, reason });
  }
  accepted.sort((a, b) => compare(a.nodeKey, b.nodeKey));
  return { complete, checklist, sources: accepted };
}

/**
 * Computes an internal delivery only. The root ticket writer serializes receipt persistence,
 * keeps earlier versions and revalidates access. Nothing here sends or approves external actions.
 */
export async function mergeCoordinationDeliverable(input: CoordinationDeliveryInput) {
  const { rootTicketId, planVersion, deliveryVersion, previous, confirmation } = input;
  const { complete, checklist, sources } = await inspect(input);
  const { merged, conflicts } = collect(sources);
  const report = { checklist, sources, conflicts };
  const blocked = (reason: string) => ({ ...report, status: "blocked" as const, reason });
  if (!complete) return blocked("incomplete");
  if (
    !isText(rootTicketId) ||
    !positive(planVersion) ||
    !positive(deliveryVersion) ||
    (previous
      ? previous.rootTicketId !== rootTicketId ||
        !positive(previous.deliveryVersion) ||
        !positive(previous.planVersion) ||
        !hashPattern.test(previous.publicationKey) ||
        previous.planVersion > planVersion ||
        ![previous.deliveryVersion, previous.deliveryVersion + 1].includes(deliveryVersion)
      : deliveryVersion !== 1)
  )
    return blocked("stale_delivery");

  const identity = { rootTicketId, planVersion, deliveryVersion };
  const deliverables = [...input.plan.deliverables];
  const required = conflicts.length > 0 || input.requireConfirmation === true;
  // Bind decisions to the effective facts without returning their contents in the receipt.
  const facts = input.plan.facts.map(({ key, value, unit }) => [
    key,
    unit ?? null,
    input.state.facts && Object.hasOwn(input.state.facts, key) ? input.state.facts[key] : value,
  ]);
  const snapshot = await digest({ ...identity, deliverables, facts, sources, required });
  if (required && !confirmation)
    return { ...report, status: "needs_confirmation" as const, digest: snapshot };
  const decision = confirmation && confirm(conflicts, snapshot, confirmation);
  if (confirmation && !decision)
    return blocked(
      confirmation.digest !== snapshot
        ? "stale_confirmation"
        : confirmation.decision === "rejected"
          ? "rejected"
          : "invalid_confirmation",
    );
  const publicationKey = await digest([snapshot, decision ?? null]);
  const receipt = { ...identity, publicationKey };
  const replay = previous?.deliveryVersion === deliveryVersion;
  if (replay && previous.publicationKey !== publicationKey) return blocked("reopen_required");
  return {
    ...report,
    status: replay ? ("unchanged" as const) : ("ready" as const),
    receipt,
    digest: snapshot,
    deliverables,
    confirmation: decision ?? null,
    merged: [...merged, ...(decision?.selected ?? [])].sort((a, b) => compare(a.key, b.key)),
  };
}
