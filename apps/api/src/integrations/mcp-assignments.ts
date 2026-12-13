import { isDeepStrictEqual } from "node:util";
import type { Actor, BotMcpServer } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { lockOwner, personalOrOrganizationItemIn } from "@rakazo/db";
import { mcpAssignmentDto } from "./mcp-servers.js";

// One edit may span servers, another may span bots. Serialize both for this member,
// including the first assignment, when there is no row to lock.
export function lockMcpAssignments(tx: Prisma.TransactionClient, actor: Actor) {
  return lockOwner(tx, actor.userId, `mcp-assignments:${actor.spaceId}`);
}

export function botAssignmentsWhere(actor: Actor, botId: string) {
  return {
    spaceId: actor.spaceId,
    userId: actor.userId,
    botId,
    server: personalOrOrganizationItemIn(actor),
  };
}

function changed(): never {
  throw new ClientError("CONFLICT", "MCP assignments changed. Refresh and review access again.");
}

/** Consume exactly the visible rows the editor read. A new install outside this snapshot
 * must survive the replacement, and a concurrent removal must never be recreated. */
export async function clearExpectedMcpAssignments(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botId: string,
  expected: BotMcpServer[] | undefined,
) {
  if (!expected) changed();
  const where = botAssignmentsWhere(actor, botId);
  const current = await tx.botMcpServer.findMany({ where });
  const snapshot = new Map(expected.map((grant) => [grant.id, grant]));
  if (
    snapshot.size !== expected.length ||
    current.length !== expected.length ||
    current.some((row) => !isDeepStrictEqual(mcpAssignmentDto(row), snapshot.get(row.id)))
  )
    changed();
  if (current.length) {
    const { count } = await tx.botMcpServer.deleteMany({
      where: { ...where, id: { in: current.map((row) => row.id) } },
    });
    if (count !== current.length) changed();
  }
  return current;
}
