BEGIN;

-- No text, blocks, filenames, credentials or tool arguments. Read the original via the
-- application's content encryption extension only after checking the current grant.
CREATE TABLE learning_cursors (
  "organizationId" text NOT NULL,
  "spaceId" text NOT NULL,
  "policyRevision" integer NOT NULL CHECK ("policyRevision" > 0),
  kind text NOT NULL CHECK (kind IN ('conversation', 'document', 'memory')),
  issued bigint NOT NULL DEFAULT 0,
  completed bigint NOT NULL DEFAULT 0 CHECK (completed BETWEEN 0 AND issued),
  PRIMARY KEY ("spaceId", "organizationId", "policyRevision", kind),
  FOREIGN KEY ("spaceId", "organizationId") REFERENCES learning_policies ("spaceId", "organizationId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE learning_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" text NOT NULL,
  "spaceId" text NOT NULL,
  "policyRevision" integer NOT NULL,
  kind text NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  "objectId" text NOT NULL,
  "parentId" text,
  "position" integer CHECK ("position" >= 0),
  "replyToId" text,
  "businessAt" timestamp(3) NOT NULL,
  "expiresAt" timestamp(3) NOT NULL CHECK ("expiresAt" > "businessAt"),
  "recordedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "invalidatedAt" timestamp(3),
  "processedAt" timestamp(3),
  CHECK (CASE kind
    WHEN 'conversation' THEN "parentId" IS NOT NULL AND "position" IS NOT NULL
    WHEN 'document' THEN "parentId" IS NOT NULL AND "position" IS NULL AND "replyToId" IS NULL
    WHEN 'memory' THEN "parentId" IS NULL AND "position" IS NOT NULL AND "position" > 0 AND "replyToId" IS NULL
    ELSE false END),
  FOREIGN KEY ("spaceId", "organizationId", "policyRevision", kind)
    REFERENCES learning_cursors ("spaceId", "organizationId", "policyRevision", kind)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT learning_change_sequence UNIQUE ("spaceId", "organizationId", "policyRevision", kind, sequence),
  CONSTRAINT learning_change_scope UNIQUE ("spaceId", "organizationId", "policyRevision", id)
);
-- At most one live occurrence per object. A correction or deletion closes the previous
-- occurrence before the next one is registered, even for edits in the same millisecond.
CREATE UNIQUE INDEX learning_change_live ON learning_changes
  ("spaceId", "organizationId", "policyRevision", kind, "objectId") WHERE "invalidatedAt" IS NULL;
CREATE INDEX "learning_changes_spaceId_kind_parentId_idx" ON learning_changes ("spaceId", kind, "parentId");
CREATE INDEX "learning_changes_expiresAt_idx" ON learning_changes ("expiresAt");
CREATE INDEX learning_change_invalidate ON learning_changes (kind, "objectId") WHERE "invalidatedAt" IS NULL;

CREATE TABLE learning_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" text NOT NULL,
  "spaceId" text NOT NULL,
  "policyRevision" integer NOT NULL,
  "changeId" uuid NOT NULL,
  "fragmentId" text NOT NULL,
  "caseKey" text NOT NULL,
  "lineageKey" text NOT NULL,
  "startOffset" integer NOT NULL CHECK ("startOffset" >= 0),
  "endOffset" integer NOT NULL CHECK ("endOffset" > "startOffset"),
  FOREIGN KEY ("spaceId", "organizationId", "policyRevision", "changeId")
    REFERENCES learning_changes ("spaceId", "organizationId", "policyRevision", id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  UNIQUE ("changeId", "fragmentId"),
  CONSTRAINT learning_source_scope UNIQUE ("spaceId", "organizationId", "policyRevision", id)
);
CREATE INDEX "learning_sources_spaceId_fragmentId_idx" ON learning_sources ("spaceId", "fragmentId");

-- Same visibility as the policy (current tenant + live organization manager). The
-- application also checks membership explicitly for installations using the owner role.
ALTER TABLE learning_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_cursors_system ON learning_cursors USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_changes_system ON learning_changes USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_sources_system ON learning_sources USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_cursors_tenant ON learning_cursors USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND EXISTS (
    SELECT FROM learning_policies p JOIN spaces s ON s.id = p."spaceId"
    WHERE p."spaceId" = learning_cursors."spaceId" AND p."organizationId" = learning_cursors."organizationId"
      AND p.enabled AND p.revision = learning_cursors."policyRevision"
      AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
      AND CASE learning_cursors.kind WHEN 'conversation' THEN p.conversations
            WHEN 'document' THEN p.documents WHEN 'memory' THEN p.memories ELSE false END
  )
);
CREATE POLICY learning_changes_tenant ON learning_changes USING (
  "invalidatedAt" IS NULL AND "expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC') AND EXISTS (
    SELECT FROM learning_cursors c WHERE c."spaceId" = learning_changes."spaceId"
      AND c."organizationId" = learning_changes."organizationId"
      AND c."policyRevision" = learning_changes."policyRevision" AND c.kind = learning_changes.kind
  )
);
CREATE POLICY learning_sources_tenant ON learning_sources USING (
  EXISTS (SELECT FROM learning_changes c WHERE c.id = learning_sources."changeId"
    AND c."spaceId" = learning_sources."spaceId" AND c."organizationId" = learning_sources."organizationId"
    AND c."policyRevision" = learning_sources."policyRevision")
);

