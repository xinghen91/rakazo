import { createHash } from "node:crypto";
import { applyMcpSourcePreset, persistPreparedSecret, verifyMcpInstall } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { Id, spaceToolKey } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "@rakazo/db";
import {
  allowConnectedTool,
  assertCanChangeBot,
  assertCanChangeLockedBot,
  assertNameFreeWhereAvailable,
  assertToolAllowed,
  LIVE_ORGANIZATION,
  lockSpaceForContentCreation,
  lockSpacePolicy,
} from "@rakazo/db";
import { z } from "zod";
import type { RouterDeps } from "../router.js";
import {
  assertMcpRemoteEndpoint,
  assertNotInOrganization,
  mayUsePrivateEndpoint,
} from "./mcp-servers.js";
import { lockPluginInstalls } from "./plugin-installs.js";

type Deps = Pick<RouterDeps, "prisma" | "secrets" | "remoteConnectors" | "env">;
type Input = { name: string; source: string; config: Record<string, unknown>; credential?: string };

// The legacy RPC carries source-specific options in config. No target means no grant.
const options = z.strictObject({
  preset: z.string().optional(),
  auth: z.unknown().optional(),
  headers: z.unknown().optional(),
  requestKey: Id.max(200).optional(),
  assignments: z
    .array(
      z.strictObject({
        botId: Id,
        allowAllTools: z.boolean().default(false),
        allowedTools: z.array(Id.max(200)).max(500).default([]),
      }),
    )
    .max(500)
    .default([]),
});

function digest(value: unknown) {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

async function authorize(
  db: Pick<Prisma.TransactionClient, "space" | "spaceMember" | "spacePolicy" | "bot" | "mcpServer">,
  actor: Actor,
  source: string,
  botIds: string[],
) {
  const space = await db.space.findFirst({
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
  await assertToolAllowed(db, actor);
  await assertNotInOrganization(db, actor, source);
  if (!botIds.length) return;
  const bots = await db.bot.findMany({
    where: { spaceId: actor.spaceId, id: { in: botIds }, archivedAt: null },
    select: { userId: true, conversationMode: true },
  });
  if (bots.length !== botIds.length)
    throw new ClientError("FORBIDDEN", "Choose active agents in this space.");
  for (const bot of bots) await assertCanChangeBot(db, actor, bot);
}

function conflict(): never {
  throw new ClientError(
    "CONFLICT",
    "This installation has changed. Check the account and assignments in MCP settings.",
  );
}

export async function installMcpSource(
  deps: Deps,
  actor: Actor,
  input: Input,
  signal?: AbortSignal,
) {
  const parsed = options.safeParse(input.config);
  if (!parsed.success || !input.name.trim())
    throw new ClientError(
      "BAD_REQUEST",
      "Check the MCP configuration and explicit agent assignments.",
    );
  const { requestKey, assignments, ...settings } = parsed.data;
  const botIds = assignments.map((item) => item.botId).sort();
  if (
    new Set(botIds).size !== botIds.length ||
    assignments.some((item) => item.allowAllTools && item.allowedTools.length)
  )
    throw new ClientError(
      "BAD_REQUEST",
      "Choose each agent once and specify either all tools or a tool list.",
    );
  const { source, config } = applyMcpSourcePreset(input.source, settings);
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const { credential } = input;
  // Without an explicit key the source has one default installation for this member and space.
  const requestHash = digest(requestKey ? { requestKey } : { source });
  const intent = digest({ source, config, assignments, credentialed: Boolean(credential) });
  const findExisting = async (db: Pick<Prisma.TransactionClient, "capabilityInstall">) => {
    const rows = await db.capabilityInstall.findMany({
      where: {
        ...owner,
        organizationId: null,
        kind: "mcp",
        config: { path: ["requestHash"], equals: requestHash },
      },
      include: { mcpServers: { take: 2 }, availableIn: { select: { spaceId: true } } },
      take: 2,
    });
    const [row] = rows;
    if (!row) return null;
    const [server] = row.mcpServers;
    if (
      rows.length !== 1 ||
      row.allSpaces ||
      row.availableIn.length ||
      row.source !== source ||
      row.digest !== `sha256:${intent}` ||
      row.mcpServers.length !== 1 ||
      !server ||
      server.installId !== row.id ||
      server.userId !== owner.userId ||
      server.spaceId !== owner.spaceId ||
      server.endpoint !== source ||
      server.transport !== "streamable_http" ||
      server.secretId !== row.secretId
    )
      conflict();
    if (credential) {
      const secret =
        row.secretId &&
        (await deps.prisma.secret.findFirst({
          where: { ...owner, id: row.secretId, kind: "connector" },
        }));
      if (!secret || (await deps.secrets.load(secret.ciphertext, secret.id)) !== credential)
        conflict();
    } else if (row.secretId) conflict();
    return row;
  };

  await authorize(deps.prisma, actor, source, botIds);
  const previous = await findExisting(deps.prisma);
  if (previous) return previous;
  await assertMcpRemoteEndpoint(source, deps);
  const verified = await verifyMcpInstall({
    source,
    config,
    credential,
    signal,
    remote: deps.remoteConnectors,
    allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
  });
  signal?.throwIfAborted();
  const stored = credential
    ? await deps.secrets.put(credential, {
        ...owner,
        operationId: "capabilities.install",
        traceId: "capabilities.install",
        signal: signal ?? new AbortController().signal,
      })
    : undefined;

  return persistPreparedSecret(deps.prisma, deps.secrets, stored, () =>
    deps.prisma.$transaction(async (tx) => {
      await lockSpaceForContentCreation(tx, actor);
      await lockPluginInstalls(tx, actor);
      for (const id of botIds) await assertCanChangeLockedBot(tx, actor, id);
      await authorize(tx, actor, source, botIds);
      const existing = await findExisting(tx);
      if (existing) return existing;

      const slug = `installed-${digest({ ...owner, requestHash }).slice(0, 24)}`;
      await assertNameFreeWhereAvailable(tx, "mcpServer", actor, slug, {
        allSpaces: false,
        spaceIds: [actor.spaceId],
      });
      await lockSpacePolicy(tx, actor.spaceId);
      await assertToolAllowed(tx, actor);
      if (stored)
        await tx.secret.create({
          data: { ...owner, id: stored.id, kind: "connector", ciphertext: stored.ciphertext },
        });
      const row = await tx.capabilityInstall.create({
        data: {
          ...owner,
          allSpaces: false,
          kind: "mcp",
          name: input.name.trim(),
          source,
          config: { ...verified.config, requestHash } as Prisma.InputJsonValue,
          secretId: stored?.id,
          version: "1.0.0",
          digest: `sha256:${intent}`,
        },
      });
      const server = await tx.mcpServer.create({
        data: {
          ...owner,
          installId: row.id,
          slug,
          name: row.name,
          endpoint: source,
          transport: "streamable_http",
          enabled: true,
          allSpaces: false,
          allBots: false,
          secretId: row.secretId,
          healthStatus: "ok",
          healthToolCount: verified.toolCount,
          healthCheckedAt: new Date(),
        },
      });
      if (assignments.length)
        await tx.botMcpServer.createMany({
          data: assignments.map((grant) => ({ ...owner, serverId: server.id, ...grant })),
        });
      await allowConnectedTool(tx, actor, [spaceToolKey("capability", row.id)]);
      return row;
    }),
  );
}
