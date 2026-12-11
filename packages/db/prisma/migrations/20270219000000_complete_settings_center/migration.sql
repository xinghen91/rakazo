-- Organization profile settings
ALTER TABLE "organization"
  ADD COLUMN IF NOT EXISTS "description" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "defaultLanguage" TEXT NOT NULL DEFAULT 'zh-CN',
  ADD COLUMN IF NOT EXISTS "priorityLevels" INTEGER NOT NULL DEFAULT 4;

-- Space task settings: sprint automation rules & triage owner
ALTER TABLE "space_task_settings"
  ADD COLUMN IF NOT EXISTS "triageOwnerUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "sprintAutoIncludeActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "sprintAutoIncludeCompleted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "sprintAutoMatchDueDate" BOOLEAN NOT NULL DEFAULT false;

-- Label groups
CREATE TABLE IF NOT EXISTS "label_groups" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "label_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "label_groups_organizationId_name_key" ON "label_groups"("organizationId", "name");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'label_groups_organizationId_fkey') THEN
    ALTER TABLE "label_groups" ADD CONSTRAINT "label_groups_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Task labels
CREATE TABLE IF NOT EXISTS "task_labels" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "spaceId" TEXT,
  "groupId" TEXT,
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL DEFAULT '#3b82f6',
  "description" TEXT NOT NULL DEFAULT '',
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_labels_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "task_labels_organizationId_idx" ON "task_labels"("organizationId");
CREATE INDEX IF NOT EXISTS "task_labels_spaceId_idx" ON "task_labels"("spaceId");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_labels_organizationId_fkey') THEN
    ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_labels_groupId_fkey') THEN
    ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_groupId_fkey"
      FOREIGN KEY ("groupId") REFERENCES "label_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Git settings
CREATE TABLE IF NOT EXISTS "git_settings" (
  "id" TEXT NOT NULL,
  "ownerType" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "committerName" TEXT NOT NULL DEFAULT '',
  "committerEmail" TEXT NOT NULL DEFAULT '',
  "useMachineGitConfig" BOOLEAN NOT NULL DEFAULT true,
  "coAuthoredByTrailer" BOOLEAN NOT NULL DEFAULT true,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "git_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "git_settings_ownerType_ownerId_key" ON "git_settings"("ownerType", "ownerId");

-- Git repositories
CREATE TABLE IF NOT EXISTS "git_repositories" (
  "id" TEXT NOT NULL,
  "ownerType" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "defaultBranch" TEXT NOT NULL DEFAULT 'main',
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "git_repositories_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "git_repositories_ownerType_ownerId_idx" ON "git_repositories"("ownerType", "ownerId");

-- User workspace preferences & 8-channel notifications
CREATE TABLE IF NOT EXISTS "user_workspace_settings" (
  "userId" TEXT NOT NULL,
  "theme" TEXT NOT NULL DEFAULT 'system',
  "language" TEXT NOT NULL DEFAULT 'zh-CN',
  "density" TEXT NOT NULL DEFAULT 'default',
  "autoOpenSessionOnAssign" BOOLEAN NOT NULL DEFAULT true,
  "autoOpenSessionOnCommand" BOOLEAN NOT NULL DEFAULT true,
  "notificationChannels" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_workspace_settings_pkey" PRIMARY KEY ("userId")
);

-- Row-level security for the settings center's new tables.
ALTER TABLE "label_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_labels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "git_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "git_repositories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_workspace_settings" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "label_groups_organization" ON "label_groups";
CREATE POLICY "label_groups_organization" ON "label_groups"
  USING (app_organization_item("organizationId"));
DROP POLICY IF EXISTS "label_groups_system" ON "label_groups";
CREATE POLICY "label_groups_system" ON "label_groups"
  USING ((SELECT app_rls_bypass()));

DROP POLICY IF EXISTS "task_labels_organization" ON "task_labels";
CREATE POLICY "task_labels_organization" ON "task_labels"
  USING (app_organization_item("organizationId"));
DROP POLICY IF EXISTS "task_labels_system" ON "task_labels";
CREATE POLICY "task_labels_system" ON "task_labels"
  USING ((SELECT app_rls_bypass()));

-- Git settings belong to an organization, a Space or a bot. An organization's rows are
-- reachable from any of its Spaces; a Space's only from inside it; a bot's only through its
-- Space. The API resolves and authorizes the owner before reading or writing.
DROP POLICY IF EXISTS "git_settings_tenant" ON "git_settings";
CREATE POLICY "git_settings_tenant" ON "git_settings"
  USING (
    ("ownerType" = 'organization' AND app_organization_item("ownerId"))
    OR ("ownerType" = 'space' AND "ownerId" = NULLIF(current_setting('app.space_id', true), ''))
    OR ("ownerType" = 'bot' AND EXISTS (
      SELECT 1 FROM "bots" b
      WHERE b."id" = "git_settings"."ownerId"
        AND b."spaceId" = NULLIF(current_setting('app.space_id', true), '')
    ))
  );
DROP POLICY IF EXISTS "git_settings_system" ON "git_settings";
CREATE POLICY "git_settings_system" ON "git_settings"
  USING ((SELECT app_rls_bypass()));

DROP POLICY IF EXISTS "git_repositories_tenant" ON "git_repositories";
CREATE POLICY "git_repositories_tenant" ON "git_repositories"
  USING (
    ("ownerType" = 'organization' AND app_organization_item("ownerId"))
    OR ("ownerType" = 'space' AND "ownerId" = NULLIF(current_setting('app.space_id', true), ''))
    OR ("ownerType" = 'bot' AND EXISTS (
      SELECT 1 FROM "bots" b
      WHERE b."id" = "git_repositories"."ownerId"
        AND b."spaceId" = NULLIF(current_setting('app.space_id', true), '')
    ))
  );
DROP POLICY IF EXISTS "git_repositories_system" ON "git_repositories";
CREATE POLICY "git_repositories_system" ON "git_repositories"
  USING ((SELECT app_rls_bypass()));

-- Preferences are the signed-in member's own rows.
DROP POLICY IF EXISTS "user_workspace_settings_self" ON "user_workspace_settings";
CREATE POLICY "user_workspace_settings_self" ON "user_workspace_settings"
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
DROP POLICY IF EXISTS "user_workspace_settings_system" ON "user_workspace_settings";
CREATE POLICY "user_workspace_settings_system" ON "user_workspace_settings"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "label_groups", "task_labels", "git_settings", "git_repositories", "user_workspace_settings"
    TO rakazo_app;
  END IF;
END $$;
