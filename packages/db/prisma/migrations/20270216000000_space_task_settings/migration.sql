BEGIN;

-- A Space's task configuration, as HiFox's Space settings page exposes it.
-- No row means the defaults: public to the organization, no identifier, triage off,
-- one assignee per ticket, estimates measured in hours, sprints off.
CREATE TABLE "space_task_settings" (
  "spaceId" TEXT NOT NULL,
  "identifier" TEXT,
  "purpose" TEXT NOT NULL DEFAULT '',
  "isPublic" BOOLEAN NOT NULL DEFAULT true,
  "triageEnabled" BOOLEAN NOT NULL DEFAULT false,
  "allowMultipleAssignees" BOOLEAN NOT NULL DEFAULT false,
  "estimateUnit" TEXT NOT NULL DEFAULT 'hour',
  "sprintEnabled" BOOLEAN NOT NULL DEFAULT false,
  "sprintMode" TEXT NOT NULL DEFAULT 'manual',
  "sprintLengthDays" INTEGER NOT NULL DEFAULT 14,
  "sprintCooldownDays" INTEGER NOT NULL DEFAULT 14,
  "sprintAutoCreate" INTEGER NOT NULL DEFAULT 2,
  "sprintStartWeekday" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "space_task_settings_pkey" PRIMARY KEY ("spaceId")
);

CREATE INDEX "space_task_settings_spaceId_idx" ON "space_task_settings" ("spaceId");
ALTER TABLE "space_task_settings" ADD CONSTRAINT "space_task_settings_spaceId_fkey"
  FOREIGN KEY ("spaceId") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
