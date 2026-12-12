import type { Actor, AgentSkillAssignment, AssignAgentSkillInput } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  IsolationError,
  lockOwner,
  personalOrOrganizationItemIn,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

function scope(actor: Actor, skillId: string) {
  return { skillId, spaceId: actor.spaceId, userId: actor.userId };
}

async function readAssignment(
  tx: Prisma.TransactionClient,
  actor: Actor,
  skillId: string,
): Promise<AgentSkillAssignment> {
  const key = scope(actor, skillId);
  // A policy can only narrow the caller's existing availability. It never grants the skill itself.
  const skill = await tx.agentSkill.findFirst({
    where: { id: skillId, ...personalOrOrganizationItemIn(actor), source: { not: "builtin" } },
    select: {
      policies: {
        where: key,
        select: { mode: true, revision: true, bindings: { select: { botId: true } } },
      },
    },
  });
  if (!skill) throw new IsolationError();
  const agents = await tx.bot.findMany({
    where: { spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const [policy] = skill.policies;
  const selected = new Set(policy?.bindings.map(({ botId }) => botId));
  return {
    skillId,
    mode:
      !policy || policy.mode === "inherit"
        ? "inherit"
        : policy.mode === "selected"
          ? "selected"
          : "disabled",
    revision: policy?.revision ?? 0,
    botIds: agents.filter(({ id }) => selected.has(id)).map(({ id }) => id),
    agents,
  };
}

export function skillAssignments(
  prisma: PrismaClient,
  events?: Pick<ThreadEvents, "publishSpaceChange">,
) {
  return {
    assignment(actor: Actor, skillId: string) {
      return prisma.$transaction((tx) => readAssignment(tx, actor, skillId), {
        isolationLevel: "RepeatableRead",
      });
    },

    async assign(actor: Actor, input: AssignAgentSkillInput) {
      const key = scope(actor, input.skillId);
      const updated = await withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          // Serialize first writes as well as replacements, including an empty selection.
          await lockOwner(tx, actor.userId, `skill-policy:${actor.spaceId}:${input.skillId}`);
          const current = await readAssignment(tx, actor, input.skillId);
          if (current.revision !== input.expectedRevision) {
            throw new ClientError("CONFLICT", "Skill assignment changed. Reload and try again.");
          }
          const requested = new Set(input.botIds);
          const botIds = current.agents.filter(({ id }) => requested.has(id)).map(({ id }) => id);
          if (botIds.length !== requested.size || (input.mode !== "selected" && requested.size)) {
            throw new ClientError("BAD_REQUEST", "Choose available agents in this space.");
          }
          const revision = current.revision + 1;
          const data = { mode: input.mode, revision };
          await tx.agentSkillPolicy.upsert({
            where: { skillId_spaceId_userId: key },
            create: { ...key, ...data },
            update: data,
          });
          await tx.botSkillBinding.deleteMany({ where: key });
          if (botIds.length) {
            await tx.botSkillBinding.createMany({
              data: botIds.map((botId) => ({ ...key, botId })),
            });
          }
          return { ...current, ...data, botIds };
        }),
      );
      if (events?.publishSpaceChange) {
        await bestEffort(
          "signal skill assignment",
          events.publishSpaceChange(actor.spaceId, "capabilities"),
        );
      }
      return updated;
    },
  };
}
