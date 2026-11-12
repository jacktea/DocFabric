-- P2-T036: each continuation saves one keyset position. A boundary survives
-- retirement of its Asset, so the stored Asset ID intentionally has no FK.
CREATE TABLE asset_query_cursors (
  handle core_token PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  principal_id core_id NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_generation bigint NOT NULL,
  query_fingerprint text NOT NULL CHECK (query_fingerprint ~ '^[0-9a-f]{64}$'),
  sort_value text NOT NULL,
  asset_id core_id NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX asset_query_cursors_expiry ON asset_query_cursors(expires_at, handle);
