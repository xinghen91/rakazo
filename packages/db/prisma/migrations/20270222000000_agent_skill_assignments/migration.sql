-- No policy means the previous member/space availability still applies.
-- A selected policy survives removal of the last binding and grants nothing.
BEGIN;
CREATE TABLE "agent_skill_policies" (
  "skillId" TEXT NOT NULL REFERENCES "agent_skills" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('inherit','selected','disabled')),
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("skillId", "spaceId", "userId"),
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members" ("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agent_skill_policies_spaceId_userId_idx" ON "agent_skill_policies" ("spaceId", "userId");
CREATE TABLE "bot_skill_bindings" (
  "skillId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  PRIMARY KEY ("skillId", "spaceId", "userId", "botId"),
  FOREIGN KEY ("skillId", "spaceId", "userId") REFERENCES "agent_skill_policies" ("skillId", "spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "bot_skill_bindings_botId_idx" ON "bot_skill_bindings" ("botId");
ALTER TABLE "agent_skill_policies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_skill_policies_tenant" ON "agent_skill_policies" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
) WITH CHECK (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '') AND
  EXISTS (SELECT 1 FROM "agent_skills" s WHERE s.id = "agent_skill_policies"."skillId")
);
CREATE POLICY "agent_skill_policies_system" ON "agent_skill_policies" USING ((SELECT app_rls_bypass()));
ALTER TABLE "bot_skill_bindings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "bot_skill_bindings_tenant" ON "bot_skill_bindings" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
) WITH CHECK (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '') AND
  EXISTS (SELECT 1 FROM "bots" b WHERE b.id = "bot_skill_bindings"."botId"
    AND b."spaceId" = "bot_skill_bindings"."spaceId" AND b."userId" = "bot_skill_bindings"."userId" AND b."archivedAt" IS NULL)
);
CREATE POLICY "bot_skill_bindings_system" ON "bot_skill_bindings" USING ((SELECT app_rls_bypass()));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_skill_policies", "bot_skill_bindings" TO rakazo_app;
  END IF;
END $$;
COMMIT;
