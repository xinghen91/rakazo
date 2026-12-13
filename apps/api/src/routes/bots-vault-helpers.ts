import { ORPCError } from "@orpc/server";
import { listVaultItems, normalizeSecretDestination } from "@rakazo/adapters";
import type { Actor, BotSecretMetadata, SettingsScope } from "@rakazo/contracts";
import { BotSecretAuth, VaultPolicy } from "@rakazo/contracts";
import { displayName } from "@rakazo/core";
import { deleteAgentSecret, listAgentSecrets, putAgentSecret } from "../bots/agent-secrets.js";
import type { RouterDeps } from "../router.js";
import type { RouterContext } from "./context.js";

export function vaultScope(actor: Actor, vault?: SettingsScope, everySpace?: boolean) {
  return {
    userId: actor.userId,
    spaceId: actor.spaceId,
    vault,
    ...(everySpace ? { everySpace } : {}),
  };
}

export async function vaultItemDto(
  deps: RouterDeps,
  scope: ReturnType<typeof vaultScope>,
  name: string,
): Promise<BotSecretMetadata> {
  const [row] = await listVaultItems(deps.prisma, deps.secrets, scope, name);
  if (!row) throw new ORPCError("CONFLICT", { message: "Credential was not saved" });
  return botSecretMetadataDto(row);
}

export function botSecretMetadataDto(
  row: Awaited<ReturnType<typeof listVaultItems>>[number],
): BotSecretMetadata {
  const policy = VaultPolicy.catch("allow").parse(row.policy);
  // Unreadable or no-longer-storable destinations become auth:null so the owner UI stays remove-only.
  const parsed = BotSecretAuth.safeParse(row.auth);
  let auth: BotSecretMetadata["auth"] = null;
  if (parsed.success) {
    try {
      normalizeSecretDestination({ name: row.name, origin: row.origin, auth: parsed.data });
      auth = parsed.data;
    } catch {
      auth = null;
    }
  }
  return {
    name: row.name,
    origin: row.origin,
    auth,
    title: row.title,
    note: row.note,
    ...(row.preview ? { preview: row.preview } : {}),
    policy,
    allBots: row.allBots,
    botIds: row.botIds,
    ...(auth?.type === "login" ? { alsoOn: row.alsoOn ?? [] } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function duplicateBotName(name: string) {
  const label = displayName(name, "");
  return label ? `${label.slice(0, 75)} copy` : "";
}

export function botSectionsAndSecretsRoutes({ deps, repos, authed }: RouterContext) {
  return {
    botSections: {
      list: authed.botSections.list.handler(async ({ context }) =>
        repos.listBotSections(context.actor),
      ),
      create: authed.botSections.create.handler(async ({ context, input }) =>
        repos.createBotSection(context.actor, input),
      ),
      update: authed.botSections.update.handler(async ({ context, input }) =>
        repos.updateBotSection(context.actor, input),
      ),
      remove: authed.botSections.remove.handler(async ({ context, input }) =>
        repos.deleteBotSection(context.actor, input),
      ),
    },
    agentSecrets: {
      list: authed.agentSecrets.list.handler(async ({ context }) =>
        listAgentSecrets({ prisma: deps.prisma, secrets: deps.secrets }, context.actor),
      ),
      put: authed.agentSecrets.put.handler(async ({ context, input }) =>
        putAgentSecret({ prisma: deps.prisma, secrets: deps.secrets }, context.actor, input),
      ),
      remove: authed.agentSecrets.remove.handler(async ({ context, input }) =>
        deleteAgentSecret({ prisma: deps.prisma, secrets: deps.secrets }, context.actor, input.id),
      ),
    },
  };
}
