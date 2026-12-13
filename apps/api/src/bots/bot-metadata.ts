import type { Actor, BotTemplateOrigin, ListedBot } from "@rakazo/contracts";
import {
  BOT_TEMPLATE_IMPORT_KEY_PREFIX,
  BotTemplateContentSchema,
  FIRST_BOT_SPAWN_KEY,
  hasTaskAssignmentPausedFlag,
  readPlanningRoleFlag,
  SHARED_BOT_TEMPLATE_PREFIX,
} from "@rakazo/contracts";
import { findBotTemplate } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";

const PRESET_SPAWN_KEY_PREFIX = "preset:";

type MetadataPrisma = Partial<Pick<PrismaClient, "agentImport" | "bot" | "botTemplateShare">>;

type ImportOriginRow = {
  botId: string;
  source: string;
  importKey: string | null;
};

type SharedTemplateMetadata = {
  name: string;
  instructions: string;
  version?: number;
};

function extractTemplateId(importKey: string | null | undefined): string | undefined {
  if (!importKey?.startsWith(BOT_TEMPLATE_IMPORT_KEY_PREFIX)) return undefined;
  const id = importKey.slice(BOT_TEMPLATE_IMPORT_KEY_PREFIX.length).trim();
  return id || undefined;
}

export function resolveBotTemplateOrigin(input: {
  instructions: string;
  spawnKey: string | null;
  importRow?: Pick<ImportOriginRow, "source" | "importKey">;
  sharedTemplates?: ReadonlyMap<string, SharedTemplateMetadata>;
}): BotTemplateOrigin {
  const templateId = extractTemplateId(input.importRow?.importKey);
  if (input.importRow?.source === "template" || templateId) {
    if (templateId) {
      const builtin = findBotTemplate(templateId);
      if (builtin) {
        return {
          kind: "template",
          templateId: builtin.id,
          label: builtin.name,
          version: builtin.version,
          customized: input.instructions.trim() !== builtin.instructions.trim(),
          community: false,
        };
      }
      if (templateId.startsWith(SHARED_BOT_TEMPLATE_PREFIX)) {
        const shared = input.sharedTemplates?.get(templateId);
        if (shared) {
          return {
            kind: "template",
            templateId,
            label: shared.name,
            ...(shared.version ? { version: shared.version } : {}),
            customized: input.instructions.trim() !== shared.instructions.trim(),
            community: true,
          };
        }
        return { kind: "template", templateId, community: true };
      }
      return { kind: "template", templateId };
    }
    return { kind: "template" };
  }

  if (input.spawnKey === FIRST_BOT_SPAWN_KEY) {
    return { kind: "preset", templateId: FIRST_BOT_SPAWN_KEY, label: "Onboarding" };
  }
  if (input.spawnKey?.startsWith(PRESET_SPAWN_KEY_PREFIX)) {
    const label = input.spawnKey.slice(PRESET_SPAWN_KEY_PREFIX.length).trim();
    return {
      kind: "preset",
      templateId: input.spawnKey,
      ...(label ? { label } : {}),
    };
  }
  return { kind: "custom" };
}

async function readSharedTemplateMetadata(
  prisma: MetadataPrisma,
  templateIds: readonly string[],
): Promise<Map<string, SharedTemplateMetadata>> {
  const result = new Map<string, SharedTemplateMetadata>();
  if (templateIds.length === 0 || typeof prisma.botTemplateShare?.findMany !== "function") {
    return result;
  }
  const rows = await runAsSystem("read shared bot template metadata for bot views", () =>
    prisma.botTemplateShare!.findMany({
      where: { templateId: { in: [...templateIds] } },
      orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }],
      select: { templateId: true, version: true, status: true, template: true },
    }),
  );
  if (!Array.isArray(rows)) return result;
  const sorted = [...rows].sort(
    (left, right) => Number(right.status === "approved") - Number(left.status === "approved"),
  );
  for (const row of sorted) {
    if (result.has(row.templateId)) continue;
    const parsed = BotTemplateContentSchema.safeParse(row.template);
    if (!parsed.success) continue;
    result.set(row.templateId, {
      name: parsed.data.name,
      instructions: parsed.data.instructions,
      ...(typeof row.version === "number" && row.version > 0 ? { version: row.version } : {}),
    });
  }
  return result;
}

export async function enrichListedBots<T extends ListedBot>(
  prisma: MetadataPrisma,
  actor: Pick<Actor, "spaceId">,
  bots: T[],
): Promise<T[]> {
  if (bots.length === 0) return bots;
  const botIds = bots.map((bot) => bot.id);
  const [importRows, rawBots] = await Promise.all([
    typeof prisma.agentImport?.findMany === "function"
      ? prisma.agentImport.findMany({
          where: { spaceId: actor.spaceId, botId: { in: botIds } },
          orderBy: [{ createdAt: "desc" }],
          select: { botId: true, source: true, importKey: true },
        })
      : Promise.resolve([] as ImportOriginRow[]),
    typeof prisma.bot?.findMany === "function"
      ? prisma.bot.findMany({
          where: { spaceId: actor.spaceId, id: { in: botIds } },
          select: { id: true, disabledBuiltinTools: true },
        })
      : Promise.resolve([] as Array<{ id: string; disabledBuiltinTools: string[] }>),
  ]);

  const importsByBot = new Map<string, ImportOriginRow>();
  if (Array.isArray(importRows)) {
    for (const row of importRows) {
      const existing = importsByBot.get(row.botId);
      const isTemplate = row.source === "template" || Boolean(extractTemplateId(row.importKey));
      if (!existing) {
        importsByBot.set(row.botId, row);
      } else if (
        isTemplate &&
        existing.source !== "template" &&
        !extractTemplateId(existing.importKey)
      ) {
        importsByBot.set(row.botId, row);
      }
    }
  }

  const sharedTemplateIds = [
    ...new Set(
      [...importsByBot.values()]
        .map((row) => extractTemplateId(row.importKey))
        .filter((id): id is string => Boolean(id?.startsWith(SHARED_BOT_TEMPLATE_PREFIX))),
    ),
  ];
  const sharedTemplates = await readSharedTemplateMetadata(prisma, sharedTemplateIds);

  const pausedByBot = new Map<string, boolean>();
  const rawToolsByBot = new Map<string, string[]>();
  if (Array.isArray(rawBots)) {
    for (const row of rawBots) {
      pausedByBot.set(row.id, hasTaskAssignmentPausedFlag(row.disabledBuiltinTools));
      rawToolsByBot.set(row.id, row.disabledBuiltinTools);
    }
  }

  return bots.map((bot) => ({
    ...bot,
    templateOrigin: resolveBotTemplateOrigin({
      instructions: bot.instructions,
      spawnKey: bot.spawnKey,
      importRow: importsByBot.get(bot.id),
      sharedTemplates,
    }),
    taskAssignmentPaused: pausedByBot.get(bot.id) ?? bot.taskAssignmentPaused ?? false,
    planningRole: rawToolsByBot.has(bot.id)
      ? readPlanningRoleFlag(rawToolsByBot.get(bot.id), bot.spawnKey)
      : (bot.planningRole ?? readPlanningRoleFlag(undefined, bot.spawnKey)),
  }));
}

export async function enrichBot<T extends ListedBot>(
  prisma: MetadataPrisma,
  actor: Pick<Actor, "spaceId">,
  bot: T,
): Promise<T> {
  const [enriched] = await enrichListedBots(prisma, actor, [bot]);
  return enriched ?? bot;
}
