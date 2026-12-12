BEGIN;
CREATE TABLE "coordination_drafts" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
    "state" TEXT NOT NULL CHECK ("state" IN ('planning', 'draft', 'failed')),
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members" ("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "coordination_drafts_spaceId_userId_requestId_key" ON "coordination_drafts" ("spaceId", "userId", "requestId");
CREATE INDEX "coordination_drafts_spaceId_userId_updatedAt_idx" ON "coordination_drafts" ("spaceId", "userId", "updatedAt");
ALTER TABLE "coordination_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "coordination_drafts_tenant" ON "coordination_drafts" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
    "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY "coordination_drafts_system" ON "coordination_drafts" USING ((SELECT app_rls_bypass()));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "coordination_drafts" TO rakazo_app;
  END IF;
END $$;
COMMIT;
