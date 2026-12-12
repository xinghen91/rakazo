-- When an edit invalidates a source, the preceding draft must disappear, but
-- its opaque identity remains necessary for the next revision's composite FK.
-- Expose no text, digests, evidence or previous policy to the compiler.
BEGIN;
CREATE FUNCTION public.learning_parent(asset_id text, expected_version integer, policy_revision integer)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.id
  FROM public.learning_assets a
  JOIN public.learning_asset_revisions r ON r."assetId" = a.id AND r.version = a.version
  JOIN public.learning_policies p ON p."spaceId" = a."spaceId" AND p."organizationId" = a."organizationId"
  WHERE a.id = asset_id AND a.version = expected_version
    AND r."policyRevision" = policy_revision AND p.enabled AND p.revision = policy_revision
    AND current_setting('app.rls_bypass', true) = 'off'
    AND public.learning_manager(a."spaceId", a."organizationId")
$$;
REVOKE ALL ON FUNCTION public.learning_parent(text,integer,integer) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT EXECUTE ON FUNCTION public.learning_parent(text,integer,integer) TO rakazo_app;
  END IF;
END $$;
COMMIT;
