BEGIN;

CREATE TABLE "ticket_conversations" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "threadId" TEXT REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "sourceKey" TEXT,
    "title" TEXT,
    "body" TEXT,
    CONSTRAINT "ticket_conversation_content" CHECK (
        ("threadId" IS NOT NULL AND "sourceKey" IS NULL AND "title" IS NULL AND "body" IS NULL)
        OR ("threadId" IS NULL AND "sourceKey" IS NOT NULL AND "title" IS NOT NULL AND "body" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "ticket_conversations_threadId_key" ON "ticket_conversations" ("threadId");
CREATE UNIQUE INDEX "ticket_conversations_ticketId_sourceKey_key" ON "ticket_conversations" ("ticketId", "sourceKey");
CREATE INDEX "ticket_conversations_spaceId_ticketId_idx" ON "ticket_conversations" ("spaceId", "ticketId");

ALTER TABLE "ticket_conversations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_conversations_tenant" ON "ticket_conversations" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND EXISTS (
        SELECT FROM "tickets" t
        WHERE t.id = "ticket_conversations"."ticketId" AND t."spaceId" = "ticket_conversations"."spaceId"
    )
    AND ("threadId" IS NULL OR EXISTS (
        SELECT FROM "threads" t
        WHERE t.id = "ticket_conversations"."threadId" AND t."spaceId" = "ticket_conversations"."spaceId"
    ))
);
CREATE POLICY "ticket_conversations_system" ON "ticket_conversations" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_conversations" TO rakazo_app;
  END IF;
END $$;

COMMIT;
