BEGIN;

-- Whole-space deletion cascades through assets and revisions in different orders.
-- Keep NO ACTION for individual dependencies, but check after all cascades settle.
ALTER TABLE public.learning_asset_dependencies
  ALTER CONSTRAINT learning_dependency_target_fk DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.learning_asset_revisions
  ALTER CONSTRAINT learning_revision_parent_fk DEFERRABLE INITIALLY DEFERRED;

-- Members can confirm the size of a published dependency set without gaining
-- access to private revisions, authors, or unpublished submissions.
CREATE FUNCTION public.learning_reference_dependencies(edition_id text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE root AS (
    SELECT c."revisionId" FROM public.learning_catalog() c
    WHERE c."editionId" = edition_id AND c.kind IN ('knowledge','memory','experience')
  ), required(id) AS (
    SELECT d."dependencyId" FROM public.learning_asset_dependencies d
    JOIN root r ON r."revisionId" = d."revisionId"
    UNION
    SELECT d."dependencyId" FROM public.learning_asset_dependencies d
    JOIN required x ON x.id = d."revisionId"
  )
  SELECT (SELECT count(*)::integer FROM required) FROM root
$$;
REVOKE ALL ON FUNCTION public.learning_reference_dependencies(text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT EXECUTE ON FUNCTION public.learning_reference_dependencies(text) TO rakazo_app;
  END IF;
END $$;

COMMIT;
