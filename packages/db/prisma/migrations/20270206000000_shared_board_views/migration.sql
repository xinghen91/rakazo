BEGIN;

CREATE TABLE "shared_board_views" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL
);
CREATE UNIQUE INDEX "shared_board_views_spaceId_name_key" ON "shared_board_views" ("spaceId", "name");

ALTER TABLE "shared_board_views" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "shared_board_views_members_read" ON "shared_board_views" FOR SELECT USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND EXISTS (
        SELECT FROM "space_members" m
        WHERE m."spaceId" = "shared_board_views"."spaceId"
          AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
    )
);
CREATE POLICY "shared_board_views_owners_write" ON "shared_board_views" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND EXISTS (
        SELECT FROM "space_members" m
        WHERE m."spaceId" = "shared_board_views"."spaceId"
          AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
          AND 'owner' = ANY (regexp_split_to_array(trim(m."role"), '\s*,\s*'))
    )
);
CREATE POLICY "shared_board_views_system" ON "shared_board_views" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "shared_board_views" TO rakazo_app;
  END IF;
END $$;

COMMIT;
