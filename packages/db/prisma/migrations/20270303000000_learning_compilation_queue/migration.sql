BEGIN;

-- Capture and automatic compilation have independent watermarks. No queue entry is
-- created by capture, and a grant never carries over to another policy revision.
CREATE TABLE public.learning_compilation_queue (
  "spaceId" text NOT NULL,
  "organizationId" text NOT NULL,
  "policyRevision" integer NOT NULL,
  kind text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  "enabledByUserId" text,
  "enabledAt" timestamptz(3),
  completed bigint NOT NULL DEFAULT 0 CHECK (completed >= 0),
  "consentVersion" bigint NOT NULL DEFAULT 0 CHECK ("consentVersion" >= 0),
  PRIMARY KEY ("spaceId", "organizationId", "policyRevision", kind),
  CONSTRAINT learning_compilation_cursor_fk FOREIGN KEY ("spaceId", "organizationId", "policyRevision", kind)
    REFERENCES public.learning_cursors ("spaceId", "organizationId", "policyRevision", kind)
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CHECK (enabled = ("enabledByUserId" IS NOT NULL) AND enabled = ("enabledAt" IS NOT NULL)),
  CHECK ("enabledByUserId" IS NULL OR btrim("enabledByUserId") <> ''),
  CHECK (NOT enabled OR "consentVersion" > 0)
);
CREATE INDEX learning_compilation_enabled ON public.learning_compilation_queue (enabled, "spaceId");

-- Only the functions below mutate consent and progress. Runtime provisioning
-- may grant DML again, so system and tenant policies are both read-only.
ALTER TABLE public.learning_compilation_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_compilation_system ON public.learning_compilation_queue
  FOR SELECT USING ((SELECT public.app_rls_bypass()));
CREATE POLICY learning_compilation_tenant ON public.learning_compilation_queue
  FOR SELECT USING (
    public.learning_manager("spaceId", "organizationId") AND EXISTS (
      SELECT FROM public.learning_cursors c
      WHERE c."spaceId" = learning_compilation_queue."spaceId"
        AND c."organizationId" = learning_compilation_queue."organizationId"
        AND c."policyRevision" = learning_compilation_queue."policyRevision"
        AND c.kind = learning_compilation_queue.kind
    )
  );

-- Called only by the definer functions. Lock the human grant and current recipient
-- before the queue row. A scheduler cannot nominate a substitute for a former admin.
CREATE FUNCTION public.learning_compilation_actor(sid text, org text, rev integer, source_kind text)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  uid text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF current_setting('app.rls_bypass', true) IS DISTINCT FROM 'off' OR uid IS NULL
     OR sid IS DISTINCT FROM nullif(current_setting('app.space_id', true), '') THEN
    RAISE EXCEPTION 'Learning permission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM public.learning_require_manager(sid, org, uid);
  PERFORM 1 FROM public.learning_policies p
    WHERE p."spaceId" = sid AND p."organizationId" = org AND p.revision = rev AND p.enabled
      AND p."connectionId" IS NOT NULL AND p."recipientOrgId" = org
      AND CASE source_kind WHEN 'conversation' THEN p.conversations
            WHEN 'document' THEN p.documents WHEN 'memory' THEN p.memories ELSE false END
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Learning policy unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN uid;
END;
$$;

-- A pause, disconnect or policy edit also retires any in-flight result. Keep
-- completed for diagnostics; a new revision starts from its own capture cursor.
CREATE FUNCTION public.learning_compilation_revoke() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.learning_compilation_queue
    SET enabled = false, "enabledByUserId" = NULL, "enabledAt" = NULL,
        "consentVersion" = "consentVersion" + 1
    WHERE "spaceId" = OLD."spaceId" AND "organizationId" = OLD."organizationId"
      AND "policyRevision" = OLD.revision AND enabled;
  RETURN NEW;
END;
$$;
CREATE TRIGGER learning_compilation_revoke AFTER UPDATE ON public.learning_policies
  FOR EACH ROW WHEN (
    (OLD.revision, OLD.enabled, OLD."connectionId", OLD.conversations, OLD.documents,
     OLD.memories, OLD."startsAt", OLD."retentionDays") IS DISTINCT FROM
    (NEW.revision, NEW.enabled, NEW."connectionId", NEW.conversations, NEW.documents,
     NEW.memories, NEW."startsAt", NEW."retentionDays")
  ) EXECUTE FUNCTION public.learning_compilation_revoke();

