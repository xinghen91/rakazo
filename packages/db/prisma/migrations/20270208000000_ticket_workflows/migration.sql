BEGIN;

CREATE TABLE "ticket_workflows" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "isDefault" BOOLEAN NOT NULL DEFAULT FALSE,
  "stages" JSONB NOT NULL,
  "defaultStage" TEXT NOT NULL,
  "fields" JSONB NOT NULL,
  "sourceKey" TEXT,
  CHECK ("active" OR NOT "isDefault")
);

CREATE UNIQUE INDEX "ticket_workflows_spaceId_id_key" ON "ticket_workflows" ("spaceId", "id");
CREATE UNIQUE INDEX "ticket_workflows_spaceId_name_key" ON "ticket_workflows" ("spaceId", "name");
CREATE UNIQUE INDEX "ticket_workflows_spaceId_sourceKey_key" ON "ticket_workflows" ("spaceId", "sourceKey");
CREATE UNIQUE INDEX "ticket_workflows_default" ON "ticket_workflows" ("spaceId") WHERE "isDefault";

ALTER TABLE "tickets"
  ADD COLUMN "workflowId" TEXT,
  ADD COLUMN "stageKey" TEXT,
  ADD COLUMN "fieldValues" JSONB NOT NULL DEFAULT '{}',
  ADD CONSTRAINT "tickets_spaceId_workflowId_fkey"
    FOREIGN KEY ("spaceId", "workflowId") REFERENCES "ticket_workflows" ("spaceId", "id")
    ON UPDATE CASCADE,
  ADD CONSTRAINT "tickets_workflow_stage" CHECK (("workflowId" IS NULL) = ("stageKey" IS NULL));

CREATE INDEX "tickets_spaceId_workflowId_stageKey_idx" ON "tickets" ("spaceId", "workflowId", "stageKey");

ALTER TABLE "ticket_workflows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ticket_workflows_tenant" ON "ticket_workflows" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '')
);
CREATE POLICY "ticket_workflows_system" ON "ticket_workflows" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_workflows" TO rakazo_app;
  END IF;
END $$;

COMMIT;
