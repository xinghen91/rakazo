import type { DeploymentModelDefaults, ModelChoice } from "@rakazo/adapters";
import {
  listAgentSkillRecords,
  memberOrganizationMainModel,
  modelProviderAllowed,
  modelProviderAllowlist,
  ORGANIZATION_MODEL_CONNECTION_PREFIX,
  selectConfiguredModel,
  selectedOrganizationModelConnection,
} from "@rakazo/adapters";
import type { Actor, LabFeature } from "@rakazo/contracts";
import { disabledBuiltinToolSet, hasLab, isBuiltinToolName, resolveLabs } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  appliedModelRole,
  currentDbContext,
  findModelCredential,
  findModelCredentialById,
  IsolationError,
  LIVE_ORGANIZATION,
  memberHasModelAccess,
  readSpacePolicy,
  taughtSkillVisibleWhere,
} from "@rakazo/db";
import { coordinationMcpTools } from "./capabilities-mcp.js";
import type { CoordinationResourceLimits, ProgressAssignment } from "./execution.js";

type Scope = Pick<Actor, "spaceId" | "userId">;
type ToolUsageInput = ReadonlyMap<string, number> | Readonly<Record<string, number>>;
type Deps = Parameters<typeof coordinationMcpTools>[0] & {
  deploymentLabs?: readonly LabFeature[];
  billingEnabled: boolean;
  /** For a transaction client, the runtime's organization lookup needs its own root client. */
  organizationModelPrisma?: PrismaClient;
  /** The same configured defaults passed to the run selector, without model keys. */
  defaults?: DeploymentModelDefaults;
  hostedProvider?: string;
  resourceLimits?: CoordinationResourceLimits;
  activeToolUsage?: ToolUsageInput;
};
type Node = Pick<CoordinationPlan["nodes"][number], "key" | "capabilities">;

export async function requireCoordinationMember(
  prisma: Pick<PrismaClient, "spaceMember">,
  scope: Scope,
  labs: Deps["deploymentLabs"],
) {
  const context = currentDbContext();
  if (
    context?.kind !== "tenant" ||
    context.userId !== scope.userId ||
    context.spaceId !== scope.spaceId
  )
    throw new IsolationError();
  const membership = await prisma.spaceMember.findFirst({
    where: {
      ...scope,
      space: { deletingAt: null, pausedAt: null, organization: LIVE_ORGANIZATION },
      member: { user: { deactivatedAt: null } },
    },
    select: { member: { select: { user: { select: { labs: true } } } } },
  });
  if (!membership || !hasLab(resolveLabs(membership.member.user.labs, labs), "board"))
    throw new IsolationError();
}

async function mainModel({ prisma, organizationModelPrisma }: Deps, scope: Scope) {
  const shared = await memberOrganizationMainModel(prisma, scope);
  if (shared?.organizationConnectionId) {
    // Switching async context cannot change RLS on an open transaction. Never change
    // its session settings or guess that the saved organization selection is still valid.
    const lookup = organizationModelPrisma ?? prisma;
    if (typeof lookup.$transaction !== "function") return false;
    const authorized = await selectedOrganizationModelConnection(
      lookup,
      scope,
      ORGANIZATION_MODEL_CONNECTION_PREFIX + shared.organizationConnectionId,
      shared.provider,
      shared.modelId,
    );
    return authorized ? shared : false;
  }
  const { primary } = await appliedModelRole(prisma, scope, "main");
  if (!primary) return null;
  const credential = primary.creditOfferingId
    ? null
    : primary.credentialId
      ? await findModelCredentialById(prisma, scope, primary.credentialId, primary.provider)
      : await findModelCredential(prisma, scope, primary.provider, primary.modelId);
  if (primary.credentialId && !credential) return false;
  return { ...primary, credential };
}

