-- P3-T007: immutable authenticated preview context; runtime expiry is derived.
CREATE TABLE site_previews (
  id core_id PRIMARY KEY,
  site_id core_id NOT NULL REFERENCES sites(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  publication_id core_id NOT NULL REFERENCES publications(id),
  created_by core_id NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_version core_token NOT NULL,
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  content_generation bigint NOT NULL CHECK (content_generation >= 0),
  permission_generation bigint NOT NULL CHECK (permission_generation >= 0),
  lifecycle_context text NOT NULL
);
CREATE FUNCTION core_site_preview_scope() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF NOT EXISTS (SELECT 1 FROM publications p JOIN sites s ON s.id=p.site_id
    WHERE p.id=NEW.publication_id AND p.site_id=NEW.site_id
      AND p.project_id=NEW.project_id AND s.project_id=NEW.project_id) THEN
    RAISE EXCEPTION 'Preview must bind one same-Site same-Project snapshot';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_preview_scope BEFORE INSERT ON site_previews
  FOR EACH ROW EXECUTE FUNCTION core_site_preview_scope();
CREATE TRIGGER site_previews_immutable BEFORE UPDATE OR DELETE ON site_previews
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TRIGGER z_core_change AFTER INSERT ON site_previews
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_preview');
CREATE TABLE site_preview_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  request_key text NOT NULL,
  preview_id core_id NOT NULL REFERENCES site_previews(id),
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id,site_id,request_key)
);
