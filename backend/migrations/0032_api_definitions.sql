-- P6-T001: Project-level API definition identity, immutable definition revisions,
-- idempotent definition writes and snapshot-paged reads. Revisions are recorded
-- only by the still-planned P6-T002 import operation; this migration already
-- freezes the storage contract those imports will use.

CREATE TABLE api_definitions (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4096),
  applicable_product_version_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(applicable_product_version_ids) = 'array'),
  lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active','archived')),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug),
  UNIQUE (id, project_id)
);
CREATE INDEX api_definitions_project_lifecycle
  ON api_definitions(project_id, lifecycle, updated_at DESC, id);

-- revision_no is per definition, starts at 1 and cannot skip or reuse values.
CREATE TABLE api_definition_revisions (
  api_definition_id core_id NOT NULL REFERENCES api_definitions(id),
  revision_no core_revision NOT NULL CHECK (revision_no >= 1),
  api_version text NOT NULL CHECK (length(btrim(api_version)) BETWEEN 1 AND 128),
  openapi_version text NOT NULL CHECK (length(btrim(openapi_version)) BETWEEN 1 AND 32),
  source_format text NOT NULL CHECK (source_format IN ('yaml','json')),
  document text NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 8388608),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 8388608),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  stats jsonb NOT NULL CHECK (jsonb_typeof(stats) = 'object'),
  validation jsonb NOT NULL CHECK (jsonb_typeof(validation) = 'object'),
  imported_by core_id NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_definition_id, revision_no),
  CHECK (byte_size = octet_length(document))
);
CREATE INDEX api_definition_revisions_recent
  ON api_definition_revisions(api_definition_id, revision_no DESC);

CREATE FUNCTION core_api_definition_project_active(p_project core_id) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT lifecycle = 'active' FROM projects WHERE id = p_project
$$;

-- Identity, Project and slug are immutable. Archived is terminal for every
-- later mutation; an archived Project also freezes definition writes.
CREATE FUNCTION core_api_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.id IS DISTINCT FROM NEW.id OR OLD.project_id IS DISTINCT FROM NEW.project_id
       OR OLD.slug IS DISTINCT FROM NEW.slug THEN
      RAISE EXCEPTION 'API definition identity, Project and slug are immutable';
    END IF;
    IF OLD.lifecycle = 'archived' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'archived API definition is immutable';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_definitions_guard BEFORE INSERT OR UPDATE ON api_definitions
  FOR EACH ROW EXECUTE FUNCTION core_api_definition_guard();

-- A revision is append-only history: no UPDATE, DELETE, gaps or duplicates.
CREATE FUNCTION core_api_definition_revision_next() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
      WHERE api_definition_id = NEW.api_definition_id), 0) + 1 THEN
    RAISE EXCEPTION 'API definition revision must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
        WHERE api_definition_id = NEW.api_definition_id), 0) + 1, NEW.revision_no;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM api_definitions
      WHERE id = NEW.api_definition_id AND lifecycle = 'active'
        AND project_id IN (SELECT id FROM projects WHERE lifecycle = 'active')) THEN
    RAISE EXCEPTION 'API definition revision target is archived';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_definition_revisions_next BEFORE INSERT ON api_definition_revisions
  FOR EACH ROW EXECUTE FUNCTION core_api_definition_revision_next();

CREATE FUNCTION core_api_definition_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'API definition revision is immutable';
END $$;
CREATE TRIGGER api_definition_revisions_immutable BEFORE UPDATE OR DELETE ON api_definition_revisions
  FOR EACH ROW EXECUTE FUNCTION core_api_definition_revision_immutable();

-- Any new revision changes the derived latest revision, so every stale If-Match
-- on the API definition representation must fail afterwards.
CREATE FUNCTION core_api_definition_revision_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE api_definitions
    SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version),
        updated_at = now()
    WHERE id = NEW.api_definition_id;
  RETURN NULL;
END $$;
CREATE TRIGGER api_definition_revisions_touch AFTER INSERT ON api_definition_revisions
  FOR EACH ROW EXECUTE FUNCTION core_api_definition_revision_touch();

CREATE TABLE api_definition_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  scope text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  response_status integer NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, project_id, scope, operation, request_key)
);
CREATE INDEX api_definition_requests_expiry ON api_definition_requests(completed_at);

CREATE TABLE api_definition_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  api_definition_scope text NOT NULL CHECK (length(api_definition_scope) > 0),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX api_definition_list_snapshots_expiry ON api_definition_list_snapshots(expires_at);

CREATE TABLE api_definition_revision_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  api_definition_id core_id NOT NULL REFERENCES api_definitions(id),
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX api_definition_revision_list_snapshots_expiry
  ON api_definition_revision_list_snapshots(expires_at);

-- Definition lifecycle changes participate in the transactional outbox/audit
-- path. Revision events belong to P6-T002's import operation, which also owns
-- extending the event source catalogue; this issue exposes no revision writer.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON api_definitions
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('api_definition');
