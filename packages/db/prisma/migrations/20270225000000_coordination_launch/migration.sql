BEGIN;
-- A proposal stays immutable. Its optional execution shares the same owner and tenant policy.
-- Keep the start receipt even if a ticket is deleted, so retries cannot recreate the work.
ALTER TABLE "coordination_drafts"
    ADD COLUMN "rootTicketId" TEXT REFERENCES "tickets" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD COLUMN "startRequestId" TEXT,
    ADD COLUMN "phase" TEXT,
    ADD COLUMN "controlRevision" INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "coordination_launch_state" CHECK (
      ("phase" IS NULL AND "controlRevision" = 0 AND "rootTicketId" IS NULL AND "startRequestId" IS NULL)
      OR ("state" = 'draft' AND "phase" IS NOT NULL AND "phase" IN ('active', 'paused', 'canceled')
          AND "controlRevision" > 0 AND "startRequestId" IS NOT NULL)
    );
CREATE UNIQUE INDEX "coordination_drafts_rootTicketId_key" ON "coordination_drafts" ("rootTicketId");
CREATE UNIQUE INDEX "coordination_drafts_spaceId_userId_startRequestId_key"
    ON "coordination_drafts" ("spaceId", "userId", "startRequestId");
COMMIT;
