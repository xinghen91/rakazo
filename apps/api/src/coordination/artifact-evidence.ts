import { createHash } from "node:crypto";
import type { ArtifactStore } from "@rakazo/adapter-kit";
import { createAdapterContext } from "@rakazo/adapter-kit";
import {
  ARTIFACT_NAME_MAX_LENGTH,
  ATTACHMENT_MAX_BYTES,
  HISTORY_ATTACHMENTS_PER_RESPONSE,
  isAllowedAttachmentMimeType,
} from "@rakazo/contracts";
import { containsRandomToken, looksLikeCredential } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "@rakazo/db";
import { currentDbContext, IsolationError, LISTED_ARTIFACT } from "@rakazo/db";
import type { Progress, Scope } from "./execution.js";

type Assignment = Pick<
  Progress["assignments"][number],
  "ticketId" | "runId" | "botId" | "taskId" | "threadId"
>;
type Reader = Pick<Prisma.TransactionClient, "run" | "artifact" | "$queryRaw">;
type FileEvidence = {
  ref: string;
  name: string;
  fileVersion: number;
  version: string;
  sha256: string;
  size: number;
  summary: string;
};

const fileSelect = {
  id: true,
  rootArtifactId: true,
  version: true,
  name: true,
  mimeType: true,
  hash: true,
  size: true,
  storageKey: true,
} satisfies Prisma.ArtifactSelect;
type FileRow = Prisma.ArtifactGetPayload<{ select: typeof fileSelect }>;

// Only local originals. Object storage and derived meeting transcripts are never fetched.
const localKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function safeFile(row: FileRow) {
  const name = row.name.normalize("NFKC").trim();
  return (
    /^[a-zA-Z0-9_-]{1,160}$/.test(row.id) &&
    localKey.test(row.storageKey) &&
    !row.id.toLowerCase().includes(row.storageKey) &&
    Number.isSafeInteger(row.version) &&
    row.version > 0 &&
    Number.isSafeInteger(row.size) &&
    row.size > 0 &&
    row.size <= ATTACHMENT_MAX_BYTES &&
    /^[a-f0-9]{64}$/.test(row.hash) &&
    isAllowedAttachmentMimeType(row.mimeType) &&
    name.length > 0 &&
    name.length <= ARTIFACT_NAME_MAX_LENGTH &&
    name !== "." &&
    name !== ".." &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/:<>]/u.test(name) &&
    !name.toLowerCase().includes(row.storageKey) &&
    !looksLikeCredential(name) &&
    !containsRandomToken(name)
  );
}

