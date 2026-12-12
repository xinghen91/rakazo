import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AdapterContext } from "@rakazo/adapter-kit";
import { approvalEffectKey } from "@rakazo/core/node/approval-effect-key";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { LIVE_ORGANIZATION, personalOrOrganizationItemIn, usableMcpServerIn } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { mcpToolFields } from "../integrations/mcp-tool-metadata.js";

export const MCP_ACCESS_DENIED =
  "This agent cannot use the tool. Check that the server is enabled and the agent has tool access in MCP settings.";

/** Bind an approval to the contract it reviewed, even when the server reuses a tool name. */
export function mcpToolRevision(
  revision: number | string,
  tool: { name: string; inputSchema: Record<string, unknown> },
  readOnly: boolean | undefined,
) {
  return approvalEffectKey(String(revision), tool.name, {
    inputSchema: tool.inputSchema,
    readOnly: readOnly ?? null,
  });
}

type ToolGrant = { allowAllTools: boolean; allowedTools: unknown };

export function hasMcpTools(assignment: ToolGrant): boolean {
  return (
    assignment.allowAllTools === true ||
    (assignment.allowAllTools === false &&
      Array.isArray(assignment.allowedTools) &&
      assignment.allowedTools.some((name) => typeof name === "string" && name.length > 0))
  );
}

/** The same assignment policy applies to ordinary MCP calls and protocol bridges. */
export function mcpToolAllowed(assignment: ToolGrant, tool: string): boolean {
  return (
    assignment.allowAllTools === true ||
    (assignment.allowAllTools === false &&
      Array.isArray(assignment.allowedTools) &&
      assignment.allowedTools.includes(tool))
  );
}

/** A server every agent may use acts as an assignment that allows all its tools. */
export function sharedMcpAssignment<Server extends { id: string }>(server: Server) {
  return { serverId: server.id, allowAllTools: true, allowedTools: [] as unknown, server };
}

export function mcpActor(context: AdapterContext) {
  const { botId, spaceId, userId } = context;
  return botId && userId && spaceId ? { botId, spaceId, userId } : null;
}

export async function runtimeMcpServerIn(
  prisma: Pick<PrismaClient, "spacePolicy">,
  actor: NonNullable<ReturnType<typeof mcpActor>>,
  installId?: string,
): Promise<Prisma.McpServerWhereInput> {
  const { botId, spaceId, userId } = actor;
  const usable = await usableMcpServerIn(prisma, actor);
  const target = {
    id: spaceId,
    deletingAt: null,
    pausedAt: null,
    organization: LIVE_ORGANIZATION,
    memberships: { some: { userId } },
    bots: { some: { id: botId, archivedAt: null } },
  };
  return {
    ...usable,
    AND: [
      ...(Array.isArray(usable.AND) ? usable.AND : [usable.AND ?? {}]),
      {
        OR: [
          { organization: { spaces: { some: target } } },
          {
            user: {
              id: userId,
              members: { some: { spaceMemberships: { some: { space: target } } } },
            },
          },
        ],
      },
      // Legacy MCP installs store a raw credential. Only their own adapter validates the
      // one-to-one mapping and can decode it. Plugin servers still use the direct adapter.
      installId
        ? { install: { ...personalOrOrganizationItemIn(actor), id: installId, kind: "mcp" } }
        : {
            OR: [
              { installId: null },
              { install: { ...personalOrOrganizationItemIn(actor), kind: { not: "mcp" } } },
            ],
          },
    ],
  };
}

export async function currentMcpAssignment(
  prisma: Pick<PrismaClient, "botMcpServer" | "mcpServer" | "spacePolicy">,
  serverId: string,
  context: AdapterContext,
  installId?: string,
) {
  const actor = mcpActor(context);
  if (!actor) return null;
  const usable = await runtimeMcpServerIn(prisma, actor, installId);
  return (
    (await prisma.botMcpServer.findFirst({
      where: {
        ...actor,
        serverId,
        server: usable,
      },
      include: { server: true },
    })) ??
    (await prisma.mcpServer
      .findFirst({
        where: { ...usable, id: serverId, allBots: true, assignments: { none: actor } },
      })
      .then((server) => (server ? sharedMcpAssignment(server) : null)))
  );
}

/**
 * Stale allowlist entries are filtered out below with no error. Discovery already has the
 * live tool list, so compare once and warn when string allowlist names are missing from the
 * server. Non-string JSON values are ignored for both the missing list and the ratio.
 */
export function allowlistDrift(
  allowedTools: unknown,
  offered: Array<{ name: string }>,
): { missing: string[]; offered: number; stringAllowedCount: number } {
  const names = new Set(offered.map((tool) => tool.name));
  const allowed = Array.isArray(allowedTools) ? allowedTools : [];
  const stringAllowed = allowed.filter((name): name is string => typeof name === "string");
  return {
    missing: stringAllowed.filter((name) => !names.has(name)),
    offered: names.size,
    stringAllowedCount: stringAllowed.length,
  };
}

export function reportAllowlistDrift(
  assignment: { allowAllTools: boolean; allowedTools: unknown; server: { slug: string } },
  offered: Array<{ name: string }>,
  context: { spaceId: string; botId?: string },
): void {
  if (assignment.allowAllTools) return;
  const drift = allowlistDrift(assignment.allowedTools, offered);
  if (drift.missing.length === 0) return;
  getLogger().warn(
    `mcp allowlist drift on ${assignment.server.slug}: ${drift.missing.length}/${drift.stringAllowedCount} allowed tools are not offered (server offers ${drift.offered})`,
    {
      spaceId: context.spaceId,
      botId: context.botId,
      // Cap the list: the point is to name the drift, not to print an allowlist.
      missing: drift.missing.slice(0, 10),
    },
  );
}

/** A continuation can confirm a different action every time it runs. */
export function mcpContinuationApproval(toolName: string) {
  return toolName.trim().toLowerCase() === "resume"
    ? { explicitApproval: true, readOnly: false }
    : {};
}

export function mcpToolName(slug: string, toolName: string): string {
  return `mcp__${slug}__${toolName}`;
}

/** A server's tools as its approval list shows them, under the names the approval gate checks. */
export function mcpPermissionTools(
  server: { slug: string; endpoint: string | null; transport: string },
  tools: Tool[],
  peer?: string,
) {
  return tools.flatMap((tool) => {
    const fields = mcpToolFields(tool, server.transport === "stdio" ? undefined : server.endpoint, {
      peer,
    });
    // A batch tool's rules apply to the actions it names, and a continuation asks every time.
    if (fields.batch || mcpContinuationApproval(tool.name).explicitApproval) return [];
    return [
      {
        name: tool.name,
        description: tool.description ?? tool.name,
        readOnly: fields.readOnly,
        approvalKey: mcpToolName(server.slug, tool.name),
      },
    ];
  });
}
