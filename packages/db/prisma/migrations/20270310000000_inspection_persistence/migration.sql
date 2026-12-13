BEGIN;

CREATE TABLE public.inspection_snapshots (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "spaceId" text,
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "inspection_snapshots_organizationId_createdAt_idx"
  ON public.inspection_snapshots ("organizationId", "createdAt");

CREATE TABLE public.inspection_facts (
  "snapshotId" text PRIMARY KEY REFERENCES public.inspection_snapshots (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "spaceId" text,
  facts jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX "inspection_facts_organizationId_idx"
  ON public.inspection_facts ("organizationId");

CREATE TABLE public.inspection_findings (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  key text NOT NULL CHECK (btrim(key) <> ''),
  "spaceId" text,
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "inspection_findings_organizationId_key_key"
  ON public.inspection_findings ("organizationId", key);
CREATE INDEX "inspection_findings_organizationId_updatedAt_idx"
  ON public.inspection_findings ("organizationId", "updatedAt");

CREATE TABLE public.remediation_records (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL REFERENCES public."organization" (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  kind text NOT NULL CHECK (btrim(kind) <> ''),
  "spaceId" text,
  "dedupeKey" text NOT NULL CHECK (btrim("dedupeKey") <> ''),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "remediation_records_organizationId_kind_dedupeKey_key"
  ON public.remediation_records ("organizationId", kind, "dedupeKey");
CREATE INDEX "remediation_records_organizationId_kind_idx"
  ON public.remediation_records ("organizationId", kind);

ALTER TABLE public.inspection_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspection_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspection_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.remediation_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY inspection_snapshots_system ON public.inspection_snapshots
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY inspection_snapshots_tenant ON public.inspection_snapshots
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_snapshots."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_snapshots."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

CREATE POLICY inspection_facts_system ON public.inspection_facts
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY inspection_facts_tenant ON public.inspection_facts
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_facts."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_facts."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

CREATE POLICY inspection_findings_system ON public.inspection_findings
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY inspection_findings_tenant ON public.inspection_findings
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_findings."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = inspection_findings."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

CREATE POLICY remediation_records_system ON public.remediation_records
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY remediation_records_tenant ON public.remediation_records
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = remediation_records."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.space_members sm
      WHERE sm."organizationId" = remediation_records."organizationId"
        AND sm."spaceId" = nullif(current_setting('app.space_id', true), '')
        AND sm."userId" = nullif(current_setting('app.user_id', true), '')
    )
  );

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      public.inspection_snapshots,
      public.inspection_facts,
      public.inspection_findings,
      public.remediation_records
      TO rakazo_app;
  END IF;
END $$;

COMMIT;
