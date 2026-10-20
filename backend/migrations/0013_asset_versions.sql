-- P1-T007: Asset identity concurrency basis, immutable version allocation and
-- durable protocol state. Existing asset rows keep their bytes/metadata; the
-- migrated token is a per-row starting basis rotated only by later writes.
-- Object bytes live in S3-compatible storage under version-specific keys; the
-- database never stores content and no trigger talks to object storage.
ALTER TABLE assets ADD COLUMN metadata_version core_token NOT NULL DEFAULT 'migrated';

-- An Asset identity belongs to exactly one Project for its whole life.
CREATE FUNCTION core_asset_project_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'Asset identity and Project are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER assets_project_immutable BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION core_asset_project_immutable();

-- Replacement appends exactly max + 1 per asset: no gaps, no backfill, no
-- in-place history. Concurrent allocators still collide on the primary key.
CREATE FUNCTION core_asset_version_next() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.version <> coalesce((SELECT max(version) FROM public.asset_versions
      WHERE asset_id = NEW.asset_id), 0) + 1 THEN
    RAISE EXCEPTION 'asset version must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(version) FROM public.asset_versions WHERE asset_id = NEW.asset_id), 0) + 1, NEW.version;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER asset_versions_monotonic_insert BEFORE INSERT ON public.asset_versions
  FOR EACH ROW EXECUTE FUNCTION core_asset_version_next();

-- A new version changes the represented currentVersion, so every stale
-- If-Match on the Asset representation must fail afterwards.
CREATE FUNCTION core_asset_version_added() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE assets SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
    WHERE id=NEW.asset_id;
  RETURN NULL;
END; $$;
CREATE TRIGGER asset_versions_rotate_asset AFTER INSERT ON public.asset_versions
  FOR EACH ROW EXECUTE FUNCTION core_asset_version_added();

CREATE TABLE asset_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  asset_id core_id NOT NULL REFERENCES assets(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, request_key)
);
CREATE TABLE asset_version_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  asset_id core_id NOT NULL REFERENCES assets(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  version core_revision NOT NULL,
  response_body jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, asset_id, request_key),
  FOREIGN KEY (asset_id, version) REFERENCES asset_versions(asset_id, version)
);
CREATE TABLE asset_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE TABLE asset_version_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  asset_id core_id NOT NULL REFERENCES assets(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX asset_create_requests_expiry ON asset_create_requests(completed_at);
CREATE INDEX asset_version_create_requests_expiry ON asset_version_create_requests(completed_at);
CREATE INDEX asset_list_snapshots_expiry ON asset_list_snapshots(expires_at);
CREATE INDEX asset_version_list_snapshots_expiry ON asset_version_list_snapshots(expires_at);
