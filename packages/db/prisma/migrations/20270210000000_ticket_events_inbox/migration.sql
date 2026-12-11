BEGIN;

-- One row per thing that happened to a ticket. The timeline reads these in order;
-- the inbox turns the ones addressed to a person into actionable items.
CREATE TABLE "ticket_events" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ticketId" TEXT NOT NULL REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind" TEXT NOT NULL,
  "actorType" TEXT,
  "actorId" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("kind" IN (
    'created','status_changed','assignee_changed','commented','run_started',
    'run_failed','run_completed','linked','unlinked','moved','summoned'
  ))
);
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" ("ticketId", "createdAt", "id");
CREATE INDEX "ticket_events_space_idx" ON "ticket_events" ("spaceId", "createdAt");

CREATE TABLE "inbox_items" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "recipientUserId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "importance" TEXT NOT NULL DEFAULT 'info',
  "subjectType" TEXT NOT NULL,
  "subjectId" TEXT,
  "title" TEXT NOT NULL DEFAULT '',
  "body" TEXT NOT NULL DEFAULT '',
  "dedupeKey" TEXT,
  "readAt" TIMESTAMP(3),
  "archivedAt" TIMESTAMP(3),
  "snoozedUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("type" IN (
    'comment_created','comment_mentioned','agent_blocked',
    'automation_failed','automation_cancelled','status_changed'
  )),
  CHECK ("importance" IN ('info','warning','error'))
);
CREATE UNIQUE INDEX "inbox_items_dedupe_key"
  ON "inbox_items" ("recipientUserId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
CREATE INDEX "inbox_items_recipient_idx"
  ON "inbox_items" ("recipientUserId", "archivedAt", "createdAt", "id");
CREATE INDEX "inbox_items_subject_idx" ON "inbox_items" ("subjectType", "subjectId");

ALTER TABLE "ticket_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_events_tenant" ON "ticket_events"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "ticket_events_system" ON "ticket_events"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "inbox_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "inbox_items_tenant" ON "inbox_items"
  USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND "recipientUserId" = NULLIF(current_setting('app.user_id', true), '')
  );
CREATE POLICY "inbox_items_system" ON "inbox_items"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_events", "inbox_items" TO rakazo_app;
  END IF;
END $$;

COMMIT;