-- Only the current head is eligible. No decrypting or copying encrypted columns here.
-- Invoker rights keep backfill and tenant reads subject to the original rows' RLS.
CREATE FUNCTION learning_objects(source_kind text, source_space text, source_id text)
RETURNS TABLE ("spaceId" text, "objectId" text, "parentId" text, "position" integer,
               "replyToId" text, "businessAt" timestamp)
LANGUAGE sql STABLE AS $$
  SELECT t."spaceId", m.id, t.id, m.seq, m."replyToMessageId", m."createdAt"
  FROM messages m JOIN threads t ON t.id = m."threadId"
  WHERE source_kind = 'conversation' AND (source_id IS NULL OR m.id = source_id)
    AND (source_space IS NULL OR t."spaceId" = source_space)
    AND m.role = 'user' AND m."authorUserId" IS NOT NULL AND m."botId" IS NULL
    AND (m."clientNonce" IS NULL OR m."clientNonce" NOT LIKE 'messaging:%')
    AND t."memberUserId" IS NULL AND t."memberBotId" IS NULL AND t."helperBotId" IS NULL
    AND t."ticketId" IS NULL AND t."externalConversationId" IS NULL
    AND ((t."groupId" IS NULL AND EXISTS (SELECT FROM bots b WHERE b.id = t."botId"
           AND b."spaceId" = t."spaceId" AND b."conversationMode" = 'shared'))
      OR (t."botId" IS NULL AND EXISTS (SELECT FROM chat_groups g WHERE g.id = t."groupId"
           AND g."spaceId" = t."spaceId")))
  UNION ALL
  SELECT i."spaceId", i.id, i."libraryId", NULL, NULL, i."updatedAt"
  FROM doc_items i JOIN doc_libraries l ON l.id = i."libraryId" AND l."spaceId" = i."spaceId"
  WHERE source_kind = 'document' AND (source_id IS NULL OR i.id = source_id)
    AND (source_space IS NULL OR i."spaceId" = source_space)
    AND l."privateOwnerId" IS NULL AND i.kind IN ('markdown', 'table') AND i.body IS NOT NULL
  UNION ALL
  SELECT d."spaceId", d.id, NULL, r.revision, NULL, r."createdAt"
  FROM memory_documents d JOIN memory_revisions r ON r."documentId" = d.id AND r.revision = d.revision
  WHERE source_kind = 'memory' AND (source_id IS NULL OR d.id = source_id)
    AND (source_space IS NULL OR d."spaceId" = source_space)
    AND r."sourceRunId" IS NULL AND r."sourceThreadId" IS NULL
    AND ((d.scope = 'user' AND d."botId" IS NULL) OR (d.scope = 'bot' AND EXISTS
      (SELECT FROM bots b WHERE b.id = d."botId" AND b."spaceId" = d."spaceId" AND b."conversationMode" = 'shared')))
