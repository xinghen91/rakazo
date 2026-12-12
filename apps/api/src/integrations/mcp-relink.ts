import { createHash } from "node:crypto";
import { assertNoMcpEndpointCredential, isPrivateRemoteMcpHostname } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import {
  McpRelinkConfirmation as confirmation,
  Id,
  isCloudMetadataHost,
  McpHeadersSchema,
  McpRemoteEndpointSchema,
  McpRelinkSelection as selection,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  allowedCapabilityInstallWhere,
  assertCanChangeBot,
  assertNameFreeWhereAvailable,
  itemSecretIn,
  LIVE_ORGANIZATION,
  lockOwner,
  lockSpaceForContentCreation,
  lockSpacePolicy,
  runAsSystemInTransaction,
} from "@rakazo/db";
import { z } from "zod";
import { assertNotInOrganization } from "./mcp-servers.js";
import { lockPluginInstalls } from "./plugin-installs.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
type Selection = z.infer<typeof selection>;
type Confirmation = z.infer<typeof confirmation>;

function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ClientError(
      "BAD_REQUEST",
      "Select specific agents and tools, then confirm the preview.",
    );
  return result.data;
}

// Reconstruct the original verifyMcpInstall field order for the legacy JSON.stringify digest.
// Never reapply today's preset URL or guess a different header order after JSONB storage.
const legacy = z.strictObject({
  preset: z.string().min(1).max(64),
  auth: z.strictObject({
    type: z.enum(["none", "bearer", "header"]),
    name: z
      .string()
      .max(120)
      .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
      .optional(),
  }),
  headers: McpHeadersSchema,
  mcpRelink: z.strictObject({ serverId: Id, previewDigest: digest }).optional(),
});

function invalidSource(): never {
  throw new ClientError(
    "CONFLICT",
    "The original MCP source cannot be verified. Reinstall it from a trusted address.",
    "MCP_RELINK_SOURCE",
  );
}

function checkSource(row: {
  source: string;
  config: unknown;
  digest: string | null;
  version: string | null;
}) {
  const parsed = legacy.safeParse(row.config);
  if (
    !parsed.success ||
    row.version !== "1.0.0" ||
    !McpRemoteEndpointSchema.safeParse(row.source).success
  )
    invalidSource();
  const { mcpRelink, ...config } = parsed.data;
  const url = new URL(row.source);
  if (
    url.protocol !== "https:" ||
    isCloudMetadataHost(url.hostname) ||
    isPrivateRemoteMcpHostname(url.hostname) ||
    (config.auth.type === "header" && !config.auth.name)
  )
    invalidSource();
  try {
    assertNoMcpEndpointCredential(row.source);
  } catch {
    invalidSource();
  }
  const original = JSON.stringify({ kind: "mcp", source: row.source, config });
  if (row.digest !== `sha256:${createHash("sha256").update(original).digest("hex")}`)
    invalidSource();
  return { config, receipt: mcpRelink, origin: url.origin };
}

function alreadyMapped(): never {
  throw new ClientError(
    "CONFLICT",
    "This installation was already linked. Review it in MCP settings.",
    "MCP_RELINK_EXISTS",
  );
}

