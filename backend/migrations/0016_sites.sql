-- P3-T001: Project-owned Site identity and replaceable draft configuration.
-- No Site type, Space ownership, Publication builder or activation operation.
CREATE TABLE sites (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  owner_user_id core_id NOT NULL REFERENCES users(id),
  lifecycle core_lifecycle NOT NULL DEFAULT 'active',
  current_publication_id core_id,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id,id)
);
CREATE TABLE project_site_pins (
  project_id core_id PRIMARY KEY REFERENCES projects(id),
  site_ids core_id[] NOT NULL DEFAULT '{}',
  metadata_version core_token NOT NULL,
  CHECK (cardinality(site_ids) <= 3)
);
CREATE FUNCTION core_site_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF ROW(NEW.id,NEW.project_id) IS DISTINCT FROM ROW(OLD.id,OLD.project_id) THEN
    RAISE EXCEPTION 'Site identity and Project are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sites_identity_guard BEFORE UPDATE ON sites
  FOR EACH ROW EXECUTE FUNCTION core_site_identity_guard();
CREATE FUNCTION core_site_pin_scope() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF cardinality(NEW.site_ids) <> (SELECT count(DISTINCT x) FROM unnest(NEW.site_ids) x)
     OR EXISTS (SELECT 1 FROM unnest(NEW.site_ids) x WHERE NOT EXISTS
       (SELECT 1 FROM sites s WHERE s.id=x AND s.project_id=NEW.project_id)) THEN
    RAISE EXCEPTION 'Site pins require unique same-Project identities';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_pin_scope BEFORE INSERT OR UPDATE ON project_site_pins
  FOR EACH ROW EXECUTE FUNCTION core_site_pin_scope();
CREATE TABLE site_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  site_id core_id NOT NULL REFERENCES sites(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id,project_id,request_key)
);
CREATE TABLE site_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  page_limit integer NOT NULL,
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL,
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX site_list_expiry ON site_list_snapshots(expires_at);
-- The established producer emits metadata/identity only, and pairs the audit
-- with the business row in this transaction. Draft text is never in the event.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON sites
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON project_site_pins
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_pins');
