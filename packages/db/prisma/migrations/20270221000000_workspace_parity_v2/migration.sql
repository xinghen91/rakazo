-- Workspace Parity v2: Subtasks, GitLab Two-Way Sync, CN IM Channels (WeCom/DingTalk/WeChat/QQ), Marketplace Installs

ALTER TABLE "chat_groups"
  ADD COLUMN IF NOT EXISTS "orchestrationMode" TEXT NOT NULL DEFAULT 'parallel';

ALTER TABLE "ticket_plans"
  ADD COLUMN IF NOT EXISTS "autoRolloverIncomplete" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "cadenceDays" INTEGER;

ALTER TABLE "tickets"
  ADD COLUMN IF NOT EXISTS "externalIssueUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "parentTicketId" TEXT;

ALTER TABLE "ticket_comments"
  ADD COLUMN IF NOT EXISTS "reactions" JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tickets_parentTicketId_fkey'
  ) THEN
    ALTER TABLE "tickets"
      ADD CONSTRAINT "tickets_parentTicketId_fkey"
      FOREIGN KEY ("parentTicketId") REFERENCES "tickets"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "tickets_parentTicketId_idx" ON "tickets"("parentTicketId");

CREATE TABLE IF NOT EXISTS "gitlab_sync_connections" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "baseUrl" TEXT NOT NULL DEFAULT 'https://gitlab.com',
  "projectPath" TEXT NOT NULL,
  "accessTokenEnc" TEXT,
  "webhookSecret" TEXT,
  "direction" TEXT NOT NULL DEFAULT 'bidirectional',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "syncComments" BOOLEAN NOT NULL DEFAULT true,
  "syncLabels" BOOLEAN NOT NULL DEFAULT true,
  "lastSyncedAt" TIMESTAMP(3),
  "lastSyncSummary" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "gitlab_sync_connections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gitlab_sync_connections_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "gitlab_sync_connections_spaceId_projectPath_key"
  ON "gitlab_sync_connections"("spaceId", "projectPath");
CREATE INDEX IF NOT EXISTS "gitlab_sync_connections_spaceId_enabled_idx"
  ON "gitlab_sync_connections"("spaceId", "enabled");

CREATE TABLE IF NOT EXISTS "gitlab_issue_links" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "ticketId" TEXT NOT NULL,
  "gitlabIssueIid" INTEGER NOT NULL,
  "gitlabIssueUrl" TEXT NOT NULL,
  "gitlabState" TEXT NOT NULL DEFAULT 'opened',
  "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gitlab_issue_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gitlab_issue_links_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "gitlab_sync_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "gitlab_issue_links_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "gitlab_issue_links_connectionId_gitlabIssueIid_key"
  ON "gitlab_issue_links"("connectionId", "gitlabIssueIid");
CREATE UNIQUE INDEX IF NOT EXISTS "gitlab_issue_links_connectionId_ticketId_key"
  ON "gitlab_issue_links"("connectionId", "ticketId");
CREATE INDEX IF NOT EXISTS "gitlab_issue_links_ticketId_idx" ON "gitlab_issue_links"("ticketId");

CREATE TABLE IF NOT EXISTS "external_im_channels" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "webhookUrl" TEXT,
  "appId" TEXT,
  "corpId" TEXT,
  "agentId" TEXT,
  "secretEnc" TEXT,
  "receiveInbound" BOOLEAN NOT NULL DEFAULT true,
  "notifyEvents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "lastTestedAt" TIMESTAMP(3),
  "lastStatus" TEXT NOT NULL DEFAULT 'untested',
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "external_im_channels_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_im_channels_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "external_im_channels_spaceId_provider_idx"
  ON "external_im_channels"("spaceId", "provider");

CREATE TABLE IF NOT EXISTS "marketplace_installs" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "catalogItemId" TEXT NOT NULL,
  "installedEntityId" TEXT NOT NULL,
  "installedByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "marketplace_installs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "marketplace_installs_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_installs_spaceId_kind_catalogItemId_key"
  ON "marketplace_installs"("spaceId", "kind", "catalogItemId");
CREATE INDEX IF NOT EXISTS "marketplace_installs_spaceId_kind_idx"
  ON "marketplace_installs"("spaceId", "kind");
