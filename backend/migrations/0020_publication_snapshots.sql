-- P3-T005: immutable Publication snapshot storage. A snapshot freezes the
-- Publication Manifest V1, the full effective theme token set and summary
-- counts at generation time; later approvals, asset replacements or draft
-- edits never rewrite history. No build task, artifact, preview, activation
-- or rollback operation exists here (P3-T006..T009).
CREATE TABLE publications (
  id core_id PRIMARY KEY,
  site_id core_id NOT NULL REFERENCES sites(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  effective_theme jsonb NOT NULL CHECK (jsonb_typeof(effective_theme) = 'object'),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  created_by core_id NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  metadata_version core_token NOT NULL,
  UNIQUE (project_id,id)
);
-- Snapshots are write-once: trusted direct SQL cannot rewrite or drop
-- published history either (ADR-022 immutability invariant).
CREATE FUNCTION core_publication_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  RAISE EXCEPTION 'Publication snapshots are immutable';
END $$;
CREATE TRIGGER publications_immutable BEFORE UPDATE OR DELETE ON publications
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TABLE publication_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  publication_id core_id NOT NULL REFERENCES publications(id),
  response_body jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id,site_id,request_key)
);
CREATE TABLE publication_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  page_limit integer NOT NULL,
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL,
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX publication_list_expiry ON publication_list_snapshots(expires_at);
-- publications keys id/project_id directly, so the established producer emits
-- the metadata-only snapshot event without a new capture branch and without
-- changing any delivered behavior for existing kinds.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON publications
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('publication_snapshot');
