BEGIN;
CREATE UNIQUE INDEX "organization_model_connections_id_organizationId_key" ON "organization_model_connections" ("id", "organizationId");
CREATE TABLE "learning_policies" (
    "spaceId" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "connectionId" TEXT,
    "recipientOrgId" TEXT,
    "enabled" BOOLEAN NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
    "conversations" BOOLEAN NOT NULL,
    "documents" BOOLEAN NOT NULL,
    "memories" BOOLEAN NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "retentionDays" INTEGER NOT NULL CHECK ("retentionDays" BETWEEN 1 AND 3650),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CHECK ("conversations" OR "documents" OR "memories"),
    CHECK (NOT "enabled" OR "connectionId" IS NOT NULL),
    CHECK (("connectionId" IS NULL) = ("recipientOrgId" IS NULL) AND ("recipientOrgId" IS NULL OR "recipientOrgId" = "organizationId")),
    FOREIGN KEY ("connectionId", "recipientOrgId") REFERENCES "organization_model_connections" ("id", "organizationId") ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY ("spaceId", "organizationId") REFERENCES "spaces" ("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "learning_policies_spaceId_organizationId_key" ON "learning_policies" ("spaceId","organizationId");
CREATE INDEX "learning_policies_connectionId_recipientOrgId_idx" ON "learning_policies" ("connectionId","recipientOrgId");

-- A removed connection must never silently select the next available model.
CREATE FUNCTION learning_policy_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."enabled" := false;
  NEW."revision" := OLD."revision" + 1;
  NEW."updatedAt" := CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
  RETURN NEW;
END;
$$;
CREATE TRIGGER learning_policy_disconnect BEFORE UPDATE OF "connectionId" ON "learning_policies"
FOR EACH ROW WHEN (OLD."connectionId" IS NOT NULL AND NEW."connectionId" IS NULL)
EXECUTE FUNCTION learning_policy_disconnect();

ALTER TABLE "learning_policies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "learning_policies_tenant" ON "learning_policies" USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
    EXISTS (
        SELECT 1 FROM "space_members" sm JOIN "member" m
          ON m."organizationId" = sm."organizationId" AND m."userId" = sm."userId"
        WHERE sm."spaceId" = "learning_policies"."spaceId"
          AND sm."userId" = NULLIF(current_setting('app.user_id', true), '')
          AND m."role" ~ '(^|,)[[:space:]]*(owner|admin)[[:space:]]*(,|$)'
    )
);
CREATE POLICY "learning_policies_system" ON "learning_policies" USING ((SELECT app_rls_bypass()));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "learning_policies" TO rakazo_app;
  END IF;
END $$;
COMMIT;
