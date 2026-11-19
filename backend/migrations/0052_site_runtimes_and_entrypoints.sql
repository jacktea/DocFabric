-- P3-T020 (ADR-053): Organization-scoped SiteRuntimes, Site Organization scope
-- and readable slugs, and managed SiteEntrypoints with anti-takeover retention.

CREATE TABLE site_runtimes (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('managed_multi_site', 'external_static')),
  public_base_url text NOT NULL CHECK (
    public_base_url ~ '^https?://[^[:space:]?#]+$'
    AND char_length(public_base_url) BETWEEN 1 AND 2048
  ),
  routing_mode text NOT NULL DEFAULT 'path' CHECK (routing_mode IN ('path', 'subdomain')),
  internal_url text CHECK (
    internal_url IS NULL OR (
      internal_url ~ '^https?://[^[:space:]?#]+$'
      AND char_length(internal_url) BETWEEN 1 AND 2048
    )
  ),
  is_default boolean NOT NULL DEFAULT false,
  is_bootstrap boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_version core_token NOT NULL,
  CHECK (NOT (state = 'disabled' AND is_default))
);

CREATE UNIQUE INDEX site_runtimes_one_active_default
  ON site_runtimes(organization_id)
  WHERE state = 'active' AND is_default;

CREATE INDEX site_runtimes_org
  ON site_runtimes(organization_id, created_at, id COLLATE "C");

