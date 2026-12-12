BEGIN;

CREATE TABLE public.skill_install_receipts (
  "spaceId" text NOT NULL,
  "userId" text NOT NULL,
  "requestId" text NOT NULL CHECK (length("requestId") BETWEEN 1 AND 128
    AND "requestId" !~ '^[[:space:]]|[[:space:]]$'),
  "requestDigest" text NOT NULL CHECK ("requestDigest" ~ '^[a-f0-9]{64}$'),
  "installId" text NOT NULL CHECK (btrim("installId") <> ''),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("spaceId", "userId", "requestId"),
  CONSTRAINT skill_install_receipts_member_fk FOREIGN KEY ("spaceId", "userId")
    REFERENCES public.space_members ("spaceId", "userId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "skill_install_receipts_spaceId_userId_installId_key"
  ON public.skill_install_receipts ("spaceId", "userId", "installId");

-- Check ownership under a row lock at insert time. The receipt must survive
-- uninstall so a late retry cannot recreate the pack or its agent assignments.
CREATE FUNCTION public.guard_skill_install_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND NOT EXISTS (
      SELECT FROM public.space_members m
      WHERE m."spaceId" = OLD."spaceId" AND m."userId" = OLD."userId"
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Skill install receipt is immutable' USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.capability_installs i
    WHERE current_setting('app.rls_bypass', true) = 'off'
      AND NEW."spaceId" = nullif(current_setting('app.space_id', true), '')
      AND NEW."userId" = nullif(current_setting('app.user_id', true), '')
      AND i.id = NEW."installId" AND i."spaceId" = NEW."spaceId" AND i."userId" = NEW."userId"
      AND i."organizationId" IS NULL AND NOT i."allSpaces"
      AND i.kind = 'plugin' AND i.config->'parts' = '["skills"]'::jsonb
      AND NOT EXISTS (SELECT FROM public.capability_install_spaces x WHERE x."installId" = i.id)
    FOR UPDATE OF i;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Skill installation unavailable' USING ERRCODE = '42501';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_skill_install_receipt() FROM PUBLIC;
CREATE TRIGGER skill_install_receipts_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.skill_install_receipts
  FOR EACH ROW EXECUTE FUNCTION public.guard_skill_install_receipt();

ALTER TABLE public.skill_install_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY skill_install_receipts_system ON public.skill_install_receipts
  FOR SELECT USING ((SELECT public.app_rls_bypass()));
CREATE POLICY skill_install_receipts_read ON public.skill_install_receipts
  FOR SELECT USING (
    "spaceId" = nullif(current_setting('app.space_id', true), '')
    AND "userId" = nullif(current_setting('app.user_id', true), '')
  );
CREATE POLICY skill_install_receipts_insert ON public.skill_install_receipts
  FOR INSERT WITH CHECK (
    "spaceId" = nullif(current_setting('app.space_id', true), '')
    AND "userId" = nullif(current_setting('app.user_id', true), '')
  );

-- Provisioning can grant table DML again. No UPDATE or DELETE policies.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    REVOKE UPDATE, DELETE ON public.skill_install_receipts FROM rakazo_app;
    GRANT SELECT, INSERT ON public.skill_install_receipts TO rakazo_app;
  END IF;
END $$;

COMMIT;
