CREATE TABLE "ticket_attachments" (
    "id" TEXT PRIMARY KEY,
    "ticketId" TEXT NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "spaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "size" INTEGER NOT NULL CHECK ("size" BETWEEN 0 AND 262144 AND "size" = octet_length("content")),
    "sourceKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "ticket_attachments_ticketId_sourceKey_key"
    ON "ticket_attachments" ("ticketId", "sourceKey");
CREATE INDEX "ticket_attachments_spaceId_ticketId_idx"
    ON "ticket_attachments" ("spaceId", "ticketId");

ALTER TABLE "ticket_attachments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_attachments_tenant" ON "ticket_attachments"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '') AND EXISTS (
      SELECT 1 FROM "tickets" WHERE "tickets"."id" = "ticket_attachments"."ticketId"
        AND "tickets"."spaceId" = "ticket_attachments"."spaceId"
    ));
CREATE POLICY "ticket_attachments_system" ON "ticket_attachments" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_attachments" TO rakazo_app;
  END IF;
END $$;