CREATE FUNCTION core_site_runtime_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Site runtimes are retained; disable instead';
  END IF;
  IF ROW(NEW.id, NEW.organization_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.organization_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Site runtime identity is immutable';
  END IF;
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'Site runtime kind is immutable';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER site_runtimes_identity_guard
  BEFORE UPDATE OR DELETE ON site_runtimes
  FOR EACH ROW EXECUTE FUNCTION core_site_runtime_identity_guard();

CREATE TABLE site_runtime_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  organization_id core_id NOT NULL REFERENCES organizations(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  runtime_id core_id NOT NULL REFERENCES site_runtimes(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, organization_id, request_key)
);

ALTER TABLE organization_change_audit
  DROP CONSTRAINT IF EXISTS organization_change_audit_operation_check,
  ADD CONSTRAINT organization_change_audit_operation_check CHECK (
    operation IN ('organization-profile-update', 'site-runtime-create', 'site-runtime-update')
  );

CREATE FUNCTION core_capture_site_runtime() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id', true), '');
  operation_name text := nullif(current_setting('docfabric.operation', true), '');
  mutation text := nullif(current_setting('docfabric.mutation_id', true), '');
  target_runtime text := nullif(current_setting('docfabric.target_runtime_id', true), '');
  event_key uuid := gen_random_uuid();
  happened timestamptz := clock_timestamp();
  change_name text := CASE TG_OP WHEN 'INSERT' THEN 'created' ELSE 'updated' END;
/* Core trigger body */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN
    RETURN NULL;
  END IF;
  IF operation_name NOT IN ('site-runtime-create', 'site-runtime-update') THEN
    RETURN NULL;
  END IF;
  IF actor IS NULL OR mutation IS NULL THEN
    RAISE EXCEPTION 'invalid SiteRuntime change context';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.metadata_version IS NOT DISTINCT FROM NEW.metadata_version THEN
    RETURN NULL;
  END IF;
  IF operation_name = 'site-runtime-create' AND TG_OP = 'UPDATE' THEN
    RETURN NULL;
  END IF;
  IF target_runtime IS NOT NULL AND NEW.id <> target_runtime THEN
    RETURN NULL;
  END IF;
  INSERT INTO organization_change_outbox(id, organization_id, payload, occurred_at)
    VALUES (
      event_key,
      NEW.organization_id,
      jsonb_build_object(
        'id', event_key,
        'eventType', 'core.site-runtime.change.v1',
        'schemaVersion', 1,
        'organizationId', NEW.organization_id,
        'runtimeId', NEW.id,
        'actorId', actor,
        'mutationId', mutation,
        'operation', operation_name,
        'occurredAt', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'change', change_name,
        'metadataVersion', NEW.metadata_version
      ),
      happened
    );
  INSERT INTO organization_change_audit(event_id, organization_id, actor_id, operation, mutation_id, occurred_at)
    VALUES (event_key, NEW.organization_id, actor, operation_name, mutation, happened);
  RETURN NULL;
END $$;

CREATE TRIGGER z_organization_site_runtime_change
  AFTER INSERT OR UPDATE ON site_runtimes
  FOR EACH ROW EXECUTE FUNCTION core_capture_site_runtime();

-- Extend sites with Organization scope and Organization-unique readable slug.
ALTER TABLE sites
  ADD COLUMN organization_id core_id REFERENCES organizations(id),
  ADD COLUMN slug text;

UPDATE sites s
  SET organization_id = p.organization_id
  FROM projects p
  WHERE p.id = s.project_id;

DO $$
DECLARE
  site_row record;
  base text;
  candidate text;
  tail text;
  suffix integer;
/* PL/pgSQL block */ BEGIN
  FOR site_row IN
    SELECT id, organization_id, draft->>'name' AS name
    FROM sites
    WHERE slug IS NULL
    ORDER BY organization_id COLLATE "C", created_at, id COLLATE "C"
  LOOP
    base := lower(coalesce(site_row.name, ''));
    base := regexp_replace(base, '[^a-z0-9]+', '-', 'g');
    base := btrim(base, '-');
    IF base = '' THEN
      base := 'site-' || left(encode(sha256(convert_to(site_row.id, 'UTF8')), 'hex'), 12);
    END IF;
    base := rtrim(left(base, 64), '-');
    IF base = '' THEN
      base := 'site-' || left(encode(sha256(convert_to(site_row.id, 'UTF8')), 'hex'), 12);
    END IF;
    candidate := base;
    suffix := 1;
    WHILE EXISTS (
      SELECT 1 FROM sites WHERE organization_id = site_row.organization_id AND slug = candidate
    ) LOOP
      suffix := suffix + 1;
      tail := '-' || suffix;
      candidate := rtrim(left(base, 64 - length(tail)), '-') || tail;
    END LOOP;
    UPDATE sites SET slug = candidate WHERE id = site_row.id;
  END LOOP;
END $$;

SET CONSTRAINTS ALL IMMEDIATE;

ALTER TABLE sites
  ALTER COLUMN organization_id SET NOT NULL,
  ALTER COLUMN slug SET NOT NULL,
  ADD CONSTRAINT sites_slug_shape CHECK (
    length(slug) BETWEEN 1 AND 64 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  ADD CONSTRAINT sites_org_slug_key UNIQUE (organization_id, slug);

CREATE FUNCTION core_allocate_site_slug(org_key core_id, site_key core_id)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  hash text := encode(sha256(convert_to(site_key, 'UTF8')), 'hex');
  candidate text;
/* PL/pgSQL block */ BEGIN
  FOR prefix_length IN 12..58 LOOP
    candidate := 'site-' || left(hash, prefix_length);
    IF NOT EXISTS (SELECT 1 FROM sites WHERE organization_id = org_key AND slug = candidate) THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'Site slug digest exhausted'
    USING ERRCODE = '23505', CONSTRAINT = 'sites_org_slug_key';
END $$;

CREATE FUNCTION core_guard_site_org_and_slug() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  project_org core_id;
/* Core trigger body */ BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT organization_id INTO project_org FROM projects WHERE id = NEW.project_id FOR SHARE;
    IF project_org IS NULL THEN
      RETURN NEW;
    END IF;
    IF NEW.organization_id IS NULL THEN
      NEW.organization_id := project_org;
    ELSIF NEW.organization_id <> project_org THEN
      RAISE EXCEPTION 'Site organization_id must match Project organization_id'
        USING ERRCODE = '23514', CONSTRAINT = 'sites_organization_scope';
    END IF;
    IF NEW.slug IS NULL OR NEW.slug = '' THEN
      NEW.slug := core_allocate_site_slug(NEW.organization_id, NEW.id);
    END IF;
  ELSE
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Site organization is immutable'
        USING ERRCODE = '23514', CONSTRAINT = 'sites_organization_immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER sites_org_slug_guard
  BEFORE INSERT OR UPDATE ON sites
  FOR EACH ROW EXECUTE FUNCTION core_guard_site_org_and_slug();

DELETE FROM site_list_snapshots WHERE expires_at <= clock_timestamp();
UPDATE site_list_snapshots snapshot
  SET items = COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'slug', COALESCE(entry.item->'slug', to_jsonb(COALESCE(s.slug, 'site-' || left(encode(sha256(convert_to(entry.item->>'siteId', 'UTF8')), 'hex'), 12)))),
        'primaryEntrypoint', COALESCE(entry.item->'primaryEntrypoint', 'null'::jsonb),
        'servingReady', COALESCE(entry.item->'servingReady', 'false'::jsonb)
      ) || entry.item
      ORDER BY entry.position
    )
    FROM jsonb_array_elements(snapshot.items) WITH ORDINALITY AS entry(item, position)
    LEFT JOIN sites s ON s.id = entry.item->>'siteId' AND s.project_id = snapshot.project_id
  ), '[]'::jsonb);

