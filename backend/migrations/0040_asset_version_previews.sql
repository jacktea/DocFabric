-- Exact-version inspection and a resumable generation queue. Legacy versions
-- enter the queue in bounded Worker batches. New versions enqueue atomically.
CREATE TABLE asset_preview_jobs (
  asset_id core_id NOT NULL,
  version core_revision NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','retrying','ready','unavailable','failed')),
  inspection jsonb CHECK (jsonb_typeof(inspection)='object'),
  issue text CHECK (issue IN ('unsupportedSvg','budgetExceeded','generationFailed','storageUnavailable','sourceIntegrity','interrupted')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (asset_id,version),
  FOREIGN KEY (asset_id,version) REFERENCES asset_versions(asset_id,version) ON DELETE CASCADE,
  CHECK (state NOT IN ('ready','unavailable') OR inspection IS NOT NULL)
);
CREATE INDEX asset_preview_jobs_due ON asset_preview_jobs(available_at,asset_id,version)
  WHERE state IN ('pending','retrying');

-- Each lease reserves a distinct pair of storage keys before any PUT. A
-- retired version can journal them even if the writer lost its connection.
CREATE TABLE asset_preview_attempts (
  asset_id core_id NOT NULL,
  version core_revision NOT NULL,
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  thumbnail_key text NOT NULL UNIQUE,
  large_key text NOT NULL UNIQUE,
  settled boolean NOT NULL DEFAULT false,
  thumbnail jsonb CHECK (jsonb_typeof(thumbnail)='object'),
  large jsonb CHECK (jsonb_typeof(large)='object'),
  PRIMARY KEY (asset_id,version,attempt),
  FOREIGN KEY (asset_id,version) REFERENCES asset_preview_jobs(asset_id,version) ON DELETE CASCADE,
  CHECK ((thumbnail IS NULL) = (large IS NULL)),
  CHECK (thumbnail IS NULL OR settled)
);

CREATE TABLE asset_preview_backfill (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  after_asset_id text COLLATE "C" NOT NULL DEFAULT '',
  after_version bigint NOT NULL DEFAULT 0,
  completed boolean NOT NULL DEFAULT false
);
INSERT INTO asset_preview_backfill DEFAULT VALUES;
CREATE INDEX asset_preview_backfill_order ON asset_versions(asset_id COLLATE "C",version);

CREATE FUNCTION core_enqueue_asset_preview() RETURNS trigger LANGUAGE plpgsql AS $$
/* Trigger body */ BEGIN
  INSERT INTO asset_preview_jobs(asset_id,version) VALUES(NEW.asset_id,NEW.version);
  RETURN NULL;
END $$;
CREATE TRIGGER asset_versions_enqueue_preview AFTER INSERT ON asset_versions
  FOR EACH ROW EXECUTE FUNCTION core_enqueue_asset_preview();

-- Reuse the retirement journal for originals and all reserved preview keys.
-- Unsettled writes need a durable, rate-limited delete recheck after retirement.
ALTER TABLE asset_cleanup_objects DROP CONSTRAINT asset_cleanup_objects_pkey;
ALTER TABLE asset_cleanup_objects
  ADD COLUMN variant text NOT NULL DEFAULT 'original',
  ADD COLUMN generation_attempt integer NOT NULL DEFAULT 0,
  ADD COLUMN recheck_at timestamptz,
  ADD CHECK (
    (variant='original' AND generation_attempt=0 AND recheck_at IS NULL)
    OR (variant IN ('thumbnail','large') AND generation_attempt BETWEEN 1 AND 3)
  ),
  ADD PRIMARY KEY (job_id,asset_id,version,variant,generation_attempt);
CREATE INDEX asset_cleanup_preview_rechecks ON asset_cleanup_objects(recheck_at,object_key)
  WHERE deleted_at IS NOT NULL AND recheck_at IS NOT NULL;