$$;

-- The writer and backfill take the same partition lock. No sequence is consumed on
-- a duplicate or a rollback. An event never supplies content, a revision or a timestamp.
CREATE FUNCTION learning_register(source_kind text, source_space text, source_id text, expected integer)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  grant_row learning_policies%ROWTYPE;
  ref record;
  next_seq bigint;
BEGIN
  SELECT * INTO grant_row FROM learning_policies p
  WHERE p."spaceId" = source_space AND p.enabled AND (expected IS NULL OR p.revision = expected)
    AND CASE source_kind WHEN 'conversation' THEN p.conversations
          WHEN 'document' THEN p.documents WHEN 'memory' THEN p.memories ELSE false END
    AND EXISTS (SELECT FROM spaces s WHERE s.id = p."spaceId" AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL)
  FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO ref FROM learning_objects(source_kind, source_space, source_id) o
  WHERE o."businessAt" >= grant_row."startsAt"
    AND o."businessAt" + make_interval(days => grant_row."retentionDays") > (clock_timestamp() AT TIME ZONE 'UTC');
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO learning_cursors ("spaceId", "organizationId", "policyRevision", kind)
    VALUES (source_space, grant_row."organizationId", grant_row.revision, source_kind)
    ON CONFLICT DO NOTHING;
  SELECT issued + 1 INTO STRICT next_seq FROM learning_cursors
    WHERE "spaceId" = source_space AND "organizationId" = grant_row."organizationId"
      AND "policyRevision" = grant_row.revision AND kind = source_kind FOR UPDATE;
  IF EXISTS (SELECT FROM learning_changes
      WHERE "spaceId" = source_space AND "organizationId" = grant_row."organizationId"
        AND "policyRevision" = grant_row.revision AND kind = source_kind
        AND "objectId" = source_id AND "invalidatedAt" IS NULL) THEN RETURN false; END IF;
  INSERT INTO learning_changes ("spaceId", "organizationId", "policyRevision", kind, sequence,
    "objectId", "parentId", "position", "replyToId", "businessAt", "expiresAt")
    VALUES (source_space, grant_row."organizationId", grant_row.revision, source_kind, next_seq,
      source_id, ref."parentId", ref."position", ref."replyToId", ref."businessAt",
      ref."businessAt" + make_interval(days => grant_row."retentionDays"));
  UPDATE learning_cursors SET issued = next_seq
    WHERE "spaceId" = source_space AND "organizationId" = grant_row."organizationId"
      AND "policyRevision" = grant_row.revision AND kind = source_kind;
  RETURN true;
END;
$$;

-- Ordinary authors cannot read the administrator's policy. This trigger accepts
-- only keys from the changed row and never returns any policy or source data.
CREATE FUNCTION learning_track_object() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  k text := TG_ARGV[0];
  obj text;
  sid text;
BEGIN
  IF TG_TABLE_NAME = 'memory_revisions' THEN
    obj := CASE WHEN TG_OP = 'DELETE' THEN OLD."documentId" ELSE NEW."documentId" END;
    SELECT "spaceId" INTO sid FROM memory_documents WHERE id = obj
      AND revision = CASE WHEN TG_OP = 'DELETE' THEN OLD.revision ELSE NEW.revision END;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE
    obj := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    IF TG_OP <> 'DELETE' THEN
      IF k = 'conversation' THEN
        SELECT "spaceId" INTO sid FROM threads WHERE id = NEW."threadId";
      ELSE
        sid := NEW."spaceId";
      END IF;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    UPDATE learning_changes SET "invalidatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE kind = k AND "objectId" = obj AND "invalidatedAt" IS NULL;
  END IF;
  IF TG_OP <> 'DELETE' AND sid IS NOT NULL THEN
    PERFORM learning_register(k, sid, obj, NULL);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION learning_track_object() FROM PUBLIC;