/** Configuration only. No network validation, secret loading, or credential refresh. */
async function modelCheck(deps: Deps, scope: Scope) {
  const { prisma, defaults = {}, hostedProvider } = deps;
  const [main, { model: locked }] = await Promise.all([
    mainModel(deps, scope),
    readSpacePolicy(prisma, scope.spaceId),
  ]);
  if (main === false) return () => false;
  const allowed = modelProviderAllowlist();
  return async (bot: ModelChoice) => {
    const override = locked
      ? {
          modelProvider: locked.provider,
          modelId: locked.modelId,
          thinkingLevel: null,
          modelCredentialId: null,
        }
      : bot;
    const { modelProvider, modelId, modelCredentialId } = override;
    const overrideCredential =
      modelProvider && modelId
        ? (modelCredentialId &&
            (await findModelCredentialById(prisma, scope, modelCredentialId, modelProvider))) ||
          (await findModelCredential(prisma, scope, modelProvider, modelId))
        : null;
    const selected = selectConfiguredModel({
      main,
      defaults,
      override,
      overrideCredential,
      hostedProvider,
    });
    return Boolean(
      selected.provider &&
        selected.id &&
        modelProviderAllowed(allowed, selected.provider) &&
        (!locked || (locked.provider === selected.provider && locked.modelId === selected.id)),
    );
  };
}

async function agents(prisma: PrismaClient, scope: Scope) {
  return prisma.bot.findMany({
    where: { ...scope, archivedAt: null },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      disabledBuiltinTools: true,
      maxTaskConcurrency: true,
      modelProvider: true,
      modelId: true,
      modelCredentialId: true,
      thinkingLevel: true,
      computerId: true,
      computerSwitching: true,
      computer: {
        select: {
          spaceId: true,
          kind: true,
          state: true,
          restorePending: true,
          controlHolder: true,
          controlLeaseExpiresAt: true,
          controlBotId: true,
        },
      },
      _count: {
        select: {
          runs: {
            where: { ...scope, trigger: "tickets", status: { in: [...ACTIVE_RUN_STATUSES] } },
          },
        },
      },
    },
  });
}

type Agent = Awaited<ReturnType<typeof agents>>[number];
const DISPATCHABLE_COMPUTER_STATES = new Set(["running", "stopped", "suspended"]);
type ResourceContext = {
  limits?: CoordinationResourceLimits;
  computerRuns: ReadonlyMap<string, number>;
  computerLeases: ReadonlyMap<string, readonly { botId: string; runId: string }[]>;
  now: number;
};

function minDefined(...values: Array<number | undefined>) {
  let best: number | undefined;
  for (const value of values) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      best = best === undefined ? value : Math.min(best, value);
    }
  }
  return best;
}

function blocked(bot: Agent, scope: Scope, funded: boolean, resources: ResourceContext) {
  const disabled = disabledBuiltinToolSet(bot.disabledBuiltinTools);
  if (disabled.has("ticket_get")) return "ticket_get";
  if (disabled.has("ticket_comment")) return "ticket_comment";
  if (!funded) return "quota";
  const agentLimit =
    minDefined(
      bot.maxTaskConcurrency,
      resources.limits?.maxAgentConcurrency,
      resources.limits?.agentConcurrency?.[bot.id],
    ) ?? bot.maxTaskConcurrency;
  if (bot._count.runs >= agentLimit) return "capacity";
  const pc = bot.computer;
  if (
    bot.computerSwitching ||
    (bot.computerId &&
      (!pc ||
        pc.spaceId !== scope.spaceId ||
        (pc.kind !== "none" && !DISPATCHABLE_COMPUTER_STATES.has(pc.state)) ||
        pc.restorePending ||
        (pc.controlHolder === "user" &&
          (!pc.controlLeaseExpiresAt || pc.controlLeaseExpiresAt.getTime() > resources.now))))
  )
    return "computer";
  if (bot.computerId) {
    const leases = resources.computerLeases.get(bot.computerId) ?? [];
    const activeOnComputer = Math.max(
      resources.computerRuns.get(bot.computerId) ?? 0,
      leases.length,
    );
    const computerLimit = minDefined(
      resources.limits?.maxComputerConcurrency,
      resources.limits?.computerConcurrency?.[bot.computerId],
    );
    if (computerLimit !== undefined && activeOnComputer >= computerLimit)
      return "computer_capacity";
    if (computerLimit === undefined && leases.some((lease) => lease.botId !== bot.id))
      return "computer_capacity";
  }
  return null;
}

