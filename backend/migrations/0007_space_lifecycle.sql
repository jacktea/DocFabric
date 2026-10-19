-- P1-T002: Space metadata concurrency, durable Space creation replay and snapshot pagination.
-- Existing spaces keep their rows; the migrated token is a per-row starting
-- concurrency basis, only rotated by later successful writes.
ALTER TABLE spaces ADD COLUMN metadata_version core_token NOT NULL DEFAULT 'migrated';
CREATE TABLE space_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  space_id core_id NOT NULL REFERENCES spaces(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, request_key)
);
CREATE TABLE space_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX space_list_snapshots_expiry ON space_list_snapshots(expires_at);
CREATE INDEX space_create_requests_expiry ON space_create_requests(completed_at);
