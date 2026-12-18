CREATE TABLE "n8n_connections" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "record" JSONB NOT NULL,
  "ciphertext" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "n8n_connections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "n8n_connections_spaceId_key" ON "n8n_connections"("spaceId");
CREATE INDEX "n8n_connections_spaceId_idx" ON "n8n_connections"("spaceId");

CREATE TABLE "n8n_workflows" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "workflowId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "trigger" TEXT NOT NULL DEFAULT 'manual',
  "botId" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "webhookPath" TEXT,
  "lastRunAt" TIMESTAMP(3),
  "lastStatus" TEXT,
  "lastMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "n8n_workflows_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "n8n_workflows_spaceId_workflowId_key" ON "n8n_workflows"("spaceId", "workflowId");
CREATE INDEX "n8n_workflows_spaceId_enabled_idx" ON "n8n_workflows"("spaceId", "enabled");
CREATE INDEX "n8n_workflows_botId_idx" ON "n8n_workflows"("botId");

CREATE TABLE "n8n_runs" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "workflowId" TEXT NOT NULL,
  "workflowRowId" TEXT,
  "runId" TEXT,
  "status" TEXT NOT NULL,
  "message" TEXT,
  "payload" JSONB,
  "response" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "n8n_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "n8n_runs_spaceId_createdAt_idx" ON "n8n_runs"("spaceId", "createdAt");
CREATE INDEX "n8n_runs_workflowRowId_idx" ON "n8n_runs"("workflowRowId");

ALTER TABLE "n8n_runs" ADD CONSTRAINT "n8n_runs_workflowRowId_fkey"
  FOREIGN KEY ("workflowRowId") REFERENCES "n8n_workflows"("id") ON DELETE SET NULL ON UPDATE CASCADE;