async function verifiedFiles(
  tx: Reader,
  scope: Scope,
  { runId, botId, taskId, threadId, ticketId }: Assignment,
  lock: boolean,
) {
  if (![runId, botId, taskId, threadId, ticketId].every((id) => id?.trim())) return null;
  const run = await tx.run.findFirst({
    where: {
      ...scope,
      id: runId,
      botId,
      taskId,
      threadId,
      status: "completed",
      trigger: "tickets",
      task: { ...scope, botId, threadId },
      thread: {
        ...scope,
        ticketId,
        helperBotId: botId,
        groupId: null,
        memberUserId: null,
        memberBotId: null,
        externalConversationId: null,
        ticket: { spaceId: scope.spaceId, assigneeBotId: botId, archivedAt: null },
      },
    },
    select: { id: true },
  });
  if (!run) return null;

  const audience = {
    spaceId: scope.spaceId,
    botId,
    groupId: null,
    memberUserId: null,
    meetingSessionId: null,
    standalone: false,
    ...LISTED_ARTIFACT,
  };
  const published = { ...audience, userId: scope.userId, runId };
  const rows = await tx.artifact.findMany({
    where: published,
    select: { id: true, rootArtifactId: true, version: true },
    orderBy: [{ version: "desc" }, { id: "asc" }],
  });
  // Only a run's newest publication in each family can be evidence.
  const byFamily = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const family = row.rootArtifactId ?? row.id;
    if (!byFamily.has(family)) byFamily.set(family, row);
    if (byFamily.size > HISTORY_ATTACHMENTS_PER_RESPONSE) return null;
  }
  if (!byFamily.size) return [];
  const ids = [...byFamily.keys()].sort();
  if (lock) {
    // Lock the roots against new FK references and the selected rows against removal
    // before rechecking the version heads. Review holds the ticket and run locks.
    const lockIds = [...ids, ...Array.from(byFamily.values(), (row) => row.id)];
    await tx.$queryRaw`SELECT id FROM artifacts WHERE "spaceId"=${scope.spaceId}
      AND "botId"=${botId} AND "memberUserId" IS NULL AND "groupId" IS NULL
      AND id=ANY(${lockIds}::text[]) ORDER BY id FOR UPDATE`;
  }
  // The family is shared across runs and authors. Never fall back to this run's older
  // file if another run or another author has since published a replacement.
  const families = await tx.artifact.findMany({
    where: { ...audience, rootArtifactId: null, id: { in: ids }, version: 1 },
    select: {
      id: true,
      version: true,
      versions: {
        where: audience,
        orderBy: { version: "desc" },
        take: 1,
        select: { id: true, version: true },
      },
    },
    orderBy: { id: "asc" },
  });
  if (families.length !== ids.length) return null;
  for (const family of families) {
    const head = family.versions[0] ?? family;
    const row = byFamily.get(family.id);
    if (!row || head.id !== row.id || head.version !== row.version) return null;
  }
  // Re-read the actual metadata under the locks, only for the selected author's files.
  const files = await tx.artifact.findMany({
    where: { ...published, OR: [...byFamily.values()] },
    select: fileSelect,
    orderBy: { id: "asc" },
  });
  return files.length === ids.length && files.every(safeFile) ? files : null;
}

/**
 * Pass only server-verified assignments after review's parent, round and workflow checks.
 * [] means no listed file. null means unverifiable evidence and must block approval.
 * Recompute with lock=true in the review transaction before comparing the reviewed version.
 */
export async function inspectArtifactEvidence(
  tx: Reader,
  artifacts: Pick<ArtifactStore, "getBounded">,
  { spaceId, userId }: Scope,
  assignment: Assignment,
  lock = false,
): Promise<FileEvidence[] | null> {
  const context = currentDbContext();
  if (context?.kind !== "tenant" || context.spaceId !== spaceId || context.userId !== userId)
    throw new IsolationError();
  const scope = { spaceId, userId };
  const files = await verifiedFiles(tx, scope, assignment, lock);
  if (!files) return null;
  const { runId, botId, ticketId } = assignment;
  const read = createAdapterContext(scope, botId, `coordination-artifact:${runId}`);
  const evidence: FileEvidence[] = [];
  for (const row of files) {
    if (!artifacts.getBounded) return null;
    // Storage failures can include private filesystem paths. Never forward the error.
    let bytes: Uint8Array;
    try {
      bytes = await artifacts.getBounded(row.storageKey, read, row.size);
    } catch {
      return null;
    }
    if (bytes.byteLength !== row.size) return null;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== row.hash) return null;
    const ref = `artifact:${row.id}`;
    const name = row.name.trim();
    const fileVersion = row.version;
    const version = createHash("sha256")
      .update(
        stableJsonValue([
          spaceId,
          userId,
          botId,
          ticketId,
          runId,
          ref,
          row.rootArtifactId,
          fileVersion,
          name,
          row.mimeType,
          row.size,
          sha256,
        ]),
      )
      .digest("hex");
    evidence.push({
      ref,
      name,
      fileVersion,
      version,
      sha256,
      size: row.size,
      summary: `${name} · v${fileVersion} · ${row.size} B · SHA-256 ${sha256}`,
    });
  }
  return evidence;
}
