-- P1-T003: Collection structure operations and membership replacement state.
-- Existing collections keep their rows; parent stays root, positions are
-- backfilled densely per (space, parent) in id order and the migrated token is
-- a per-row starting concurrency basis rotated only by later successful writes.
ALTER TABLE collections ADD COLUMN parent_id core_id REFERENCES collections(id);
ALTER TABLE collections ADD COLUMN position integer NOT NULL DEFAULT 1 CHECK (position >= 1);
ALTER TABLE collections ADD COLUMN metadata_version core_token NOT NULL DEFAULT 'migrated';
UPDATE collections c SET position = sub.rn
  FROM (SELECT id, row_number() OVER (PARTITION BY space_id, parent_id ORDER BY id) AS rn FROM collections) sub
  WHERE c.id = sub.id;
CREATE TABLE collection_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  space_id core_id NOT NULL REFERENCES spaces(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  collection_id core_id NOT NULL REFERENCES collections(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, space_id, request_key)
);
CREATE TABLE collection_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  space_id core_id NOT NULL REFERENCES spaces(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX collection_create_requests_expiry ON collection_create_requests(completed_at);
CREATE INDEX collection_list_snapshots_expiry ON collection_list_snapshots(expires_at);
