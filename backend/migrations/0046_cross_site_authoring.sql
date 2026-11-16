-- P3-T019: short-lived snapshot rows for the cross-site author target cursor.
--
-- The target list is derived per request from current Sites, current Document
-- read permission and the current target Publication used for the `published`
-- availability hint. Only the opaque continuation cursor is stored here, with
-- the same principal/project/scope/limit/permission_generation binding and
-- 15-minute lifetime as the existing management list snapshots. No target
-- identity beyond the already-authorized page set is persisted, and this table
-- is never read as an authorization source.
CREATE TABLE cross_site_target_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  scope text NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX cross_site_target_snapshots_expiry ON cross_site_target_snapshots(expires_at);
