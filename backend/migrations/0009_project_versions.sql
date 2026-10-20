-- P1-T009: product version registry state and protocol tables. The version key
-- backfill copies each existing row's id (an id-shaped string satisfies the key
-- shape); status starts active and the migrated token is a per-row starting
-- concurrency basis rotated only by later successful writes. One-way status
-- transitions and the default-eligibility rule stay service obligations.
CREATE TYPE core_version_status AS ENUM ('active', 'maintenance', 'archived');
ALTER TABLE project_versions ADD COLUMN key text;
UPDATE project_versions SET key = id;
ALTER TABLE project_versions ALTER COLUMN key SET NOT NULL;
ALTER TABLE project_versions ADD CONSTRAINT project_versions_key_shape
  CHECK (key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');
CREATE UNIQUE INDEX project_versions_project_key ON project_versions(project_id, key);
ALTER TABLE project_versions ADD COLUMN status core_version_status NOT NULL DEFAULT 'active';
ALTER TABLE project_versions ADD COLUMN metadata_version core_token NOT NULL DEFAULT 'migrated';
CREATE TABLE project_version_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  version_id core_id NOT NULL REFERENCES project_versions(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, request_key)
);
CREATE TABLE project_version_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX project_version_create_requests_expiry ON project_version_create_requests(completed_at);
CREATE INDEX project_version_list_snapshots_expiry ON project_version_list_snapshots(expires_at);
