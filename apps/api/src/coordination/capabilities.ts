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
import { disabledBuiltinToolSet, hasLab, resolveLabs } from "@rakazo/contracts";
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

type Scope = Pick<Actor, "spaceId" | "userId">;
type Deps = Parameters<typeof coordinationMcpTools>[0] & {
  deploymentLabs?: readonly LabFeature[];
  billingEnabled: boolean;
  /** For a transaction client, the runtime's organization lookup needs its own root client. */
  organizationModelPrisma?: PrismaClient;
  /** The same configured defaults passed to the run selector, without model keys. */
  defaults?: DeploymentModelDefaults;
  hostedProvider?: string;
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
      computer: { select: { spaceId: true, state: true, restorePending: true } },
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
function blocked(bot: Agent, scope: Scope, funded: boolean) {
  const disabled = disabledBuiltinToolSet(bot.disabledBuiltinTools);
  if (disabled.has("ticket_get")) return "ticket_get";
  if (disabled.has("ticket_comment")) return "ticket_comment";
  if (!funded) return "quota";
  if (bot._count.runs >= bot.maxTaskConcurrency) return "capacity";
  const pc = bot.computer;
  if (
    bot.computerSwitching ||
    (bot.computerId &&
      (!pc || pc.spaceId !== scope.spaceId || pc.state !== "running" || pc.restorePending))
  )
    return "computer";
  return null;
}

const skillKey = (value: string) => value.trim().toLowerCase();
const isMcp = (key: string) => key.startsWith("mcp:") || key.startsWith("mcp__");
const isSkill = (key: string) =>
  key.startsWith("skill:") || key.startsWith("skill-id:") || (!isMcp(key) && !key.includes(":"));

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

function provides(key: string, id: string, skills: Set<string>, tools: Set<string> | undefined) {
  if (key.startsWith("agent:")) return key === `agent:${id}`;
  if (isMcp(key)) return tools?.has(key);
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
  const needs = [...new Set(plan.nodes.flatMap((node) => node.capabilities ?? []))];
  const profiles = await Promise.all(
    bots.map(async (bot) => {
      const reason = blocked(bot, scope, funded) ?? ((await hasModel(bot)) ? null : "model");
      const skills = reason ? new Set<string>() : await skillsFor(prisma, scope, bot, needs);
      return { botId: bot.id, name: bot.name, activeTasks: bot._count.runs, reason, skills };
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
    const candidates = [];
    const excluded = [];
    let closest = required;
    for (const { botId, name, activeTasks, reason, skills } of profiles) {
      if (reason) {
        excluded.push({ botId, reason, missingCapabilities: [] });
        continue;
      }
      const missing = required.filter((key) => !provides(key, botId, skills, tools.get(botId)));
      if (missing.length < closest.length) closest = missing;
      if (missing.length)
        excluded.push({ botId, reason: "capabilities", missingCapabilities: missing });
      else candidates.push({ botId, name, activeTasks });
    }
    // A union across agents could incorrectly report that a split requirement is satisfied.
    return { nodeKey: node.key, candidates, excluded, missingCapabilities: closest };
  });
}
