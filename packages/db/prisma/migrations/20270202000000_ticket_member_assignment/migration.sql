BEGIN;

ALTER TABLE "tickets" ADD COLUMN "assigneeUserId" TEXT;
CREATE INDEX "tickets_spaceId_assigneeUserId_idx" ON "tickets" ("spaceId", "assigneeUserId");

-- Clear only the assignee when a member leaves. The ticket stays in the space.
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_spaceId_assigneeUserId_fkey"
    FOREIGN KEY ("spaceId", "assigneeUserId") REFERENCES "space_members" ("spaceId", "userId")
    ON DELETE SET NULL ("assigneeUserId") ON UPDATE CASCADE;

COMMIT;
