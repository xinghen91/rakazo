import type { McpOAuthSummary, McpServerProbe } from "@rakazo/adapters";
import { mcpToolName, TOKEN_REFRESH_SKEW_MS } from "@rakazo/adapters";
import type { Actor, McpServer } from "@rakazo/contracts";
import { mcpServerConnection } from "@rakazo/contracts";
import type { PrismaClient, McpServer as ServerRow } from "@rakazo/db";
import { currentDbContext, IsolationError } from "@rakazo/db";
import type { matchCoordinationCapabilities } from "./capabilities.js";

type Scope = Pick<Actor, "spaceId" | "userId">;
type Discovery = NonNullable<
  Parameters<typeof matchCoordinationCapabilities>[0]["discoveries"]
>[number];

type Check = {
  actor: Scope;
  server: Pick<ServerRow, "id" | "revision" | "slug" | "secretId" | "enabled">;
  oauth: McpOAuthSummary;
  /** The internal probeMcpServer result, before any RPC serialization. */
  probe: McpServerProbe;
  /** Exact timestamp passed to writeMcpServerHealth and the result of its committed finish(). */
  observedAt: Date;
  saved: Pick<
    McpServer,
    | "id"
    | "revision"
    | "slug"
    | "enabled"
    | "health"
    | "hasSecret"
    | "oauthStatus"
    | "oauthClientId"
  >;
  /** Server credential metadata in epoch milliseconds. Null asserts a known static credential. */
  credentialExpiresAt?: number | null;
};

const LIFETIME_MS = 5 * 60_000;
const MAX_SERVERS = 128;
const MAX_TOOLS = 256;

function tenant({ spaceId, userId }: Scope) {
  const context = currentDbContext();
  if (context?.kind !== "tenant" || context.spaceId !== spaceId || context.userId !== userId)
    throw new IsolationError();
  return { spaceId, userId };
}

function authorization({
  server,
  oauth,
  saved,
  credentialExpiresAt,
}: Check): Discovery["auth"] | null {
  if (
    oauth.status === "reconnect" ||
    saved.oauthStatus !== oauth.status ||
    saved.oauthClientId !== oauth.clientId
  )
    return null;
  if (server.secretId === null) {
    if (
      oauth.status !== "none" ||
      oauth.credential ||
      oauth.hasBearerToken ||
      oauth.clientId ||
      oauth.defaultClient ||
      saved.hasSecret
    )
      return null;
    return { status: "public" };
  }
  if (!server.secretId || !saved.hasSecret || !oauth.credential) return null;
  // An OAuth registration or a generation marker is not a grant. A summary alone has no
  // token expiry. Only the check's credential owner can supply that metadata.
  if (oauth.status === "none" && (oauth.clientId || oauth.defaultClient)) return null;
  if (
    credentialExpiresAt === undefined ||
    (credentialExpiresAt === null && oauth.status !== "none")
  )
    return null;
  if (credentialExpiresAt !== null && !Number.isSafeInteger(credentialExpiresAt)) return null;
  return {
    status: "connected",
    secretId: server.secretId,
    expiresAt: credentialExpiresAt === null ? null : new Date(credentialExpiresAt),
  };
}

function observation(check: Check, scope: Scope, now: number): Discovery | null {
  const { server, saved, probe, observedAt } = check;
  const checked = observedAt.getTime();
  if (
    !server.enabled ||
    !saved.enabled ||
    saved.id !== server.id ||
    saved.slug !== server.slug ||
    saved.revision !== server.revision ||
    saved.health.checkedAt !== observedAt.toISOString() ||
    saved.health.status !== "ok" ||
    mcpServerConnection(saved) !== "connected" ||
    probe.status !== "ok" ||
    !probe.tools?.length ||
    probe.tools.length > MAX_TOOLS ||
    !Number.isSafeInteger(probe.toolCount) ||
    !probe.toolCount ||
    probe.toolCount !== saved.health.toolCount ||
    probe.tools.length > probe.toolCount
  )
    return null;

  const auth = authorization(check);
  if (!auth) return null;
  // Never refresh a token from a scheduling request. Leave the runtime's refresh window free.
  const end =
    auth.status === "connected" && auth.expiresAt
      ? Math.min(checked + LIFETIME_MS, auth.expiresAt.getTime() - TOKEN_REFRESH_SKEW_MS)
      : checked + LIFETIME_MS;
  if (!(now < end)) return null;

  // mcpPermissionTools has already removed batches. Do not retain descriptions, schemas,
  // endpoint details, messages or any other provider-supplied fields.
  const tools = [];
  const names = new Set<string>();
  for (const { name, readOnly, approvalKey } of probe.tools) {
    if (
      typeof name !== "string" ||
      !name ||
      name.length > 200 ||
      name.trim() !== name ||
      name.toLowerCase() === "resume" ||
      names.has(name) ||
      (readOnly !== undefined && typeof readOnly !== "boolean") ||
      approvalKey !== mcpToolName(server.slug, name)
    )
      return null;
    names.add(name);
    tools.push({ name, readOnly, approvalKey });
  }
  return {
    ...scope,
    serverId: server.id,
    revision: server.revision,
    checkedAt: new Date(checked),
    validUntil: new Date(end),
    auth,
    tools,
  };
}

function createStore() {
  // Keep the latest timestamp even on failure or early credential expiry, so a
  // slower, older successful check cannot republish its list.
  const entries = new Map<string, { checked: number; snapshot: Discovery | null }>();
  return {
    /** Called only after the authorized mcp.servers.test health transaction commits. */
    record(check: Check) {
      const scope = tenant(check.actor);
      const key = JSON.stringify([scope.spaceId, scope.userId, check.server.id]);
      const previous = entries.get(key);
      const now = Date.now();
      if (!(check.observedAt instanceof Date)) return;
      const checked = check.observedAt.getTime();
      if (
        !(checked <= now && now < checked + LIFETIME_MS) ||
        (previous && previous.checked > checked)
      )
        return;
      entries.delete(key);
      // The database cannot distinguish two different lists written in the same millisecond.
      const snapshot = previous?.checked === checked ? null : observation(check, scope, now);
      if (entries.size >= MAX_SERVERS) entries.delete(entries.keys().next().value!);
      entries.set(key, { checked, snapshot });
    },

    /** Internal matcher input only. coordinationMcpTools rechecks live policy and grants per bot. */
    read(actor: Scope): readonly Discovery[] {
      const scope = tenant(actor);
      const now = Date.now();
      const result = [];
      for (const [key, entry] of entries) {
        if (entry.checked > now || now >= entry.checked + LIFETIME_MS) {
          entries.delete(key);
          continue;
        }
        const item = entry.snapshot;
        if (!item) continue;
        if (item.validUntil.getTime() <= now) entry.snapshot = null;
        else if (item.spaceId === scope.spaceId && item.userId === scope.userId) result.push(item);
      }
      return structuredClone(result);
    },
  };
}

const stores = new WeakMap<PrismaClient, ReturnType<typeof createStore>>();

/**
 * Use the same root deps.prisma for the probe and launch, never the dispatch transaction.
 * A process restart, eviction or a check on another replica leaves no evidence here.
 * A miss must not trigger a probe. Never expose this store or its results through an RPC.
 */
export function coordinationDiscovery(prisma: PrismaClient) {
  let store = stores.get(prisma);
  if (!store) {
    store = createStore();
    stores.set(prisma, store);
  }
  return store;
}
