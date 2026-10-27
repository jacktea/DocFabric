-- P3-T006: build runtime records live outside immutable Publication manifests.
CREATE TABLE publication_builds (
  id core_id PRIMARY KEY,
  publication_id core_id NOT NULL REFERENCES publications(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  created_by core_id NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_version core_token NOT NULL,
  retry_of core_id REFERENCES publication_builds(id),
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','resolving','validating','building','succeeded','failed')),
  history jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(history)='array'),
  warnings jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(warnings)='array'),
  error text CHECK(error IN ('SOURCE_ARCHIVED','AUTHORIZATION_CHANGED','RESOURCE_UNAVAILABLE','RESOURCE_INTEGRITY','SNAPSHOT_INVALID','ARTIFACT_STORAGE','BUILD_INTERRUPTED')),
  CHECK ((state='failed') = (error IS NOT NULL)),
  UNIQUE (id,publication_id,site_id,project_id),
  FOREIGN KEY (project_id,publication_id) REFERENCES publications(project_id,id)
);
CREATE TABLE publication_build_artifacts (
  build_id core_id PRIMARY KEY REFERENCES publication_builds(id),
  object_key text NOT NULL,
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK(byte_size>0),
  media_type text NOT NULL CHECK(media_type='application/zip'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER publication_build_artifacts_immutable BEFORE UPDATE OR DELETE ON publication_build_artifacts
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TABLE publication_build_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  publication_id core_id NOT NULL REFERENCES publications(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  build_id core_id NOT NULL REFERENCES publication_builds(id),
  response_body jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(principal_id,publication_id,request_key)
);
CREATE TABLE publication_build_inbox (
  consumer text NOT NULL CHECK(consumer='publication-builder-v1'),
  event_id core_id NOT NULL, -- claim transaction holds the Outbox row; no cross-connection FK lock
  build_id core_id NOT NULL UNIQUE REFERENCES publication_builds(id),
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(consumer,event_id)
);
CREATE TABLE publication_build_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  publication_id core_id NOT NULL REFERENCES publications(id),
  page_limit integer NOT NULL,
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL,
  page_offset integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX publication_build_list_expiry ON publication_build_list_snapshots(expires_at);
-- Only admitted queue insertion is a command event; Worker stages are runtime
-- bookkeeping. Unrelated Core events keep their existing delivery semantics.
CREATE TRIGGER z_core_change AFTER INSERT ON publication_builds
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('publication_build');
CREATE FUNCTION core_publication_build_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Build history is retained'; END IF;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM publications p WHERE p.id=NEW.publication_id AND p.site_id=NEW.site_id AND p.project_id=NEW.project_id) THEN
      RAISE EXCEPTION 'Build snapshot scope mismatch';
    END IF;
    IF NEW.retry_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publication_builds b WHERE b.id=NEW.retry_of AND b.publication_id=NEW.publication_id AND b.site_id=NEW.site_id AND b.state='failed') THEN
      RAISE EXCEPTION 'Retry must reference failed build of same snapshot';
    END IF;
    IF NEW.state<>'queued' OR NEW.error IS NOT NULL THEN RAISE EXCEPTION 'Build must start queued'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.publication_id,NEW.site_id,NEW.project_id,NEW.created_by,NEW.created_at,NEW.metadata_version,NEW.retry_of)
     IS DISTINCT FROM (OLD.id,OLD.publication_id,OLD.site_id,OLD.project_id,OLD.created_by,OLD.created_at,OLD.metadata_version,OLD.retry_of) THEN
    RAISE EXCEPTION 'Build identity is immutable';
  END IF;
  IF OLD.state IN ('succeeded','failed') THEN RAISE EXCEPTION 'Terminal build is immutable'; END IF;
  IF NOT (NEW.state='failed' OR NEW.state='resolving' OR
    (OLD.state='resolving' AND NEW.state='validating') OR
    (OLD.state='validating' AND NEW.state='building') OR
    (OLD.state='building' AND NEW.state='succeeded')) THEN
    RAISE EXCEPTION 'Invalid build state transition';
  END IF;
  IF NEW.state='succeeded' AND NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=NEW.id) THEN
    RAISE EXCEPTION 'Successful build requires artifact';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER publication_build_guard BEFORE INSERT OR UPDATE OR DELETE ON publication_builds
  FOR EACH ROW EXECUTE FUNCTION core_publication_build_guard();