const skillKey = (value: string) => value.trim().toLowerCase();
const isMcp = (key: string) => key.startsWith("mcp:") || key.startsWith("mcp__");
const isBuiltinTool = (key: string) => key.startsWith("tool:");
const isSkill = (key: string) =>
  key.startsWith("skill:") || key.startsWith("skill-id:") || (!isMcp(key) && !key.includes(":"));

function mcpToolKeys(key: string): { aliases: string[]; serverKey?: string } {
  if (key.startsWith("mcp:")) {
    const parts = key.split(":");
    if (parts.length === 3 && parts[1] && parts[2]) {
      const [, slug, tool] = parts;
      return {
        aliases: [key, `mcp__${slug}__${tool}`],
        serverKey: `mcp:${slug}`,
      };
    }
    return { aliases: [key] };
  }
  if (key.startsWith("mcp__")) {
    const rest = key.slice(5);
    const split = rest.indexOf("__");
    if (split > 0 && split + 2 < rest.length) {
      const slug = rest.slice(0, split);
      const tool = rest.slice(split + 2);
      return {
        aliases: [key, `mcp:${slug}:${tool}`],
        serverKey: `mcp:${slug}`,
      };
    }
  }
  return { aliases: [key] };
}

function normalizeUsage(usage?: ToolUsageInput) {
  const counts = new Map<string, number>();
  if (!usage) return counts;
  const entries = usage instanceof Map ? [...usage.entries()] : Object.entries(usage);
  for (const [key, count] of entries) {
    if (!Number.isFinite(count) || count <= 0) continue;
    const { aliases, serverKey } = mcpToolKeys(key);
    for (const alias of aliases) counts.set(alias, Math.max(counts.get(alias) ?? 0, count));
    if (serverKey && key !== serverKey)
      counts.set(serverKey, Math.max(counts.get(serverKey) ?? 0, count));
  }
  return counts;
}

