BEGIN;

-- A crew leader's assessment of one member's work on a ticket. HiFox keeps these with the
-- ticket so the next run can read how each member did.
CREATE TABLE "crew_evaluations" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ticketId" TEXT NOT NULL REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "crewId" TEXT NOT NULL,
  "memberBotId" TEXT NOT NULL,
  "authorUserId" TEXT,
  "authorBotId" TEXT,
  "rating" INTEGER NOT NULL,
  "note" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("rating" BETWEEN 1 AND 5)
);
CREATE INDEX "crew_evaluations_ticket_created_idx"
  ON "crew_evaluations" ("ticketId", "createdAt", "id");
CREATE INDEX "crew_evaluations_crew_idx" ON "crew_evaluations" ("spaceId", "crewId");

-- A ticket's own conversation thread, which a summon opens fresh for one run.
ALTER TABLE "threads" ADD COLUMN "ticketId" TEXT REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "threads_ticketId_idx" ON "threads" ("ticketId");

ALTER TABLE "crew_evaluations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "crew_evaluations_tenant" ON "crew_evaluations"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "crew_evaluations_system" ON "crew_evaluations"
  USING ((SELECT app_rls_bypass()));

COMMIT;
