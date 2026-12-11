CREATE TABLE "ticket_plans" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('project', 'sprint')),
    "name" TEXT NOT NULL,
    "description" TEXT,
    "state" TEXT NOT NULL DEFAULT 'planned' CHECK ("state" IN ('planned', 'active', 'completed', 'canceled')),
    "startsOn" DATE,
    "endsOn" DATE,
    "sourceKey" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CHECK ("endsOn" IS NULL OR "startsOn" IS NULL OR "endsOn" >= "startsOn")
);

CREATE INDEX "ticket_plans_spaceId_kind_archivedAt_idx"
    ON "ticket_plans" ("spaceId", "kind", "archivedAt");
CREATE UNIQUE INDEX "ticket_plans_spaceId_sourceKey_key"
    ON "ticket_plans" ("spaceId", "sourceKey");

ALTER TABLE "tickets"
    ADD COLUMN "projectId" TEXT REFERENCES "ticket_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD COLUMN "sprintId" TEXT REFERENCES "ticket_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "tickets_projectId_idx" ON "tickets" ("projectId");
CREATE INDEX "tickets_sprintId_idx" ON "tickets" ("sprintId");

ALTER TABLE "ticket_plans" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_plans_tenant" ON "ticket_plans"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "ticket_plans_system" ON "ticket_plans" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_plans" TO rakazo_app;
  END IF;
END $$;
