BEGIN;

CREATE TABLE public.external_sync_channels (
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "channelId" text NOT NULL CHECK (length(btrim("channelId")) BETWEEN 1 AND 256),
  provider text NOT NULL CHECK (btrim(provider) <> ''),
  enabled boolean NOT NULL DEFAULT true,
  record jsonb NOT NULL,
  ciphertext text,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("spaceId", "channelId")
);
CREATE INDEX "external_sync_channels_spaceId_provider_idx"
  ON public.external_sync_channels ("spaceId", provider);

CREATE TABLE public.external_sync_links (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "channelId" text NOT NULL CHECK (length(btrim("channelId")) BETWEEN 1 AND 256),
  "ticketId" text NOT NULL CHECK (length(btrim("ticketId")) BETWEEN 1 AND 256),
  "externalId" text NOT NULL CHECK (length(btrim("externalId")) BETWEEN 1 AND 256),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "external_sync_links_spaceId_channelId_ticketId_key"
  ON public.external_sync_links ("spaceId", "channelId", "ticketId");
CREATE UNIQUE INDEX "external_sync_links_spaceId_channelId_externalId_key"
  ON public.external_sync_links ("spaceId", "channelId", "externalId");
CREATE INDEX "external_sync_links_spaceId_channelId_idx"
  ON public.external_sync_links ("spaceId", "channelId");

CREATE TABLE public.external_sync_receipts (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 256),
  "spaceId" text NOT NULL REFERENCES public.spaces (id) ON DELETE CASCADE ON UPDATE NO ACTION,
  "channelId" text NOT NULL CHECK (length(btrim("channelId")) BETWEEN 1 AND 256),
  provider text NOT NULL CHECK (btrim(provider) <> ''),
  status text NOT NULL CHECK (btrim(status) <> ''),
  "dedupeKey" text NOT NULL CHECK (btrim("dedupeKey") <> ''),
  record jsonb NOT NULL,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "external_sync_receipts_spaceId_dedupeKey_createdAt_idx"
  ON public.external_sync_receipts ("spaceId", "dedupeKey", "createdAt");
CREATE INDEX "external_sync_receipts_spaceId_channelId_createdAt_idx"
  ON public.external_sync_receipts ("spaceId", "channelId", "createdAt");

ALTER TABLE public.external_sync_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_sync_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_sync_receipts ENABLE ROW LEVEL SECURITY;

CREATE POLICY external_sync_channels_system ON public.external_sync_channels
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY external_sync_channels_tenant ON public.external_sync_channels
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

CREATE POLICY external_sync_links_system ON public.external_sync_links
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY external_sync_links_tenant ON public.external_sync_links
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

CREATE POLICY external_sync_receipts_system ON public.external_sync_receipts
  FOR ALL USING ((SELECT public.app_rls_bypass())) WITH CHECK ((SELECT public.app_rls_bypass()));
CREATE POLICY external_sync_receipts_tenant ON public.external_sync_receipts
  FOR ALL
  USING ("spaceId" = nullif(current_setting('app.space_id', true), ''))
  WITH CHECK ("spaceId" = nullif(current_setting('app.space_id', true), ''));

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON public.external_sync_channels, public.external_sync_links, public.external_sync_receipts
      TO rakazo_app;
  END IF;
END $$;

COMMIT;
