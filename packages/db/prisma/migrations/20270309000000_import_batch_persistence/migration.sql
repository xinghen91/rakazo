BEGIN;

CREATE TABLE public.import_batches (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "requestId" text NOT NULL CHECK (length(btrim("requestId")) BETWEEN 1 AND 256),
  "actorUserId" text NOT NULL CHECK (btrim("actorUserId") <> ''),
  "schemaVersion" text NOT NULL CHECK (btrim("schemaVersion") <> ''),
  status text NOT NULL CHECK (btrim(status) <> ''),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "import_batches_spaceId_requestId_key"
  ON public.import_batches ("spaceId", "requestId");
CREATE INDEX "import_batches_spaceId_createdAt_idx"
  ON public.import_batches ("spaceId", "createdAt");

ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY import_batches_system ON public.import_batches
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY import_batches_tenant ON public.import_batches
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_batches TO rakazo_app;
  END IF;
END $$;

COMMIT;
