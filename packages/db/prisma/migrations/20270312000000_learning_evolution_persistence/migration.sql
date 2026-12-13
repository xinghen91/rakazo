BEGIN;

CREATE TABLE public.learning_evolution_outcomes (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "eventKey" text NOT NULL CHECK (length(btrim("eventKey")) BETWEEN 1 AND 512),
  "assetRevisionId" text NOT NULL CHECK (btrim("assetRevisionId") <> ''),
  "sourceKind" text NOT NULL CHECK (btrim("sourceKind") <> ''),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "learning_evolution_outcomes_spaceId_eventKey_key"
  ON public.learning_evolution_outcomes ("spaceId", "eventKey");
CREATE INDEX "learning_evolution_outcomes_organizationId_spaceId_createdAt_idx"
  ON public.learning_evolution_outcomes ("organizationId", "spaceId", "createdAt");

CREATE TABLE public.learning_evolution_proposals (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "assetKey" text NOT NULL CHECK (btrim("assetKey") <> ''),
  "baselineRevisionId" text,
  "candidateRevisionId" text NOT NULL CHECK (btrim("candidateRevisionId") <> ''),
  status text NOT NULL CHECK (btrim(status) <> ''),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "learning_evolution_proposals_spaceId_assetKey_candidateRevisi_key"
  ON public.learning_evolution_proposals ("spaceId", "assetKey", "candidateRevisionId");
CREATE INDEX "learning_evolution_proposals_organizationId_spaceId_updated_idx"
  ON public.learning_evolution_proposals ("organizationId", "spaceId", "updatedAt");

ALTER TABLE public.learning_evolution_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_evolution_proposals ENABLE ROW LEVEL SECURITY;

CREATE POLICY learning_evolution_outcomes_system ON public.learning_evolution_outcomes
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_evolution_outcomes_tenant ON public.learning_evolution_outcomes
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

CREATE POLICY learning_evolution_proposals_system ON public.learning_evolution_proposals
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_evolution_proposals_tenant ON public.learning_evolution_proposals
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON public.learning_evolution_outcomes, public.learning_evolution_proposals
      TO rakazo_app;
  END IF;
END $$;

COMMIT;
