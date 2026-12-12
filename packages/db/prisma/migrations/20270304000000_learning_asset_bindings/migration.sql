BEGIN;

-- The source and destination can be different spaces. Join the two source
-- records on the same organization and revision without copying private source ids.
CREATE UNIQUE INDEX learning_binding_publication_scope
  ON public.learning_publications ("organizationId", "revisionId", id);
CREATE UNIQUE INDEX learning_binding_edition_scope
  ON public.learning_asset_editions ("organizationId", "revisionId", id);
CREATE UNIQUE INDEX learning_binding_bot_scope ON public.bots ("spaceId", "userId", id);
CREATE UNIQUE INDEX learning_binding_install_scope ON public.capability_installs ("spaceId", "userId", id);

CREATE TABLE public.learning_asset_bindings (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "organizationId" text NOT NULL,
  "spaceId" text NOT NULL,
  "userId" text NOT NULL,
  "botId" text CHECK (btrim("botId") <> ''),
  "installId" text CHECK (btrim("installId") <> ''),
  "publicationId" text NOT NULL,
  "revisionId" text NOT NULL,
  "editionId" text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  kind text NOT NULL,
  mode text NOT NULL,
  "contentDigest" text NOT NULL CHECK ("contentDigest" ~ '^[a-f0-9]{64}$'),
  "requestId" text NOT NULL CHECK (length("requestId") BETWEEN 1 AND 128 AND btrim("requestId") = "requestId"),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "invalidatedAt" timestamptz(3),
  "invalidationReason" text,
  "invalidatedByPublicationId" text,
  CHECK ((kind IN ('agent','skill','mcp') AND mode = 'install')
      OR (kind IN ('knowledge','experience','memory') AND mode IN ('reference','subscribe'))),
  CHECK ("installId" IS NULL OR kind IN ('skill','mcp')),
  CHECK (("invalidatedAt" IS NULL) = ("invalidationReason" IS NULL)),
  CHECK ("invalidationReason" IN ('removed','withdrawn','dependency')),
  CHECK (("invalidatedByPublicationId" IS NOT NULL) =
         ("invalidatedAt" IS NOT NULL AND "invalidationReason" <> 'removed')),
  CONSTRAINT learning_binding_space_fk FOREIGN KEY ("spaceId","organizationId")
    REFERENCES public.spaces (id,"organizationId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT learning_binding_member_fk FOREIGN KEY ("spaceId","userId")
    REFERENCES public.space_members ("spaceId","userId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT learning_binding_bot_fk FOREIGN KEY ("spaceId","userId","botId")
    REFERENCES public.bots ("spaceId","userId",id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT learning_binding_install_fk FOREIGN KEY ("spaceId","userId","installId")
    REFERENCES public.capability_installs ("spaceId","userId",id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT learning_binding_publication_fk FOREIGN KEY ("organizationId","revisionId","publicationId")
    REFERENCES public.learning_publications ("organizationId","revisionId",id) ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT learning_binding_edition_fk FOREIGN KEY ("organizationId","revisionId","editionId")
    REFERENCES public.learning_asset_editions ("organizationId","revisionId",id) ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX learning_binding_request ON public.learning_asset_bindings ("spaceId","userId","requestId");
-- A personal reference has no bot. Empty ids are forbidden so NULL cannot bypass deduplication.
CREATE UNIQUE INDEX learning_binding_active ON public.learning_asset_bindings
  ("spaceId","userId","publicationId",mode,coalesce("botId",''),coalesce("installId",''))
  WHERE "invalidatedAt" IS NULL;
CREATE INDEX learning_binding_target ON public.learning_asset_bindings ("spaceId","userId","botId","invalidatedAt");
CREATE INDEX learning_binding_revision ON public.learning_asset_bindings ("revisionId","invalidatedAt");
CREATE INDEX learning_binding_publication ON public.learning_asset_bindings ("publicationId","invalidatedAt");
CREATE INDEX learning_binding_withdrawal ON public.learning_asset_bindings ("invalidatedByPublicationId");
CREATE INDEX learning_binding_install ON public.learning_asset_bindings ("installId");

-- A row lock alone does not refresh a REPEATABLE READ withdrawal's snapshot.
-- Touch one private row per pinned publication on both paths. A stale writer
-- then gets 40001 and withTransactionRetry re-reads the complete affected set.
-- No changes to the immutable publication and no per-member data in the fence.
CREATE TABLE rakazo_private.learning_binding_fences (
  "publicationId" text PRIMARY KEY REFERENCES public.learning_publications (id) ON DELETE CASCADE
);
REVOKE ALL ON rakazo_private.learning_binding_fences FROM PUBLIC;

-- This predicate is shared by INSERT and SELECT. An installation receipt alone
-- never grants permission to execute a tool, use an account or read source material.
CREATE FUNCTION public.learning_binding_visible(b public.learning_asset_bindings)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT b."invalidatedAt" IS NULL
    AND current_setting('app.rls_bypass', true) = 'off'
    AND b."spaceId" = nullif(current_setting('app.space_id', true), '')
    AND b."userId" = nullif(current_setting('app.user_id', true), '')
    AND EXISTS (
      SELECT FROM public.learning_publications p
      JOIN public.learning_asset_revisions r ON r.id = p."revisionId"
      JOIN public.learning_asset_editions e ON e."revisionId" = r.id
      JOIN public.space_members sm ON sm."organizationId" = p."organizationId"
        AND sm."spaceId" = b."spaceId" AND sm."userId" = b."userId"
      LEFT JOIN public.space_policies sp ON sp."spaceId" = sm."spaceId"
      WHERE p.id = b."publicationId" AND p."organizationId" = b."organizationId"
        AND p."withdrawnAt" IS NULL AND p.audience = r.audience
        AND r.id = b."revisionId" AND r.version = b.version
        AND e.id = b."editionId" AND e.kind = b.kind
        AND e."contentDigest" = b."contentDigest" AND r."contentDigest" = e."contentDigest"
        AND public.learning_catalog_visible(e.id)
        AND (b."botId" IS NULL OR EXISTS (
          SELECT FROM public.bots bot WHERE bot.id = b."botId"
            AND bot."spaceId" = sm."spaceId" AND bot."userId" = sm."userId"
            AND bot."archivedAt" IS NULL
            AND (b.kind <> 'skill' OR NOT ('skill_read' = ANY(bot."disabledBuiltinTools")))
        ))
        AND (b."installId" IS NULL OR EXISTS (
          SELECT FROM public.capability_installs i WHERE i.id = b."installId"
            AND i."spaceId" = sm."spaceId" AND i."userId" = sm."userId" AND i.kind = b.kind
            AND i."organizationId" IS NULL AND NOT i."allSpaces"
            AND NOT EXISTS (SELECT FROM public.capability_install_spaces x WHERE x."installId" = i.id)
        ))
        AND (b.kind <> 'mcp' OR sp."restrictTools" IS NOT TRUE
          OR ('capability:' || b."installId") = ANY(sp."allowedTools"))
    )
$$;

-- Lock the pinned publication and all its dependencies against a concurrent
-- withdrawal. The target Space policy lock is shared with lockSpacePolicy().
CREATE FUNCTION public.learning_binding_create() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW."invalidationReason" IS NOT NULL OR NEW."invalidatedByPublicationId" IS NOT NULL
     OR public.learning_binding_visible(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'Learning binding unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('space-policy:' || NEW."spaceId", 0));
  PERFORM 1 FROM public.space_members sm
    JOIN public."member" m USING ("organizationId","userId")
    JOIN public."user" u ON u.id = sm."userId"
    JOIN public.spaces s ON s.id = sm."spaceId"
    WHERE sm."spaceId" = NEW."spaceId" AND sm."userId" = NEW."userId"
      AND sm."organizationId" = NEW."organizationId" AND m.role <> 'guest'
      AND u."deactivatedAt" IS NULL AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
      AND (NEW.kind <> 'agent' OR sm.role ~ '(^|,)[[:space:]]*owner[[:space:]]*(,|$)'
        OR NOT EXISTS (SELECT FROM public.space_policies sp
          WHERE sp."spaceId" = sm."spaceId" AND NOT sp."membersCreateBots"))
    FOR SHARE OF sm,m,u,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Learning binding unavailable' USING ERRCODE = '42501'; END IF;
  IF NEW."botId" IS NOT NULL THEN
    PERFORM 1 FROM public.bots WHERE id = NEW."botId" AND "spaceId" = NEW."spaceId"
      AND "userId" = NEW."userId" AND "archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Learning binding unavailable' USING ERRCODE = '42501'; END IF;
  END IF;
  IF NEW."installId" IS NOT NULL THEN
    PERFORM 1 FROM public.capability_installs WHERE id = NEW."installId" AND "spaceId" = NEW."spaceId"
      AND "userId" = NEW."userId" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Learning binding unavailable' USING ERRCODE = '42501'; END IF;
  END IF;
  INSERT INTO rakazo_private.learning_binding_fences ("publicationId")
    SELECT p.id FROM public.learning_publications p
    WHERE p."revisionId" IN (
      WITH RECURSIVE required(id) AS (
        SELECT NEW."revisionId"
        UNION
        SELECT d."dependencyId" FROM public.learning_asset_dependencies d
        JOIN required x ON x.id = d."revisionId"
      ) SELECT id FROM required
    ) ORDER BY p.id FOR SHARE OF p
    ON CONFLICT ("publicationId") DO UPDATE SET "publicationId" = excluded."publicationId";
  IF public.learning_binding_visible(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'Learning binding unavailable' USING ERRCODE = '42501';
  END IF;
  NEW."createdAt" := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER learning_binding_create BEFORE INSERT ON public.learning_asset_bindings
  FOR EACH ROW EXECUTE FUNCTION public.learning_binding_create();

-- A withdrawal affects every target space, including transitive dependents.
-- Keep receipts for audit. Expiry, changed grants, invalid evidence and pauses
-- are checked on every read even when no publication row has been updated.
CREATE FUNCTION public.learning_binding_withdraw() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO rakazo_private.learning_binding_fences ("publicationId") VALUES (NEW.id)
    ON CONFLICT ("publicationId") DO UPDATE SET "publicationId" = excluded."publicationId";
  WITH RECURSIVE affected(id) AS (
    SELECT NEW."revisionId"
    UNION
    SELECT d."revisionId" FROM public.learning_asset_dependencies d
    JOIN affected x ON x.id = d."dependencyId"
    WHERE d."organizationId" = NEW."organizationId" AND d."spaceId" = NEW."spaceId"
  )
  UPDATE public.learning_asset_bindings b
    SET "invalidatedAt" = clock_timestamp(),
        "invalidationReason" = CASE WHEN b."publicationId" = NEW.id THEN 'withdrawn' ELSE 'dependency' END,
        "invalidatedByPublicationId" = NEW.id
    FROM affected x WHERE b."revisionId" = x.id AND b."organizationId" = NEW."organizationId"
      AND b."invalidatedAt" IS NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER learning_binding_withdraw AFTER UPDATE ON public.learning_publications
  FOR EACH ROW WHEN (OLD."withdrawnAt" IS NULL AND NEW."withdrawnAt" IS NOT NULL)
  EXECUTE FUNCTION public.learning_binding_withdraw();

-- Removing a private binding cannot widen access. Allow cleanup even after
-- the source disappears, and never disclose whether another tenant owns the id.
CREATE FUNCTION public.learning_unbind(binding_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.learning_asset_bindings b
    SET "invalidatedAt" = clock_timestamp(), "invalidationReason" = 'removed'
    WHERE b.id = binding_id AND b."invalidatedAt" IS NULL
      AND current_setting('app.rls_bypass', true) = 'off'
      AND b."spaceId" = nullif(current_setting('app.space_id', true), '')
      AND b."userId" = nullif(current_setting('app.user_id', true), '')
$$;

-- The source manager gets only a count, never target member, bot or space ids.
-- A repeated withdrawal returns the count attributed to that same publication.
CREATE FUNCTION public.learning_binding_count(publication_id text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE root AS (
    SELECT p.id, p."revisionId", p."withdrawnAt" FROM public.learning_publications p
    WHERE p.id = publication_id AND current_setting('app.rls_bypass', true) = 'off'
      AND public.learning_manager(p."spaceId", p."organizationId")
  ), affected(id) AS (
    SELECT "revisionId" FROM root WHERE "withdrawnAt" IS NULL
    UNION
    SELECT d."revisionId" FROM public.learning_asset_dependencies d
    JOIN affected x ON x.id = d."dependencyId"
  )
  SELECT count(*)::integer FROM public.learning_asset_bindings b
    WHERE b."invalidatedByPublicationId" IN (SELECT id FROM root)
       OR (b."invalidatedAt" IS NULL AND b."revisionId" IN (SELECT id FROM affected))
$$;

ALTER TABLE public.learning_asset_bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_binding_system ON public.learning_asset_bindings
  FOR SELECT USING ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_binding_read ON public.learning_asset_bindings
  FOR SELECT USING (
    "spaceId" = nullif(current_setting('app.space_id', true), '')
    AND "userId" = nullif(current_setting('app.user_id', true), '')
    AND public.learning_binding_visible(learning_asset_bindings)
  );
CREATE POLICY learning_binding_insert ON public.learning_asset_bindings
  FOR INSERT WITH CHECK (public.learning_binding_visible(learning_asset_bindings));
-- No UPDATE/DELETE policies, even if database provisioning grants table DML.
REVOKE ALL ON FUNCTION
  public.learning_binding_visible(public.learning_asset_bindings),
  public.learning_binding_create(),
  public.learning_binding_withdraw(),
  public.learning_unbind(text),
  public.learning_binding_count(text)
  FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    REVOKE ALL ON rakazo_private.learning_binding_fences FROM rakazo_app;
    REVOKE UPDATE, DELETE ON public.learning_asset_bindings FROM rakazo_app;
    GRANT SELECT, INSERT ON public.learning_asset_bindings TO rakazo_app;
    GRANT EXECUTE ON FUNCTION
      public.learning_binding_visible(public.learning_asset_bindings),
      public.learning_unbind(text),
      public.learning_binding_count(text)
      TO rakazo_app;
  END IF;
END $$;

COMMIT;
