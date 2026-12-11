BEGIN;

CREATE TABLE "board_views" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    CONSTRAINT "board_views_spaceId_userId_fkey"
        FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members" ("spaceId", "userId")
        ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "board_views_spaceId_userId_name_key" ON "board_views" ("spaceId", "userId", "name");

ALTER TABLE "board_views" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "board_views_member" ON "board_views" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY "board_views_system" ON "board_views" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "board_views" TO rakazo_app;
  END IF;
END $$;

COMMIT;