CREATE FUNCTION public.learning_compilation_configure(
  sid text, org text, rev integer, source_kind text, turn_on boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  uid text := public.learning_compilation_actor(sid, org, rev, source_kind);
BEGIN
  IF turn_on IS NULL THEN
    RAISE EXCEPTION 'Explicit compilation choice required' USING ERRCODE = '22023';
  END IF;
  IF turn_on THEN
    -- Consent may precede the first source. Never advance capture on opt-in.
    INSERT INTO public.learning_cursors ("spaceId", "organizationId", "policyRevision", kind)
      VALUES (sid, org, rev, source_kind) ON CONFLICT DO NOTHING;
    INSERT INTO public.learning_compilation_queue AS q
      ("spaceId", "organizationId", "policyRevision", kind, enabled, "enabledByUserId", "enabledAt", "consentVersion")
      VALUES (sid, org, rev, source_kind, true, uid, clock_timestamp(), 1)
    ON CONFLICT ("spaceId", "organizationId", "policyRevision", kind) DO UPDATE
      SET enabled = true, "enabledByUserId" = uid, "enabledAt" = clock_timestamp(),
          "consentVersion" = q."consentVersion" + 1
      WHERE NOT q.enabled OR q."enabledByUserId" IS DISTINCT FROM uid;
  ELSE
    UPDATE public.learning_compilation_queue
      SET enabled = false, "enabledByUserId" = NULL, "enabledAt" = NULL,
          "consentVersion" = "consentVersion" + 1
      WHERE "spaceId" = sid AND "organizationId" = org AND "policyRevision" = rev
        AND kind = source_kind AND enabled;
  END IF;
  RETURN turn_on;
END;
$$;

-- Lock consent only for the caller's short transaction. The shared withLease
-- primitive owns the partition across model work. Capture can advance meanwhile.
CREATE FUNCTION public.learning_compilation_window(
  sid text, org text, rev integer, source_kind text
) RETURNS TABLE ("consentVersion" bigint, completed bigint, captured bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  uid text := public.learning_compilation_actor(sid, org, rev, source_kind);
BEGIN
  RETURN QUERY
    SELECT q."consentVersion", q.completed, c.completed
    FROM public.learning_compilation_queue q
    JOIN public.learning_cursors c USING ("spaceId", "organizationId", "policyRevision", kind)
    WHERE q."spaceId" = sid AND q."organizationId" = org AND q."policyRevision" = rev
      AND q.kind = source_kind AND q.enabled AND q."enabledByUserId" = uid
    FOR UPDATE OF q;
END;
$$;

-- Called after assertLeaseHeld in the same transaction as the candidate writes.
-- No failure acknowledgement: Graphile retries from the last committed prefix.
CREATE FUNCTION public.learning_compilation_finish(
  sid text, org text, rev integer, source_kind text,
  expected_consent bigint, expected_completed bigint, through_seq bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  uid text := public.learning_compilation_actor(sid, org, rev, source_kind);
BEGIN
  UPDATE public.learning_compilation_queue q SET completed = through_seq
    FROM public.learning_cursors c
    WHERE q."spaceId" = sid AND q."organizationId" = org AND q."policyRevision" = rev
      AND q.kind = source_kind AND q.enabled AND q."enabledByUserId" = uid
      AND q."consentVersion" = expected_consent AND q.completed = expected_completed
      AND c."spaceId" = sid AND c."organizationId" = org AND c."policyRevision" = rev
      AND c.kind = source_kind AND through_seq <= c.completed
      AND through_seq > q.completed AND through_seq - q.completed <= 100;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION
  public.learning_compilation_actor(text,text,integer,text),
  public.learning_compilation_revoke(),
  public.learning_compilation_configure(text,text,integer,text,boolean),
  public.learning_compilation_window(text,text,integer,text),
  public.learning_compilation_finish(text,text,integer,text,bigint,bigint,bigint)
  FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON public.learning_compilation_queue FROM rakazo_app;
    GRANT SELECT ON public.learning_compilation_queue TO rakazo_app;
    GRANT EXECUTE ON FUNCTION
      public.learning_compilation_configure(text,text,integer,text,boolean),
      public.learning_compilation_window(text,text,integer,text),
      public.learning_compilation_finish(text,text,integer,text,bigint,bigint,bigint)
      TO rakazo_app;
  END IF;
END $$;

COMMIT;