-- Additive extension of site_entrypoints preserving 0045 site_entrypoints_identity.
ALTER TABLE site_entrypoints
  ALTER COLUMN renderer_url DROP NOT NULL,
  ADD COLUMN runtime_id core_id REFERENCES site_runtimes(id),
  ADD COLUMN kind text NOT NULL DEFAULT 'custom_domain'
    CHECK (kind IN ('managed_default', 'custom_domain', 'external')),
  ADD COLUMN scheme text NOT NULL DEFAULT 'https'
    CHECK (scheme IN ('http', 'https')),
  ADD COLUMN is_primary boolean NOT NULL DEFAULT false,
  ADD COLUMN verification_token core_token,
  ADD CONSTRAINT site_entrypoints_primary_active_verified CHECK (
    NOT is_primary OR (state = 'active' AND verified)
  );

CREATE UNIQUE INDEX site_entrypoints_one_primary
  ON site_entrypoints(site_id)
  WHERE state = 'active' AND is_primary;

UPDATE site_entrypoints
  SET scheme = CASE
    WHEN host ~ '^(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$' THEN 'http'
    ELSE 'https'
  END;

WITH ranked AS (
  SELECT id,
    row_number() OVER (PARTITION BY site_id ORDER BY priority DESC, created_at ASC, id COLLATE "C" ASC) AS rn
  FROM site_entrypoints
  WHERE state = 'active' AND verified = true
    AND site_id NOT IN (SELECT site_id FROM site_entrypoints WHERE state = 'active' AND is_primary)
)
UPDATE site_entrypoints e
  SET is_primary = true
  FROM ranked r
  WHERE e.id = r.id AND r.rn = 1;

CREATE FUNCTION core_site_entrypoint_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  runtime_org core_id;
  site_org core_id;
/* Core trigger body */ BEGIN
  IF NEW.state = 'revoked' THEN
    NEW.is_primary := false;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'revoked' AND NEW.state <> 'revoked' THEN
    RAISE EXCEPTION 'Revoked site entrypoint cannot be reactivated'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_revocation_irreversible';
  END IF;
  IF NEW.runtime_id IS NOT NULL THEN
    SELECT organization_id INTO site_org FROM sites WHERE id = NEW.site_id;
    SELECT organization_id INTO runtime_org FROM site_runtimes WHERE id = NEW.runtime_id;
    IF site_org IS NULL OR runtime_org IS NULL OR runtime_org <> site_org THEN
      RAISE EXCEPTION 'Site entrypoint runtime must belong to the Site Organization'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_runtime_org';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER site_entrypoints_scope_guard
  BEFORE INSERT OR UPDATE ON site_entrypoints
  FOR EACH ROW EXECUTE FUNCTION core_site_entrypoint_scope_guard();

