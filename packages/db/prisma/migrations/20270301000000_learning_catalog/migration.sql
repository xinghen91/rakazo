BEGIN;

-- Preview access to an edition never grants a catalog entry. The tenant supplies
-- no identifiers here and reads the redacted body separately through edition RLS.
CREATE FUNCTION public.learning_catalog()
RETURNS TABLE (
  "publicationId" text,
  "editionId" text,
  "revisionId" text,
  kind text,
  version integer,
  audience text,
  "publishedAt" timestamp(3),
  "validFrom" timestamp(3),
  "validUntil" timestamp(3),
  "contentDigest" text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, e.id, r.id, e.kind, r.version, p.audience,
         p."publishedAt", r."validFrom", r."validUntil", e."contentDigest"
  FROM public.space_members AS tenant
  JOIN public.learning_publications AS p
    ON p."organizationId" = tenant."organizationId"
   AND (p."spaceId" = tenant."spaceId" OR p.audience = 'organization')
  JOIN public.learning_asset_revisions AS r
    ON r."organizationId" = p."organizationId" AND r."spaceId" = p."spaceId"
   AND r.id = p."revisionId" AND r.audience = p.audience
  JOIN public.learning_asset_editions AS e
    ON e."organizationId" = r."organizationId" AND e."spaceId" = r."spaceId"
   AND e."revisionId" = r.id AND e."contentDigest" = r."contentDigest"
  WHERE current_setting('app.rls_bypass', true) = 'off'
    AND tenant."spaceId" = nullif(current_setting('app.space_id', true), '')
    AND tenant."userId" = nullif(current_setting('app.user_id', true), '')
    AND p."withdrawnAt" IS NULL
    AND public.learning_catalog_visible(e.id)
$$;

REVOKE ALL ON FUNCTION public.learning_catalog() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT EXECUTE ON FUNCTION public.learning_catalog() TO rakazo_app;
  END IF;
END $$;

COMMIT;
