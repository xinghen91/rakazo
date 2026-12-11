CREATE TABLE "ticket_links" (
    "boardId" TEXT NOT NULL REFERENCES "boards"("id") ON DELETE CASCADE,
    "fromTicketId" TEXT NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE,
    "toTicketId" TEXT NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('parent', 'blocks', 'related')),
    PRIMARY KEY ("boardId", "kind", "fromTicketId", "toTicketId"),
    CHECK ("fromTicketId" <> "toTicketId")
);
CREATE INDEX "ticket_links_boardId_toTicketId_idx" ON "ticket_links" ("boardId", "toTicketId");
CREATE UNIQUE INDEX "ticket_links_one_parent" ON "ticket_links" ("boardId", "fromTicketId")
    WHERE "kind" = 'parent';

ALTER TABLE "ticket_links" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_links_tenant" ON "ticket_links" USING (EXISTS (
    SELECT 1 FROM "boards"
    WHERE "boards"."id" = "ticket_links"."boardId"
      AND "boards"."spaceId" = NULLIF(current_setting('app.space_id', true), '')
)) WITH CHECK (EXISTS (
    SELECT 1 FROM "boards"
    JOIN "tickets" AS src ON src."boardId" = "boards"."id" AND src."spaceId" = "boards"."spaceId"
    JOIN "tickets" AS dest ON dest."boardId" = "boards"."id" AND dest."spaceId" = "boards"."spaceId"
    WHERE "boards"."id" = "ticket_links"."boardId"
      AND "boards"."spaceId" = NULLIF(current_setting('app.space_id', true), '')
      AND src."id" = "ticket_links"."fromTicketId" AND dest."id" = "ticket_links"."toTicketId"
));
CREATE POLICY "ticket_links_system" ON "ticket_links" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_links" TO rakazo_app;
  END IF;
END $$;
