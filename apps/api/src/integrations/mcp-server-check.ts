import type { McpServerHealthUpdate, McpServerProbe } from "@rakazo/adapters";
import { writeMcpServerHealth } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import {
  assertMcpServerAllowed,
  IsolationError,
  lockManagedOrganization,
  managedOrganizationId,
  personalOrManagedOrganizationItemIn,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { coordinationDiscovery } from "../coordination/discovery.js";
import type { RouterContext } from "../routes/context.js";
import { MCP_OAUTH_PENDING_MESSAGE, mcpOAuthCallbackUri, mcpServerDto } from "./mcp-servers.js";

export async function checkManagedMcpServer(
  { deps, mcpOAuth, mcpAwaitsOAuth, probeMcpServer }: RouterContext,
  actor: Actor,
  id: string,
) {
  const scopeFor = (organizationId: string | null) => ({
    id,
    ...personalOrManagedOrganizationItemIn(actor, organizationId),
  });
  const server = await deps.prisma.mcpServer.findFirst({
    where: scopeFor(await managedOrganizationId(deps.prisma, actor)),
  });
  if (!server) throw new IsolationError();
  await assertMcpServerAllowed(deps.prisma, actor, server.id);
  const oauth = await mcpOAuth.summaryFor(server, actor);
  let healthUpdate: McpServerProbe;
  if (!deps.mcp) {
    healthUpdate = {
      status: "error",
      message: "This server cannot be checked from here.",
    };
  } else if (await mcpAwaitsOAuth(server, actor, oauth)) {
    healthUpdate = { status: "unknown", message: MCP_OAUTH_PENDING_MESSAGE };
  } else {
    healthUpdate = await probeMcpServer(server, actor, { recordHealth: false, oauth });
  }
  const observedAt = new Date();
  // Management access may have changed during the probe. Hold it through the write.
  const finish = (update?: McpServerHealthUpdate) =>
    deps.prisma.$transaction(async (tx) => {
      const organizationId = server.organizationId
        ? await lockManagedOrganization(tx, actor)
        : null;
      const scope = scopeFor(organizationId);
      if (update) {
        await writeMcpServerHealth(tx, { ...scope, revision: server.revision }, update, observedAt);
      }
      const row = await tx.mcpServer.findFirst({ where: scope });
      if (!row) throw new IsolationError();
      return mcpServerDto(row, oauth, {
        spaceId: actor.spaceId,
        managedOrganizationId: organizationId,
        oauthRedirectUri: mcpOAuthCallbackUri(deps.env.webOrigin),
      });
    });
  let saved: Awaited<ReturnType<typeof finish>>;
  try {
    saved = await finish(healthUpdate);
  } catch (error) {
    if (error instanceof IsolationError) throw error;
    getLogger().error("mcp server health write failed", error, {
      "mcp.server.id": server.id,
    });
    return finish();
  }
  coordinationDiscovery(deps.prisma).record({
    actor,
    server,
    oauth,
    probe: healthUpdate,
    observedAt,
    saved,
    credentialExpiresAt: oauth.status === "none" ? null : oauth.accessExpiresAt,
  });
  return saved;
}
