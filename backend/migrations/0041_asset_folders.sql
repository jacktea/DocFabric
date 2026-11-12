-- P2-T039: Project-scoped, flat (single-level) Asset folders.
--
-- A folder organizes library metadata only. Moving an Asset updates the
-- nullable folder reference; the Asset identity, its immutable versions,
-- object keys, previews, and every Document/FAQ/Publication reference stay
-- exactly as they were (ADR-017). Deleting a folder never recurses: the
-- composite foreign key refuses to orphan Assets, so a non-empty folder must
-- be emptied by moving its Assets first.
--
-- Name normalization is explicit: Core trims surrounding Unicode whitespace
-- before writing and stores the trimmed value; uniqueness is per Project and
-- case-insensitive in the database locale (lower(name)), so "订单模块",
-- " 订单模块 " and "订单模块" of any case are the same name inside one Project.
CREATE TABLE asset_folders (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (
    name <> '' AND length(name) <= 120 AND name = btrim(name)
  ),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Composite identity: the only folder an Asset of this Project can reference.
  UNIQUE (project_id, id)
);
CREATE UNIQUE INDEX asset_folders_name_unique
  ON asset_folders(project_id, lower(name));

-- Nullable primary location. The composite foreign key is the database-level
-- guarantee that a cross-Project folder can never be assigned, even under
-- concurrent move/delete; assets.project_id is immutable (0013).
ALTER TABLE assets ADD COLUMN folder_id core_id;
ALTER TABLE assets ADD CONSTRAINT assets_folder_same_project
  FOREIGN KEY (project_id, folder_id) REFERENCES asset_folders(project_id, id);
CREATE INDEX assets_project_folder ON assets(project_id, folder_id, id);

-- Folder create/rename/delete are captured like other Core library metadata
-- (kind asset_folder). Asset moves already fire the existing asset trigger.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON asset_folders
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('asset_folder');

-- Durable 24-hour replay for the two new POSTs. folder_id deliberately has no
-- foreign key: a folder deleted after a successful creation must make the
-- replay a masked 404 instead of blocking that deletion.
CREATE TABLE asset_folder_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  folder_id core_id NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, request_key)
);
CREATE TABLE asset_move_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_body jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, request_key)
);
CREATE INDEX asset_folder_create_requests_expiry ON asset_folder_create_requests(completed_at);
CREATE INDEX asset_move_requests_expiry ON asset_move_requests(completed_at);