CREATE TABLE site_entrypoint_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  entrypoint_id core_id NOT NULL REFERENCES site_entrypoints(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, site_id, request_key)
);

CREATE OR REPLACE FUNCTION core_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id', true), '');
  operation_name text := nullif(current_setting('docfabric.operation', true), '');
  mutation text := nullif(current_setting('docfabric.mutation_id', true), '');
  source jsonb;
  project_key text;
  target_key text;
  kind text := TG_ARGV[0];
  target jsonb;
  versions jsonb := '{}'::jsonb;
  envelope jsonb;
  event_key text := gen_random_uuid()::text;
  happened timestamptz := clock_timestamp();
  change_name text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
/* Core trigger body */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS NULL OR mutation IS NULL THEN
    RAISE EXCEPTION 'incomplete Core change context';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_key := coalesce(source->>'id', source->>'document_id', source->>'snippet_id', source->>'asset_id', source->>'space_id', source->>'project_id', source->>'team_id');
  project_key := source->>'project_id';
  IF kind = 'project' THEN project_key := target_key;
  ELSIF kind IN ('space_grant', 'collection') THEN
    SELECT project_id INTO project_key FROM spaces WHERE id = source->>'space_id';
  ELSIF kind IN ('document_variant', 'document_working_copy', 'document_revision', 'editorial_decision', 'document_grant', 'collection_membership') THEN
    SELECT project_id INTO project_key FROM documents WHERE id = source->>'document_id';
    target_key := source->>'document_id';
  ELSIF kind IN ('snippet_working_copy', 'snippet_revision') THEN
    SELECT project_id INTO project_key FROM snippets WHERE id = source->>'snippet_id';
  ELSIF kind = 'asset_version' THEN
    SELECT project_id INTO project_key FROM assets WHERE id = source->>'asset_id';
  ELSIF kind = 'site_sources' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_navigation' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_theme' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_entrypoint' THEN
    IF operation_name = 'site-create' THEN RETURN NULL; END IF;
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'api_definition_revision' THEN
    SELECT project_id INTO project_key FROM api_definitions WHERE id = source->>'api_definition_id';
    target_key := source->>'api_definition_id';
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind', kind, 'id', target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale', source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId', source->'user_id'); END IF;
  IF source ? 'team_id' THEN target := target || jsonb_build_object('subjectId', source->'team_id'); END IF;
  IF kind = 'collection_membership' THEN target := target || jsonb_build_object('relatedId', source->'collection_id'); END IF;
  IF kind = 'editorial_decision' THEN target := target || jsonb_build_object('relatedId', source->'id'); END IF;
  IF kind = 'site_entrypoint' THEN target := target || jsonb_build_object('relatedId', source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion', source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion', source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision', source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision', source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision', source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence', source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion', source->'source_working_copy_version'); END IF;
  IF kind IN ('document_working_copy', 'snippet_working_copy') THEN versions := versions || jsonb_build_object('workingCopyVersion', source->'version'); END IF;
  IF kind = 'asset_version' THEN versions := versions || jsonb_build_object('assetVersion', source->'version'); END IF;
  envelope := jsonb_build_object('id', event_key, 'eventType', 'core.change.v1', 'schemaVersion', 1,
    'projectId', project_key, 'actorId', actor, 'mutationId', mutation, 'operation', operation_name,
    'occurredAt', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change', change_name, 'target', target, 'versions', versions);
  INSERT INTO outbox_events(id, project_id, event_type, aggregate_id, payload, occurred_at)
    VALUES (event_key, project_key, 'core.change.v1', target_key, envelope, happened);
  INSERT INTO core_change_audit(event_id, project_id, actor_id, operation, mutation_id, occurred_at)
    VALUES (event_key, project_key, actor, operation_name, mutation, happened);
  RETURN NULL;
END $$;

CREATE TRIGGER z_core_change
  AFTER INSERT OR UPDATE OR DELETE ON site_entrypoints
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_entrypoint');
