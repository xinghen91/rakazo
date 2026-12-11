BEGIN;

CREATE TABLE "doc_libraries" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "privateOwnerId" TEXT REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "createdByUserId" TEXT REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'members' CHECK ("access" IN ('members', 'managers'))
);
CREATE UNIQUE INDEX "doc_libraries_spaceId_id_key" ON "doc_libraries" ("spaceId", "id");
CREATE INDEX "doc_libraries_spaceId_privateOwnerId_idx" ON "doc_libraries" ("spaceId", "privateOwnerId");

CREATE TABLE "doc_items" (
    "id" TEXT PRIMARY KEY,
    "spaceId" TEXT NOT NULL,
    "libraryId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('folder', 'markdown', 'table', 'file')),
    "body" TEXT,
    "mimeType" TEXT,
    "sourceKey" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "doc_items_libraryId_id_key" UNIQUE ("libraryId", "id"),
    CONSTRAINT "doc_items_spaceId_libraryId_fkey"
        FOREIGN KEY ("spaceId", "libraryId") REFERENCES "doc_libraries" ("spaceId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "doc_items_libraryId_parentId_fkey"
        FOREIGN KEY ("libraryId", "parentId") REFERENCES "doc_items" ("libraryId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CHECK ("parentId" <> "id"),
    CHECK (("kind" = 'folder') = ("body" IS NULL)),
    CHECK (("kind" = 'file') = ("mimeType" IS NOT NULL))
);
CREATE UNIQUE INDEX "doc_items_libraryId_sourceKey_key" ON "doc_items" ("libraryId", "sourceKey");
CREATE INDEX "doc_items_libraryId_parentId_id_idx" ON "doc_items" ("libraryId", "parentId", "id");

ALTER TABLE "doc_libraries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "doc_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "doc_libraries_tenant" ON "doc_libraries" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND ("privateOwnerId" IS NULL OR "privateOwnerId" = NULLIF(current_setting('app.user_id', true), ''))
);
CREATE POLICY "doc_libraries_system" ON "doc_libraries" USING ((SELECT app_rls_bypass()));
CREATE POLICY "doc_items_tenant" ON "doc_items" USING (
    EXISTS (SELECT FROM "doc_libraries" library
        WHERE library.id = "doc_items"."libraryId" AND library."spaceId" = "doc_items"."spaceId")
);
CREATE POLICY "doc_items_system" ON "doc_items" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "doc_libraries", "doc_items" TO rakazo_app;
  END IF;
END $$;

COMMIT;
