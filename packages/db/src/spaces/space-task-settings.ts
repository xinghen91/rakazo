import type { SaveSpaceTaskSettings, SpaceTaskSettings } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import type { PrismaClient } from "../database/client.js";
import { isSpaceOwner, requireSpaceOwner } from "./space-members.js";

type SpaceRef = { spaceId: string; userId: string };
type SettingsDb = Pick<PrismaClient, "spaceTaskSettings">;

/** The Space's task configuration, with defaults standing in for anything never set. */
export async function readSpaceTaskSettings(
  db: SettingsDb,
  spaceId: string,
): Promise<SaveSpaceTaskSettings> {
  const row = await db.spaceTaskSettings.findUnique({ where: { spaceId } });
  if (!row) return DEFAULT_SPACE_TASK_SETTINGS;
  return {
    identifier: row.identifier,
    purpose: row.purpose,
    isPublic: row.isPublic,
    triageEnabled: row.triageEnabled,
    triageOwnerUserId: row.triageOwnerUserId,
    allowMultipleAssignees: row.allowMultipleAssignees,
    estimateUnit: row.estimateUnit as SaveSpaceTaskSettings["estimateUnit"],
    sprintEnabled: row.sprintEnabled,
    sprintMode: row.sprintMode as SaveSpaceTaskSettings["sprintMode"],
    sprintLengthDays: row.sprintLengthDays,
    sprintCooldownDays: row.sprintCooldownDays,
    sprintAutoCreate: row.sprintAutoCreate,
    sprintStartWeekday: row.sprintStartWeekday,
    sprintAutoIncludeActive: row.sprintAutoIncludeActive,
    sprintAutoIncludeCompleted: row.sprintAutoIncludeCompleted,
    sprintAutoMatchDueDate: row.sprintAutoMatchDueDate,
  };
}

/** The configuration as this member sees it; only an owner may change it. */
export async function spaceTaskSettingsView(
  db: SettingsDb & Pick<PrismaClient, "spaceMember">,
  ref: SpaceRef,
): Promise<SpaceTaskSettings> {
  const [settings, canManage] = await Promise.all([
    readSpaceTaskSettings(db, ref.spaceId),
    isSpaceOwner(db, ref),
  ]);
  return { ...settings, canManage };
}

/** Replaces the whole configuration. Anyone but an owner is refused. */
export async function saveSpaceTaskSettings(
  prisma: Pick<PrismaClient, "spaceTaskSettings" | "spaceMember" | "$transaction">,
  ref: SpaceRef,
  settings: SaveSpaceTaskSettings,
): Promise<SpaceTaskSettings> {
  await prisma.$transaction(async (tx) => {
    await requireSpaceOwner(tx, ref);
    await tx.spaceTaskSettings.upsert({
      where: { spaceId: ref.spaceId },
      create: { spaceId: ref.spaceId, ...settings },
      update: settings,
    });
  });
  return { ...settings, canManage: true };
}
