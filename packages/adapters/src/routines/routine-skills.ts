import type { SkillRecord } from "@rakazo/core";
import { expandSkillReferencesInPrompt } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { routineActorVisibleWhere } from "@rakazo/db";
import { listAgentSkillRecords, skillReadDisabled } from "../tools/skill-tools.js";
import { ROUTINE_WATCH_NOTE_START } from "./routine-watch.prompt.js";

type Scope = {
  userId: string;
  spaceId: string;
  botId: string;
  routineId: string | null;
  clientNonce?: string | null;
};

// A queued task can predate revocation or contain several expanded skills. Never
// try to remove a body by guessing where subsequent user instructions begin.
export async function blockedRoutineSkill(
  prisma: PrismaClient,
  scope: Scope,
  prompt: string,
  bot: { disabledBuiltinTools: string[] },
  catalog?: readonly SkillRecord[],
) {
  if (!/^Use skill: [^\n]+\n\n/.test(prompt)) return false;
  const { userId, spaceId, botId, routineId } = scope;
  if (!routineId || skillReadDisabled(bot)) return true;
  // Only user-initiated runs can borrow a shared routine. Scheduled jobs stay owner-bound.
  const manual = scope.clientNonce?.startsWith(`routine-run:${userId}:`);
  const current = await prisma.routine.findFirst({
    where: {
      id: routineId,
      ...(!manual ? { userId } : {}),
      spaceId,
      botId,
      bot: { spaceId, archivedAt: null },
      AND: [routineActorVisibleWhere(userId)],
      // A member's private routine cannot follow the Bot into a shared chat.
      OR: [{ memberUserId: null }, { bot: { conversationMode: "private" } }],
    },
    select: { prompt: true },
  });
  if (!current) return true;
  const skills = catalog ?? (await listAgentSkillRecords(prisma, scope));
  const rebuilt = expandSkillReferencesInPrompt(current.prompt, skills);
  if (rebuilt === current.prompt) {
    // Older editors could save a fully expanded instruction. Accept only
    // an exact live body, never a prefix of a previous or additional body.
    const matched = skills.some((item) => {
      const body = `Use skill: ${item.name}\n\n${item.content.trim()}`;
      return (
        rebuilt === body ||
        (rebuilt.startsWith(`${body}\n\n`) && !rebuilt.slice(body.length).includes("\nUse skill: "))
      );
    });
    if (!matched) return true;
  }
  return prompt !== rebuilt && !prompt.startsWith(rebuilt + ROUTINE_WATCH_NOTE_START);
}
