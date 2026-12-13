import type { PrismaClient } from "@rakazo/db";
import { resolveEffectiveGitWorkspaceConfig } from "@rakazo/db";
import { formatGitWorkspaceNote } from "./git-workspace.prompt.js";

/**
 * Loads effective Git settings and repositories for a run's space/organization/bot scope
 * and formats them as a turn prompt note. Returns undefined when unconfigured.
 */
export async function loadGitWorkspaceNote(
  prisma: Partial<Pick<PrismaClient, "gitSettings" | "gitRepository" | "space">>,
  scope: {
    organizationId?: string | null;
    spaceId: string;
    botId?: string | null;
  },
): Promise<string | undefined> {
  if (!prisma.gitSettings?.findUnique || !prisma.gitRepository?.findMany) {
    return undefined;
  }
  const config = await resolveEffectiveGitWorkspaceConfig(
    {
      gitSettings: prisma.gitSettings,
      gitRepository: prisma.gitRepository,
      space: prisma.space,
    },
    scope,
  );
  if (!config) return undefined;
  return formatGitWorkspaceNote(config);
}