CREATE TRIGGER learning_message_write AFTER INSERT OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION learning_track_object('conversation');
CREATE TRIGGER learning_message_edit AFTER UPDATE OF blocks, "threadId", seq, role, "authorUserId",
  "botId", "clientNonce", "createdAt", "replyToMessageId" ON messages
  FOR EACH ROW WHEN ((OLD.blocks, OLD."threadId", OLD.seq, OLD.role, OLD."authorUserId", OLD."botId",
    OLD."clientNonce", OLD."createdAt", OLD."replyToMessageId") IS DISTINCT FROM
    (NEW.blocks, NEW."threadId", NEW.seq, NEW.role, NEW."authorUserId", NEW."botId",
    NEW."clientNonce", NEW."createdAt", NEW."replyToMessageId"))
  EXECUTE FUNCTION learning_track_object('conversation');
CREATE TRIGGER learning_item_write AFTER INSERT OR DELETE OR UPDATE OF "spaceId", "libraryId", kind, body, "updatedAt"
  ON doc_items FOR EACH ROW EXECUTE FUNCTION learning_track_object('document');
CREATE TRIGGER learning_memory_head AFTER DELETE OR UPDATE OF "spaceId", scope, "botId", revision, content
  ON memory_documents FOR EACH ROW EXECUTE FUNCTION learning_track_object('memory');
CREATE TRIGGER learning_memory_write AFTER INSERT OR DELETE OR UPDATE OF content, "sourceRunId", "sourceThreadId", "createdAt"
  ON memory_revisions FOR EACH ROW EXECUTE FUNCTION learning_track_object('memory');

-- A scope change invalidates the occurrence itself, including processed links. A
-- subsequent grant can only backfill new occurrences, never revive the old ones.
CREATE FUNCTION learning_revoke_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  revoked timestamp := clock_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF TG_TABLE_NAME = 'learning_policies' THEN
    UPDATE learning_changes SET "invalidatedAt" = revoked
      WHERE "spaceId" = OLD."spaceId" AND "policyRevision" = OLD.revision AND "invalidatedAt" IS NULL;
  ELSIF TG_TABLE_NAME = 'threads' OR TG_TABLE_NAME = 'doc_libraries' THEN
    UPDATE learning_changes SET "invalidatedAt" = revoked
      WHERE "spaceId" = OLD."spaceId" AND "parentId" = OLD.id AND "invalidatedAt" IS NULL
        AND kind = CASE TG_TABLE_NAME WHEN 'threads' THEN 'conversation' ELSE 'document' END;
  ELSIF TG_TABLE_NAME = 'bots' THEN
    UPDATE learning_changes SET "invalidatedAt" = revoked
      WHERE "spaceId" = OLD."spaceId" AND "invalidatedAt" IS NULL AND (
        (kind = 'conversation' AND "parentId" IN (SELECT id FROM threads WHERE "botId" = OLD.id)) OR
        (kind = 'memory' AND "objectId" IN (SELECT id FROM memory_documents WHERE "botId" = OLD.id)));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION learning_revoke_scope() FROM PUBLIC;
CREATE TRIGGER learning_policy_revoke AFTER UPDATE ON learning_policies
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION learning_revoke_scope();
CREATE TRIGGER learning_thread_revoke AFTER UPDATE OF "spaceId", "memberUserId", "memberBotId",
  "helperBotId", "ticketId", "externalConversationId", "groupId", "botId" ON threads
  FOR EACH ROW EXECUTE FUNCTION learning_revoke_scope();
CREATE TRIGGER learning_library_revoke AFTER UPDATE OF "privateOwnerId", "spaceId" ON doc_libraries
  FOR EACH ROW EXECUTE FUNCTION learning_revoke_scope();
CREATE TRIGGER learning_bot_revoke AFTER UPDATE OF "conversationMode", "spaceId" ON bots
  FOR EACH ROW WHEN (OLD."conversationMode" IS DISTINCT FROM NEW."conversationMode"
    OR OLD."spaceId" IS DISTINCT FROM NEW."spaceId") EXECUTE FUNCTION learning_revoke_scope();

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON learning_cursors, learning_changes, learning_sources TO rakazo_app;
  END IF;
END $$;
COMMIT;