/** Count active in-flight usage per capability/tool across the plan's current assignments. */
export function activePlanToolUsage(
  plan: { nodes: readonly Node[] },
  assignments: readonly Pick<ProgressAssignment, "nodeKey" | "stopped">[],
  activeStatusByNode?: ReadonlyMap<string, boolean>,
) {
  const counts = new Map<string, number>();
  const nodes = new Map(plan.nodes.map((node) => [node.key, node]));
  for (const item of assignments) {
    if (item.stopped) continue;
    if (activeStatusByNode && !activeStatusByNode.get(item.nodeKey)) continue;
    const node = nodes.get(item.nodeKey);
    if (!node?.capabilities?.length) continue;
    const seenServers = new Set<string>();
    for (const key of new Set(node.capabilities)) {
      const { aliases, serverKey } = mcpToolKeys(key);
      for (const alias of aliases) counts.set(alias, (counts.get(alias) ?? 0) + 1);
      if (serverKey && !seenServers.has(serverKey)) {
        seenServers.add(serverKey);
        counts.set(serverKey, (counts.get(serverKey) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** Return capability keys whose configured tool/server concurrency limit is currently full. */
export function toolConcurrencyBlock(
  required: readonly string[],
  limits?: CoordinationResourceLimits,
  activeToolUsage?: ToolUsageInput,
) {
  if (!limits || (!limits.maxToolConcurrency && !limits.toolConcurrency)) return [];
  const counts = normalizeUsage(activeToolUsage);
  const congested: string[] = [];
  for (const key of new Set(required)) {
    const { aliases, serverKey } = mcpToolKeys(key);
    const explicitToolLimit = minDefined(
      ...aliases.map((alias) => limits.toolConcurrency?.[alias]),
    );
    const defaultToolLimit =
      isMcp(key) || isBuiltinTool(key) ? limits.maxToolConcurrency : undefined;
    const toolLimit = minDefined(explicitToolLimit, defaultToolLimit);
    const toolUsed = Math.max(0, ...aliases.map((alias) => counts.get(alias) ?? 0));
    if (toolLimit !== undefined && toolUsed >= toolLimit) {
      congested.push(key);
      continue;
    }
    if (serverKey) {
      const serverLimit = limits.toolConcurrency?.[serverKey];
      const serverUsed = counts.get(serverKey) ?? 0;
      if (
        typeof serverLimit === "number" &&
        Number.isSafeInteger(serverLimit) &&
        serverLimit >= 0 &&
        serverUsed >= serverLimit
      ) {
        congested.push(key);
      }
    }
  }
  return congested;
}

/** Select the waiting reason and missing capabilities for an unmatched node without mislabeling resource waits as missing capabilities. */
export function waitingReasonForMatch(
  match:
    | {
        blockReason?: string;
        excluded: readonly { reason: string }[];
        missingCapabilities: readonly string[];
      }
    | undefined,
) {
  if (!match) return { reason: "agent", missing: [] as string[] };
  if (
    match.blockReason === "tool_capacity" ||
    match.excluded.some((e) => e.reason === "tool_capacity")
  )
    return { reason: "tool_capacity", missing: [...match.missingCapabilities] };
  if (match.excluded.some((e) => e.reason === "capabilities"))
    return { reason: "capabilities", missing: [...match.missingCapabilities] };
  if (match.excluded.length > 0)
    return { reason: match.excluded[0]!.reason, missing: [] as string[] };
  return { reason: "agent", missing: [...match.missingCapabilities] };
}

async function skillsFor(prisma: PrismaClient, scope: Scope, bot: Agent, needs: string[]) {
  const owner = { ...scope, botId: bot.id };
  const skills = new Set<string>();
  if (needs.some((key) => key.startsWith("taught:"))) {
    const taught = await prisma.taughtSkill.findMany({
      where: {
        ...owner,
        status: "saved",
        AND: [
          taughtSkillVisibleWhere(null),
          { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        ],
      },
      select: { id: true },
    });
    for (const skill of taught) skills.add(`taught:${skill.id}`);
  }
  if (disabledBuiltinToolSet(bot.disabledBuiltinTools).has("skill_read") || !needs.some(isSkill))
    return skills;
  for (const skill of await listAgentSkillRecords(prisma, owner)) {
    skills.add(`skill-id:${skill.id}`);
    skills.add(`skill:${skillKey(skill.name)}`);
  }
  return skills;
}

function provides(
  key: string,
  id: string,
  disabled: ReadonlySet<string>,
  skills: Set<string>,
  tools: Set<string> | undefined,
) {
  if (key.startsWith("agent:")) return key === `agent:${id}`;
  if (isMcp(key)) return tools?.has(key);
  if (isBuiltinTool(key)) {
    const name = key.slice(5).trim();
    return isBuiltinToolName(name) && !disabled.has(name);
  }
  if (key.startsWith("taught:") || key.startsWith("skill-id:")) return skills.has(key);
  if (!isSkill(key)) return false;
  const name = key.startsWith("skill:") ? key.slice(6) : key;
  return !!name && skills.has(`skill:${skillKey(name)}`);
}

/**
 * Match every requirement on one agent. Bare names mean skills. Explicit keys are
 * skill:<name>, skill-id:<id>, taught:<id>, agent:<id>, mcp:<slug>:<tool> or the
 * runtime mcp__<slug>__<tool>. Role text and registration convey no permissions.
 * Results are advisory and must be recomputed at dispatch, never persisted as grants.
 */
export async function matchCoordinationCapabilities(
  deps: Deps,
  { spaceId, userId }: Scope,
  plan: { nodes: readonly Node[] },
) {
  const scope = { spaceId, userId };
  const { prisma } = deps;
  await requireCoordinationMember(prisma, scope, deps.deploymentLabs);
  const [bots, funded] = await Promise.all([
    agents(prisma, scope),
    !deps.billingEnabled || memberHasModelAccess(prisma, scope),
  ]);
  const hasModel = funded && bots.length ? await modelCheck(deps, scope) : () => false;
  bots.sort((a, b) => a._count.runs - b._count.runs);
  const now = Date.now();
  const computerRuns = new Map<string, number>();
  const computerIds = new Set<string>();
  for (const bot of bots) {
    if (!bot.computerId) continue;
    computerIds.add(bot.computerId);
    computerRuns.set(bot.computerId, (computerRuns.get(bot.computerId) ?? 0) + bot._count.runs);
  }
  const computerLeases = new Map<string, { botId: string; runId: string }[]>();
  if (computerIds.size > 0 && typeof prisma.computerExecutionLease?.findMany === "function") {
    const leases = await prisma.computerExecutionLease.findMany({
      where: { computerId: { in: [...computerIds] }, expiresAt: { gt: new Date(now) } },
      select: { computerId: true, botId: true, runId: true },
    });
    for (const lease of leases) {
      const list = computerLeases.get(lease.computerId) ?? [];
      list.push({ botId: lease.botId, runId: lease.runId });
      computerLeases.set(lease.computerId, list);
    }
  }
  const resources: ResourceContext = {
    limits: deps.resourceLimits,
    computerRuns,
    computerLeases,
    now,
  };
  const needs = [...new Set(plan.nodes.flatMap((node) => node.capabilities ?? []))];
  const profiles = await Promise.all(
    bots.map(async (bot) => {
      const reason =
        blocked(bot, scope, funded, resources) ?? ((await hasModel(bot)) ? null : "model");
      const skills = reason ? new Set<string>() : await skillsFor(prisma, scope, bot, needs);
      return {
        botId: bot.id,
        name: bot.name,
        activeTasks: bot._count.runs,
        disabled: disabledBuiltinToolSet(bot.disabledBuiltinTools),
        reason,
        skills,
      };
    }),
  );
  const tools = needs.some(isMcp)
    ? await coordinationMcpTools(
        deps,
        profiles.filter((p) => !p.reason).map((p) => p.botId),
      )
    : new Map<string, Set<string>>();
  return plan.nodes.map((node) => {
    const required = [...new Set(node.capabilities)];
    const congested = toolConcurrencyBlock(required, deps.resourceLimits, deps.activeToolUsage);
    if (congested.length) {
      return {
        nodeKey: node.key,
        candidates: [],
        excluded: profiles.map(({ botId, reason }) => ({
          botId,
          reason: reason ?? "tool_capacity",
          missingCapabilities: reason ? [] : congested,
        })),
        missingCapabilities: congested,
        blockReason: "tool_capacity" as const,
      };
    }
    const candidates = [];
    const excluded = [];
    let closest = required;
    for (const { botId, name, activeTasks, disabled, reason, skills } of profiles) {
      if (reason) {
        excluded.push({ botId, reason, missingCapabilities: [] });
        continue;
      }
      const missing = required.filter(
        (key) => !provides(key, botId, disabled, skills, tools.get(botId)),
      );
      if (missing.length < closest.length) closest = missing;
      if (missing.length)
        excluded.push({ botId, reason: "capabilities", missingCapabilities: missing });
      else candidates.push({ botId, name, activeTasks });
    }
    // A union across agents could incorrectly report that a split requirement is satisfied.
    return { nodeKey: node.key, candidates, excluded, missingCapabilities: closest };
  });
}
