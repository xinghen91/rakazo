BEGIN;

-- A cross-space project gathers tickets from several spaces, as HiFox projects do.
CREATE TABLE "project_spaces" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_spaces_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "project_spaces_projectId_spaceId_key"
  ON "project_spaces" ("projectId", "spaceId");
CREATE INDEX "project_spaces_spaceId_idx" ON "project_spaces" ("spaceId");
ALTER TABLE "project_spaces" ADD CONSTRAINT "project_spaces_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "ticket_plans" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_spaces" ADD CONSTRAINT "project_spaces_spaceId_fkey"
  FOREIGN KEY ("spaceId") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
