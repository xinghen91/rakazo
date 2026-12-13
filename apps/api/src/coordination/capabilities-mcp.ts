import type { McpServerProbe, McpStdioPolicy } from "@rakazo/adapters";
import { mcpStdioRefusal, mcpToolName } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import { connectorToolRequiresApproval, resolveActionApprovalDetail } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  currentDbContext,
  IsolationError,
  listApprovalRules,
  personalOrOrganizationItemIn,
  serverSecretIn,
  usableMcpServerIn,
} from "@rakazo/db";

type Scope = Pick<Actor, "spaceId" | "userId">;
type Tool = NonNullable<McpServerProbe["tools"]>[number];

/**
 * Server-side observations only, never plan fields. A probe's permission tools exclude
 * continuations and batches. Its validity ends at the first discovery or credential expiry.
 * A newer health check invalidates the whole list, even if the tool count didn't change.
 */
type Discovery = Scope & {
  serverId: string;
  revision: number;
  checkedAt: Date;
  validUntil: Date;
  tools: readonly Pick<Tool, "name" | "readOnly" | "approvalKey">[];
  auth:
    | { status: "public" }
    | { status: "connected"; secretId: string; expiresAt: Date | null }
    | { status: "revoked" };
};

type Deps = {
  prisma: PrismaClient;
  discoveries?: readonly Discovery[];
  stdio?: McpStdioPolicy;
};

async function serversFor(prisma: PrismaClient, scope: Scope, botIds: string[]) {
  const assigned = { ...scope, botId: { in: botIds } };
  return prisma.mcpServer.findMany({
    where: {
      AND: [
        await usableMcpServerIn(prisma, scope),
        { OR: [{ allBots: true }, { assignments: { some: assigned } }] },
        // Legacy raw-credential installs use a different adapter and approval identity.
        {
          OR: [
            { installId: null },
            { install: { ...personalOrOrganizationItemIn(scope), kind: { not: "mcp" } } },
          ],
        },
      ],
    },
    select: {
      id: true,
      slug: true,
      organizationId: true,
      enabled: true,
      allBots: true,
      transport: true,
      command: true,
      revision: true,
      secretId: true,
      healthStatus: true,
      healthCheckedAt: true,
      healthToolCount: true,
      assignments: {
        where: assigned,
        select: { botId: true, allowAllTools: true, allowedTools: true },
      },
    },
  });
}

type Server = Awaited<ReturnType<typeof serversFor>>[number];

function currentTools(
  server: Server,
  discovery: Discovery | undefined,
  secrets: Set<string>,
  stdio: McpStdioPolicy | undefined,
  now: number,
) {
  if (
    server.enabled === false ||
    !discovery ||
    discovery.revision !== server.revision ||
    server.healthStatus !== "ok" ||
    server.healthCheckedAt?.getTime() !== discovery.checkedAt.getTime() ||
    !(discovery.checkedAt.getTime() <= now && now < discovery.validUntil.getTime()) ||
    !server.healthToolCount ||
    discovery.tools.length > server.healthToolCount
  )
    return [];
  if (server.transport === "stdio") {
    if (!server.command || mcpStdioRefusal(server.command, stdio ?? {})) return [];
  } else if (server.transport !== "streamable_http" && server.transport !== "sse") return [];

  const auth = discovery.auth;
  if (auth.status === "public") return server.secretId === null ? discovery.tools : [];
  if (
    auth.status !== "connected" ||
    server.secretId !== auth.secretId ||
    !secrets.has(auth.secretId) ||
    !(auth.expiresAt === null || auth.expiresAt.getTime() > now)
  )
    return [];
  return discovery.tools;
}

function approved(tool: Pick<Tool, "approvalKey" | "readOnly">, rules: ActionApprovalRule[]) {
  const toolName = tool.approvalKey;
  const decision = resolveActionApprovalDetail({ toolName, readOnly: tool.readOnly, rules });
  return (
    decision.decision === "allow" &&
    (decision.source === "always_allow" ||
      (tool.readOnly === true && !connectorToolRequiresApproval(toolName, tool.readOnly)))
  );
}

/** Re-evaluate permissions on each match. Never start a server, refresh OAuth or fetch tools. */
export async function coordinationMcpTools({ prisma, discoveries, stdio }: Deps, botIds: string[]) {
  const context = currentDbContext();
  if (context?.kind !== "tenant") throw new IsolationError();
  const scope = { spaceId: context.spaceId, userId: context.userId };
  const result = new Map(botIds.map((id) => [id, new Set<string>()]));
  const local = discoveries?.filter(
    (d) => d.spaceId === scope.spaceId && d.userId === scope.userId,
  );
  if (!local?.length || !botIds.length) return result;
  const [servers, rules] = await Promise.all([
    serversFor(prisma, scope, botIds),
    listApprovalRules(prisma, scope),
  ]);
  const ids = servers.flatMap((s) => (s.secretId ? [s.secretId] : []));
  const secrets = ids.length
    ? await prisma.secret.findMany({
        where: { id: { in: ids }, ...serverSecretIn(scope) },
        select: { id: true },
      })
    : [];
  const visible = new Set(secrets.map((row) => row.id));
  const now = Date.now();
  const availableTools = new Map<string, ReturnType<typeof currentTools>>();
  for (const server of servers) {
    const observations = local.filter((d) => d.serverId === server.id);
    if (observations.length !== 1) continue;
    const tools = currentTools(server, observations[0], visible, stdio, now).filter(
      (tool) =>
        tool.name &&
        tool.name.trim().toLowerCase() !== "resume" &&
        tool.approvalKey === mcpToolName(server.slug, tool.name) &&
        approved(tool, rules as ActionApprovalRule[]),
    );
    availableTools.set(server.id, tools);
  }
  for (const [botId, available] of result) {
    const assigned = servers
      .map((server) => ({
        server,
        grant: server.assignments.find((a) => a.botId === botId),
      }))
      .filter(({ server, grant }) => grant || server.allBots);
    // A personal assignment shadows an organization slug even when its grant is empty.
    const own = new Set(
      assigned.filter(({ server }) => !server.organizationId).map(({ server }) => server.slug),
    );
    for (const { server, grant } of assigned) {
      if (server.organizationId && own.has(server.slug)) continue;
      for (const tool of availableTools.get(server.id) ?? []) {
        // Explicit grants override allBots. Only exact protocol names count.
        if (
          grant &&
          !grant.allowAllTools &&
          !(Array.isArray(grant.allowedTools) && grant.allowedTools.includes(tool.name))
        )
          continue;
        available.add(tool.approvalKey);
        available.add(`mcp:${server.slug}:${tool.name}`);
      }
    }
  }
  return result;
}