async function inspect(
  tx: Prisma.TransactionClient,
  actor: Actor,
  input: Selection,
  confirming: boolean,
) {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const space = await tx.space.findFirst({
    where: {
      id: actor.spaceId,
      pausedAt: null,
      deletingAt: null,
      organization: LIVE_ORGANIZATION,
      memberships: { some: { userId: actor.userId } },
    },
    select: { id: true },
  });
  if (!space) throw new ClientError("FORBIDDEN", "This space is unavailable to you.");
  const grants = new Map(
    input.assignments.map(({ botId, allowedTools }) => [botId, [...allowedTools].sort()]),
  );
  const ids = [...grants.keys()].sort();
  if (confirming) {
    await lockSpaceForContentCreation(tx, actor);
    const [member] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM space_members WHERE "spaceId" = ${actor.spaceId} AND "userId" = ${actor.userId}
      FOR SHARE`;
    if (!member) throw new ClientError("FORBIDDEN", "This space is unavailable to you.");
    await lockPluginInstalls(tx, actor);
    // Also serialize against FK inserts and edits of the original record.
    const [install] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM capability_installs
      WHERE id = ${input.installId} AND "spaceId" = ${actor.spaceId} AND "userId" = ${actor.userId}
      AND kind = 'mcp' AND "organizationId" IS NULL FOR UPDATE`;
    if (!install)
      throw new ClientError(
        "FORBIDDEN",
        "Choose an allowed MCP installation you added in this space.",
      );
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM bots WHERE "spaceId" = ${actor.spaceId} AND "archivedAt" IS NULL
      AND id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
    if (locked.length !== ids.length)
      throw new ClientError("FORBIDDEN", "Choose active agents in this space.");
    await lockOwner(tx, actor.userId, "names:mcpServer");
    await lockSpacePolicy(tx, actor.spaceId);
  }
  // Cross-space availability is not authority to repair an installation.
  const row = await tx.capabilityInstall.findFirst({
    where: {
      ...owner,
      id: input.installId,
      kind: "mcp",
      organizationId: null,
      AND: [await allowedCapabilityInstallWhere(tx, actor.spaceId)],
    },
  });
  if (!row)
    throw new ClientError(
      "FORBIDDEN",
      "Choose an allowed MCP installation you added in this space.",
    );
  const { config, receipt, origin } = checkSource(row);
  const bots = await tx.bot.findMany({
    where: { spaceId: actor.spaceId, id: { in: ids }, archivedAt: null },
    select: { id: true, name: true, userId: true, conversationMode: true },
    orderBy: { id: "asc" },
  });
  if (bots.length !== ids.length)
    throw new ClientError("FORBIDDEN", "Choose active agents in this space.");
  for (const bot of bots) await assertCanChangeBot(tx, actor, bot);
  const credential =
    row.secretId &&
    (await tx.secret.findFirst({
      where: { id: row.secretId, ...itemSecretIn(actor), organizationId: null, kind: "connector" },
      select: { createdAt: true, spaceId: true },
    }));
  if (config.auth.type === "none" ? row.secretId !== null : !credential)
    throw new ClientError(
      "CONFLICT",
      "Reconnect the original account before linking this installation.",
      "MCP_RELINK_CREDENTIAL",
    );
  await assertNotInOrganization(tx, actor, row.source);

  // A foreign or hidden mapping must also prevent a second link. Never return its details.
  const count = await runAsSystemInTransaction(
    tx,
    "count existing links for an authorized MCP installation",
    () => tx.mcpServer.count({ where: { installId: row.id } }),
  );
  if (receipt ? !confirming || count !== 1 : count !== 0) alreadyMapped();
  const assignments = bots.map((bot) => ({ botId: bot.id, allowedTools: grants.get(bot.id)! }));
  const previewDigest = createHash("sha256")
    .update(
      stableJsonValue({
        ...owner,
        installId: row.id,
        name: row.name,
        digest: row.digest,
        createdAt: row.createdAt.toISOString(),
        secretId: row.secretId,
        credential: credential && { ...credential, createdAt: credential.createdAt.toISOString() },
        bots,
        assignments,
      }),
    )
    .digest("hex");
  const preview = {
    installId: row.id,
    installedAt: row.createdAt.toISOString(),
    spaceId: actor.spaceId,
    name: row.name,
    origin,
    auth: config.auth.type,
    assignments: assignments.map((grant, i) => ({ ...grant, botName: bots[i]!.name })),
    previewDigest,
  };
  return { row, owner, config, receipt, assignments, preview };
}

export async function previewMcpRelink(prisma: PrismaClient, actor: Actor, input: Selection) {
  const request = parse(selection, input);
  return prisma.$transaction(async (tx) => (await inspect(tx, actor, request, false)).preview);
}

export async function confirmMcpRelink(prisma: PrismaClient, actor: Actor, input: Confirmation) {
  const request = parse(confirmation, input);
  return prisma.$transaction(async (tx) => {
    const { row, owner, config, receipt, assignments, preview } = await inspect(
      tx,
      actor,
      request,
      true,
    );
    if (request.previewDigest !== preview.previewDigest)
      throw new ClientError(
        "CONFLICT",
        "The installation or selection changed. Preview it again.",
        "MCP_RELINK_STALE",
      );
    const binding = {
      ...owner,
      installId: row.id,
      endpoint: row.source,
      secretId: row.secretId,
      transport: "streamable_http",
    };
    if (receipt) {
      if (
        receipt.previewDigest !== request.previewDigest ||
        !(await tx.mcpServer.findFirst({
          where: { ...binding, organizationId: null, id: receipt.serverId },
          select: { id: true },
        }))
      )
        alreadyMapped();
      // An acknowledgement never writes grants back after revocation or re-enables a server.
      return { serverId: receipt.serverId, installId: row.id, created: false };
    }

    const slug = `installed-${preview.previewDigest.slice(0, 24)}`;
    await assertNameFreeWhereAvailable(tx, "mcpServer", actor, slug, {
      allSpaces: false,
      spaceIds: [actor.spaceId],
    });
    const server = await tx.mcpServer.create({
      data: { ...binding, name: row.name, slug, allSpaces: false, allBots: false, enabled: true },
      select: { id: true },
    });
    await tx.botMcpServer.createMany({
      data: assignments.map((grant) => ({
        ...owner,
        ...grant,
        serverId: server.id,
        allowAllTools: false,
      })),
    });
    // Keep the receipt even if the server is later deleted. An old confirmation cannot recreate it.
    await tx.capabilityInstall.update({
      where: { id: row.id, ...owner },
      data: {
        config: {
          ...config,
          mcpRelink: { serverId: server.id, previewDigest: request.previewDigest },
        },
      },
    });
    return { serverId: server.id, installId: row.id, created: true };
  });
}
