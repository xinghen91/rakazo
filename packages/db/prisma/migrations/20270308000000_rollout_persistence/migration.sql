BEGIN;

CREATE TABLE public.learning_rollout_plans (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "spaceId" text,
  "assetKey" text NOT NULL CHECK (btrim("assetKey") <> ''),
  stage text NOT NULL CHECK (btrim(stage) <> ''),
  record jsonb NOT NULL,
  "requestKeys" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "learning_rollout_plans_organizationId_assetKey_idx"
  ON public.learning_rollout_plans ("organizationId", "assetKey");
CREATE INDEX "learning_rollout_plans_organizationId_stage_idx"
  ON public.learning_rollout_plans ("organizationId", stage);

CREATE TABLE public.learning_rollout_cooldowns (
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "assetKey" text NOT NULL CHECK (btrim("assetKey") <> ''),
  cooldowns jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("organizationId", "assetKey")
);

ALTER TABLE public.learning_rollout_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_rollout_cooldowns ENABLE ROW LEVEL SECURITY;

CREATE POLICY learning_rollout_plans_system ON public.learning_rollout_plans
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_rollout_plans_tenant ON public.learning_rollout_plans
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = learning_rollout_plans."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = learning_rollout_plans."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

CREATE POLICY learning_rollout_cooldowns_system ON public.learning_rollout_cooldowns
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_rollout_cooldowns_tenant ON public.learning_rollout_cooldowns
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = learning_rollout_cooldowns."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = learning_rollout_cooldowns."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.learning_rollout_plans, public.learning_rollout_cooldowns TO rakazo_app;
  END IF;
END $$;

COMMIT;
