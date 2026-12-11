BEGIN;

-- Organization-wide task configuration. Spaces pick from these pools instead of
-- each keeping its own copy, so renaming a status fixes every board at once.
CREATE TABLE "task_statuses" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "color" TEXT NOT NULL DEFAULT '#e2e2e2',
  "category" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "isDefault" BOOLEAN NOT NULL DEFAULT FALSE,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ("category" IN ('triage','backlog','unstarted','started','completed','canceled','duplicate'))
);
CREATE UNIQUE INDEX "task_statuses_organization_name_key"
  ON "task_statuses" ("organizationId", lower("name")) WHERE "archivedAt" IS NULL;
CREATE INDEX "task_statuses_organization_position_idx"
  ON "task_statuses" ("organizationId", "position");

-- Which statuses a ticket type offers, and in what order inside that type.
CREATE TABLE "task_status_types" (
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "statusId" TEXT NOT NULL REFERENCES "task_statuses" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskTypeId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("statusId", "taskTypeId")
);
CREATE INDEX "task_status_types_type_idx" ON "task_status_types" ("taskTypeId", "position");

-- Organization-wide custom field definitions.
CREATE TABLE "custom_fields" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "kind" TEXT NOT NULL,
  "options" JSONB,
  "required" BOOLEAN NOT NULL DEFAULT FALSE,
  "defaultValue" JSONB,
  "position" INTEGER NOT NULL DEFAULT 0,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ("kind" IN ('text','number','select','multiSelect','boolean','date','member','url','richText'))
);
CREATE UNIQUE INDEX "custom_fields_organization_key_key"
  ON "custom_fields" ("organizationId", "key") WHERE "archivedAt" IS NULL;
CREATE UNIQUE INDEX "custom_fields_organization_name_key"
  ON "custom_fields" ("organizationId", lower("name")) WHERE "archivedAt" IS NULL;

CREATE TABLE "custom_field_types" (
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fieldId" TEXT NOT NULL REFERENCES "custom_fields" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskTypeId" TEXT NOT NULL,
  "required" BOOLEAN NOT NULL DEFAULT FALSE,
  "position" INTEGER NOT NULL DEFAULT 0,
  "showInTableByDefault" BOOLEAN NOT NULL DEFAULT FALSE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("fieldId", "taskTypeId")
);
CREATE INDEX "custom_field_types_type_idx" ON "custom_field_types" ("taskTypeId", "position");

-- Link types are also an organization pool. Built-ins cannot be removed.
CREATE TABLE "task_link_types" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "linkKey" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "outwardDescription" TEXT NOT NULL DEFAULT '',
  "inwardDescription" TEXT NOT NULL DEFAULT '',
  "isBuiltin" BOOLEAN NOT NULL DEFAULT FALSE,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CHECK ("linkKey" ~ '^[a-z][a-z0-9_]*$')
);
CREATE UNIQUE INDEX "task_link_types_organization_key"
  ON "task_link_types" ("organizationId", "linkKey");

ALTER TABLE "tickets" ADD COLUMN "statusId" TEXT REFERENCES "task_statuses" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "tickets_statusId_idx" ON "tickets" ("statusId");

ALTER TABLE "ticket_workflows" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ticket_workflows" ADD COLUMN "archivedAt" TIMESTAMP(3);

ALTER TABLE "task_statuses" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "task_statuses_organization" ON "task_statuses"
  USING (app_organization_item("organizationId"));
CREATE POLICY "task_statuses_system" ON "task_statuses"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "task_status_types" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "task_status_types_organization" ON "task_status_types"
  USING (app_organization_item("organizationId"));
CREATE POLICY "task_status_types_system" ON "task_status_types"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "custom_fields" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "custom_fields_organization" ON "custom_fields"
  USING (app_organization_item("organizationId"));
CREATE POLICY "custom_fields_system" ON "custom_fields"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "custom_field_types" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "custom_field_types_organization" ON "custom_field_types"
  USING (app_organization_item("organizationId"));
CREATE POLICY "custom_field_types_system" ON "custom_field_types"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "task_link_types" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "task_link_types_organization" ON "task_link_types"
  USING (app_organization_item("organizationId"));
CREATE POLICY "task_link_types_system" ON "task_link_types"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "task_statuses", "task_status_types", "custom_fields", "custom_field_types", "task_link_types"
    TO rakazo_app;
  END IF;
END $$;

COMMIT;
