BEGIN;

CREATE TABLE "learning_assets" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "topicDigest" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "learning_asset_revisions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "parentRevisionId" TEXT,
    "authorUserId" TEXT NOT NULL,
    "policyRevision" INTEGER NOT NULL,
    "compilerVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "manifestVersion" INTEGER NOT NULL DEFAULT 0,
    "content" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "evidenceDigest" TEXT NOT NULL,
    "permissionDigest" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),

    CONSTRAINT "learning_asset_revisions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "learning_asset_evidence" (
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "policyRevision" INTEGER NOT NULL,
    "revisionId" TEXT NOT NULL,
    "sourceId" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_asset_evidence_pkey" PRIMARY KEY ("revisionId","sourceId","role")
);

CREATE TABLE "learning_asset_dependencies" (
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "dependencyId" TEXT NOT NULL,

    CONSTRAINT "learning_asset_dependencies_pkey" PRIMARY KEY ("revisionId","dependencyId")
);

CREATE TABLE "learning_asset_editions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_asset_editions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "learning_asset_reviews" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "reviewerUserId" TEXT NOT NULL,
    "redistributionConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "requestId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "evidenceDigest" TEXT NOT NULL,
    "permissionDigest" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_asset_reviews_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "learning_publications" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "publisherUserId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnByUserId" TEXT,
    "withdrawRequestId" TEXT,

    CONSTRAINT "learning_publications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "learning_asset_scope" ON "learning_assets"("spaceId", "organizationId", "id");

CREATE UNIQUE INDEX "learning_asset_topic" ON "learning_assets"("spaceId", "organizationId", "kind", "topicDigest");

CREATE INDEX "learning_asset_revisions_spaceId_submittedAt_id_idx" ON "learning_asset_revisions"("spaceId", "submittedAt", "id");

CREATE UNIQUE INDEX "learning_revision_scope" ON "learning_asset_revisions"("spaceId", "organizationId", "id");

CREATE UNIQUE INDEX "learning_revision_asset" ON "learning_asset_revisions"("spaceId", "organizationId", "assetId", "id");

CREATE UNIQUE INDEX "learning_revision_policy" ON "learning_asset_revisions"("spaceId", "organizationId", "policyRevision", "id");

CREATE UNIQUE INDEX "learning_asset_revisions_assetId_version_key" ON "learning_asset_revisions"("assetId", "version");

CREATE UNIQUE INDEX "learning_revision_replay" ON "learning_asset_revisions"("assetId", "policyRevision", "compilerVersion", "evidenceDigest", "contentDigest", "permissionDigest");

CREATE INDEX "learning_asset_evidence_sourceId_revisionId_idx" ON "learning_asset_evidence"("sourceId", "revisionId");

CREATE INDEX "learning_asset_dependencies_dependencyId_revisionId_idx" ON "learning_asset_dependencies"("dependencyId", "revisionId");

CREATE UNIQUE INDEX "learning_asset_editions_revisionId_key" ON "learning_asset_editions"("revisionId");

CREATE INDEX "learning_asset_editions_organizationId_kind_id_idx" ON "learning_asset_editions"("organizationId", "kind", "id");

CREATE UNIQUE INDEX "learning_edition_scope" ON "learning_asset_editions"("spaceId", "organizationId", "revisionId");

CREATE UNIQUE INDEX "learning_asset_reviews_revisionId_key" ON "learning_asset_reviews"("revisionId");

CREATE UNIQUE INDEX "learning_review_revision" ON "learning_asset_reviews"("spaceId", "organizationId", "revisionId");

CREATE UNIQUE INDEX "learning_review_scope" ON "learning_asset_reviews"("spaceId", "organizationId", "revisionId", "id");

CREATE UNIQUE INDEX "learning_review_request" ON "learning_asset_reviews"("spaceId", "reviewerUserId", "requestId");

CREATE UNIQUE INDEX "learning_publications_reviewId_key" ON "learning_publications"("reviewId");

CREATE UNIQUE INDEX "learning_publication_review" ON "learning_publications"("spaceId", "organizationId", "revisionId", "reviewId");

CREATE UNIQUE INDEX "learning_publish_request" ON "learning_publications"("spaceId", "publisherUserId", "requestId");

CREATE UNIQUE INDEX "learning_withdraw_request" ON "learning_publications"("spaceId", "withdrawnByUserId", "withdrawRequestId");

CREATE UNIQUE INDEX "learning_publications_revisionId_audience_key" ON "learning_publications"("revisionId", "audience");

ALTER TABLE "learning_assets" ADD CONSTRAINT "learning_asset_space_fk" FOREIGN KEY ("spaceId", "organizationId") REFERENCES "spaces"("id", "organizationId") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_revisions" ADD CONSTRAINT "learning_revision_asset_fk" FOREIGN KEY ("spaceId", "organizationId", "assetId") REFERENCES "learning_assets"("spaceId", "organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_revisions" ADD CONSTRAINT "learning_revision_parent_fk" FOREIGN KEY ("spaceId", "organizationId", "assetId", "parentRevisionId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "assetId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_evidence" ADD CONSTRAINT "learning_evidence_revision_fk" FOREIGN KEY ("spaceId", "organizationId", "policyRevision", "revisionId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "policyRevision", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_evidence" ADD CONSTRAINT "learning_evidence_source_fk" FOREIGN KEY ("spaceId", "organizationId", "policyRevision", "sourceId") REFERENCES "learning_sources"("spaceId", "organizationId", "policyRevision", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_dependencies" ADD CONSTRAINT "learning_dependency_revision_fk" FOREIGN KEY ("spaceId", "organizationId", "revisionId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_dependencies" ADD CONSTRAINT "learning_dependency_target_fk" FOREIGN KEY ("spaceId", "organizationId", "dependencyId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_editions" ADD CONSTRAINT "learning_edition_revision_fk" FOREIGN KEY ("spaceId", "organizationId", "revisionId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_asset_reviews" ADD CONSTRAINT "learning_review_revision_fk" FOREIGN KEY ("spaceId", "organizationId", "revisionId") REFERENCES "learning_asset_revisions"("spaceId", "organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "learning_publications" ADD CONSTRAINT "learning_publication_review_fk" FOREIGN KEY ("spaceId", "organizationId", "revisionId", "reviewId") REFERENCES "learning_asset_reviews"("spaceId", "organizationId", "revisionId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- The compiler's topic key, titles, decision notes and candidate body may contain source
-- material. Only opaque identities, versions, digests and authorization fields are indexed.
ALTER TABLE learning_assets
  ADD CHECK (kind IN ('skill','agent','mcp','knowledge','experience','memory')),
  ADD CHECK ("topicDigest" ~ '^[0-9a-f]{64}$' AND version >= 0);
ALTER TABLE learning_asset_revisions
  ADD CHECK (version > 0 AND "policyRevision" > 0 AND "manifestVersion" >= 0),
  ADD CHECK ((version = 1) = ("parentRevisionId" IS NULL)),
  ADD CHECK (length(btrim("compilerVersion")) BETWEEN 1 AND 128),
  ADD CHECK (status IN ('draft','needs_evidence','conflict','requirement')),
  ADD CHECK (audience IN ('space','organization')),
  ADD CHECK ("validFrom" IS NULL OR "validUntil" IS NULL OR "validFrom" < "validUntil"),
  ADD CHECK ("contentDigest" ~ '^[0-9a-f]{64}$' AND "evidenceDigest" ~ '^[0-9a-f]{64}$'
    AND "permissionDigest" ~ '^[0-9a-f]{64}$'),
  ADD CHECK (content ~ '^rkz1:[^:]+:[A-Za-z0-9_-]{38,}$');
ALTER TABLE learning_asset_evidence ADD CHECK (role IN ('support','conflict','counterexample','supplement'));
ALTER TABLE learning_asset_dependencies ADD CHECK ("dependencyId" <> "revisionId");
ALTER TABLE learning_asset_editions
  ADD CHECK ("contentDigest" ~ '^[0-9a-f]{64}$'),
  ADD CHECK (content ~ '^rkz1:[^:]+:[A-Za-z0-9_-]{38,}$');
ALTER TABLE learning_asset_reviews
  ADD CHECK (decision IN ('approve','reject','request_evidence')),
  ADD CHECK (length(btrim("requestId")) BETWEEN 1 AND 128),
  ADD CHECK (reason ~ '^rkz1:[^:]+:[A-Za-z0-9_-]{38,}$');
ALTER TABLE learning_publications
  ADD CHECK (length(btrim("requestId")) BETWEEN 1 AND 128),
  ADD CHECK (("withdrawnAt" IS NULL) = ("withdrawnByUserId" IS NULL)
    AND ("withdrawnAt" IS NULL) = ("withdrawRequestId" IS NULL)),
  ADD CHECK ("withdrawnAt" >= "publishedAt" AND length(btrim("withdrawRequestId")) BETWEEN 1 AND 128);

-- A user leaving the organization must not delete a historical decision. User ids are
-- immutable actor snapshots. Validate active membership and authority at the write instead.
CREATE FUNCTION learning_manager(sid text, org text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT sid = nullif(current_setting('app.space_id', true), '')
    AND app_manage_organization_item(org)
    AND EXISTS (
      SELECT FROM spaces s JOIN space_members sm ON sm."spaceId" = s.id
      JOIN "user" u ON u.id = sm."userId"
      WHERE s.id = sid AND s."organizationId" = org AND sm."organizationId" = org
        AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL AND u."deactivatedAt" IS NULL
        AND u.id = nullif(current_setting('app.user_id', true), '')
    )
    AND EXISTS (SELECT FROM spaces WHERE "organizationId" = org AND "isDefault" AND "deletingAt" IS NULL)
$$;

-- No invalidated or expired evidence can silently fall out of a comparison through RLS.
-- Called only from owner-rights triggers and the audience-checked catalog predicate below.
-- The input digest is sha256(UTF8(sorted distinct "source-uuid:role" joined with ',')).
-- A later supplement never widens the submitted set or changes the signed digest.
CREATE FUNCTION learning_evidence_live(rid text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM learning_asset_revisions r
    JOIN learning_policies p ON p."spaceId" = r."spaceId" AND p."organizationId" = r."organizationId"
    JOIN learning_asset_evidence e ON e."revisionId" = r.id AND e.role <> 'supplement'
    JOIN learning_sources l ON l.id = e."sourceId"
    JOIN learning_changes c ON c.id = l."changeId"
    WHERE r.id = rid AND p.enabled AND p.revision = r."policyRevision" AND p."connectionId" IS NOT NULL
    GROUP BY r.id
    HAVING bool_or(e.role = 'support')
      AND bool_and(c."invalidatedAt" IS NULL AND c."processedAt" IS NOT NULL
        AND c."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC'))
      AND r."evidenceDigest" = encode(sha256(convert_to(string_agg(
        e."sourceId"::text || ':' || e.role, ',' ORDER BY e."sourceId"::text COLLATE "C", e.role COLLATE "C"
      ), 'UTF8')), 'hex')
  )
$$;
REVOKE ALL ON FUNCTION learning_evidence_live(text) FROM PUBLIC;

-- Check each pinned dependency, not a moving asset head. UNION terminates on repeated nodes.
-- An organization-wide edition cannot turn a space-only dependency into an organization grant.
CREATE FUNCTION learning_dependencies_live(rid text, target text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  WITH RECURSIVE required(id) AS (
    SELECT "dependencyId" FROM learning_asset_dependencies WHERE "revisionId" = rid
    UNION
    SELECT d."dependencyId" FROM learning_asset_dependencies d JOIN required x ON d."revisionId" = x.id
  )
  SELECT NOT EXISTS (
    SELECT FROM required x WHERE NOT EXISTS (
      SELECT FROM learning_asset_revisions r
      JOIN learning_publications p ON p."revisionId" = r.id
      WHERE r.id = x.id AND p."withdrawnAt" IS NULL AND (target = 'space' OR p.audience = 'organization')
        AND (r."validFrom" IS NULL OR r."validFrom" <= (statement_timestamp() AT TIME ZONE 'UTC'))
        AND (r."validUntil" IS NULL OR r."validUntil" > (statement_timestamp() AT TIME ZONE 'UTC'))
        AND learning_evidence_live(r.id)
    )
  )
$$;
REVOKE ALL ON FUNCTION learning_dependencies_live(text, text) FROM PUBLIC;

-- Only the redacted edition is shared. No candidate, evidence, approval, or publication row
-- is exposed to the destination tenant. Only visible editions produce a positive answer.
CREATE FUNCTION learning_catalog_visible(edition_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM learning_asset_editions e
    JOIN learning_asset_revisions r ON r.id = e."revisionId"
    JOIN learning_publications p ON p."revisionId" = r.id
    JOIN learning_asset_reviews a ON a.id = p."reviewId"
    JOIN spaces src ON src.id = e."spaceId"
    JOIN spaces dst ON dst."organizationId" = e."organizationId"
    JOIN space_members sm ON sm."spaceId" = dst.id
    JOIN "user" u ON u.id = sm."userId"
    WHERE e.id = edition_id AND app_organization_item(e."organizationId")
      AND dst.id = nullif(current_setting('app.space_id', true), '')
      AND u.id = nullif(current_setting('app.user_id', true), '') AND u."deactivatedAt" IS NULL
      AND src."pausedAt" IS NULL AND src."deletingAt" IS NULL
      AND dst."pausedAt" IS NULL AND dst."deletingAt" IS NULL
      AND EXISTS (SELECT FROM spaces WHERE "organizationId" = e."organizationId" AND "isDefault" AND "deletingAt" IS NULL)
      AND (dst.id = src.id OR (p.audience = 'organization' AND a."redistributionConfirmed"))
      AND p."withdrawnAt" IS NULL AND a.decision = 'approve'
      AND (r."validFrom" IS NULL OR r."validFrom" <= (statement_timestamp() AT TIME ZONE 'UTC'))
      AND (r."validUntil" IS NULL OR r."validUntil" > (statement_timestamp() AT TIME ZONE 'UTC'))
      AND learning_evidence_live(r.id) AND learning_dependencies_live(r.id, p.audience)
  )
$$;
REVOKE ALL ON FUNCTION learning_catalog_visible(text) FROM PUBLIC;

-- The current transaction must represent the named human manager. A worker's system
-- context alone cannot submit a decision or publish, even with a valid request key.
CREATE FUNCTION learning_require_manager(sid text, org text, uid text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF uid IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')
     OR learning_manager(sid, org) IS NOT TRUE THEN
    RAISE EXCEPTION 'Learning permission denied' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM space_members sm JOIN "member" m USING ("organizationId","userId")
    JOIN "user" u ON u.id = sm."userId" JOIN spaces s ON s.id = sm."spaceId"
    WHERE sm."spaceId" = sid AND sm."organizationId" = org AND sm."userId" = uid
      AND m.role ~ '(^|,)[[:space:]]*(owner|admin)[[:space:]]*(,|$)'
      AND u."deactivatedAt" IS NULL AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
    FOR SHARE OF sm,m,u,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Learning permission denied' USING ERRCODE = '42501'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION learning_require_manager(text,text,text) FROM PUBLIC;

CREATE FUNCTION learning_new_asset() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM learning_require_manager(NEW."spaceId", NEW."organizationId", NEW."ownerUserId");
  NEW.version := 0;
  RETURN NEW;
END;
$$;

-- AFTER INSERT is deliberate: ON CONFLICT DO NOTHING must never consume a version.
-- The compare-and-swap is the serialization point for two children of the same head.
CREATE FUNCTION learning_advance_asset() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM learning_require_manager(NEW."spaceId", NEW."organizationId", NEW."authorUserId");
  PERFORM 1 FROM learning_policies p WHERE p."spaceId" = NEW."spaceId"
    AND p."organizationId" = NEW."organizationId" AND p.enabled AND p.revision = NEW."policyRevision"
    FOR SHARE;
  IF NOT FOUND OR NEW."submittedAt" IS NOT NULL OR NEW."manifestVersion" <> 0 THEN
    RAISE EXCEPTION 'Invalid learning draft' USING ERRCODE = '23514';
  END IF;
  UPDATE learning_assets a SET version = NEW.version
    WHERE a.id = NEW."assetId" AND a."spaceId" = NEW."spaceId" AND a."organizationId" = NEW."organizationId"
      AND a.version = NEW.version - 1 AND (NEW.status <> 'requirement' OR a.kind = 'mcp')
      AND (NEW.version = 1 OR EXISTS (SELECT FROM learning_asset_revisions r
        WHERE r.id = NEW."parentRevisionId" AND r."assetId" = a.id AND r.version = a.version));
  IF NOT FOUND THEN RAISE EXCEPTION 'Stale learning parent' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;

-- Each manifest change writes the parent row. A concurrent submit cannot freeze a
-- stale snapshot. A dependency must already be submitted, so it cannot point back.
CREATE FUNCTION learning_attach() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r learning_asset_revisions%ROWTYPE;
BEGIN
  SELECT * INTO STRICT r FROM learning_asset_revisions WHERE id = NEW."revisionId"
    AND "spaceId" = NEW."spaceId" AND "organizationId" = NEW."organizationId" FOR UPDATE;
  PERFORM learning_require_manager(r."spaceId", r."organizationId", r."authorUserId");
  IF TG_TABLE_NAME = 'learning_asset_evidence' THEN
    PERFORM 1 FROM learning_sources l JOIN learning_changes c ON c.id = l."changeId"
      JOIN learning_policies p ON p."spaceId" = l."spaceId" AND p."organizationId" = l."organizationId"
      WHERE l.id = NEW."sourceId" AND l."policyRevision" = p.revision AND p.enabled
        AND c."processedAt" IS NOT NULL AND c."invalidatedAt" IS NULL
        AND c."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE OF l,c,p;
    IF NOT FOUND THEN RAISE EXCEPTION 'Inactive evidence' USING ERRCODE = '23514'; END IF;
    IF NEW.role = 'supplement' THEN RETURN NULL; END IF;
  ELSIF TG_TABLE_NAME = 'learning_asset_editions' THEN
    IF NEW."contentDigest" <> r."contentDigest" OR NOT EXISTS (
      SELECT FROM learning_assets WHERE id = r."assetId" AND kind = NEW.kind
    ) THEN RAISE EXCEPTION 'Edition does not match revision' USING ERRCODE = '23514'; END IF;
  ELSE
    PERFORM 1 FROM learning_asset_revisions d WHERE d.id = NEW."dependencyId"
      AND d."assetId" <> r."assetId" AND d."submittedAt" IS NOT NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid dependency' USING ERRCODE = '23514'; END IF;
  END IF;
  UPDATE learning_asset_revisions SET "manifestVersion" = "manifestVersion" + 1
    WHERE id = r.id AND "submittedAt" IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submitted learning manifest is frozen' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;

-- Every gate takes the same head lock as revision creation. Checking the exact
-- source rows under lock serializes a decision with an edit, pause or disconnect.
CREATE FUNCTION learning_check_revision(r learning_asset_revisions, approving boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM learning_assets WHERE id = r."assetId" AND version = r.version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stale learning revision' USING ERRCODE = '23514'; END IF;
  PERFORM 1 FROM learning_policies WHERE "spaceId" = r."spaceId"
    AND "organizationId" = r."organizationId" AND enabled AND revision = r."policyRevision" FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Learning policy changed' USING ERRCODE = '23514'; END IF;
  PERFORM 1 FROM learning_asset_evidence e JOIN learning_sources l ON l.id = e."sourceId"
    JOIN learning_changes c ON c.id = l."changeId" WHERE e."revisionId" = r.id AND e.role <> 'supplement'
    ORDER BY c.id FOR SHARE OF e,l,c;
  IF NOT learning_evidence_live(r.id) OR NOT EXISTS (
    SELECT FROM learning_asset_editions WHERE "revisionId" = r.id AND "contentDigest" = r."contentDigest"
  ) THEN RAISE EXCEPTION 'Learning manifest changed' USING ERRCODE = '23514'; END IF;
  IF approving AND (r.status <> 'draft'
    OR r."validUntil" <= (clock_timestamp() AT TIME ZONE 'UTC')
    OR EXISTS (SELECT FROM learning_asset_evidence WHERE "revisionId" = r.id AND role = 'conflict')
    OR NOT learning_dependencies_live(r.id, r.audience))
  THEN RAISE EXCEPTION 'Learning revision is not releasable' USING ERRCODE = '23514'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION learning_check_revision(learning_asset_revisions, boolean) FROM PUBLIC;

CREATE FUNCTION learning_submit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- Only the attachment trigger can bump the manifest, never a tenant update.
  IF pg_trigger_depth() > 1 AND NEW."manifestVersion" = OLD."manifestVersion" + 1
     AND to_jsonb(NEW) - 'manifestVersion' = to_jsonb(OLD) - 'manifestVersion'
     AND OLD."submittedAt" IS NULL THEN RETURN NEW; END IF;
  -- The key rotation job can reseal the same field. All identifiers and
  -- signed metadata stay fixed, even under system scope.
  IF app_rls_bypass() AND to_jsonb(NEW) - 'content' = to_jsonb(OLD) - 'content'
    THEN RETURN NEW; END IF;
  PERFORM learning_require_manager(OLD."spaceId", OLD."organizationId", OLD."authorUserId");
  IF OLD."submittedAt" IS NOT NULL OR NEW."submittedAt" IS NULL
    OR to_jsonb(NEW) - 'submittedAt' <> to_jsonb(OLD) - 'submittedAt'
  THEN RAISE EXCEPTION 'Learning revision is immutable' USING ERRCODE = '23514'; END IF;
  PERFORM learning_check_revision(OLD, false);
  NEW."submittedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END;
$$;

CREATE FUNCTION learning_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r learning_asset_revisions%ROWTYPE;
BEGIN
  PERFORM learning_require_manager(NEW."spaceId", NEW."organizationId", NEW."reviewerUserId");
  SELECT * INTO STRICT r FROM learning_asset_revisions WHERE id = NEW."revisionId"
    AND "spaceId" = NEW."spaceId" AND "organizationId" = NEW."organizationId" FOR UPDATE;
  IF r."submittedAt" IS NULL OR r."authorUserId" = NEW."reviewerUserId"
    OR r."contentDigest" <> NEW."contentDigest" OR r."permissionDigest" <> NEW."permissionDigest"
    OR r."evidenceDigest" <> NEW."evidenceDigest" OR r.audience <> NEW.audience
    OR (NEW.decision = 'approve' AND NEW.audience = 'organization' AND NOT NEW."redistributionConfirmed")
  THEN RAISE EXCEPTION 'Independent review of the submitted scope required' USING ERRCODE = '23514'; END IF;
  PERFORM learning_check_revision(r, NEW.decision = 'approve');
  NEW."decidedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END;
$$;

CREATE FUNCTION learning_publish() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r learning_asset_revisions%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM learning_require_manager(OLD."spaceId", OLD."organizationId", NEW."withdrawnByUserId");
    IF OLD."withdrawnAt" IS NOT NULL OR NEW."withdrawnAt" IS NULL
       OR (to_jsonb(NEW) - ARRAY['withdrawnAt','withdrawnByUserId','withdrawRequestId'])
         <> (to_jsonb(OLD) - ARRAY['withdrawnAt','withdrawnByUserId','withdrawRequestId'])
    THEN RAISE EXCEPTION 'Invalid withdrawal' USING ERRCODE = '23514'; END IF;
    NEW."withdrawnAt" := clock_timestamp() AT TIME ZONE 'UTC';
    RETURN NEW;
  END IF;
  PERFORM learning_require_manager(NEW."spaceId", NEW."organizationId", NEW."publisherUserId");
  SELECT * INTO STRICT r FROM learning_asset_revisions WHERE id = NEW."revisionId"
    AND "spaceId" = NEW."spaceId" AND "organizationId" = NEW."organizationId" FOR UPDATE;
  IF NEW."withdrawnAt" IS NOT NULL OR r."submittedAt" IS NULL OR r.audience <> NEW.audience
    OR NOT EXISTS (SELECT FROM learning_asset_reviews a
      WHERE a.id = NEW."reviewId" AND a."revisionId" = r.id AND a.decision = 'approve'
        AND a.audience = NEW.audience AND a."contentDigest" = r."contentDigest"
        AND a."permissionDigest" = r."permissionDigest" AND a."evidenceDigest" = r."evidenceDigest"
        AND (a.audience = 'space' OR a."redistributionConfirmed"))
  THEN RAISE EXCEPTION 'Explicit approval required' USING ERRCODE = '23514'; END IF;
  PERFORM learning_check_revision(r, true);
  NEW."publishedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END;
$$;

-- Immutable even on owner connections. A key rotation is the only rewrite of a
-- sealed field; moving ciphertext to another row breaks the authenticated binding.
CREATE FUNCTION learning_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'learning_assets' AND pg_trigger_depth() > 1
    AND NEW.version = OLD.version + 1 AND to_jsonb(NEW) - 'version' = to_jsonb(OLD) - 'version'
    THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Learning record is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE FUNCTION learning_reseal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF app_rls_bypass() AND to_jsonb(NEW) - TG_ARGV[0] = to_jsonb(OLD) - TG_ARGV[0]
    THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Learning record is immutable' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION learning_new_asset(), learning_advance_asset(), learning_attach(),
  learning_submit(), learning_review(), learning_publish(), learning_reseal(), learning_immutable() FROM PUBLIC;

CREATE TRIGGER learning_asset_owner BEFORE INSERT ON learning_assets
  FOR EACH ROW EXECUTE FUNCTION learning_new_asset();
CREATE TRIGGER learning_asset_immutable BEFORE UPDATE ON learning_assets
  FOR EACH ROW EXECUTE FUNCTION learning_immutable();
CREATE TRIGGER learning_revision_head AFTER INSERT ON learning_asset_revisions
  FOR EACH ROW EXECUTE FUNCTION learning_advance_asset();
CREATE TRIGGER learning_revision_submit BEFORE UPDATE ON learning_asset_revisions
  FOR EACH ROW EXECUTE FUNCTION learning_submit();
CREATE TRIGGER learning_evidence_add AFTER INSERT ON learning_asset_evidence
  FOR EACH ROW EXECUTE FUNCTION learning_attach();
CREATE TRIGGER learning_evidence_immutable BEFORE UPDATE ON learning_asset_evidence
  FOR EACH ROW EXECUTE FUNCTION learning_immutable();
CREATE TRIGGER learning_dependency_add AFTER INSERT ON learning_asset_dependencies
  FOR EACH ROW EXECUTE FUNCTION learning_attach();
CREATE TRIGGER learning_dependency_immutable BEFORE UPDATE ON learning_asset_dependencies
  FOR EACH ROW EXECUTE FUNCTION learning_immutable();
CREATE TRIGGER learning_edition_add AFTER INSERT ON learning_asset_editions
  FOR EACH ROW EXECUTE FUNCTION learning_attach();
CREATE TRIGGER learning_edition_immutable BEFORE UPDATE ON learning_asset_editions
  FOR EACH ROW EXECUTE FUNCTION learning_reseal('content');
CREATE TRIGGER learning_review_decide BEFORE INSERT ON learning_asset_reviews
  FOR EACH ROW EXECUTE FUNCTION learning_review();
CREATE TRIGGER learning_review_immutable BEFORE UPDATE ON learning_asset_reviews
  FOR EACH ROW EXECUTE FUNCTION learning_reseal('reason');
CREATE TRIGGER learning_publication_explicit BEFORE INSERT OR UPDATE ON learning_publications
  FOR EACH ROW EXECUTE FUNCTION learning_publish();

-- Private candidates disappear when even one required occurrence is lost. Only
-- managers of the source space can read pending work. New drafts have no links yet.
CREATE FUNCTION learning_candidate_visible(rid text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM learning_asset_revisions r
    JOIN learning_policies p ON p."spaceId" = r."spaceId" AND p."organizationId" = r."organizationId"
    WHERE r.id = rid AND learning_manager(r."spaceId", r."organizationId")
      AND p.enabled AND p.revision = r."policyRevision"
      AND (CASE WHEN r."submittedAt" IS NOT NULL THEN learning_evidence_live(r.id)
        ELSE NOT EXISTS (
          SELECT FROM learning_asset_evidence e JOIN learning_sources s ON s.id = e."sourceId"
          JOIN learning_changes c ON c.id = s."changeId"
          WHERE e."revisionId" = r.id AND e.role <> 'supplement' AND
            (c."invalidatedAt" IS NOT NULL OR c."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC'))
        ) END)
  )
$$;
REVOKE ALL ON FUNCTION learning_candidate_visible(text) FROM PUBLIC;

ALTER TABLE learning_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_asset_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_asset_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_asset_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_asset_editions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_asset_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_publications ENABLE ROW LEVEL SECURITY;

CREATE POLICY learning_assets_system ON learning_assets USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_asset_revisions_system ON learning_asset_revisions USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_asset_evidence_system ON learning_asset_evidence USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_asset_dependencies_system ON learning_asset_dependencies USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_asset_editions_system ON learning_asset_editions USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_asset_reviews_system ON learning_asset_reviews USING ((SELECT app_rls_bypass()));
CREATE POLICY learning_publications_system ON learning_publications USING ((SELECT app_rls_bypass()));

CREATE POLICY learning_assets_read ON learning_assets FOR SELECT
  USING (learning_manager("spaceId", "organizationId"));
CREATE POLICY learning_assets_create ON learning_assets FOR INSERT
  WITH CHECK (learning_manager("spaceId", "organizationId") AND "ownerUserId" = current_setting('app.user_id', true));

-- Evaluate the incoming revision's own fields too: INSERT RETURNING checks SELECT
-- policies before an AFTER trigger can see the new row.
CREATE POLICY learning_revisions_read ON learning_asset_revisions FOR SELECT USING (
  learning_manager("spaceId", "organizationId") AND EXISTS (
    SELECT FROM learning_policies p WHERE p."spaceId" = learning_asset_revisions."spaceId"
      AND p."organizationId" = learning_asset_revisions."organizationId"
      AND p.revision = learning_asset_revisions."policyRevision" AND p.enabled
  ) AND (("submittedAt" IS NULL AND "manifestVersion" = 0) OR learning_candidate_visible(id))
);
CREATE POLICY learning_revisions_create ON learning_asset_revisions FOR INSERT
  WITH CHECK (learning_manager("spaceId", "organizationId") AND "authorUserId" = current_setting('app.user_id', true));
CREATE POLICY learning_revisions_submit ON learning_asset_revisions FOR UPDATE
  USING (learning_manager("spaceId", "organizationId") AND "authorUserId" = current_setting('app.user_id', true)
    AND "submittedAt" IS NULL)
  WITH CHECK (learning_manager("spaceId", "organizationId") AND "authorUserId" = current_setting('app.user_id', true));

CREATE POLICY learning_evidence_read ON learning_asset_evidence FOR SELECT USING (
  learning_candidate_visible("revisionId") AND EXISTS (
    SELECT FROM learning_sources s WHERE s.id = learning_asset_evidence."sourceId"
  )
);
CREATE POLICY learning_evidence_create ON learning_asset_evidence FOR INSERT
  WITH CHECK (learning_manager("spaceId", "organizationId") AND learning_candidate_visible("revisionId")
    AND EXISTS (SELECT FROM learning_sources s WHERE s.id = learning_asset_evidence."sourceId"));
CREATE POLICY learning_dependencies_read ON learning_asset_dependencies FOR SELECT
  USING (learning_candidate_visible("revisionId") AND learning_candidate_visible("dependencyId"));
CREATE POLICY learning_dependencies_create ON learning_asset_dependencies FOR INSERT
  WITH CHECK (learning_manager("spaceId", "organizationId")
    AND learning_candidate_visible("revisionId") AND learning_candidate_visible("dependencyId"));
CREATE POLICY learning_editions_preview ON learning_asset_editions FOR SELECT
  USING (learning_candidate_visible("revisionId"));
CREATE POLICY learning_editions_catalog ON learning_asset_editions FOR SELECT
  USING (learning_catalog_visible(id));
CREATE POLICY learning_editions_create ON learning_asset_editions FOR INSERT
  WITH CHECK (learning_manager("spaceId", "organizationId") AND learning_candidate_visible("revisionId"));
CREATE POLICY learning_reviews_read ON learning_asset_reviews FOR SELECT
  USING (learning_candidate_visible("revisionId"));
CREATE POLICY learning_reviews_create ON learning_asset_reviews FOR INSERT
  WITH CHECK (learning_candidate_visible("revisionId") AND "reviewerUserId" = current_setting('app.user_id', true));
CREATE POLICY learning_publications_read ON learning_publications FOR SELECT
  USING (learning_manager("spaceId", "organizationId"));
CREATE POLICY learning_publications_create ON learning_publications FOR INSERT
  WITH CHECK (learning_candidate_visible("revisionId") AND "publisherUserId" = current_setting('app.user_id', true));
CREATE POLICY learning_publications_withdraw ON learning_publications FOR UPDATE
  USING (learning_manager("spaceId", "organizationId") AND "withdrawnAt" IS NULL)
  WITH CHECK (learning_manager("spaceId", "organizationId")
    AND "withdrawnByUserId" = current_setting('app.user_id', true) AND "withdrawnAt" IS NOT NULL);

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON learning_assets, learning_asset_revisions,
      learning_asset_evidence, learning_asset_dependencies, learning_asset_editions,
      learning_asset_reviews, learning_publications TO rakazo_app;
    GRANT EXECUTE ON FUNCTION learning_catalog_visible(text), learning_candidate_visible(text) TO rakazo_app;
  END IF;
END $$;
COMMIT;
