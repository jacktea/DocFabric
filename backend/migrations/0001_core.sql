-- DocFabric v1.0 Baseline Schema (squashed from pre-release development migrations 0001..0070).
-- Equivalent to the final schema state of 0001..0070 plus the singleton asset_preview_backfill row.

SET LOCAL check_function_bodies = false;








-- Name: core_audience; Type: TYPE; Schema: public; Owner: -

CREATE TYPE public.core_audience AS ENUM (
    'Public',
    'Customer',
    'Partner',
    'Internal',
    'Private'
);


-- Name: core_editorial_state; Type: TYPE; Schema: public; Owner: -

CREATE TYPE public.core_editorial_state AS ENUM (
    'draft',
    'in_review',
    'approved',
    'archived'
);


-- Name: core_id; Type: DOMAIN; Schema: public; Owner: -

CREATE DOMAIN core_id AS text CHECK (VALUE ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$');


-- Name: core_lifecycle; Type: TYPE; Schema: public; Owner: -

CREATE TYPE public.core_lifecycle AS ENUM (
    'active',
    'archived'
);


-- Name: core_locale; Type: DOMAIN; Schema: public; Owner: -

CREATE DOMAIN public.core_locale AS text
	CONSTRAINT core_locale_check CHECK ((VALUE ~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$'::text));


-- Name: core_revision; Type: DOMAIN; Schema: public; Owner: -

CREATE DOMAIN public.core_revision AS bigint
	CONSTRAINT core_revision_check CHECK (((VALUE >= 1) AND (VALUE <= '9007199254740991'::bigint)));


-- Name: core_role; Type: TYPE; Schema: public; Owner: -

CREATE TYPE public.core_role AS ENUM (
    'administrator',
    'editor',
    'reviewer',
    'viewer'
);


-- Name: core_token; Type: DOMAIN; Schema: public; Owner: -

CREATE DOMAIN public.core_token AS text
	CONSTRAINT core_token_check CHECK ((VALUE ~ '^[A-Za-z0-9_-]{1,128}$'::text));


-- Name: advance_organization_permissions(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.advance_organization_permissions() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_TABLE_NAME = 'organization_memberships' THEN
    IF TG_OP <> 'INSERT' THEN
      UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=OLD.organization_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=NEW.organization_id;
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      UPDATE organizations SET permission_generation=permission_generation+1
        WHERE id=(SELECT organization_id FROM projects WHERE id=OLD.project_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      UPDATE organizations SET permission_generation=permission_generation+1
        WHERE id=(SELECT organization_id FROM projects WHERE id=NEW.project_id);
    END IF;
  END IF;
  RETURN NULL;
END $$;


-- Name: core_absolute_http_url(text); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_absolute_http_url(value text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
  SELECT value ~ '^https://[^[:space:]]+$'
      OR value ~ '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|$)'
$_$;


-- Name: core_activation_pointer(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_activation_pointer() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE p core_id;
/* Core trigger body */ BEGIN
 IF coalesce(current_setting('docfabric.operation',true),'') NOT IN ('publication-activate','publication-auto-activate') THEN RETURN NULL; END IF;
 SELECT current_publication_id INTO p FROM sites WHERE id=NEW.id;
 IF p IS NOT NULL AND NOT EXISTS(SELECT 1 FROM site_activation_heads h JOIN publication_builds b ON b.id=h.build_id
   WHERE h.site_id=NEW.id AND b.site_id=NEW.id AND b.publication_id=p AND b.state='succeeded') THEN RAISE EXCEPTION 'Publication pointer needs exact build head'; END IF;
 RETURN NULL;
END $$;


-- Name: core_activation_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_activation_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE b public.publication_builds; s public.sites;
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'publication_build_intents' THEN
      IF nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true'
         AND NOT EXISTS (SELECT 1 FROM public.site_activation_heads h WHERE h.build_id = OLD.id)
         AND NOT EXISTS (SELECT 1 FROM public.site_deactivations sd WHERE sd.build_id = OLD.id) THEN
        RETURN OLD;
      END IF;
    END IF;
    RAISE EXCEPTION 'Activation history and choices are retained';
  END IF;
  IF TG_TABLE_NAME = 'publication_build_intents' THEN
    SELECT * INTO b FROM public.publication_builds WHERE id = NEW.id;
    IF b.id IS NULL OR (b.project_id, b.site_id, b.publication_id, b.created_by) IS DISTINCT FROM
       (NEW.project_id, NEW.site_id, NEW.publication_id, NEW.principal_id) THEN RAISE EXCEPTION 'Intent build scope mismatch'; END IF;
    IF TG_OP = 'INSERT' THEN
      IF b.state <> 'queued' OR NEW.status <> (CASE WHEN NEW.auto_activate THEN 'pending' ELSE 'not_requested' END) THEN RAISE EXCEPTION 'Intent must be chosen before processing'; END IF;
    ELSE
      IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') OR OLD.status <> 'pending' OR NEW.status IN ('pending', 'not_requested') THEN RAISE EXCEPTION 'Intent options immutable; one terminal outcome'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO b FROM public.publication_builds WHERE id = NEW.build_id;
  SELECT * INTO s FROM public.sites WHERE id = NEW.site_id;
  IF b.id IS NULL OR b.state <> 'succeeded' OR b.site_id <> NEW.site_id OR b.project_id <> s.project_id
     OR b.publication_id IS DISTINCT FROM s.current_publication_id
     OR NOT EXISTS(SELECT 1 FROM public.publication_build_artifacts WHERE build_id = b.id) THEN RAISE EXCEPTION 'Active head requires exact same-Site successful artifact'; END IF;
  IF TG_TABLE_NAME = 'publication_activations' THEN
    IF (NEW.previous_publication_id IS NULL) <> (NEW.previous_build_id IS NULL) OR (NEW.previous_build_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.publication_builds WHERE id = NEW.previous_build_id AND site_id = NEW.site_id AND publication_id = NEW.previous_publication_id AND state = 'succeeded')) THEN RAISE EXCEPTION 'Previous activation scope mismatch'; END IF;
    IF NEW.mode = 'automatic' AND (NOT EXISTS(SELECT 1 FROM public.publication_build_intents WHERE id = NEW.build_id AND auto_activate AND status = 'pending') OR jsonb_array_length(b.warnings) > 0 OR EXISTS(SELECT 1 FROM public.publications p, unnest(ARRAY['hidden', 'fallback', 'archivedSpaces', 'navDroppedPages']) k WHERE p.id = b.publication_id AND coalesce((p.summary ->> k)::integer, 0) > 0)) THEN RAISE EXCEPTION 'Automatic activation requires queue-time intent and zero warnings'; END IF;
    IF (NEW.project_id, NEW.publication_id) IS DISTINCT FROM (b.project_id, b.publication_id)
      OR NOT EXISTS(SELECT 1 FROM public.site_activation_heads WHERE site_id = NEW.site_id AND build_id = NEW.build_id) THEN RAISE EXCEPTION 'Activation scope mismatch'; END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_ai_provider_endpoint_valid(jsonb, text[], text, boolean); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_ai_provider_endpoint_valid(cfg jsonb, allowed_keys text[], slot_name text, require_dimensions boolean) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE
  temp_val numeric;
  max_tokens_val numeric;
  dims_val numeric;
/* Core helper body */ BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN
    RAISE EXCEPTION 'AI % config must be a JSON object', slot_name;
  END IF;
  IF cfg = '{}'::jsonb THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(cfg) k WHERE NOT (k = ANY(allowed_keys))) THEN
    RAISE EXCEPTION 'AI % config fields are a closed set', slot_name;
  END IF;
  IF NOT (cfg ? 'providerType') OR jsonb_typeof(cfg->'providerType') <> 'string'
     OR (cfg->>'providerType') <> 'openai_compatible' THEN
    RAISE EXCEPTION 'AI % providerType must be openai_compatible', slot_name;
  END IF;
  IF NOT (cfg ? 'baseUrl') OR jsonb_typeof(cfg->'baseUrl') <> 'string'
     OR char_length(cfg->>'baseUrl') NOT BETWEEN 1 AND 2048
     OR (cfg->>'baseUrl') !~ '^https?://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'AI % baseUrl must be a valid http(s) URL', slot_name;
  END IF;
  IF NOT (cfg ? 'model') OR jsonb_typeof(cfg->'model') <> 'string'
     OR char_length(btrim(cfg->>'model')) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'AI % model must be 1..200 non-blank characters', slot_name;
  END IF;
  IF require_dimensions THEN
    IF NOT (cfg ? 'dimensions') OR jsonb_typeof(cfg->'dimensions') <> 'number' THEN
      RAISE EXCEPTION 'AI % dimensions must be an integer', slot_name;
    END IF;
    dims_val := (cfg->>'dimensions')::numeric;
    IF dims_val <> floor(dims_val) OR dims_val < 1 OR dims_val > 32768 THEN
      RAISE EXCEPTION 'AI % dimensions must be between 1 and 32768', slot_name;
    END IF;
  END IF;
  IF cfg ? 'temperature' AND jsonb_typeof(cfg->'temperature') <> 'null' THEN
    IF jsonb_typeof(cfg->'temperature') <> 'number' THEN
      RAISE EXCEPTION 'AI % temperature must be a number', slot_name;
    END IF;
    temp_val := (cfg->>'temperature')::numeric;
    IF temp_val < 0 OR temp_val > 2 THEN
      RAISE EXCEPTION 'AI % temperature must be between 0 and 2', slot_name;
    END IF;
  END IF;
  IF cfg ? 'maxOutputTokens' AND jsonb_typeof(cfg->'maxOutputTokens') <> 'null' THEN
    IF jsonb_typeof(cfg->'maxOutputTokens') <> 'number' THEN
      RAISE EXCEPTION 'AI % maxOutputTokens must be an integer', slot_name;
    END IF;
    max_tokens_val := (cfg->>'maxOutputTokens')::numeric;
    IF max_tokens_val <> floor(max_tokens_val) OR max_tokens_val < 1 OR max_tokens_val > 128000 THEN
      RAISE EXCEPTION 'AI % maxOutputTokens must be between 1 and 128000', slot_name;
    END IF;
  END IF;
END $_$;


-- Name: core_allocate_site_slug(public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_allocate_site_slug(org_key public.core_id, site_key public.core_id) RETURNS text
    LANGUAGE plpgsql
    AS $$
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


-- Name: core_allocate_space_slug(public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_allocate_space_slug(project_key public.core_id, space_key public.core_id) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE
  hash text := encode(sha256(convert_to(space_key, 'UTF8')), 'hex');
  candidate text;
/* PL/pgSQL block */ BEGIN
  FOR prefix_length IN 12..58 LOOP
    candidate := 'space-' || left(hash, prefix_length);
    IF NOT EXISTS (SELECT 1 FROM spaces WHERE project_id=project_key AND slug=candidate) THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'Space slug digest exhausted' USING ERRCODE='23505', CONSTRAINT='spaces_project_slug_key';
END $$;


-- Name: core_api_definition_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.id IS DISTINCT FROM NEW.id OR OLD.project_id IS DISTINCT FROM NEW.project_id THEN
      RAISE EXCEPTION 'API definition identity, Project and slug are immutable';
    END IF;
    IF OLD.slug IS DISTINCT FROM NEW.slug
       AND NOT (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'API definition identity, Project and slug are immutable';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.lifecycle = 'archived' AND NEW IS DISTINCT FROM OLD THEN
    IF NOT (
      (
        (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.slug = OLD.slug)
        OR
        (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
      )
      AND NEW.name = OLD.name
      AND NEW.description = OLD.description
      AND NEW.lifecycle = OLD.lifecycle
      AND NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id
      AND NEW.owner_team_id IS NOT DISTINCT FROM OLD.owner_team_id
    ) THEN
      RAISE EXCEPTION 'archived API definition is immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_api_definition_owner_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_owner_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE
  organization_key text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF NEW.owner_user_id IS NOT NULL
    AND core_project_role(NEW.project_id, NEW.owner_user_id) IS NULL THEN
    RAISE EXCEPTION 'API definition owner must have Project access' USING ERRCODE='23514';
  END IF;
  IF NEW.owner_team_id IS NOT NULL THEN
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id;
    IF NOT EXISTS(SELECT 1 FROM teams
      WHERE id=NEW.owner_team_id AND organization_id=organization_key) THEN
      RAISE EXCEPTION 'API definition owner Team must belong to the Project organization'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_api_definition_project_active(public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_project_active(p_project public.core_id) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT lifecycle = 'active' FROM projects WHERE id = p_project
$$;


-- Name: core_api_definition_revision_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_revision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.api_definitions d
        WHERE d.id = OLD.api_definition_id
          AND d.deleted_at IS NOT NULL
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'API definition revision is immutable';
END $$;


-- Name: core_api_definition_revision_next(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_revision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
      WHERE api_definition_id = NEW.api_definition_id), 0) + 1 THEN
    RAISE EXCEPTION 'API definition revision must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
        WHERE api_definition_id = NEW.api_definition_id), 0) + 1, NEW.revision_no;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.api_definitions
      WHERE id = NEW.api_definition_id AND lifecycle = 'active' AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM public.projects WHERE lifecycle = 'active')) THEN
    RAISE EXCEPTION 'API definition revision target is archived or deleted';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_api_definition_revision_touch(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_api_definition_revision_touch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  UPDATE api_definitions
    SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version),
        updated_at = now()
    WHERE id = NEW.api_definition_id;
  RETURN NULL;
END $$;


-- Name: core_asset_project_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_project_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'Asset identity and Project are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;


-- Name: core_asset_reference_ids(jsonb); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_reference_ids(content jsonb) RETURNS text[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $_$
  SELECT ARRAY(
    SELECT DISTINCT item #>> '{}'
    FROM jsonb_path_query(content, 'strict $.** ? (@.type() == "object" && exists (@.assetId)).assetId') AS item
    WHERE jsonb_typeof(item) = 'string' AND (item #>> '{}') ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
    ORDER BY 1
  )
$_$;


-- Name: core_asset_retirement_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_retirement_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM asset_cleanup_candidates c JOIN asset_cleanup_jobs j ON j.id=c.job_id
    WHERE j.project_id=OLD.project_id AND j.confirmed_by IS NOT NULL AND j.state='running'
      AND c.asset_id=OLD.id AND c.retired_at IS NOT NULL AND c.state='reclaiming'
  ) OR EXISTS (
    SELECT 1 FROM asset_content_references r WHERE r.project_id=OLD.project_id AND r.asset_id=OLD.id
  ) THEN
    RAISE EXCEPTION 'Asset identity requires confirmed zero-reference retirement';
  END IF;
  RETURN OLD;
END $$;


-- Name: core_asset_reuse_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_reuse_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF EXISTS (
    SELECT 1 FROM asset_cleanup_candidates WHERE asset_id=NEW.id AND retired_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Retired Asset identity cannot be reused';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_asset_version_added(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_version_added() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  UPDATE assets SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
    WHERE id=NEW.asset_id;
  RETURN NULL;
END; $$;


-- Name: core_asset_version_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_version_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM asset_cleanup_objects o
    WHERE o.asset_id=OLD.asset_id AND o.version=OLD.version AND o.object_key=OLD.object_key
  ) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'asset_versions rows are immutable: % %', OLD.asset_id, OLD.version;
END $$;


-- Name: core_asset_version_next(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_asset_version_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.version <> coalesce((SELECT max(version) FROM public.asset_versions
      WHERE asset_id = NEW.asset_id), 0) + 1 THEN
    RAISE EXCEPTION 'asset version must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(version) FROM public.asset_versions WHERE asset_id = NEW.asset_id), 0) + 1, NEW.version;
  END IF;
  RETURN NEW;
END; $$;


-- Name: core_capture_change(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_capture_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
  ELSIF kind IN ('space_grant', 'space_node') THEN
    SELECT project_id INTO project_key FROM spaces WHERE id = source->>'space_id';
  ELSIF kind IN ('document_variant', 'document_working_copy', 'document_revision', 'editorial_decision', 'document_grant') THEN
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


-- Name: core_capture_faq_category_change(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_capture_faq_category_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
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
  IF kind = 'faq_category' THEN
    target_key := source->>'id';
    SELECT project_id INTO project_key FROM faq_categories WHERE id = target_key;
    IF source ? 'metadata_version' THEN
      versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version');
    END IF;
    target := jsonb_build_object('kind',kind,'id',target_key);
  ELSIF kind = 'faq_category_assignment' THEN
    target_key := source->>'faq_id';
    SELECT project_id INTO project_key FROM faqs WHERE id = target_key;
    target := jsonb_build_object('kind',kind,'id',target_key,'relatedId',source->'category_id');
  ELSE
    RAISE EXCEPTION 'unknown FAQ category event kind: %', kind;
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  envelope := jsonb_build_object('id',event_key,'eventType','core.change.v1','schemaVersion',1,
    'projectId',project_key,'actorId',actor,'mutationId',mutation,'operation',operation_name,
    'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change',change_name,'target',target,'versions',versions);
  INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
    VALUES(event_key,project_key,'core.change.v1',target_key,envelope,happened);
  INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,project_key,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;


-- Name: core_capture_faq_change(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_capture_faq_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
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
  target_key := coalesce(source->>'faq_id',source->>'id');
  project_key := nullif(source->>'project_id', '');
  IF project_key IS NULL THEN
    SELECT project_id INTO project_key FROM faqs WHERE id=target_key;
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind',kind,'id',target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale',source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId',source->'user_id'); END IF;
  IF kind = 'collection_membership' THEN target := target || jsonb_build_object('relatedId',source->'collection_id'); END IF;
  IF kind = 'faq_editorial_decision' THEN target := target || jsonb_build_object('relatedId',source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion',source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision',source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision',source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision',source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence',source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion',source->'source_working_copy_version'); END IF;
  IF kind = 'faq_working_copy' THEN versions := versions || jsonb_build_object('workingCopyVersion',source->'version'); END IF;
  IF kind = 'asset_version' THEN versions := versions || jsonb_build_object('assetVersion',source->'version'); END IF;
  envelope := jsonb_build_object('id',event_key,'eventType','core.change.v1','schemaVersion',1,
    'projectId',project_key,'actorId',actor,'mutationId',mutation,'operation',operation_name,
    'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change',change_name,'target',target,'versions',versions);
  INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
    VALUES(event_key,project_key,'core.change.v1',target_key,envelope,happened);
  INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,project_key,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;


-- Name: core_capture_organization_profile(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_capture_organization_profile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
  event_key uuid := gen_random_uuid();
  happened timestamptz := clock_timestamp();
/* PL/pgSQL block */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS DISTINCT FROM 'organization-profile-update' OR mutation IS NULL THEN
    RAISE EXCEPTION 'invalid Organization profile change context';
  END IF;

  INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
    VALUES(event_key,NEW.id,jsonb_build_object(
      'id',event_key,'eventType','core.organization-profile.change.v1','schemaVersion',1,
      'organizationId',NEW.id,'actorId',actor,'mutationId',mutation,'operation',operation_name,
      'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'change','updated','metadataVersion',NEW.metadata_version
    ),happened);
  INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,NEW.id,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;


-- Name: core_capture_site_runtime(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_capture_site_runtime() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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


-- Name: core_change_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_change_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_TABLE_NAME = 'core_change_audit' THEN
    RAISE EXCEPTION 'core change audit is immutable';
  END IF;
  IF OLD.event_type = 'core.change.v1' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
    IF ROW(NEW.id,NEW.project_id,NEW.event_type,NEW.aggregate_id,NEW.payload,NEW.occurred_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.project_id,OLD.event_type,OLD.aggregate_id,OLD.payload,OLD.occurred_at) THEN
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;


-- Name: core_document_revision_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_document_revision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.documents d
         JOIN public.document_variants v ON v.document_id = d.id
        WHERE d.id = OLD.document_id
          AND v.locale = OLD.locale
          AND (d.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'document_revisions rows are immutable: % % %', OLD.document_id, OLD.locale, OLD.revision_no;
END;
$$;


-- Name: core_document_revision_next(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_document_revision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.document_revisions
      WHERE document_id = NEW.document_id AND locale = NEW.locale), 0) + 1 THEN
    RAISE EXCEPTION 'document revision_no must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.document_revisions
        WHERE document_id = NEW.document_id AND locale = NEW.locale), 0) + 1, NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: core_enqueue_asset_preview(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_enqueue_asset_preview() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Trigger body */ BEGIN
  INSERT INTO asset_preview_jobs(asset_id,version) VALUES(NEW.asset_id,NEW.version);
  RETURN NULL;
END $$;


-- Name: core_faq_revision_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_faq_revision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.faqs f
         JOIN public.faq_variants v ON v.faq_id = f.id
        WHERE f.id = OLD.faq_id
          AND v.locale = OLD.locale
          AND (f.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'faq_revisions rows are immutable: % % %', OLD.faq_id, OLD.locale, OLD.revision_no;
END;
$$;


-- Name: core_faq_revision_next(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_faq_revision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.faq_revisions
      WHERE faq_id = NEW.faq_id AND locale = NEW.locale), 0) + 1 THEN
    RAISE EXCEPTION 'faq revision_no must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.faq_revisions
        WHERE faq_id = NEW.faq_id AND locale = NEW.locale), 0) + 1, NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: core_guard_organization_profile(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_guard_organization_profile() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* PL/pgSQL block */ BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name OR NEW.description IS DISTINCT FROM OLD.description THEN
    -- Rotate even for trusted SQL edits. Permission-generation writes leave this token alone.
    NEW.metadata_version := gen_random_uuid()::text;
  ELSE
    NEW.metadata_version := OLD.metadata_version;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_guard_site_org_and_slug(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_guard_site_org_and_slug() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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


-- Name: core_guard_space_metadata(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_guard_space_metadata() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  organization_key core_id;
  space_key core_id;
/* PL/pgSQL block */ BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Explicit and generated slugs share the same serialization/unique key.
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id FOR UPDATE;
    IF NEW.slug IS NULL OR NEW.slug = '' THEN
      NEW.slug := core_allocate_space_slug(NEW.project_id,NEW.id);
    END IF;
  ELSE
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
      RAISE EXCEPTION 'Space slug is immutable' USING ERRCODE='23514', CONSTRAINT='spaces_slug_immutable';
    END IF;
    IF NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id
      AND NEW.owner_team_id IS NOT DISTINCT FROM OLD.owner_team_id THEN
      RETURN NEW;
    END IF;
    space_key := NEW.id;
    SELECT organization_id INTO organization_key FROM projects WHERE id=NEW.project_id;
  END IF;

  IF NEW.owner_user_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id) THEN
    PERFORM 1 FROM users WHERE id=NEW.owner_user_id FOR SHARE;
    IF NOT core_space_owner_user_eligible(organization_key,NEW.project_id,space_key,NEW.owner_user_id) THEN
      RAISE EXCEPTION 'Invalid Space owner user' USING ERRCODE='23514', CONSTRAINT='spaces_owner_user_eligible';
    END IF;
  END IF;
  IF NEW.owner_team_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.owner_team_id IS DISTINCT FROM OLD.owner_team_id) THEN
    PERFORM 1 FROM teams WHERE id=NEW.owner_team_id AND organization_id=organization_key FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invalid Space owner Team' USING ERRCODE='23514', CONSTRAINT='spaces_owner_team_eligible';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_identity_allowed_urls_valid(text[]); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_identity_allowed_urls_valid(urls text[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT cardinality(urls) BETWEEN 1 AND 20
     AND bool_and(core_absolute_http_url(url))
  FROM unnest(urls) AS url
$$;


-- Name: core_identity_credential_id(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_identity_credential_id() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := 'tok_' || substr(NEW.token_hash, 1, 32);
  END IF;
  RETURN NEW;
END $$;


-- Name: core_last_project_administrator(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_last_project_administrator() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE
  project_key text;
  organization_key text;
/* PL/pgSQL function body; transaction control belongs to the runner. */ BEGIN
  IF TG_TABLE_NAME = 'project_memberships' THEN
    IF TG_OP='UPDATE' AND (NEW.project_id<>OLD.project_id OR NEW.user_id<>OLD.user_id) THEN
      RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.role<>'administrator' THEN
      IF TG_OP='UPDATE' THEN RETURN NEW; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP='UPDATE' AND NEW.role='administrator' THEN RETURN NEW; END IF;
    SELECT organization_id INTO organization_key FROM projects WHERE id=OLD.project_id FOR UPDATE;
    IF EXISTS(SELECT 1 FROM organization_memberships WHERE organization_id=organization_key AND user_id=OLD.user_id)
      AND NOT core_project_has_administrator(OLD.project_id, OLD.user_id, NULL, NULL, NULL) THEN
      RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'project_team_role_grants' THEN
    IF OLD.role<>'administrator' THEN
      IF TG_OP='UPDATE' THEN RETURN NEW; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP='UPDATE' AND NEW.role='administrator' THEN RETURN NEW; END IF;
    PERFORM 1 FROM projects WHERE id=OLD.project_id FOR UPDATE;
    IF NOT core_project_has_administrator(OLD.project_id, NULL, OLD.team_id, NULL, NULL) THEN
      RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'team_memberships' THEN
    FOR project_key IN SELECT project_id FROM project_team_role_grants
      WHERE team_id=OLD.team_id AND role='administrator' ORDER BY project_id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, NULL, NULL, OLD.team_id, OLD.user_id) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  ELSIF TG_TABLE_NAME = 'teams' THEN
    FOR project_key IN SELECT project_id FROM project_team_role_grants
      WHERE team_id=OLD.id AND role='administrator' ORDER BY project_id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, NULL, OLD.id, NULL, NULL) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  ELSE
    IF TG_OP='UPDATE' THEN
      IF NEW.organization_id<>OLD.organization_id OR NEW.user_id<>OLD.user_id THEN
        RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    FOR project_key IN SELECT p.id FROM projects p
      WHERE p.organization_id=OLD.organization_id
        AND core_project_role(p.id, OLD.user_id)='administrator' ORDER BY p.id LOOP
      PERFORM 1 FROM projects WHERE id=project_key FOR UPDATE;
      IF NOT core_project_has_administrator(project_key, OLD.user_id, NULL, NULL, OLD.user_id) THEN
        RAISE EXCEPTION 'LAST_ADMINISTRATOR' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;


-- Name: core_organization_ai_settings_shape(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_organization_ai_settings_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  chat_keys text[] := ARRAY['providerType', 'baseUrl', 'model', 'temperature', 'maxOutputTokens'];
  embedding_keys text[] := ARRAY['providerType', 'baseUrl', 'model', 'dimensions'];
  vision_keys text[] := ARRAY['providerType', 'baseUrl', 'model'];
/* Core trigger body */ BEGIN
  PERFORM core_ai_provider_endpoint_valid(NEW.chat_config, chat_keys, 'chat', false);
  PERFORM core_ai_provider_endpoint_valid(NEW.embedding_config, embedding_keys, 'embedding', true);
  PERFORM core_ai_provider_endpoint_valid(NEW.vision_config, vision_keys, 'vision', false);
  RETURN NEW;
END $$;


-- Name: core_organization_change_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_organization_change_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* PL/pgSQL block */ BEGIN
  RAISE EXCEPTION 'Organization change event and audit records are immutable';
END $$;


-- Name: core_permission_scope_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_permission_scope_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF to_jsonb(NEW)->'id' IS DISTINCT FROM to_jsonb(OLD)->'id'
    OR to_jsonb(NEW)->'project_id' IS DISTINCT FROM to_jsonb(OLD)->'project_id'
    OR to_jsonb(NEW)->'space_id' IS DISTINCT FROM to_jsonb(OLD)->'space_id'
    OR to_jsonb(NEW)->'document_id' IS DISTINCT FROM to_jsonb(OLD)->'document_id'
    OR to_jsonb(NEW)->'user_id' IS DISTINCT FROM to_jsonb(OLD)->'user_id' THEN
    RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_project_has_administrator(public.core_id, public.core_id, public.core_id, public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_project_has_administrator(p_project public.core_id, p_exclude_direct_user public.core_id, p_exclude_team public.core_id, p_exclude_member_team public.core_id, p_exclude_member_user public.core_id) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_memberships m
      JOIN projects p ON p.id = m.project_id
      JOIN organization_memberships o
        ON o.organization_id = p.organization_id AND o.user_id = m.user_id
      WHERE m.project_id = p_project AND m.role = 'administrator'
        AND m.user_id IS DISTINCT FROM p_exclude_direct_user
    UNION ALL
    SELECT 1 FROM project_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      JOIN organization_memberships o
        ON o.organization_id = tm.organization_id AND o.user_id = tm.user_id
      WHERE g.project_id = p_project AND g.role = 'administrator'
        AND g.team_id IS DISTINCT FROM p_exclude_team
        AND NOT (tm.user_id IS NOT DISTINCT FROM p_exclude_member_user
          AND (p_exclude_member_team IS NULL OR g.team_id = p_exclude_member_team))
  )
$$;


-- Name: core_project_role(public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_project_role(p_project public.core_id, p_user public.core_id) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE max(core_role_rank(role_name))
    WHEN 4 THEN 'administrator'
    WHEN 3 THEN 'reviewer'
    WHEN 2 THEN 'editor'
    WHEN 1 THEN 'viewer'
  END
  FROM (
    SELECT role::text AS role_name FROM project_memberships
      WHERE project_id = p_project AND user_id = p_user
    UNION ALL
    SELECT g.role::text FROM project_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      WHERE g.project_id = p_project AND tm.user_id = p_user
  ) sources
$$;


-- Name: core_publication_api_payload_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_api_payload_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Publication API payloads are immutable';
END $$;


-- Name: core_publication_api_payload_target_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_api_payload_target_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.api_definition_revisions r
      JOIN public.api_definitions d ON d.id = r.api_definition_id
     WHERE r.api_definition_id = NEW.api_definition_id
       AND r.revision_no = NEW.definition_revision
       AND d.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Publication API payload requires an existing non-deleted API definition revision: % rev %',
      NEW.api_definition_id, NEW.definition_revision;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_publication_build_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_build_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  next_no integer;
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true'
       AND OLD.state IN ('succeeded', 'failed')
       AND NOT EXISTS (SELECT 1 FROM public.site_activation_heads h WHERE h.build_id = OLD.id)
       AND NOT EXISTS (SELECT 1 FROM public.site_deactivations sd WHERE sd.build_id = OLD.id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Build history is retained';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM public.publications p WHERE p.id = NEW.publication_id AND p.site_id = NEW.site_id AND p.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'Build snapshot scope mismatch';
    END IF;
    IF NEW.retry_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.publication_builds b WHERE b.id = NEW.retry_of AND b.publication_id = NEW.publication_id AND b.site_id = NEW.site_id AND b.state = 'failed') THEN
      RAISE EXCEPTION 'Retry must reference failed build of same snapshot';
    END IF;
    IF NEW.state <> 'queued' OR NEW.error IS NOT NULL THEN RAISE EXCEPTION 'Build must start queued'; END IF;
    PERFORM 1 FROM public.sites WHERE id = NEW.site_id FOR UPDATE;
    SELECT COALESCE(MAX(build_no), 0) + 1 INTO next_no
    FROM public.publication_builds
    WHERE site_id = NEW.site_id;
    IF NEW.build_no IS NULL THEN
      NEW.build_no := next_no;
    ELSIF NEW.build_no <> next_no THEN
      RAISE EXCEPTION 'Publication build_no must be exactly the current maximum plus one: expected %, got %', next_no, NEW.build_no;
    END IF;
    RETURN NEW;
  END IF;
  IF nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true'
     AND NEW.retry_of IS NULL
     AND (to_jsonb(NEW) - 'retry_of') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'retry_of') THEN
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.publication_id, NEW.site_id, NEW.project_id, NEW.build_no, NEW.created_by, NEW.created_at, NEW.metadata_version, NEW.retry_of)
     IS DISTINCT FROM (OLD.id, OLD.publication_id, OLD.site_id, OLD.project_id, OLD.build_no, OLD.created_by, OLD.created_at, OLD.metadata_version, OLD.retry_of) THEN
    RAISE EXCEPTION 'Build identity is immutable';
  END IF;
  IF OLD.state IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'Terminal build is immutable'; END IF;
  IF NOT (NEW.state = 'failed' OR NEW.state = 'resolving' OR
    (OLD.state = 'resolving' AND NEW.state = 'validating') OR
    (OLD.state = 'validating' AND NEW.state = 'building') OR
    (OLD.state = 'building' AND NEW.state = 'succeeded')) THEN
    RAISE EXCEPTION 'Invalid build state transition';
  END IF;
  IF NEW.state = 'succeeded' AND NOT EXISTS(SELECT 1 FROM public.publication_build_artifacts WHERE build_id = NEW.id) THEN
    RAISE EXCEPTION 'Successful build requires artifact';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_publication_faq_payload_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_faq_payload_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Publication FAQ payloads are immutable';
END $$;


-- Name: core_publication_snapshot_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_snapshot_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true' THEN
    IF TG_OP = 'DELETE' THEN
      IF TG_TABLE_NAME = 'publications' THEN
        IF EXISTS (SELECT 1 FROM public.sites s WHERE s.current_publication_id = OLD.id)
           OR EXISTS (SELECT 1 FROM public.site_deactivations sd WHERE sd.publication_id = OLD.id) THEN
          RAISE EXCEPTION 'Publication snapshots are immutable';
        END IF;
        RETURN OLD;
      ELSIF TG_TABLE_NAME IN ('publication_build_artifacts', 'publication_activations') THEN
        IF EXISTS (SELECT 1 FROM public.site_activation_heads h WHERE h.build_id = OLD.build_id)
           OR EXISTS (SELECT 1 FROM public.site_deactivations sd WHERE sd.build_id = OLD.build_id) THEN
          RAISE EXCEPTION 'Publication snapshots are immutable';
        END IF;
        RETURN OLD;
      ELSIF TG_TABLE_NAME IN ('publication_rollbacks', 'site_previews', 'publication_reference_diagnostics') THEN
        RETURN OLD;
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF TG_TABLE_NAME IN ('publication_activations', 'publication_rollbacks') THEN
        IF (to_jsonb(NEW) - 'previous_publication_id' - 'previous_build_id')
             IS NOT DISTINCT FROM (to_jsonb(OLD) - 'previous_publication_id' - 'previous_build_id')
           AND (NEW.previous_publication_id IS NULL OR NEW.previous_publication_id = OLD.previous_publication_id)
           AND (NEW.previous_build_id IS NULL OR NEW.previous_build_id = OLD.previous_build_id) THEN
          RETURN NEW;
        END IF;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'Publication snapshots are immutable';
END $$;


-- Name: core_publication_snapshot_no_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_publication_snapshot_no_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  next_no integer;
/* Core trigger body */ BEGIN
  PERFORM 1 FROM sites WHERE id = NEW.site_id FOR UPDATE;
  SELECT COALESCE(MAX(snapshot_no), 0) + 1 INTO next_no
  FROM publications
  WHERE site_id = NEW.site_id;
  IF NEW.snapshot_no IS NULL THEN
    NEW.snapshot_no := next_no;
  ELSIF NEW.snapshot_no <> next_no THEN
    RAISE EXCEPTION 'Publication snapshot_no must be exactly the current maximum plus one: expected %, got %', next_no, NEW.snapshot_no;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_role_rank(text); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_role_rank(role_name text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE role_name
    WHEN 'administrator' THEN 4
    WHEN 'reviewer' THEN 3
    WHEN 'editor' THEN 2
    WHEN 'viewer' THEN 1
  END
$$;


-- Name: core_rollback_pointer(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_rollback_pointer() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
 IF current_setting('docfabric.operation',true)='publication-rollback' AND NOT EXISTS(
 SELECT 1 FROM sites s JOIN site_activation_heads h ON h.site_id=s.id JOIN publication_builds b ON b.id=h.build_id
 WHERE s.id=NEW.id AND b.site_id=s.id AND b.publication_id=s.current_publication_id AND b.state='succeeded')
 THEN RAISE EXCEPTION 'Rollback pointer needs exact build head'; END IF;
 RETURN NULL;
END $$;


-- Name: core_rollback_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_rollback_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE b publication_builds; old_build publication_builds;
/* Core trigger body */ BEGIN
 SELECT * INTO b FROM publication_builds WHERE id=NEW.build_id;
 SELECT * INTO old_build FROM publication_builds WHERE id=NEW.previous_build_id;
 IF b.id IS NULL OR old_build.id IS NULL OR b.state<>'succeeded' OR old_build.state<>'succeeded'
    OR (b.site_id,b.project_id,b.publication_id) IS DISTINCT FROM (NEW.site_id,NEW.project_id,NEW.publication_id)
    OR (old_build.site_id,old_build.project_id,old_build.publication_id) IS DISTINCT FROM (NEW.site_id,NEW.project_id,NEW.previous_publication_id)
    OR NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=b.id)
    OR NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=old_build.id)
    OR NOT EXISTS(SELECT 1 FROM sites s JOIN site_activation_heads h ON h.site_id=s.id
                  WHERE s.id=NEW.site_id AND s.current_publication_id=NEW.publication_id AND h.build_id=NEW.build_id)
 THEN RAISE EXCEPTION 'Rollback needs exact same-Site successful current and target artifacts'; END IF;
 RETURN NEW;
END $$;


-- Name: core_scope_permissions_generation(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_scope_permissions_generation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  scope_id text;
  org_id text;
/* PL/pgSQL block */ BEGIN
  IF TG_TABLE_NAME IN ('project_team_role_grants','space_team_role_grants','team_memberships') THEN
    org_id := CASE WHEN TG_OP='DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
  ELSIF TG_TABLE_NAME = 'space_role_grants' THEN
    scope_id := CASE WHEN TG_OP='DELETE' THEN OLD.space_id ELSE NEW.space_id END;
    SELECT p.organization_id INTO org_id FROM spaces s JOIN projects p ON p.id=s.project_id WHERE s.id=scope_id;
  ELSIF TG_TABLE_NAME = 'document_role_grants' THEN
    scope_id := CASE WHEN TG_OP='DELETE' THEN OLD.document_id ELSE NEW.document_id END;
    SELECT p.organization_id INTO org_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=scope_id;
  ELSE
    SELECT organization_id INTO org_id FROM projects WHERE id=NEW.project_id;
  END IF;
  UPDATE organizations SET permission_generation=permission_generation+1 WHERE id=org_id;
  RETURN NULL;
END $$;


-- Name: core_site_appearance_links_valid(jsonb, integer, text); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_appearance_links_valid(links jsonb, max_count integer, field_name text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  item jsonb;
  link_keys text[] := ARRAY['label', 'url'];
/* Core helper body */ BEGIN
  IF links IS NULL OR jsonb_typeof(links) <> 'array' THEN
    RAISE EXCEPTION '% must be an array', field_name;
  END IF;
  IF jsonb_array_length(links) > max_count THEN
    RAISE EXCEPTION '% exceeds maximum length of %', field_name, max_count;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(links) LOOP
    IF jsonb_typeof(item) <> 'object' THEN
      RAISE EXCEPTION '% items must be objects', field_name;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(item) k WHERE NOT (k = ANY(link_keys))) THEN
      RAISE EXCEPTION '% item fields are a closed set', field_name;
    END IF;
    IF NOT (item ? 'label') OR jsonb_typeof(item->'label') <> 'string'
       OR char_length(item->>'label') < 1 OR char_length(item->>'label') > 40 THEN
      RAISE EXCEPTION '% item label must be 1..40 characters', field_name;
    END IF;
    IF NOT (item ? 'url') OR jsonb_typeof(item->'url') <> 'string'
       OR NOT core_site_appearance_url_safe(item->>'url') THEN
      RAISE EXCEPTION '% item url must be a safe relative or http(s) URL', field_name;
    END IF;
  END LOOP;
END $$;


-- Name: core_site_appearance_shape(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_appearance_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  allowed text[] := ARRAY[
    'colorMode', 'homeMode', 'contentWidth', 'brandSubtitle',
    'logoAssetId', 'darkLogoAssetId', 'faviconAssetId',
    'announcement', 'hero', 'headerLinks', 'footer'
  ];
  announcement_keys text[] := ARRAY['enabled', 'text', 'linkLabel', 'linkUrl'];
  hero_keys text[] := ARRAY['title', 'subtitle', 'cliCommand', 'quickTopics'];
  footer_keys text[] := ARRAY['copyright', 'columns'];
  column_keys text[] := ARRAY['title', 'links'];
  obj jsonb;
  col jsonb;
  asset_key text;
/* Core trigger body */ BEGIN
  IF NEW.appearance IS NULL OR jsonb_typeof(NEW.appearance) <> 'object' THEN
    RAISE EXCEPTION 'Site appearance is an object';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(NEW.appearance) k
     WHERE NOT (k = ANY(allowed))) THEN
    RAISE EXCEPTION 'Site appearance fields are a closed set';
  END IF;
  IF NEW.appearance ? 'colorMode' THEN
    IF jsonb_typeof(NEW.appearance->'colorMode') <> 'string'
       OR (NEW.appearance->>'colorMode') NOT IN ('light', 'dark', 'system') THEN
      RAISE EXCEPTION 'Invalid Site appearance colorMode';
    END IF;
  END IF;
  IF NEW.appearance ? 'homeMode' THEN
    IF jsonb_typeof(NEW.appearance->'homeMode') <> 'string'
       OR (NEW.appearance->>'homeMode') NOT IN ('portal', 'first-doc') THEN
      RAISE EXCEPTION 'Invalid Site appearance homeMode';
    END IF;
  END IF;
  IF NEW.appearance ? 'contentWidth' THEN
    IF jsonb_typeof(NEW.appearance->'contentWidth') <> 'string'
       OR (NEW.appearance->>'contentWidth') NOT IN ('standard', 'wide') THEN
      RAISE EXCEPTION 'Invalid Site appearance contentWidth';
    END IF;
  END IF;
  IF NEW.appearance ? 'brandSubtitle' AND jsonb_typeof(NEW.appearance->'brandSubtitle') <> 'null' THEN
    IF jsonb_typeof(NEW.appearance->'brandSubtitle') <> 'string'
       OR char_length(NEW.appearance->>'brandSubtitle') > 60 THEN
      RAISE EXCEPTION 'Site appearance brandSubtitle exceeds 60 characters';
    END IF;
  END IF;
  FOREACH asset_key IN ARRAY ARRAY['logoAssetId', 'darkLogoAssetId', 'faviconAssetId'] LOOP
    IF NEW.appearance ? asset_key AND jsonb_typeof(NEW.appearance->asset_key) <> 'null' THEN
      IF jsonb_typeof(NEW.appearance->asset_key) <> 'string'
         OR (NEW.appearance->>asset_key) !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Site appearance % must be a valid asset ID', asset_key;
      END IF;
    END IF;
  END LOOP;
  IF NEW.appearance ? 'headerLinks' THEN
    PERFORM core_site_appearance_links_valid(NEW.appearance->'headerLinks', 5, 'headerLinks');
  END IF;
  IF NEW.appearance ? 'announcement' AND jsonb_typeof(NEW.appearance->'announcement') <> 'null' THEN
    obj := NEW.appearance->'announcement';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance announcement must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(announcement_keys))) THEN
      RAISE EXCEPTION 'Site appearance announcement fields are a closed set';
    END IF;
    IF NOT (obj ? 'enabled') OR jsonb_typeof(obj->'enabled') <> 'boolean' THEN
      RAISE EXCEPTION 'Site appearance announcement enabled must be a boolean';
    END IF;
    IF NOT (obj ? 'text') OR jsonb_typeof(obj->'text') <> 'string' OR char_length(obj->>'text') > 160 THEN
      RAISE EXCEPTION 'Site appearance announcement text must be <= 160 characters';
    END IF;
    IF obj ? 'linkLabel' AND jsonb_typeof(obj->'linkLabel') <> 'null' THEN
      IF jsonb_typeof(obj->'linkLabel') <> 'string' OR char_length(obj->>'linkLabel') > 40 THEN
        RAISE EXCEPTION 'Site appearance announcement linkLabel must be <= 40 characters';
      END IF;
    END IF;
    IF obj ? 'linkUrl' AND jsonb_typeof(obj->'linkUrl') <> 'null' THEN
      IF jsonb_typeof(obj->'linkUrl') <> 'string' OR NOT core_site_appearance_url_safe(obj->>'linkUrl') THEN
        RAISE EXCEPTION 'Site appearance announcement linkUrl must be a safe URL';
      END IF;
    END IF;
  END IF;
  IF NEW.appearance ? 'hero' AND jsonb_typeof(NEW.appearance->'hero') <> 'null' THEN
    obj := NEW.appearance->'hero';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance hero must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(hero_keys))) THEN
      RAISE EXCEPTION 'Site appearance hero fields are a closed set';
    END IF;
    IF obj ? 'title' AND jsonb_typeof(obj->'title') <> 'null' THEN
      IF jsonb_typeof(obj->'title') <> 'string' OR char_length(obj->>'title') > 100 THEN
        RAISE EXCEPTION 'Site appearance hero title must be <= 100 characters';
      END IF;
    END IF;
    IF obj ? 'subtitle' AND jsonb_typeof(obj->'subtitle') <> 'null' THEN
      IF jsonb_typeof(obj->'subtitle') <> 'string' OR char_length(obj->>'subtitle') > 240 THEN
        RAISE EXCEPTION 'Site appearance hero subtitle must be <= 240 characters';
      END IF;
    END IF;
    IF obj ? 'cliCommand' AND jsonb_typeof(obj->'cliCommand') <> 'null' THEN
      IF jsonb_typeof(obj->'cliCommand') <> 'string' OR char_length(obj->>'cliCommand') > 160 THEN
        RAISE EXCEPTION 'Site appearance hero cliCommand must be <= 160 characters';
      END IF;
    END IF;
    IF obj ? 'quickTopics' THEN
      PERFORM core_site_appearance_links_valid(obj->'quickTopics', 6, 'hero.quickTopics');
    END IF;
  END IF;
  IF NEW.appearance ? 'footer' AND jsonb_typeof(NEW.appearance->'footer') <> 'null' THEN
    obj := NEW.appearance->'footer';
    IF jsonb_typeof(obj) <> 'object' THEN
      RAISE EXCEPTION 'Site appearance footer must be an object';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(obj) k WHERE NOT (k = ANY(footer_keys))) THEN
      RAISE EXCEPTION 'Site appearance footer fields are a closed set';
    END IF;
    IF obj ? 'copyright' AND jsonb_typeof(obj->'copyright') <> 'null' THEN
      IF jsonb_typeof(obj->'copyright') <> 'string' OR char_length(obj->>'copyright') > 160 THEN
        RAISE EXCEPTION 'Site appearance footer copyright must be <= 160 characters';
      END IF;
    END IF;
    IF obj ? 'columns' THEN
      IF jsonb_typeof(obj->'columns') <> 'array' THEN
        RAISE EXCEPTION 'Site appearance footer columns must be an array';
      END IF;
      IF jsonb_array_length(obj->'columns') > 2 THEN
        RAISE EXCEPTION 'Site appearance footer columns exceeds maximum length of 2';
      END IF;
      FOR col IN SELECT value FROM jsonb_array_elements(obj->'columns') LOOP
        IF jsonb_typeof(col) <> 'object' THEN
          RAISE EXCEPTION 'Site appearance footer column must be an object';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(col) k WHERE NOT (k = ANY(column_keys))) THEN
          RAISE EXCEPTION 'Site appearance footer column fields are a closed set';
        END IF;
        IF NOT (col ? 'title') OR jsonb_typeof(col->'title') <> 'string'
           OR char_length(col->>'title') < 1 OR char_length(col->>'title') > 40 THEN
          RAISE EXCEPTION 'Site appearance footer column title must be 1..40 characters';
        END IF;
        IF NOT (col ? 'links') THEN
          RAISE EXCEPTION 'Site appearance footer column links are required';
        END IF;
        PERFORM core_site_appearance_links_valid(col->'links', 6, 'footer.columns[].links');
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END $_$;


-- Name: core_site_appearance_url_safe(text); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_appearance_url_safe(url text) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT
    AS $_$
  SELECT char_length(url) BETWEEN 1 AND 2048
    AND url ~ '^(/$|/[^/[:space:][:cntrl:]<>"\\][^[:space:][:cntrl:]<>"\\]*|https?://[^[:space:][:cntrl:]<>"\\]+)$';
$_$;


-- Name: core_site_audience_confirmation_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_audience_confirmation_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF NOT EXISTS (SELECT 1 FROM sites WHERE id=NEW.site_id AND project_id=NEW.project_id) THEN
    RAISE EXCEPTION 'Confirmation must bind one same-Project Site';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_site_audience_confirmation_shape(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_audience_confirmation_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  pair jsonb;
  seen text[] := '{}';
  key text;
  audience text;
/* Core trigger body */ BEGIN
  IF NEW.covered IS NULL OR jsonb_typeof(NEW.covered) <> 'array' THEN
    RAISE EXCEPTION 'Covered classifications are an array';
  END IF;
  FOR pair IN SELECT * FROM jsonb_array_elements(NEW.covered) LOOP
    IF jsonb_typeof(pair) <> 'object' THEN
      RAISE EXCEPTION 'Covered entries are objects';
    END IF;
    IF NOT (pair ? 'audience')
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(pair) k WHERE k NOT IN ('documentId','faqId','audience')) THEN
      RAISE EXCEPTION 'Covered entries carry one identity and audience';
    END IF;
    IF (pair ? 'documentId') = (pair ? 'faqId') THEN
      RAISE EXCEPTION 'Covered entries carry exactly one of documentId or faqId';
    END IF;
    IF pair ? 'documentId' THEN
      IF pair->>'documentId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Covered documentId is a core id';
      END IF;
      key := 'document/' || (pair->>'documentId');
    ELSE
      IF pair->>'faqId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Covered faqId is a core id';
      END IF;
      key := 'faq/' || (pair->>'faqId');
    END IF;
    audience := pair->>'audience';
    IF audience NOT IN ('Public','Customer','Partner','Internal','Private') THEN
      RAISE EXCEPTION 'Covered audience is a contract classification';
    END IF;
    key := key || '/' || audience;
    IF key = ANY(seen) THEN
      RAISE EXCEPTION 'Covered pairs are unique';
    END IF;
    seen := seen || key;
  END LOOP;
  IF array_length(seen, 1) IS NULL THEN
    RAISE EXCEPTION 'Covered classifications are non-empty';
  END IF;
  RETURN NEW;
END $_$;


-- Name: core_site_deactivation_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_deactivation_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE s sites; b core_id;
/* Core trigger body */ BEGIN
 SELECT * INTO s FROM sites WHERE id=NEW.site_id;
 IF s.id IS NULL OR s.project_id<>NEW.project_id THEN RAISE EXCEPTION 'Deactivation must bind one same-Project Site'; END IF;
 SELECT build_id INTO b FROM site_activation_heads WHERE site_id=NEW.site_id;
 IF (NEW.publication_id IS NULL)<>(NEW.build_id IS NULL)
    OR (NEW.publication_id IS NOT NULL AND (s.current_publication_id IS DISTINCT FROM NEW.publication_id OR b IS DISTINCT FROM NEW.build_id)) THEN
  RAISE EXCEPTION 'Deactivation head capture must equal the live head'; END IF;
 RETURN NEW;
END $$;


-- Name: core_site_entrypoint_identity(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_entrypoint_identity() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Site entrypoints are retained; revoke instead';
  END IF;
  IF ROW(NEW.id, NEW.site_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.site_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Site entrypoint identity is immutable';
  END IF;
  IF OLD.kind <> 'managed_default' OR NEW.kind <> 'managed_default' THEN
    IF ROW(NEW.host, NEW.base_path) IS DISTINCT FROM ROW(OLD.host, OLD.base_path) THEN
      RAISE EXCEPTION 'Site entrypoint identity is immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_site_entrypoint_scope_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_entrypoint_scope_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  runtime_org core_id;
  site_org core_id;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'released' THEN
    RAISE EXCEPTION 'Released site entrypoint is terminal'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_terminal';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.state = 'released' THEN
    RAISE EXCEPTION 'Site entrypoint can only be released from revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_source';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state = 'released' AND OLD.state <> 'revoked' THEN
    RAISE EXCEPTION 'Site entrypoint can only be released from revoked'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_source';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state = 'released'
     AND (NEW.verified IS TRUE OR NEW.verification_token IS NOT NULL) THEN
    RAISE EXCEPTION 'Released site entrypoint must be unverified'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_release_unverified';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'revoked' AND NEW.state = 'active'
     AND NEW.kind <> 'managed_default' AND NEW.verified IS TRUE THEN
    RAISE EXCEPTION 'Restored site entrypoint must be re-verified'
      USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_restore_reverify';
  END IF;
  IF NEW.kind = 'managed_default' THEN
    IF TG_OP = 'INSERT' AND (NEW.state <> 'active' OR NEW.verified IS NOT TRUE) THEN
      RAISE EXCEPTION 'Managed default entrypoint must be created active and verified'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_managed_insert_active_verified';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.state <> 'active' OR NEW.verified IS NOT TRUE) THEN
      RAISE EXCEPTION 'Managed default entrypoint stays active and verified'
        USING ERRCODE = '23514', CONSTRAINT = 'site_entrypoints_managed_active_verified';
    END IF;
  END IF;
  IF NEW.state <> 'active' THEN
    NEW.is_primary := false;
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


-- Name: core_site_identity_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF ROW(NEW.id,NEW.project_id) IS DISTINCT FROM ROW(OLD.id,OLD.project_id) THEN
    RAISE EXCEPTION 'Site identity and Project are immutable';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_site_navigation_shape(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_navigation_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  stats record;
  entry record;
  project core_id;
/* Core trigger body */ BEGIN
  IF NEW.nodes IS NULL OR jsonb_typeof(NEW.nodes) <> 'array' THEN
    RAISE EXCEPTION 'Site navigation is an array';
  END IF;
  SELECT project_id INTO project FROM public.sites WHERE id = NEW.site_id;
  FOR entry IN
    WITH RECURSIVE walk AS (
      SELECT node_entry AS node, 1 AS depth
        FROM jsonb_array_elements(NEW.nodes) AS node_entry
      UNION ALL
      SELECT child, walk.depth + 1
        FROM walk, jsonb_array_elements(
          CASE WHEN jsonb_typeof(walk.node->'children') = 'array'
            THEN walk.node->'children' ELSE '[]'::jsonb END) child
       WHERE walk.depth < 32
    )
    SELECT node FROM walk
  LOOP
    IF entry.node ? 'collectionId' THEN
      RAISE EXCEPTION 'Legacy collectionId is retired; use rootNodeId';
    END IF;
    IF (entry.node->>'kind') NOT IN ('group','page','subtree') THEN
      RAISE EXCEPTION 'Unknown navigation node kind';
    END IF;
    IF (entry.node->>'nodeId') IS NULL OR (entry.node->>'label') IS NULL
       OR (entry.node->>'route') IS NULL
       OR (entry.node->>'route') !~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
       OR (entry.node->>'route') = '/' THEN
      RAISE EXCEPTION 'Navigation nodes need an id, label and non-home route';
    END IF;
    IF (entry.node->>'kind') = 'group' THEN
      IF jsonb_typeof(entry.node->'children') IS DISTINCT FROM 'array'
         OR (entry.node->>'documentId') IS NOT NULL
         OR (entry.node->>'spaceId') IS NOT NULL
         OR (entry.node->>'rootNodeId') IS NOT NULL THEN
        RAISE EXCEPTION 'Group nodes carry only children';
      END IF;
    ELSIF (entry.node->>'kind') = 'page' THEN
      IF jsonb_typeof(entry.node->'children') IS NULL
         OR jsonb_typeof(entry.node->'children') NOT IN ('array','null')
         OR (entry.node->>'documentId') IS NULL
         OR (entry.node->>'spaceId') IS NOT NULL
         OR (entry.node->>'rootNodeId') IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM public.documents d JOIN public.spaces s ON s.id = d.space_id
           WHERE d.id = (entry.node->>'documentId')
             AND s.project_id = project
             AND d.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'Page nodes link a Document of the Site Project';
      END IF;
    ELSE
      IF jsonb_typeof(entry.node->'children') IS DISTINCT FROM 'null'
         OR (entry.node->>'documentId') IS NOT NULL
         OR (entry.node->>'spaceId') IS NULL
         OR (entry.node->>'rootNodeId') IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM public.space_nodes n
           JOIN public.spaces s2 ON s2.id = n.space_id
           LEFT JOIN public.documents d2 ON d2.id = n.document_id
           WHERE n.id = (entry.node->>'rootNodeId')
             AND n.space_id = (entry.node->>'spaceId')
             AND s2.project_id = project
             AND (n.kind <> 'document' OR d2.deleted_at IS NULL)) THEN
        RAISE EXCEPTION 'Subtree references name a Space node in the named Space of the Site Project';
      END IF;
    END IF;
  END LOOP;
  WITH RECURSIVE walk AS (
    SELECT node_entry AS node, 1 AS depth
      FROM jsonb_array_elements(NEW.nodes) AS node_entry
    UNION ALL
    SELECT child, walk.depth + 1
      FROM walk, jsonb_array_elements(
        CASE WHEN jsonb_typeof(walk.node->'children') = 'array'
          THEN walk.node->'children' ELSE '[]'::jsonb END) child
     WHERE walk.depth < 32
  )
  SELECT count(*) AS total,
         count(DISTINCT node->>'nodeId') AS ids,
         count(DISTINCT node->>'route') AS routes,
         coalesce(max(depth), 0) AS depth
    INTO stats
    FROM walk;
  IF stats.total > 200 THEN
    RAISE EXCEPTION 'Site navigation is bounded at 200 nodes';
  END IF;
  IF stats.depth > 4 THEN
    RAISE EXCEPTION 'Site navigation depth is bounded at 4';
  END IF;
  IF stats.total <> stats.ids THEN
    RAISE EXCEPTION 'Navigation node ids are tree-unique';
  END IF;
  IF stats.total <> stats.routes THEN
    RAISE EXCEPTION 'Navigation routes are tree-unique';
  END IF;
  RETURN NEW;
END $_$;


-- Name: core_site_pin_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_pin_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF cardinality(NEW.site_ids) <> (SELECT count(DISTINCT x) FROM unnest(NEW.site_ids) x)
     OR EXISTS (SELECT 1 FROM unnest(NEW.site_ids) x WHERE NOT EXISTS
       (SELECT 1 FROM sites s WHERE s.id=x AND s.project_id=NEW.project_id)) THEN
    RAISE EXCEPTION 'Site pins require unique same-Project identities';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_site_preview_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_preview_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF NOT EXISTS (SELECT 1 FROM publications p JOIN sites s ON s.id=p.site_id
    WHERE p.id=NEW.publication_id AND p.site_id=NEW.site_id
      AND p.project_id=NEW.project_id AND s.project_id=NEW.project_id) THEN
    RAISE EXCEPTION 'Preview must bind one same-Site same-Project snapshot';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_site_runtime_identity_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_runtime_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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


-- Name: core_site_serving_state(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_serving_state() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
 IF NEW.serving_state=OLD.serving_state THEN RETURN NEW; END IF;
 IF OLD.serving_state='deactivated' OR NEW.serving_state<>'deactivated' THEN
  RAISE EXCEPTION 'Serving state only deactivates; no restore path'; END IF;
 IF current_setting('docfabric.operation',true)<>'site-deactivate'
    OR NOT EXISTS(SELECT 1 FROM site_deactivations WHERE site_id=NEW.id) THEN
  RAISE EXCEPTION 'Deactivation requires the explicit site-deactivate command'; END IF;
 RETURN NEW;
END $$;


-- Name: core_site_source_scope(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_source_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  entry jsonb;
  seen text[];
  scope text;
/* Core trigger body */ BEGIN
  IF NEW.sources IS NULL OR jsonb_typeof(NEW.sources) <> 'array'
     OR jsonb_array_length(NEW.sources) > 20 THEN
    RAISE EXCEPTION 'Site sources are a bounded array';
  END IF;
  seen := ARRAY[]::text[];
  FOR entry IN SELECT * FROM jsonb_array_elements(NEW.sources) LOOP
    IF entry ? 'collectionId' THEN
      RAISE EXCEPTION 'Legacy collectionId is retired; use rootNodeId';
    END IF;
    IF entry->>'kind' NOT IN ('space','subtree','faq_category','api_definition') THEN
      RAISE EXCEPTION 'Unknown site source kind';
    END IF;
    IF (entry->>'kind') = 'faq_category' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'rootNodeId') IS NOT NULL THEN
        RAISE EXCEPTION 'FAQ category sources carry no Space or subtree root';
      END IF;
      IF (entry->>'categoryId') IS NULL THEN
        RAISE EXCEPTION 'FAQ category source requires a categoryId';
      END IF;
      IF (entry ? 'apiDefinitionId') AND (entry->>'apiDefinitionId') IS NOT NULL THEN
        RAISE EXCEPTION 'Only API definition sources carry an apiDefinitionId';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.faq_categories c
        WHERE c.id = (entry->>'categoryId')
          AND c.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)) THEN
        RAISE EXCEPTION 'FAQ category source must belong to the Site Project';
      END IF;
      scope := 'faq_category:' || (entry->>'categoryId');
      IF scope = ANY(seen) THEN
        RAISE EXCEPTION 'Duplicate site source scope';
      END IF;
      seen := seen || scope;
      CONTINUE;
    END IF;
    IF (entry->>'kind') = 'api_definition' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'rootNodeId') IS NOT NULL
         OR ((entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL) THEN
        RAISE EXCEPTION 'API definition sources carry no Space, subtree root or FAQ category';
      END IF;
      IF (entry->>'apiDefinitionId') IS NULL THEN
        RAISE EXCEPTION 'API definition source requires an apiDefinitionId';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.api_definitions d
        WHERE d.id = (entry->>'apiDefinitionId')
          AND d.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)
          AND d.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'API definition source must belong to the Site Project and not be deleted';
      END IF;
      scope := 'api_definition:' || (entry->>'apiDefinitionId');
      IF scope = ANY(seen) THEN
        RAISE EXCEPTION 'Duplicate site source scope';
      END IF;
      seen := seen || scope;
      CONTINUE;
    END IF;
    IF (entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL THEN
      RAISE EXCEPTION 'Only FAQ category sources carry a categoryId';
    END IF;
    IF (entry ? 'apiDefinitionId') AND (entry->>'apiDefinitionId') IS NOT NULL THEN
      RAISE EXCEPTION 'Only API definition sources carry an apiDefinitionId';
    END IF;
    IF (entry->>'kind') = 'space' AND (entry->>'rootNodeId') IS NOT NULL THEN
      RAISE EXCEPTION 'Space sources carry no rootNodeId';
    END IF;
    scope := (entry->>'kind') || ':' || coalesce(entry->>'spaceId','') || ':' || coalesce(entry->>'rootNodeId','');
    IF scope = ANY(seen) THEN
      RAISE EXCEPTION 'Duplicate site source scope';
    END IF;
    seen := seen || scope;
    IF (entry->>'kind') = 'subtree' AND (
      (entry->>'spaceId') IS NULL OR (entry->>'rootNodeId') IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.space_nodes n
        JOIN public.spaces s ON s.id = n.space_id
        LEFT JOIN public.documents d ON d.id = n.document_id
        WHERE n.id = (entry->>'rootNodeId')
          AND n.space_id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)
          AND (n.kind <> 'document' OR d.deleted_at IS NULL))
    ) THEN
      RAISE EXCEPTION 'Subtree source must reference a Space node in the named Space of the same Project';
    END IF;
    IF (entry->>'kind') = 'space' AND (
      (entry->>'spaceId') IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.spaces s
        WHERE s.id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id))
    ) THEN
      RAISE EXCEPTION 'Space source must belong to the Site Project';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;


-- Name: core_site_theme_shape(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_site_theme_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  token jsonb;
  expected text[] := ARRAY[
    'brandPrimary','pageBackground','bodyText','bodyLink',
    'sidebarBackground','mutedText','borderDivider','containerBackground'];
  name text;
/* Core trigger body */ BEGIN
  IF NEW.overrides IS NULL OR jsonb_typeof(NEW.overrides) <> 'object' THEN
    RAISE EXCEPTION 'Site theme overrides are an object';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(NEW.overrides) k
     WHERE NOT (k = ANY(expected))) THEN
    RAISE EXCEPTION 'Site theme tokens are a closed set';
  END IF;
  FOREACH name IN ARRAY expected LOOP
    IF NOT (NEW.overrides ? name) THEN
      RAISE EXCEPTION 'Site theme token % is required', name;
    END IF;
    token := NEW.overrides -> name;
    -- A JSON null is not a SQL NULL: jsonb_typeof must decide.
    IF token IS NOT NULL AND jsonb_typeof(token) IS DISTINCT FROM 'null'
       AND (jsonb_typeof(token) <> 'string'
          OR token #>> '{}' !~ '^#[0-9a-fA-F]{6}$') THEN
      RAISE EXCEPTION 'Site theme token % is null or a hex color', name;
    END IF;
  END LOOP;
  RETURN NEW;
END $_$;


-- Name: core_snippet_changed(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 UPDATE snippets SET metadata_version=md5(random()::text||clock_timestamp()::text)
 WHERE id=NEW.snippet_id;
 RETURN NEW;
END; $$;


-- Name: core_snippet_draft_basis(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_draft_basis() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 IF NEW.approved_revision IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM snippet_revisions r WHERE r.snippet_id=NEW.snippet_id
  AND r.locale=NEW.locale AND r.revision_no=NEW.approved_revision
  AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
 ) THEN RAISE EXCEPTION 'Snippet approved basis must be an approved exact Locale revision';
 END IF;
 IF TG_OP='INSERT' OR NEW.body IS DISTINCT FROM OLD.body
    OR NEW.approved_revision IS DISTINCT FROM OLD.approved_revision THEN
  NEW.version=md5(random()::text||clock_timestamp()::text);
 END IF;
 RETURN NEW;
END; $$;


-- Name: core_snippet_identity_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 IF OLD.id<>NEW.id OR OLD.project_id<>NEW.project_id THEN
  RAISE EXCEPTION 'Snippet identity and Project are immutable';
 END IF;
 IF OLD.lifecycle='archived' AND NEW.lifecycle<>'archived' THEN
  RAISE EXCEPTION 'Snippet archive is terminal';
 END IF;
 RETURN NEW;
END; $$;


-- Name: core_snippet_revision_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_revision_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'snippet_revisions rows cannot be deleted: % % %', OLD.snippet_id, OLD.revision_no, OLD.locale;
  END IF;
  IF OLD.snippet_id <> NEW.snippet_id OR OLD.revision_no <> NEW.revision_no OR OLD.locale <> NEW.locale
    OR OLD.body IS DISTINCT FROM NEW.body OR OLD.created_at <> NEW.created_at THEN
    RAISE EXCEPTION 'snippet_revisions identity, body and created_at are immutable: % % %', NEW.snippet_id, NEW.revision_no, NEW.locale;
  END IF;
  IF (OLD.approved_at IS NOT NULL OR OLD.approved_by IS NOT NULL)
    AND (NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) THEN
    RAISE EXCEPTION 'snippet revision approval is terminal: % % %', NEW.snippet_id, NEW.revision_no, NEW.locale;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: core_snippet_revision_lock(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_revision_lock() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 PERFORM 1 FROM snippets WHERE id=NEW.snippet_id FOR UPDATE;
 RETURN NEW;
END; $$;


-- Name: core_snippet_revision_next(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_snippet_revision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.snippet_revisions
      WHERE snippet_id = NEW.snippet_id), 0) + 1
    AND NOT (NEW.revision_no = coalesce((SELECT max(revision_no) FROM public.snippet_revisions
      WHERE snippet_id = NEW.snippet_id), -1)) THEN
    RAISE EXCEPTION 'snippet revision_no must extend the current revision or open the next one: maximum %, got %',
      (SELECT max(revision_no) FROM public.snippet_revisions WHERE snippet_id = NEW.snippet_id), NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: core_space_node_hierarchy(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_space_node_hierarchy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  parent_kind text;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id
       OR NEW.space_id <> OLD.space_id
       OR NEW.kind <> OLD.kind
       OR NEW.document_id IS DISTINCT FROM OLD.document_id THEN
      RAISE EXCEPTION 'Space node identity, space and kind are immutable';
    END IF;
    IF NEW.parent_node_id IS NOT NULL THEN
      IF EXISTS (
        WITH RECURSIVE anc AS (
          SELECT parent_node_id AS pid
            FROM public.space_nodes
           WHERE space_id = NEW.space_id AND id = NEW.parent_node_id
          UNION ALL
          SELECT n.parent_node_id
            FROM public.space_nodes n
            JOIN anc ON n.space_id = NEW.space_id AND n.id = anc.pid
           WHERE anc.pid IS NOT NULL
        )
        SELECT 1 FROM anc WHERE pid = NEW.id
      ) THEN
        RAISE EXCEPTION 'Space node hierarchy cannot contain a cycle';
      END IF;
    END IF;
  END IF;
  IF NEW.kind = 'document' THEN
    IF EXISTS (
      SELECT 1 FROM public.documents d
       WHERE d.id = NEW.document_id AND d.deleted_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Deleted Document cannot be placed in Space tree';
    END IF;
  END IF;
  IF NEW.kind = 'folder' AND NEW.parent_node_id IS NOT NULL THEN
    SELECT kind INTO parent_kind
      FROM public.space_nodes
     WHERE space_id = NEW.space_id AND id = NEW.parent_node_id;
    IF FOUND AND parent_kind <> 'folder' THEN
      RAISE EXCEPTION 'Folder nodes may only be placed at the Space root or under another folder';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: core_space_owner_user_eligible(public.core_id, public.core_id, public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_space_owner_user_eligible(organization_key public.core_id, project_key public.core_id, space_key public.core_id, user_key public.core_id) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM organization_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.organization_id=organization_key AND u.id=user_key AND u.status='active'
      AND core_project_role(project_key,user_key) IS NOT NULL
      AND (space_key IS NULL OR core_space_role(space_key,user_key) IS NOT NULL)
  )
$$;


-- Name: core_space_role(public.core_id, public.core_id); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_space_role(p_space public.core_id, p_user public.core_id) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE max(core_role_rank(role_name))
    WHEN 4 THEN 'administrator'
    WHEN 3 THEN 'reviewer'
    WHEN 2 THEN 'editor'
    WHEN 1 THEN 'viewer'
  END
  FROM (
    SELECT p.role_name FROM (
      SELECT project_id, permission_mode, core_project_role(project_id, p_user) AS role_name
      FROM spaces WHERE id = p_space
    ) p
    WHERE p.role_name IS NOT NULL
      AND (p.role_name = 'administrator' OR p.permission_mode = 'inherit')
    UNION ALL
    SELECT g.role::text FROM space_role_grants g
      WHERE g.space_id = p_space AND g.user_id = p_user
    UNION ALL
    SELECT g.role::text FROM space_team_role_grants g
      JOIN team_memberships tm ON tm.team_id = g.team_id
      WHERE g.space_id = p_space AND tm.user_id = p_user
        AND core_project_role(g.project_id, p_user) IS NOT NULL
  ) sources
$$;


-- Name: core_team_grant_scope_immutable(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_team_grant_scope_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF to_jsonb(NEW)->'team_id' IS DISTINCT FROM to_jsonb(OLD)->'team_id'
    OR to_jsonb(NEW)->'project_id' IS DISTINCT FROM to_jsonb(OLD)->'project_id'
    OR to_jsonb(NEW)->'space_id' IS DISTINCT FROM to_jsonb(OLD)->'space_id'
    OR to_jsonb(NEW)->'organization_id' IS DISTINCT FROM to_jsonb(OLD)->'organization_id' THEN
    RAISE EXCEPTION 'Permission scope immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;


-- Name: core_track_asset_references(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.core_track_asset_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  project_key text;
  source_key text;
  row_data jsonb;
  new_ids text[] := '{}';
  old_ids text[] := '{}';
/* Core trigger body */ BEGIN
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;

  IF TG_OP <> 'DELETE' THEN
    new_ids := core_asset_reference_ids(
      CASE WHEN TG_ARGV[0] = 'content' THEN convert_from((row_data->>'content')::bytea,'UTF8')::jsonb
           ELSE row_data->TG_ARGV[0] END);
  END IF;
  IF TG_OP <> 'INSERT' THEN
    old_ids := core_asset_reference_ids(
      CASE WHEN TG_ARGV[0] = 'content' THEN convert_from((to_jsonb(OLD)->>'content')::bytea,'UTF8')::jsonb
           ELSE to_jsonb(OLD)->TG_ARGV[0] END);
  END IF;
  IF new_ids = old_ids THEN RETURN NULL; END IF;
  IF TG_ARGV[1] = '' THEN
    project_key := row_data->>'project_id';
  ELSE
    EXECUTE format('SELECT project_id FROM public.%I WHERE id=$1', TG_ARGV[1])
      INTO STRICT project_key USING row_data->>TG_ARGV[2];
  END IF;
  SELECT jsonb_agg(row_data->key ORDER BY ordinal)::text INTO source_key
    FROM unnest(string_to_array(TG_ARGV[3], ',')) WITH ORDINALITY AS keys(key, ordinal);

  -- A reference arriving before retirement holds a key-share lock until its
  -- ledger entry commits. A reference arriving after retirement sees the
  -- durable tombstone. Previously accepted unresolved IDs keep their behavior.
  PERFORM id FROM assets WHERE project_id=project_key AND id=ANY(new_ids)
    AND NOT id=ANY(old_ids) ORDER BY id COLLATE "C" FOR KEY SHARE;
  IF EXISTS (
    SELECT 1 FROM asset_cleanup_candidates c JOIN asset_cleanup_jobs j ON j.id=c.job_id
    WHERE j.project_id=project_key AND c.asset_id=ANY(new_ids)
      AND NOT c.asset_id=ANY(old_ids) AND c.retired_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Referenced Asset was retired' USING ERRCODE='23514', CONSTRAINT='asset_reference_available';
  END IF;

  DELETE FROM asset_content_references
    WHERE project_id=project_key AND source_kind=TG_TABLE_NAME AND source_id=source_key
      AND asset_id=ANY(old_ids) AND NOT asset_id=ANY(new_ids);
  INSERT INTO asset_content_references(project_id,asset_id,source_kind,source_id)
    SELECT project_key, id, TG_TABLE_NAME, source_key
    FROM unnest(new_ids) AS id WHERE NOT id=ANY(old_ids);
  RETURN NULL;
END $_$;


-- Name: faq_archive_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.faq_archive_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE f core_id; loc core_locale; st core_editorial_state; faq_trashed boolean; var_trashed boolean;
/* Core trigger body */ BEGIN
  f := coalesce(to_jsonb(NEW)->>'faq_id', to_jsonb(NEW)->>'id');
  IF EXISTS (
    SELECT 1 FROM public.faqs JOIN public.projects ON projects.id = faqs.project_id
     WHERE faqs.id = f AND projects.lifecycle = 'archived'
  ) THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ';
  END IF;
  IF TG_TABLE_NAME = 'faqs' THEN
    RETURN NEW;
  END IF;
  loc := NEW.locale;
  SELECT editorial_state, (deleted_at IS NOT NULL) INTO st, var_trashed
    FROM public.faq_variants WHERE faq_id = f AND locale = loc;
  SELECT (deleted_at IS NOT NULL) INTO faq_trashed FROM public.faqs WHERE id = f;
  IF TG_TABLE_NAME IN ('faq_working_copies', 'faq_revisions') THEN
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND (coalesce(faq_trashed, false) OR coalesce(var_trashed, false)) THEN
      RETURN NEW;
    END IF;
    IF coalesce(faq_trashed, false) OR coalesce(var_trashed, false) THEN
      RAISE EXCEPTION 'Trashed FAQ Locale is frozen';
    END IF;
  END IF;
  IF st = 'archived' THEN
    IF TG_TABLE_NAME = 'faq_variants' AND TG_OP = 'UPDATE' THEN
      IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
         AND NEW.editorial_state = OLD.editorial_state
         AND NEW.review_revision IS NOT DISTINCT FROM OLD.review_revision
         AND NEW.approved_revision IS NOT DISTINCT FROM OLD.approved_revision THEN
        RETURN NEW;
      END IF;
      IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
         AND NEW.editorial_state = 'draft'
         AND NEW.review_revision IS NULL
         AND NEW.approved_revision IS NULL THEN
        RETURN NEW;
      END IF;
      IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
         AND (OLD.deleted_at IS NOT NULL OR coalesce(faq_trashed, false)) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'Archived FAQ Locale is frozen';
  END IF;
  RETURN NEW;
END $$;


-- Name: faq_category_assignment_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.faq_category_assignment_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE f core_id; c core_id; fp core_id; cp core_id; cs text;
/* Core trigger body */ BEGIN
/* Core trigger body */ 
  f := coalesce(NEW.faq_id, OLD.faq_id);
  c := coalesce(NEW.category_id, OLD.category_id);
  SELECT project_id INTO fp FROM faqs WHERE id = f;
  IF fp IS NULL THEN RAISE EXCEPTION 'missing FAQ identity'; END IF;
  SELECT project_id, lifecycle INTO cp, cs FROM faq_categories WHERE id = c;
  IF cp IS NULL THEN RAISE EXCEPTION 'missing FAQ category'; END IF;
  IF fp <> cp THEN RAISE EXCEPTION 'FAQ category must belong to the same Project'; END IF;
  IF EXISTS (SELECT 1 FROM projects WHERE id = fp AND lifecycle = 'archived') THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ categories';
  END IF;
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    IF cs <> 'active' THEN RAISE EXCEPTION 'Archived FAQ category cannot be assigned'; END IF;
    IF NOT EXISTS (SELECT 1 FROM faq_variants WHERE faq_id = f AND editorial_state <> 'archived') THEN
      RAISE EXCEPTION 'Archived FAQ cannot be assigned categories';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;


-- Name: faq_category_identity_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.faq_category_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
/* Core trigger body */ BEGIN
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'FAQ category identity is immutable';
  END IF;
  IF OLD.lifecycle = 'archived' AND NEW.lifecycle <> 'archived' THEN
    RAISE EXCEPTION 'FAQ category archive is terminal';
  END IF;
  RETURN NEW;
END $$;


-- Name: faq_category_write_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.faq_category_write_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE p core_id; st text;
/* Core trigger body */ BEGIN
/* Core trigger body */ 
  p := coalesce(NEW.project_id, OLD.project_id);
  IF EXISTS (SELECT 1 FROM projects WHERE id = p AND lifecycle = 'archived') THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ categories';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    st := OLD.lifecycle;
    IF st = 'archived' AND NEW.lifecycle = 'archived' AND NEW IS NOT DISTINCT FROM OLD THEN
      RETURN NEW;
    END IF;
    IF st = 'archived' THEN
      RAISE EXCEPTION 'Archived FAQ category is frozen';
    END IF;
  END IF;
  RETURN NEW;
END $$;


-- Name: faq_identity_guard(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.faq_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id THEN RAISE EXCEPTION 'FAQ identity is immutable'; END IF;
 RETURN NEW;
END $$;


-- Name: immutable_editorial_decision(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.immutable_editorial_decision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.documents d
         JOIN public.document_variants v ON v.document_id = d.id
        WHERE d.id = OLD.document_id
          AND v.locale = OLD.locale
          AND (d.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;


-- Name: immutable_faq_editorial_decision(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.immutable_faq_editorial_decision() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.faqs f
         JOIN public.faq_variants v ON v.faq_id = f.id
        WHERE f.id = OLD.faq_id
          AND v.locale = OLD.locale
          AND (f.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;


-- Name: protect_project_organization(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.protect_project_organization() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Project organization is immutable';
  END IF;
  RETURN NEW;
END $$;


-- Name: rotate_document_approval_context(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.rotate_document_approval_context() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.approved_revision IS DISTINCT FROM OLD.approved_revision THEN
    UPDATE document_working_copies
      SET version = md5(random()::text || clock_timestamp()::text || version)
      WHERE document_id = NEW.document_id AND locale = NEW.locale;
    UPDATE documents
      SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id = NEW.document_id;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: rotate_document_editorial_context(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.rotate_document_editorial_context() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF ROW(NEW.editorial_state,NEW.review_revision,NEW.approved_revision)
    IS DISTINCT FROM ROW(OLD.editorial_state,OLD.review_revision,OLD.approved_revision) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE documents SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id=NEW.document_id;
  END IF;
  RETURN NEW;
END; $$;


-- Name: rotate_faq_approval_context(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.rotate_faq_approval_context() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.approved_revision IS DISTINCT FROM OLD.approved_revision THEN
    UPDATE faq_working_copies
      SET version = md5(random()::text || clock_timestamp()::text || version)
      WHERE faq_id = NEW.faq_id AND locale = NEW.locale;
    UPDATE faqs
      SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id = NEW.faq_id;
  END IF;
  RETURN NEW;
END;
$$;


-- Name: rotate_faq_editorial_context(); Type: FUNCTION; Schema: public; Owner: -

CREATE FUNCTION public.rotate_faq_editorial_context() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF ROW(NEW.editorial_state,NEW.review_revision,NEW.approved_revision)
    IS DISTINCT FROM ROW(OLD.editorial_state,OLD.review_revision,OLD.approved_revision) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE faqs SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id=NEW.faq_id;
  END IF;
  RETURN NEW;
END; $$;




-- Name: ai_chunk_embedding_cache; Type: TABLE; Schema: public; Owner: -

SET LOCAL check_function_bodies = true;

CREATE TABLE public.ai_chunk_embedding_cache (
    organization_id public.core_id NOT NULL,
    embedding_model_key text NOT NULL,
    content_hash text NOT NULL,
    dimensions integer NOT NULL,
    vector real[] NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    last_used_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ai_chunk_embedding_cache_check CHECK ((cardinality(vector) = dimensions)),
    CONSTRAINT ai_chunk_embedding_cache_content_hash_check CHECK ((content_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ai_chunk_embedding_cache_dimensions_check CHECK (((dimensions >= 1) AND (dimensions <= 32768))),
    CONSTRAINT ai_chunk_embedding_cache_embedding_model_key_check CHECK (((char_length(btrim(embedding_model_key)) >= 1) AND (char_length(btrim(embedding_model_key)) <= 256)))
);


-- Name: ai_chunk_projection_inbox; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.ai_chunk_projection_inbox (
    consumer text NOT NULL,
    event_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ai_chunk_projection_inbox_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT ai_chunk_projection_inbox_consumer_check CHECK (((char_length(btrim(consumer)) >= 1) AND (char_length(btrim(consumer)) <= 128))),
    CONSTRAINT ai_chunk_projection_inbox_last_error_check CHECK (((last_error IS NULL) OR (char_length(last_error) <= 2000)))
);


-- Name: ai_jobs; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.ai_jobs (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id,
    created_by_user_id public.core_id,
    job_type text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    target_kind text NOT NULL,
    target_id public.core_id NOT NULL,
    input_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    result_payload jsonb,
    applied_at timestamp with time zone,
    progress_current integer DEFAULT 0 NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    error_code text,
    error_message text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ai_jobs_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT ai_jobs_error_code_check CHECK (((error_code IS NULL) OR ((char_length(btrim(error_code)) >= 1) AND (char_length(btrim(error_code)) <= 64)))),
    CONSTRAINT ai_jobs_error_message_check CHECK (((error_message IS NULL) OR (char_length(error_message) <= 1000))),
    CONSTRAINT ai_jobs_input_payload_check CHECK ((jsonb_typeof(input_payload) = 'object'::text)),
    CONSTRAINT ai_jobs_job_type_check CHECK ((job_type = ANY (ARRAY['translate_variant'::text, 'generate_faq_drafts'::text, 'generate_api_guide'::text, 'generate_asset_alt_text'::text]))),
    CONSTRAINT ai_jobs_max_attempts_check CHECK ((max_attempts >= 1)),
    CONSTRAINT ai_jobs_progress_current_check CHECK ((progress_current >= 0)),
    CONSTRAINT ai_jobs_progress_total_check CHECK ((progress_total >= 0)),
    CONSTRAINT ai_jobs_result_payload_check CHECK (((result_payload IS NULL) OR (jsonb_typeof(result_payload) = 'object'::text))),
    CONSTRAINT ai_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT ai_jobs_target_kind_check CHECK (((char_length(btrim(target_kind)) >= 1) AND (char_length(btrim(target_kind)) <= 64)))
);


-- Name: ai_usage_events; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.ai_usage_events (
    id bigint NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id,
    site_id public.core_id,
    actor_user_id public.core_id,
    session_hash text,
    feature text NOT NULL,
    model text NOT NULL,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    latency_ms integer DEFAULT 0 NOT NULL,
    status text NOT NULL,
    error_code text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ai_usage_events_completion_tokens_check CHECK ((completion_tokens >= 0)),
    CONSTRAINT ai_usage_events_error_code_check CHECK (((error_code IS NULL) OR ((char_length(btrim(error_code)) >= 1) AND (char_length(btrim(error_code)) <= 64)))),
    CONSTRAINT ai_usage_events_feature_check CHECK (((char_length(btrim(feature)) >= 1) AND (char_length(btrim(feature)) <= 64))),
    CONSTRAINT ai_usage_events_latency_ms_check CHECK ((latency_ms >= 0)),
    CONSTRAINT ai_usage_events_model_check CHECK (((char_length(btrim(model)) >= 1) AND (char_length(btrim(model)) <= 200))),
    CONSTRAINT ai_usage_events_prompt_tokens_check CHECK ((prompt_tokens >= 0)),
    CONSTRAINT ai_usage_events_session_hash_check CHECK (((session_hash IS NULL) OR (session_hash ~ '^[0-9a-f]{32,64}$'::text))),
    CONSTRAINT ai_usage_events_status_check CHECK ((status = ANY (ARRAY['succeeded'::text, 'failed'::text, 'rate_limited'::text, 'cancelled'::text])))
);


-- Name: ai_usage_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -

CREATE SEQUENCE public.ai_usage_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


-- Name: ai_usage_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -

ALTER SEQUENCE public.ai_usage_events_id_seq OWNED BY public.ai_usage_events.id;


-- Name: analytics_daily_feedback; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_daily_feedback (
    day date NOT NULL,
    site_id public.core_id NOT NULL,
    route text NOT NULL,
    helpful_votes bigint NOT NULL,
    total_votes bigint NOT NULL,
    CONSTRAINT analytics_daily_feedback_check CHECK ((total_votes >= helpful_votes)),
    CONSTRAINT analytics_daily_feedback_helpful_votes_check CHECK ((helpful_votes >= 0)),
    CONSTRAINT analytics_daily_feedback_route_check CHECK ((((char_length(route) >= 1) AND (char_length(route) <= 512)) AND (route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'::text)))
);


-- Name: analytics_daily_page_views; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_daily_page_views (
    day date NOT NULL,
    site_id public.core_id NOT NULL,
    route text NOT NULL,
    page_views bigint NOT NULL,
    CONSTRAINT analytics_daily_page_views_page_views_check CHECK ((page_views >= 0)),
    CONSTRAINT analytics_daily_page_views_route_check CHECK ((((char_length(route) >= 1) AND (char_length(route) <= 512)) AND (route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'::text)))
);


-- Name: analytics_daily_searches; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_daily_searches (
    id bigint NOT NULL,
    day date NOT NULL,
    surface text NOT NULL,
    project_id public.core_id,
    site_id public.core_id,
    publication_id public.core_id,
    searches bigint NOT NULL,
    zero_results bigint NOT NULL,
    CONSTRAINT analytics_daily_searches_check CHECK (((zero_results >= 0) AND (zero_results <= searches))),
    CONSTRAINT analytics_daily_searches_searches_check CHECK ((searches >= 0)),
    CONSTRAINT analytics_daily_searches_surface_check CHECK ((surface = ANY (ARRAY['admin'::text, 'reader'::text]))),
    CONSTRAINT analytics_daily_searches_surface_isolation CHECK ((((surface = 'admin'::text) AND (project_id IS NOT NULL) AND (site_id IS NULL) AND (publication_id IS NULL)) OR ((surface = 'reader'::text) AND (project_id IS NULL) AND (site_id IS NOT NULL) AND (publication_id IS NOT NULL))))
);


-- Name: analytics_daily_searches_id_seq; Type: SEQUENCE; Schema: public; Owner: -

CREATE SEQUENCE public.analytics_daily_searches_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


-- Name: analytics_daily_searches_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -

ALTER SEQUENCE public.analytics_daily_searches_id_seq OWNED BY public.analytics_daily_searches.id;


-- Name: analytics_daily_visitors; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_daily_visitors (
    day date NOT NULL,
    site_id public.core_id NOT NULL,
    unique_visitors bigint NOT NULL,
    CONSTRAINT analytics_daily_visitors_unique_visitors_check CHECK ((unique_visitors >= 0))
);


-- Name: analytics_feedback_votes; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_feedback_votes (
    id bigint NOT NULL,
    site_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    route text NOT NULL,
    visitor_day_key text NOT NULL,
    helpful boolean NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT analytics_feedback_votes_route_check CHECK ((((char_length(route) >= 1) AND (char_length(route) <= 512)) AND (route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'::text))),
    CONSTRAINT analytics_feedback_votes_visitor_day_key_check CHECK ((visitor_day_key ~ '^[0-9a-f]{32}$'::text))
);


-- Name: analytics_feedback_votes_id_seq; Type: SEQUENCE; Schema: public; Owner: -

CREATE SEQUENCE public.analytics_feedback_votes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


-- Name: analytics_feedback_votes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -

ALTER SEQUENCE public.analytics_feedback_votes_id_seq OWNED BY public.analytics_feedback_votes.id;


-- Name: analytics_page_views; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.analytics_page_views (
    id bigint NOT NULL,
    site_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    route text NOT NULL,
    visitor_day_key text NOT NULL,
    occurred_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT analytics_page_views_route_check CHECK ((((char_length(route) >= 1) AND (char_length(route) <= 512)) AND (route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'::text))),
    CONSTRAINT analytics_page_views_visitor_day_key_check CHECK ((visitor_day_key ~ '^[0-9a-f]{32}$'::text))
);


-- Name: analytics_page_views_id_seq; Type: SEQUENCE; Schema: public; Owner: -

CREATE SEQUENCE public.analytics_page_views_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


-- Name: analytics_page_views_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -

ALTER SEQUENCE public.analytics_page_views_id_seq OWNED BY public.analytics_page_views.id;


-- Name: api_definition_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.api_definition_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    api_definition_scope text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT api_definition_list_snapshots_api_definition_scope_check CHECK ((length(api_definition_scope) > 0)),
    CONSTRAINT api_definition_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT api_definition_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT api_definition_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: api_definition_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.api_definition_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    scope text NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    response_status integer NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: api_definition_revision_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.api_definition_revision_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    api_definition_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT api_definition_revision_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT api_definition_revision_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT api_definition_revision_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: api_definition_revisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.api_definition_revisions (
    api_definition_id public.core_id NOT NULL,
    revision_no public.core_revision NOT NULL,
    api_version text NOT NULL,
    openapi_version text NOT NULL,
    source_format text NOT NULL,
    document text NOT NULL,
    byte_size integer NOT NULL,
    sha256 text NOT NULL,
    stats jsonb NOT NULL,
    validation jsonb NOT NULL,
    imported_by public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT api_definition_revisions_api_version_check CHECK (((length(btrim(api_version)) >= 1) AND (length(btrim(api_version)) <= 128))),
    CONSTRAINT api_definition_revisions_byte_size_check CHECK (((byte_size >= 1) AND (byte_size <= 8388608))),
    CONSTRAINT api_definition_revisions_check CHECK ((byte_size = octet_length(document))),
    CONSTRAINT api_definition_revisions_document_check CHECK (((octet_length(document) >= 1) AND (octet_length(document) <= 8388608))),
    CONSTRAINT api_definition_revisions_openapi_version_check CHECK (((length(btrim(openapi_version)) >= 1) AND (length(btrim(openapi_version)) <= 32))),
    CONSTRAINT api_definition_revisions_revision_no_check CHECK (((revision_no)::bigint >= 1)),
    CONSTRAINT api_definition_revisions_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT api_definition_revisions_source_format_check CHECK ((source_format = ANY (ARRAY['yaml'::text, 'json'::text]))),
    CONSTRAINT api_definition_revisions_stats_check CHECK ((jsonb_typeof(stats) = 'object'::text)),
    CONSTRAINT api_definition_revisions_validation_check CHECK ((jsonb_typeof(validation) = 'object'::text))
);


-- Name: api_definitions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.api_definitions (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    lifecycle text DEFAULT 'active'::text NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    owner_user_id public.core_id,
    owner_team_id public.core_id,
    deleted_at timestamp with time zone,
    deleted_by public.core_id,
    CONSTRAINT api_definitions_deleted_pair CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT api_definitions_description_check CHECK ((length(description) <= 4096)),
    CONSTRAINT api_definitions_lifecycle_check CHECK ((lifecycle = ANY (ARRAY['active'::text, 'archived'::text]))),
    CONSTRAINT api_definitions_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200))),
    CONSTRAINT api_definitions_slug_check CHECK ((slug ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'::text))
);


-- Name: asset_cleanup_candidates; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_cleanup_candidates (
    job_id public.core_id NOT NULL,
    asset_id public.core_id NOT NULL,
    name text NOT NULL,
    metadata_version public.core_token NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    retired_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT asset_cleanup_candidates_check CHECK (((retired_at IS NOT NULL) = (state = ANY (ARRAY['reclaiming'::text, 'deleted'::text, 'failed'::text])))),
    CONSTRAINT asset_cleanup_candidates_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'reclaiming'::text, 'deleted'::text, 'skipped'::text, 'failed'::text])))
);


-- Name: asset_cleanup_jobs; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_cleanup_jobs (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    started_by public.core_id NOT NULL,
    confirmed_by public.core_id,
    confirmed_at timestamp with time zone,
    state text DEFAULT 'scanning'::text NOT NULL,
    scan_after text DEFAULT ''::text NOT NULL,
    scanned_count integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT asset_cleanup_jobs_check CHECK (((confirmed_at IS NULL) = (confirmed_by IS NULL))),
    CONSTRAINT asset_cleanup_jobs_state_check CHECK ((state = ANY (ARRAY['scanning'::text, 'awaiting_confirmation'::text, 'running'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);


-- Name: asset_cleanup_objects; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_cleanup_objects (
    job_id public.core_id NOT NULL,
    asset_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    object_key text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    failed_attempts integer DEFAULT 0 NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    variant text DEFAULT 'original'::text NOT NULL,
    generation_attempt integer DEFAULT 0 NOT NULL,
    recheck_at timestamp with time zone,
    CONSTRAINT asset_cleanup_objects_attempts_check CHECK (((attempts >= 0) AND (attempts <= 3))),
    CONSTRAINT asset_cleanup_objects_check CHECK ((failed_attempts >= attempts)),
    CONSTRAINT asset_cleanup_objects_check1 CHECK ((((variant = 'original'::text) AND (generation_attempt = 0) AND (recheck_at IS NULL)) OR ((variant = ANY (ARRAY['thumbnail'::text, 'large'::text])) AND ((generation_attempt >= 1) AND (generation_attempt <= 3)))))
);


-- Name: asset_cleanup_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_cleanup_requests (
    project_id public.core_id NOT NULL,
    principal_id public.core_id NOT NULL,
    request_key text NOT NULL,
    job_id public.core_id NOT NULL
);


-- Name: asset_content_references; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_content_references (
    project_id public.core_id NOT NULL,
    asset_id public.core_id NOT NULL,
    source_kind text NOT NULL,
    source_id text NOT NULL
);


-- Name: asset_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_create_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    asset_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: asset_folder_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_folder_create_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    folder_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: asset_folders; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_folders (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT asset_folders_name_check CHECK (((name <> ''::text) AND (length(name) <= 120) AND (name = btrim(name))))
);


-- Name: asset_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT asset_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT asset_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT asset_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: asset_move_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_move_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: asset_preview_attempts; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_preview_attempts (
    asset_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    attempt integer NOT NULL,
    thumbnail_key text NOT NULL,
    large_key text NOT NULL,
    settled boolean DEFAULT false NOT NULL,
    thumbnail jsonb,
    large jsonb,
    CONSTRAINT asset_preview_attempts_attempt_check CHECK (((attempt >= 1) AND (attempt <= 3))),
    CONSTRAINT asset_preview_attempts_check CHECK (((thumbnail IS NULL) = (large IS NULL))),
    CONSTRAINT asset_preview_attempts_check1 CHECK (((thumbnail IS NULL) OR settled)),
    CONSTRAINT asset_preview_attempts_large_check CHECK ((jsonb_typeof(large) = 'object'::text)),
    CONSTRAINT asset_preview_attempts_thumbnail_check CHECK ((jsonb_typeof(thumbnail) = 'object'::text))
);


-- Name: asset_preview_backfill; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_preview_backfill (
    singleton boolean DEFAULT true NOT NULL,
    after_asset_id text DEFAULT ''::text NOT NULL COLLATE pg_catalog."C",
    after_version bigint DEFAULT 0 NOT NULL,
    completed boolean DEFAULT false NOT NULL,
    CONSTRAINT asset_preview_backfill_singleton_check CHECK (singleton)
);


-- Name: asset_preview_jobs; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_preview_jobs (
    asset_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    inspection jsonb,
    issue text,
    attempts integer DEFAULT 0 NOT NULL,
    available_at timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
    CONSTRAINT asset_preview_jobs_attempts_check CHECK (((attempts >= 0) AND (attempts <= 3))),
    CONSTRAINT asset_preview_jobs_check CHECK (((state <> ALL (ARRAY['ready'::text, 'unavailable'::text])) OR (inspection IS NOT NULL))),
    CONSTRAINT asset_preview_jobs_inspection_check CHECK ((jsonb_typeof(inspection) = 'object'::text)),
    CONSTRAINT asset_preview_jobs_issue_check CHECK ((issue = ANY (ARRAY['unsupportedSvg'::text, 'budgetExceeded'::text, 'generationFailed'::text, 'storageUnavailable'::text, 'sourceIntegrity'::text, 'interrupted'::text]))),
    CONSTRAINT asset_preview_jobs_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'retrying'::text, 'ready'::text, 'unavailable'::text, 'failed'::text])))
);


-- Name: asset_query_cursors; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_query_cursors (
    handle public.core_token NOT NULL,
    project_id public.core_id NOT NULL,
    principal_id public.core_id NOT NULL,
    permission_generation bigint NOT NULL,
    query_fingerprint text NOT NULL,
    sort_value text NOT NULL,
    asset_id public.core_id NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT asset_query_cursors_query_fingerprint_check CHECK ((query_fingerprint ~ '^[0-9a-f]{64}$'::text))
);


-- Name: asset_version_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_version_create_requests (
    principal_id public.core_id NOT NULL,
    asset_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    version public.core_revision NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: asset_version_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_version_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    asset_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT asset_version_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT asset_version_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT asset_version_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: asset_versions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.asset_versions (
    asset_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    object_key text NOT NULL,
    media_type text NOT NULL,
    byte_size bigint NOT NULL,
    sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT asset_versions_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT asset_versions_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);


-- Name: assets; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.assets (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    default_alt_text text DEFAULT ''::text NOT NULL,
    metadata_version public.core_token DEFAULT 'migrated'::text NOT NULL,
    folder_id public.core_id
);


-- Name: auth_login_selections; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.auth_login_selections (
    token_hash text NOT NULL,
    user_id public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    CONSTRAINT auth_login_selections_check CHECK ((expires_at > created_at)),
    CONSTRAINT auth_login_selections_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);


-- Name: auth_login_throttles; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.auth_login_throttles (
    identifier_hash text NOT NULL,
    failed_count integer NOT NULL,
    window_started_at timestamp with time zone NOT NULL,
    locked_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT auth_login_throttles_failed_count_check CHECK ((failed_count >= 0)),
    CONSTRAINT auth_login_throttles_identifier_hash_check CHECK ((identifier_hash ~ '^[0-9a-f]{64}$'::text))
);


-- Name: auth_sessions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.auth_sessions (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    provider_id public.core_id,
    token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    auth_method text DEFAULT 'oidc'::text NOT NULL,
    CONSTRAINT auth_sessions_check CHECK ((expires_at > created_at)),
    CONSTRAINT auth_sessions_method_check CHECK ((auth_method = ANY (ARRAY['oidc'::text, 'password'::text]))),
    CONSTRAINT auth_sessions_provider_method_check CHECK ((((auth_method = 'oidc'::text) AND (provider_id IS NOT NULL)) OR ((auth_method = 'password'::text) AND (provider_id IS NULL)))),
    CONSTRAINT auth_sessions_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);


-- Name: core_change_audit; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.core_change_audit (
    event_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    actor_id public.core_id NOT NULL,
    operation text NOT NULL,
    mutation_id text NOT NULL,
    occurred_at timestamp with time zone NOT NULL
);


-- Name: document_annotation_comments; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_annotation_comments (
    id public.core_id NOT NULL,
    thread_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    author_user_id public.core_id,
    is_root boolean DEFAULT false NOT NULL,
    body text NOT NULL,
    edited_at timestamp with time zone,
    metadata_version public.core_token DEFAULT 'v1'::text NOT NULL,
    idempotency_principal_id public.core_id,
    idempotency_key text,
    idempotency_fingerprint text,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_annotation_comments_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 4000))),
    CONSTRAINT document_annotation_comments_idempotency_pair_check CHECK ((((idempotency_key IS NULL) AND (idempotency_principal_id IS NULL) AND (idempotency_fingerprint IS NULL)) OR ((idempotency_key IS NOT NULL) AND (idempotency_principal_id IS NOT NULL) AND (idempotency_fingerprint IS NOT NULL) AND ((char_length(btrim(idempotency_key)) >= 1) AND (char_length(btrim(idempotency_key)) <= 128)))))
);


-- Name: document_annotation_mentions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_annotation_mentions (
    comment_id public.core_id NOT NULL,
    thread_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    mentioned_user_id public.core_id NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: document_annotation_threads; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_annotation_threads (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_by_user_id public.core_id,
    resolved_by_user_id public.core_id,
    resolved_at timestamp with time zone,
    anchor_kind text NOT NULL,
    anchor_payload jsonb NOT NULL,
    anchor_context jsonb DEFAULT '{}'::jsonb NOT NULL,
    comment_count integer DEFAULT 0 NOT NULL,
    last_activity_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token DEFAULT 'v1'::text NOT NULL,
    idempotency_principal_id public.core_id,
    idempotency_key text,
    idempotency_fingerprint text,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_annotation_threads_anchor_context_check CHECK ((jsonb_typeof(anchor_context) = 'object'::text)),
    CONSTRAINT document_annotation_threads_anchor_kind_check CHECK ((anchor_kind = ANY (ARRAY['text_range'::text, 'block'::text]))),
    CONSTRAINT document_annotation_threads_anchor_payload_check CHECK ((jsonb_typeof(anchor_payload) = 'object'::text)),
    CONSTRAINT document_annotation_threads_comment_count_check CHECK ((comment_count >= 0)),
    CONSTRAINT document_annotation_threads_idempotency_pair_check CHECK ((((idempotency_key IS NULL) AND (idempotency_principal_id IS NULL) AND (idempotency_fingerprint IS NULL)) OR ((idempotency_key IS NOT NULL) AND (idempotency_principal_id IS NOT NULL) AND (idempotency_fingerprint IS NOT NULL) AND ((char_length(btrim(idempotency_key)) >= 1) AND (char_length(btrim(idempotency_key)) <= 128))))),
    CONSTRAINT document_annotation_threads_resolved_state_check CHECK ((((status = 'open'::text) AND (resolved_at IS NULL) AND (resolved_by_user_id IS NULL)) OR ((status = 'resolved'::text) AND (resolved_at IS NOT NULL)))),
    CONSTRAINT document_annotation_threads_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text])))
);


-- Name: document_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_create_requests (
    principal_id public.core_id NOT NULL,
    space_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    document_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: document_duplicate_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_duplicate_requests (
    principal_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    created_document_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: document_editorial_decisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_editorial_decisions (
    id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    sequence_no public.core_revision NOT NULL,
    action text NOT NULL,
    revision_no public.core_revision,
    actor_id public.core_id NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_editorial_decisions_action_check CHECK ((action = ANY (ARRAY['submit'::text, 'approve'::text, 'return'::text, 'archive'::text]))),
    CONSTRAINT document_editorial_decisions_check CHECK (((action = 'archive'::text) = (revision_no IS NULL))),
    CONSTRAINT document_editorial_decisions_check1 CHECK (((action <> 'return'::text) OR ((reason IS NOT NULL) AND (length(btrim(reason)) > 0))))
);


-- Name: document_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    scope text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT document_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT document_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT document_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: document_revisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_revisions (
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    revision_no public.core_revision NOT NULL,
    source_working_copy_version public.core_token NOT NULL,
    title text NOT NULL,
    audience public.core_audience NOT NULL,
    body jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_revisions_body_check CHECK ((jsonb_typeof(body) = 'object'::text))
);


-- Name: document_role_grants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_role_grants (
    document_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    role public.core_role NOT NULL
);


-- Name: document_transfer_jobs; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_transfer_jobs (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    space_id public.core_id,
    created_by_user_id public.core_id,
    direction text NOT NULL,
    job_type text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    input_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    preview_payload jsonb,
    result_payload jsonb,
    artifact_storage_key text,
    artifact_media_type text,
    artifact_filename text,
    artifact_size_bytes bigint,
    artifact_sha256 text,
    expires_at timestamp with time zone NOT NULL,
    progress_current integer DEFAULT 0 NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    error_code text,
    error_message text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_transfer_jobs_artifact_shape_check CHECK ((((artifact_storage_key IS NULL) AND (artifact_media_type IS NULL) AND (artifact_filename IS NULL) AND (artifact_size_bytes IS NULL) AND (artifact_sha256 IS NULL)) OR ((artifact_storage_key IS NOT NULL) AND (artifact_media_type IS NOT NULL) AND (artifact_filename IS NOT NULL) AND (artifact_size_bytes IS NOT NULL) AND (artifact_sha256 IS NOT NULL) AND ((char_length(btrim(artifact_storage_key)) >= 1) AND (char_length(btrim(artifact_storage_key)) <= 1024)) AND (artifact_media_type ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$'::text) AND (char_length(artifact_media_type) <= 255) AND ((char_length(btrim(artifact_filename)) >= 1) AND (char_length(btrim(artifact_filename)) <= 255)) AND (artifact_size_bytes >= 0) AND (artifact_sha256 ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT document_transfer_jobs_attempts_check CHECK (((attempts >= 0) AND (max_attempts >= 1))),
    CONSTRAINT document_transfer_jobs_direction_check CHECK ((direction = ANY (ARRAY['export'::text, 'import'::text]))),
    CONSTRAINT document_transfer_jobs_direction_status_check CHECK (((status <> 'pending_confirm'::text) OR (direction = 'import'::text))),
    CONSTRAINT document_transfer_jobs_direction_type_check CHECK ((((direction = 'export'::text) AND (job_type = ANY (ARRAY['export_document_pdf'::text, 'export_space_pdf'::text, 'export_space_docx_zip'::text, 'export_space_markdown_zip'::text, 'export_space_epub'::text]))) OR ((direction = 'import'::text) AND (job_type = 'import_markdown_zip'::text)))),
    CONSTRAINT document_transfer_jobs_error_code_check CHECK (((error_code IS NULL) OR ((char_length(btrim(error_code)) >= 1) AND (char_length(btrim(error_code)) <= 64)))),
    CONSTRAINT document_transfer_jobs_error_message_check CHECK (((error_message IS NULL) OR (char_length(error_message) <= 1000))),
    CONSTRAINT document_transfer_jobs_expired_artifact_check CHECK (((status <> 'expired'::text) OR (artifact_storage_key IS NOT NULL))),
    CONSTRAINT document_transfer_jobs_expiry_check CHECK ((expires_at > created_at)),
    CONSTRAINT document_transfer_jobs_input_payload_check CHECK ((jsonb_typeof(input_payload) = 'object'::text)),
    CONSTRAINT document_transfer_jobs_job_type_check CHECK ((job_type = ANY (ARRAY['export_document_pdf'::text, 'export_space_pdf'::text, 'export_space_docx_zip'::text, 'export_space_markdown_zip'::text, 'export_space_epub'::text, 'import_markdown_zip'::text]))),
    CONSTRAINT document_transfer_jobs_preview_payload_check CHECK (((preview_payload IS NULL) OR (jsonb_typeof(preview_payload) = 'object'::text))),
    CONSTRAINT document_transfer_jobs_progress_check CHECK (((progress_current >= 0) AND (progress_total >= 0))),
    CONSTRAINT document_transfer_jobs_result_payload_check CHECK (((result_payload IS NULL) OR (jsonb_typeof(result_payload) = 'object'::text))),
    CONSTRAINT document_transfer_jobs_status_check CHECK ((status = ANY (ARRAY['pending_confirm'::text, 'queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT document_transfer_jobs_succeeded_artifact_check CHECK (((status <> 'succeeded'::text) OR (direction <> 'export'::text) OR (artifact_storage_key IS NOT NULL)))
);


-- Name: document_variant_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_variant_create_requests (
    principal_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    locale public.core_locale NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: document_variants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_variants (
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    editorial_state public.core_editorial_state DEFAULT 'draft'::public.core_editorial_state NOT NULL,
    approved_revision public.core_revision,
    review_revision public.core_revision,
    editorial_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by public.core_id,
    CONSTRAINT document_variants_approved_state_target CHECK (((editorial_state <> 'approved'::public.core_editorial_state) OR (approved_revision IS NOT NULL))),
    CONSTRAINT document_variants_deleted_pair CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT document_variants_review_state_target CHECK (((editorial_state <> 'in_review'::public.core_editorial_state) OR (review_revision IS NOT NULL)))
);


-- Name: document_working_copies; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.document_working_copies (
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    version public.core_token NOT NULL,
    title text NOT NULL,
    audience public.core_audience NOT NULL,
    body jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_working_copies_body_check CHECK ((jsonb_typeof(body) = 'object'::text))
);


-- Name: documents; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.documents (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    space_id public.core_id NOT NULL,
    owner_user_id public.core_id,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    permission_mode text DEFAULT 'inherit'::text NOT NULL,
    review_date date,
    expiration_date date,
    slug text,
    deleted_at timestamp with time zone,
    deleted_by public.core_id,
    deleted_from_parent_node_id public.core_id,
    CONSTRAINT documents_deleted_pair CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT documents_deleted_parent_check CHECK (((deleted_at IS NOT NULL) OR (deleted_from_parent_node_id IS NULL))),
    CONSTRAINT documents_permission_mode_check CHECK ((permission_mode = ANY (ARRAY['inherit'::text, 'custom'::text]))),
    CONSTRAINT documents_slug_shape CHECK ((((length(slug) >= 1) AND (length(slug) <= 64)) AND ((slug COLLATE "C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)))
);


-- Name: faq_categories; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_categories (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    lifecycle text DEFAULT 'active'::text NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    archived_at timestamp with time zone,
    CONSTRAINT faq_categories_check CHECK (((lifecycle = 'archived'::text) = (archived_at IS NOT NULL))),
    CONSTRAINT faq_categories_lifecycle_check CHECK ((lifecycle = ANY (ARRAY['active'::text, 'archived'::text]))),
    CONSTRAINT faq_categories_name_check CHECK (((name = btrim(name)) AND ((length(name) >= 1) AND (length(name) <= 200)))),
    CONSTRAINT faq_categories_sort_order_check CHECK ((sort_order >= 0))
);


-- Name: faq_category_assignments; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_category_assignments (
    faq_id public.core_id NOT NULL,
    category_id public.core_id NOT NULL,
    assigned_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: faq_editorial_decisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_editorial_decisions (
    id public.core_id NOT NULL,
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    sequence_no public.core_revision NOT NULL,
    action text NOT NULL,
    revision_no public.core_revision,
    actor_id public.core_id NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT faq_editorial_decisions_action_check CHECK ((action = ANY (ARRAY['submit'::text, 'approve'::text, 'return'::text, 'archive'::text]))),
    CONSTRAINT faq_editorial_decisions_check CHECK (((action = 'archive'::text) = (revision_no IS NULL))),
    CONSTRAINT faq_editorial_decisions_check1 CHECK (((action <> 'return'::text) OR ((reason IS NOT NULL) AND (length(btrim(reason)) > 0))))
);


-- Name: faq_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    scope text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    kind text NOT NULL,
    filter_key text DEFAULT ''::text NOT NULL,
    CONSTRAINT snippet_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT snippet_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT snippet_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: faq_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_requests (
    principal_id public.core_id NOT NULL,
    scope text NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    response_status integer NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: faq_revision_action_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_revision_action_requests (
    principal_id public.core_id NOT NULL,
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT faq_revision_action_requests_operation_check CHECK ((operation = ANY (ARRAY['revision-create'::text, 'editorial-action'::text])))
);


-- Name: faq_revision_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_revision_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    revision_filter text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT faq_revision_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT faq_revision_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT faq_revision_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: faq_revisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_revisions (
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    revision_no public.core_revision NOT NULL,
    source_working_copy_version public.core_token NOT NULL,
    question text NOT NULL,
    audience public.core_audience NOT NULL,
    answer jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT faq_revisions_answer_check CHECK ((jsonb_typeof(answer) = 'object'::text))
);


-- Name: faq_variants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_variants (
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    editorial_state public.core_editorial_state DEFAULT 'draft'::public.core_editorial_state NOT NULL,
    approved_revision public.core_revision,
    review_revision public.core_revision,
    editorial_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by public.core_id,
    CONSTRAINT faq_variants_approved_state_target CHECK (((editorial_state <> 'approved'::public.core_editorial_state) OR (approved_revision IS NOT NULL))),
    CONSTRAINT faq_variants_deleted_pair CHECK (((deleted_at IS NULL) = (deleted_by IS NULL))),
    CONSTRAINT faq_variants_review_state_target CHECK (((editorial_state <> 'in_review'::public.core_editorial_state) OR (review_revision IS NOT NULL)))
);


-- Name: faq_working_copies; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faq_working_copies (
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    version public.core_token NOT NULL,
    question text NOT NULL,
    audience public.core_audience NOT NULL,
    answer jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT faq_working_copies_answer_check CHECK ((jsonb_typeof(answer) = 'object'::text))
);


-- Name: faqs; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.faqs (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    organization_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by public.core_id,
    CONSTRAINT faqs_deleted_pair CHECK (((deleted_at IS NULL) = (deleted_by IS NULL)))
);


-- Name: identity_credentials; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.identity_credentials (
    token_hash text NOT NULL,
    user_id public.core_id NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    id public.core_id NOT NULL,
    organization_id public.core_id,
    name text,
    token_prefix text,
    created_by public.core_id,
    CONSTRAINT identity_credentials_name_check CHECK (((name IS NULL) OR ((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))),
    CONSTRAINT identity_credentials_org_metadata_check CHECK ((((organization_id IS NULL) AND (name IS NULL) AND (token_prefix IS NULL) AND (created_by IS NULL)) OR ((organization_id IS NOT NULL) AND (name IS NOT NULL) AND (token_prefix IS NOT NULL) AND (created_by IS NOT NULL)))),
    CONSTRAINT identity_credentials_prefix_check CHECK (((token_prefix IS NULL) OR (token_prefix ~ '^[A-Za-z0-9_-]{6,16}$'::text))),
    CONSTRAINT identity_credentials_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);


-- Name: identity_provider_accounts; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.identity_provider_accounts (
    provider_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    subject text NOT NULL,
    linked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT identity_provider_accounts_subject_check CHECK (((length(btrim(subject)) >= 1) AND (length(btrim(subject)) <= 255)))
);


-- Name: mermaid_render_cache; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.mermaid_render_cache (
    project_id public.core_id NOT NULL,
    code_sha256 text NOT NULL,
    renderer_version smallint DEFAULT 1 NOT NULL,
    object_key text NOT NULL,
    media_type text DEFAULT 'image/png'::text NOT NULL,
    byte_size bigint NOT NULL,
    width_px integer NOT NULL,
    height_px integer NOT NULL,
    image_sha256 text NOT NULL,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT mermaid_render_cache_byte_size_check CHECK (((byte_size > 0) AND (byte_size <= 8388608))),
    CONSTRAINT mermaid_render_cache_code_sha256_check CHECK ((code_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT mermaid_render_cache_dimensions_check CHECK (((width_px > 0) AND (width_px <= 16384) AND (height_px > 0) AND (height_px <= 16384))),
    CONSTRAINT mermaid_render_cache_image_sha256_check CHECK ((image_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT mermaid_render_cache_media_type_check CHECK ((media_type = 'image/png'::text)),
    CONSTRAINT mermaid_render_cache_object_key_check CHECK (((char_length(btrim(object_key)) >= 1) AND (char_length(btrim(object_key)) <= 1024))),
    CONSTRAINT mermaid_render_cache_renderer_version_check CHECK ((renderer_version >= 1))
);


-- Name: oidc_login_states; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.oidc_login_states (
    state_hash text NOT NULL,
    organization_id public.core_id NOT NULL,
    provider_id public.core_id NOT NULL,
    nonce_hash text NOT NULL,
    pkce_verifier_encrypted text NOT NULL,
    return_to text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    CONSTRAINT oidc_login_states_check CHECK ((expires_at > created_at)),
    CONSTRAINT oidc_login_states_nonce_hash_check CHECK ((nonce_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT oidc_login_states_pkce_verifier_encrypted_check CHECK ((pkce_verifier_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'::text)),
    CONSTRAINT oidc_login_states_return_to_check CHECK (public.core_absolute_http_url(return_to)),
    CONSTRAINT oidc_login_states_state_hash_check CHECK ((state_hash ~ '^[0-9a-f]{64}$'::text))
);


-- Name: organization_ai_settings; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organization_ai_settings (
    organization_id public.core_id NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    chat_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    chat_api_key_encrypted bytea,
    embedding_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    embedding_api_key_encrypted bytea,
    vision_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    vision_api_key_encrypted bytea,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT organization_ai_settings_chat_api_key_encrypted_check CHECK (((chat_api_key_encrypted IS NULL) OR (octet_length(chat_api_key_encrypted) > 0))),
    CONSTRAINT organization_ai_settings_embedding_api_key_encrypted_check CHECK (((embedding_api_key_encrypted IS NULL) OR (octet_length(embedding_api_key_encrypted) > 0))),
    CONSTRAINT organization_ai_settings_vision_api_key_encrypted_check CHECK (((vision_api_key_encrypted IS NULL) OR (octet_length(vision_api_key_encrypted) > 0)))
);


-- Name: organization_change_audit; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organization_change_audit (
    event_id uuid NOT NULL,
    organization_id public.core_id NOT NULL,
    actor_id public.core_id NOT NULL,
    operation text NOT NULL,
    mutation_id public.core_token NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    CONSTRAINT organization_change_audit_operation_check CHECK ((operation = ANY (ARRAY['organization-profile-update'::text, 'site-runtime-create'::text, 'site-runtime-update'::text])))
);


-- Name: organization_change_outbox; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organization_change_outbox (
    id uuid NOT NULL,
    organization_id public.core_id NOT NULL,
    payload jsonb NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    CONSTRAINT organization_change_outbox_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text))
);


-- Name: organization_identity_providers; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organization_identity_providers (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    issuer text NOT NULL,
    client_id text NOT NULL,
    client_secret_encrypted text NOT NULL,
    callback_url text NOT NULL,
    allowed_return_urls text[] NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT organization_identity_providers_allowed_return_urls_check CHECK (public.core_identity_allowed_urls_valid(allowed_return_urls)),
    CONSTRAINT organization_identity_providers_callback_url_check CHECK (((length(callback_url) >= 8) AND (length(callback_url) <= 2048))),
    CONSTRAINT organization_identity_providers_callback_url_check1 CHECK (public.core_absolute_http_url(callback_url)),
    CONSTRAINT organization_identity_providers_client_id_check CHECK (((length(btrim(client_id)) >= 1) AND (length(btrim(client_id)) <= 255))),
    CONSTRAINT organization_identity_providers_client_secret_encrypted_check CHECK ((client_secret_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'::text)),
    CONSTRAINT organization_identity_providers_issuer_check CHECK (((length(issuer) >= 8) AND (length(issuer) <= 2048))),
    CONSTRAINT organization_identity_providers_issuer_check1 CHECK (public.core_absolute_http_url(issuer))
);


-- Name: organization_memberships; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organization_memberships (
    organization_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    role public.core_role NOT NULL
);


-- Name: organizations; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.organizations (
    id public.core_id NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    permission_generation bigint DEFAULT 1 NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    metadata_version public.core_token DEFAULT 'initial'::text NOT NULL,
    CONSTRAINT organizations_description_check CHECK ((char_length(description) <= 2000))
);


-- Name: outbox_events; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.outbox_events (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    event_type text NOT NULL,
    aggregate_id public.core_id NOT NULL,
    payload jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    CONSTRAINT outbox_events_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT outbox_events_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text))
);


-- Name: project_ai_settings; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_ai_settings (
    project_id public.core_id NOT NULL,
    authoring_enabled boolean DEFAULT false NOT NULL,
    knowledge_assistant_enabled boolean DEFAULT false NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: project_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_create_requests (
    principal_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    project_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: project_governance_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_governance_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    scope text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    summary jsonb NOT NULL,
    evaluated_on date NOT NULL,
    total integer NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT project_governance_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT project_governance_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT project_governance_snapshots_page_offset_check CHECK ((page_offset >= 0)),
    CONSTRAINT project_governance_snapshots_summary_check CHECK ((jsonb_typeof(summary) = 'object'::text)),
    CONSTRAINT project_governance_snapshots_total_check CHECK ((total >= 0))
);


-- Name: project_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT project_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT project_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100)))
);


-- Name: project_memberships; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_memberships (
    project_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    role public.core_role NOT NULL
);


-- Name: project_site_pins; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_site_pins (
    project_id public.core_id NOT NULL,
    site_ids public.core_id[] DEFAULT '{}'::public.core_id[] NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT project_site_pins_site_ids_check CHECK ((cardinality(site_ids) <= 3))
);


-- Name: project_team_role_grants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.project_team_role_grants (
    project_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    team_id public.core_id NOT NULL,
    role public.core_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_team_role_grants_role_check CHECK ((role = ANY (ARRAY['administrator'::public.core_role, 'editor'::public.core_role, 'reviewer'::public.core_role, 'viewer'::public.core_role])))
);


-- Name: projects; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.projects (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    name text NOT NULL,
    lifecycle public.core_lifecycle DEFAULT 'active'::public.core_lifecycle NOT NULL,
    default_locale public.core_locale NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


-- Name: publication_activation_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_activation_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: publication_activations; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_activations (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    build_id public.core_id NOT NULL,
    previous_publication_id public.core_id,
    previous_build_id public.core_id,
    mode text NOT NULL,
    activated_by public.core_id NOT NULL,
    activated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT publication_activations_mode_check CHECK ((mode = ANY (ARRAY['explicit'::text, 'automatic'::text])))
);


-- Name: publication_api_payloads; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_api_payloads (
    publication_id public.core_id NOT NULL,
    api_definition_id public.core_id NOT NULL,
    definition_revision public.core_revision NOT NULL,
    locale public.core_locale NOT NULL,
    path text NOT NULL,
    sha256 text NOT NULL,
    media_type text NOT NULL,
    byte_size integer NOT NULL,
    content bytea NOT NULL,
    CONSTRAINT publication_api_payloads_byte_size_check CHECK (((byte_size > 0) AND (byte_size <= 16777216))),
    CONSTRAINT publication_api_payloads_definition_revision_check CHECK (((definition_revision)::bigint >= 1)),
    CONSTRAINT publication_api_payloads_media_type_check CHECK ((media_type = 'application/json'::text)),
    CONSTRAINT publication_api_payloads_path_check CHECK ((path ~ '^apis/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$'::text)),
    CONSTRAINT publication_api_payloads_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);


-- Name: publication_build_artifacts; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_build_artifacts (
    build_id public.core_id NOT NULL,
    object_key text NOT NULL,
    sha256 text NOT NULL,
    byte_size bigint NOT NULL,
    media_type text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT publication_build_artifacts_byte_size_check CHECK ((byte_size > 0)),
    CONSTRAINT publication_build_artifacts_media_type_check CHECK ((media_type = 'application/zip'::text)),
    CONSTRAINT publication_build_artifacts_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);


-- Name: publication_build_inbox; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_build_inbox (
    consumer text NOT NULL,
    event_id public.core_id NOT NULL,
    build_id public.core_id NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT publication_build_inbox_consumer_check CHECK ((consumer = 'publication-builder-v1'::text))
);


-- Name: publication_build_intents; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_build_intents (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    principal_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    auto_activate boolean NOT NULL,
    comparison_basis text NOT NULL,
    status text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT publication_build_intents_status_check CHECK ((status = ANY (ARRAY['not_requested'::text, 'pending'::text, 'activated'::text, 'warnings'::text, 'superseded'::text, 'build_failed'::text, 'unavailable'::text])))
);


-- Name: publication_build_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_build_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


-- Name: publication_build_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_build_requests (
    principal_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    build_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: publication_builds; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_builds (
    id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    created_by public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    retry_of public.core_id,
    state text DEFAULT 'queued'::text NOT NULL,
    history jsonb DEFAULT '[]'::jsonb NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    error text,
    build_no integer NOT NULL,
    CONSTRAINT publication_builds_build_no_positive CHECK ((build_no >= 1)),
    CONSTRAINT publication_builds_check CHECK (((state = 'failed'::text) = (error IS NOT NULL))),
    CONSTRAINT publication_builds_error_check CHECK ((error = ANY (ARRAY['SOURCE_ARCHIVED'::text, 'AUTHORIZATION_CHANGED'::text, 'RESOURCE_UNAVAILABLE'::text, 'RESOURCE_INTEGRITY'::text, 'SNAPSHOT_INVALID'::text, 'ARTIFACT_STORAGE'::text, 'BUILD_INTERRUPTED'::text]))),
    CONSTRAINT publication_builds_history_check CHECK ((jsonb_typeof(history) = 'array'::text)),
    CONSTRAINT publication_builds_state_check CHECK ((state = ANY (ARRAY['queued'::text, 'resolving'::text, 'validating'::text, 'building'::text, 'succeeded'::text, 'failed'::text]))),
    CONSTRAINT publication_builds_warnings_check CHECK ((jsonb_typeof(warnings) = 'array'::text))
);


-- Name: publication_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_create_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    publication_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: publication_faq_payloads; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_faq_payloads (
    publication_id public.core_id NOT NULL,
    faq_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    path text NOT NULL,
    sha256 text NOT NULL,
    media_type text NOT NULL,
    byte_size integer NOT NULL,
    content bytea NOT NULL,
    CONSTRAINT publication_faq_payloads_byte_size_check CHECK ((byte_size > 0)),
    CONSTRAINT publication_faq_payloads_media_type_check CHECK ((media_type = 'application/json'::text)),
    CONSTRAINT publication_faq_payloads_path_check CHECK ((path ~ '^faqs/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$'::text)),
    CONSTRAINT publication_faq_payloads_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);


-- Name: publication_history_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_history_list_snapshots (
    handle public.core_token NOT NULL,
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT publication_history_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT publication_history_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: publication_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


-- Name: publication_reference_diagnostics; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_reference_diagnostics (
    publication_id public.core_id NOT NULL,
    items jsonb NOT NULL,
    truncated boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT publication_reference_diagnostics_items_check CHECK ((jsonb_typeof(items) = 'array'::text))
);


-- Name: publication_rollback_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_rollback_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: publication_rollbacks; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publication_rollbacks (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    build_id public.core_id NOT NULL,
    previous_publication_id public.core_id,
    previous_build_id public.core_id,
    rolled_back_by public.core_id NOT NULL,
    rolled_back_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    policy_changed boolean NOT NULL,
    policy_confirmed boolean NOT NULL,
    reason text NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT publication_rollbacks_check CHECK (((NOT policy_changed) OR policy_confirmed)),
    CONSTRAINT publication_rollbacks_check1 CHECK (((build_id)::text <> (previous_build_id)::text)),
    CONSTRAINT publication_rollbacks_reason_check CHECK ((char_length(reason) <= 500))
);


-- Name: publications; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.publications (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    manifest jsonb NOT NULL,
    effective_theme jsonb NOT NULL,
    summary jsonb NOT NULL,
    created_by public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    metadata_version public.core_token NOT NULL,
    snapshot_no integer NOT NULL,
    CONSTRAINT publications_effective_theme_check CHECK ((jsonb_typeof(effective_theme) = 'object'::text)),
    CONSTRAINT publications_manifest_check CHECK ((jsonb_typeof(manifest) = 'object'::text)),
    CONSTRAINT publications_snapshot_no_positive CHECK ((snapshot_no >= 1)),
    CONSTRAINT publications_summary_check CHECK ((jsonb_typeof(summary) = 'object'::text))
);


-- Name: revision_action_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.revision_action_requests (
    principal_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT revision_action_requests_operation_check CHECK ((operation = ANY (ARRAY['revision-create'::text, 'editorial-action'::text])))
);


-- Name: revision_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.revision_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    revision_filter text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT revision_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT revision_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT revision_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: search_projection_inbox; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.search_projection_inbox (
    consumer text NOT NULL,
    event_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    projected_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: search_query_metrics; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.search_query_metrics (
    id bigint NOT NULL,
    surface text NOT NULL,
    project_id public.core_id,
    site_id public.core_id,
    publication_id public.core_id,
    query_text text NOT NULL,
    locale_filter public.core_locale,
    kind_filter text,
    editorial_state_filter public.core_editorial_state,
    space_filter public.core_id,
    result_total integer NOT NULL,
    zero_result boolean GENERATED ALWAYS AS ((result_total = 0)) STORED,
    occurred_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT search_query_metrics_query_text_check CHECK (((char_length(btrim(query_text)) >= 1) AND (char_length(btrim(query_text)) <= 200))),
    CONSTRAINT search_query_metrics_reader_filters CHECK (((surface = 'admin'::text) OR ((kind_filter IS NULL) AND (editorial_state_filter IS NULL) AND (space_filter IS NULL)))),
    CONSTRAINT search_query_metrics_result_total_check CHECK ((result_total >= 0)),
    CONSTRAINT search_query_metrics_surface_check CHECK ((surface = ANY (ARRAY['admin'::text, 'reader'::text]))),
    CONSTRAINT search_query_metrics_surface_isolation CHECK ((((surface = 'admin'::text) AND (project_id IS NOT NULL) AND (site_id IS NULL) AND (publication_id IS NULL)) OR ((surface = 'reader'::text) AND (project_id IS NULL) AND (site_id IS NOT NULL) AND (publication_id IS NOT NULL))))
);


-- Name: search_query_metrics_id_seq; Type: SEQUENCE; Schema: public; Owner: -

CREATE SEQUENCE public.search_query_metrics_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


-- Name: search_query_metrics_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -

ALTER SEQUENCE public.search_query_metrics_id_seq OWNED BY public.search_query_metrics.id;


-- Name: site_activation_heads; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_activation_heads (
    site_id public.core_id NOT NULL,
    build_id public.core_id NOT NULL,
    metadata_version public.core_token NOT NULL
);


-- Name: site_ai_settings; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_ai_settings (
    site_id public.core_id NOT NULL,
    hybrid_search_enabled boolean DEFAULT false NOT NULL,
    reader_qa_enabled boolean DEFAULT false NOT NULL,
    rate_limit_rpm integer DEFAULT 20 NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT site_ai_settings_rate_limit_rpm_check CHECK (((rate_limit_rpm >= 1) AND (rate_limit_rpm <= 120)))
);


-- Name: site_audience_confirmation_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_audience_confirmation_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_audience_confirmations; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_audience_confirmations (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    covered jsonb NOT NULL,
    confirmed_by public.core_id NOT NULL,
    confirmed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT site_audience_confirmations_covered_check CHECK ((jsonb_typeof(covered) = 'array'::text))
);


-- Name: site_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_create_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    site_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_deactivate_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_deactivate_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_deactivations; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_deactivations (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    publication_id public.core_id,
    build_id public.core_id,
    deactivated_by public.core_id NOT NULL,
    deactivated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    reason text NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT site_deactivations_reason_check CHECK ((char_length(reason) <= 500))
);


-- Name: site_entrypoint_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_entrypoint_create_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    entrypoint_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_entrypoints; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_entrypoints (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    host text NOT NULL,
    base_path text DEFAULT ''::text NOT NULL,
    renderer_url text,
    priority integer DEFAULT 0 NOT NULL,
    verified boolean DEFAULT false NOT NULL,
    state text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    verified_at timestamp with time zone,
    revoked_at timestamp with time zone,
    metadata_version public.core_token NOT NULL,
    runtime_id public.core_id,
    kind text DEFAULT 'custom_domain'::text NOT NULL,
    scheme text DEFAULT 'https'::text NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    verification_token public.core_token,
    released_at timestamp with time zone,
    CONSTRAINT site_entrypoints_base_path_check CHECK (((base_path = ''::text) OR (base_path ~ '^/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$'::text))),
    CONSTRAINT site_entrypoints_check CHECK ((verified = (verified_at IS NOT NULL))),
    CONSTRAINT site_entrypoints_check1 CHECK (((state = 'revoked'::text) = (revoked_at IS NOT NULL))),
    CONSTRAINT site_entrypoints_host_check CHECK (((host = lower(host)) AND ((length(host) >= 1) AND (length(host) <= 255)) AND (host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'::text) AND (host !~ '\.\.'::text))),
    CONSTRAINT site_entrypoints_kind_check CHECK ((kind = ANY (ARRAY['managed_default'::text, 'custom_domain'::text, 'external'::text]))),
    CONSTRAINT site_entrypoints_primary_active_verified CHECK (((NOT is_primary) OR ((state = 'active'::text) AND verified))),
    CONSTRAINT site_entrypoints_released_at CHECK (((state = 'released'::text) = (released_at IS NOT NULL))),
    CONSTRAINT site_entrypoints_renderer_url_check CHECK ((renderer_url ~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$'::text)),
    CONSTRAINT site_entrypoints_scheme_check CHECK ((scheme = ANY (ARRAY['http'::text, 'https'::text]))),
    CONSTRAINT site_entrypoints_state_check CHECK ((state = ANY (ARRAY['active'::text, 'revoked'::text, 'released'::text])))
);


-- Name: site_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


-- Name: site_navigation; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_navigation (
    site_id public.core_id NOT NULL,
    nodes jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_navigation_nodes_check CHECK ((jsonb_typeof(nodes) = 'array'::text))
);


-- Name: site_preview_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_preview_requests (
    principal_id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    request_key text NOT NULL,
    preview_id public.core_id NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_previews; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_previews (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    publication_id public.core_id NOT NULL,
    created_by public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    configuration_digest text NOT NULL,
    content_generation bigint NOT NULL,
    permission_generation bigint NOT NULL,
    lifecycle_context text NOT NULL,
    CONSTRAINT site_previews_configuration_digest_check CHECK ((configuration_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT site_previews_content_generation_check CHECK ((content_generation >= 0)),
    CONSTRAINT site_previews_permission_generation_check CHECK ((permission_generation >= 0))
);


-- Name: site_runtime_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_runtime_create_requests (
    principal_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    runtime_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: site_runtimes; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_runtimes (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    public_base_url text NOT NULL,
    routing_mode text DEFAULT 'path'::text NOT NULL,
    internal_url text,
    is_default boolean DEFAULT false NOT NULL,
    is_bootstrap boolean DEFAULT false NOT NULL,
    state text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    metadata_version public.core_token NOT NULL,
    CONSTRAINT site_runtimes_check CHECK ((NOT ((state = 'disabled'::text) AND is_default))),
    CONSTRAINT site_runtimes_internal_url_check CHECK (((internal_url IS NULL) OR ((internal_url ~ '^https?://[^[:space:]?#]+$'::text) AND ((char_length(internal_url) >= 1) AND (char_length(internal_url) <= 2048))))),
    CONSTRAINT site_runtimes_kind_check CHECK ((kind = ANY (ARRAY['managed_multi_site'::text, 'external_static'::text]))),
    CONSTRAINT site_runtimes_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 200))),
    CONSTRAINT site_runtimes_public_base_url_check CHECK (((public_base_url ~ '^https?://[^[:space:]?#]+$'::text) AND ((char_length(public_base_url) >= 1) AND (char_length(public_base_url) <= 2048)))),
    CONSTRAINT site_runtimes_routing_mode_check CHECK ((routing_mode = ANY (ARRAY['path'::text, 'subdomain'::text]))),
    CONSTRAINT site_runtimes_state_check CHECK ((state = ANY (ARRAY['active'::text, 'disabled'::text])))
);


-- Name: site_sources; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_sources (
    site_id public.core_id NOT NULL,
    sources jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_sources_sources_check CHECK ((jsonb_typeof(sources) = 'array'::text))
);


-- Name: site_theme; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.site_theme (
    site_id public.core_id NOT NULL,
    overrides jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    appearance jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT site_theme_overrides_check CHECK ((jsonb_typeof(overrides) = 'object'::text))
);


-- Name: sites; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.sites (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    owner_user_id public.core_id NOT NULL,
    lifecycle public.core_lifecycle DEFAULT 'active'::public.core_lifecycle NOT NULL,
    current_publication_id public.core_id,
    draft jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    serving_state text DEFAULT 'serving'::text NOT NULL,
    organization_id public.core_id NOT NULL,
    slug text NOT NULL,
    CONSTRAINT sites_draft_check CHECK ((jsonb_typeof(draft) = 'object'::text)),
    CONSTRAINT sites_serving_state_check CHECK ((serving_state = ANY (ARRAY['serving'::text, 'deactivated'::text]))),
    CONSTRAINT sites_slug_shape CHECK ((((length(slug) >= 1) AND (length(slug) <= 64)) AND ((slug COLLATE "C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)))
);


-- Name: snippet_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.snippet_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    scope text NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT snippet_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT snippet_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT snippet_list_snapshots_page_offset_check CHECK ((page_offset >= 0))
);


-- Name: snippet_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.snippet_requests (
    principal_id public.core_id NOT NULL,
    scope text NOT NULL,
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    response_status integer NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: snippet_revisions; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.snippet_revisions (
    snippet_id public.core_id NOT NULL,
    revision_no public.core_revision NOT NULL,
    locale public.core_locale NOT NULL,
    body jsonb NOT NULL,
    approved_at timestamp with time zone,
    approved_by public.core_id,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT snippet_revisions_body_check CHECK ((jsonb_typeof(body) = 'object'::text)),
    CONSTRAINT snippet_revisions_check CHECK (((approved_at IS NULL) = (approved_by IS NULL)))
);


-- Name: snippet_working_copies; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.snippet_working_copies (
    snippet_id public.core_id NOT NULL,
    locale public.core_locale NOT NULL,
    version text NOT NULL,
    body jsonb NOT NULL,
    approved_revision public.core_revision,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT snippet_working_copies_body_check CHECK ((jsonb_typeof(body) = 'object'::text))
);


-- Name: snippets; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.snippets (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    lifecycle public.core_lifecycle DEFAULT 'active'::public.core_lifecycle NOT NULL,
    metadata_version text DEFAULT 'migrated'::text NOT NULL
);


-- Name: space_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_create_requests (
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    space_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    response_metadata_version public.core_token
);


-- Name: space_folder_create_requests; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_folder_create_requests (
    principal_id public.core_id NOT NULL,
    space_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    node_id public.core_id NOT NULL,
    response_body jsonb NOT NULL,
    response_etag text NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


-- Name: space_list_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_list_snapshots (
    handle text NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    page_limit integer NOT NULL,
    permission_generation bigint NOT NULL,
    items jsonb NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT space_list_snapshots_items_check CHECK ((jsonb_typeof(items) = 'array'::text)),
    CONSTRAINT space_list_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100)))
);


-- Name: space_nodes; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_nodes (
    id public.core_id NOT NULL,
    space_id public.core_id NOT NULL,
    kind text NOT NULL,
    parent_node_id public.core_id,
    "position" integer NOT NULL,
    name text,
    slug text,
    document_id public.core_id,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT space_nodes_kind_check CHECK ((kind = ANY (ARRAY['folder'::text, 'document'::text]))),
    CONSTRAINT space_nodes_kind_fields CHECK ((((kind = 'folder'::text) AND (name IS NOT NULL) AND ((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200)) AND (document_id IS NULL)) OR ((kind = 'document'::text) AND (document_id IS NOT NULL) AND ((id)::text = (document_id)::text) AND (name IS NULL) AND (slug IS NULL)))),
    CONSTRAINT space_nodes_no_self_parent CHECK (((parent_node_id IS NULL) OR ((parent_node_id)::text <> (id)::text))),
    CONSTRAINT space_nodes_position_check CHECK (("position" >= 1)),
    CONSTRAINT space_nodes_slug_shape CHECK (((slug IS NULL) OR (((length(slug) >= 1) AND (length(slug) <= 64)) AND ((slug COLLATE "C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text))))
);


-- Name: space_owner_candidate_snapshots; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_owner_candidate_snapshots (
    handle public.core_token NOT NULL,
    principal_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    permission_generation bigint NOT NULL,
    space_id public.core_id,
    kind text NOT NULL,
    candidate_id public.core_id,
    page_limit integer NOT NULL,
    ids text[] NOT NULL,
    page_offset integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT space_owner_candidate_snapshots_kind_check CHECK ((kind = ANY (ARRAY['user'::text, 'team'::text]))),
    CONSTRAINT space_owner_candidate_snapshots_page_limit_check CHECK (((page_limit >= 1) AND (page_limit <= 100))),
    CONSTRAINT space_owner_candidate_snapshots_page_offset_check CHECK ((page_offset > 0))
);


-- Name: space_role_grants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_role_grants (
    space_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    role public.core_role NOT NULL
);


-- Name: space_team_role_grants; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.space_team_role_grants (
    space_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    team_id public.core_id NOT NULL,
    role public.core_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT space_team_role_grants_role_check CHECK ((role = ANY (ARRAY['administrator'::public.core_role, 'editor'::public.core_role, 'reviewer'::public.core_role, 'viewer'::public.core_role])))
);


-- Name: spaces; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.spaces (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    lifecycle public.core_lifecycle DEFAULT 'active'::public.core_lifecycle NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    permission_mode text DEFAULT 'inherit'::text NOT NULL,
    metadata_version public.core_token DEFAULT 'migrated'::text NOT NULL,
    slug text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    default_audience public.core_audience DEFAULT 'Customer'::public.core_audience NOT NULL,
    default_locale public.core_locale,
    owner_team_id public.core_id,
    owner_user_id public.core_id,
    cover_image_asset_id public.core_id,
    CONSTRAINT spaces_description_check CHECK ((char_length(description) <= 2000)),
    CONSTRAINT spaces_permission_mode_check CHECK ((permission_mode = ANY (ARRAY['inherit'::text, 'restricted'::text]))),
    CONSTRAINT spaces_slug_shape CHECK ((((char_length(slug) >= 3) AND (char_length(slug) <= 64)) AND (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text)))
);


-- Name: team_memberships; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.team_memberships (
    team_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    user_id public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


-- Name: teams; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.teams (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT teams_description_check CHECK ((length(description) <= 4096)),
    CONSTRAINT teams_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))
);


-- Name: users; Type: TABLE; Schema: public; Owner: -

CREATE TABLE public.users (
    id public.core_id NOT NULL,
    display_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    email text,
    password_hash text,
    must_change_password boolean DEFAULT false NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    username text,
    CONSTRAINT users_email_normalized_check CHECK (((email IS NULL) OR ((email = lower(btrim(email))) AND ((length(email) >= 3) AND (length(email) <= 320)) AND (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text)))),
    CONSTRAINT users_password_hash_format_check CHECK (((password_hash IS NULL) OR (password_hash ~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$'::text))),
    CONSTRAINT users_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text]))),
    CONSTRAINT users_username_normalized_check CHECK (((username IS NULL) OR ((username = lower(btrim(username))) AND (username ~ '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$'::text))))
);


-- Name: ai_usage_events id; Type: DEFAULT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events ALTER COLUMN id SET DEFAULT nextval('public.ai_usage_events_id_seq'::regclass);


-- Name: analytics_daily_searches id; Type: DEFAULT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_daily_searches ALTER COLUMN id SET DEFAULT nextval('public.analytics_daily_searches_id_seq'::regclass);


-- Name: analytics_feedback_votes id; Type: DEFAULT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_feedback_votes ALTER COLUMN id SET DEFAULT nextval('public.analytics_feedback_votes_id_seq'::regclass);


-- Name: analytics_page_views id; Type: DEFAULT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_page_views ALTER COLUMN id SET DEFAULT nextval('public.analytics_page_views_id_seq'::regclass);


-- Name: search_query_metrics id; Type: DEFAULT; Schema: public; Owner: -

ALTER TABLE ONLY public.search_query_metrics ALTER COLUMN id SET DEFAULT nextval('public.search_query_metrics_id_seq'::regclass);


-- Name: ai_chunk_embedding_cache ai_chunk_embedding_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_chunk_embedding_cache
    ADD CONSTRAINT ai_chunk_embedding_cache_pkey PRIMARY KEY (organization_id, embedding_model_key, content_hash);


-- Name: ai_chunk_projection_inbox ai_chunk_projection_inbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_chunk_projection_inbox
    ADD CONSTRAINT ai_chunk_projection_inbox_pkey PRIMARY KEY (consumer, event_id);


-- Name: ai_jobs ai_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_pkey PRIMARY KEY (id);


-- Name: ai_usage_events ai_usage_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_pkey PRIMARY KEY (id);


-- Name: analytics_daily_feedback analytics_daily_feedback_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_daily_feedback
    ADD CONSTRAINT analytics_daily_feedback_pkey PRIMARY KEY (day, site_id, route);


-- Name: analytics_daily_page_views analytics_daily_page_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_daily_page_views
    ADD CONSTRAINT analytics_daily_page_views_pkey PRIMARY KEY (day, site_id, route);


-- Name: analytics_daily_searches analytics_daily_searches_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_daily_searches
    ADD CONSTRAINT analytics_daily_searches_pkey PRIMARY KEY (id);


-- Name: analytics_daily_visitors analytics_daily_visitors_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_daily_visitors
    ADD CONSTRAINT analytics_daily_visitors_pkey PRIMARY KEY (day, site_id);


-- Name: analytics_feedback_votes analytics_feedback_votes_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_feedback_votes
    ADD CONSTRAINT analytics_feedback_votes_pkey PRIMARY KEY (id);


-- Name: analytics_feedback_votes analytics_feedback_votes_site_id_route_visitor_day_key_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_feedback_votes
    ADD CONSTRAINT analytics_feedback_votes_site_id_route_visitor_day_key_key UNIQUE (site_id, route, visitor_day_key);


-- Name: analytics_page_views analytics_page_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.analytics_page_views
    ADD CONSTRAINT analytics_page_views_pkey PRIMARY KEY (id);


-- Name: api_definition_list_snapshots api_definition_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_list_snapshots
    ADD CONSTRAINT api_definition_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: api_definition_requests api_definition_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_requests
    ADD CONSTRAINT api_definition_requests_pkey PRIMARY KEY (principal_id, project_id, scope, operation, request_key);


-- Name: api_definition_revision_list_snapshots api_definition_revision_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revision_list_snapshots
    ADD CONSTRAINT api_definition_revision_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: api_definition_revisions api_definition_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revisions
    ADD CONSTRAINT api_definition_revisions_pkey PRIMARY KEY (api_definition_id, revision_no);


-- Name: api_definitions api_definitions_id_project_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_id_project_id_key UNIQUE (id, project_id);


-- Name: api_definitions api_definitions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_pkey PRIMARY KEY (id);


-- Name: asset_cleanup_candidates asset_cleanup_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_candidates
    ADD CONSTRAINT asset_cleanup_candidates_pkey PRIMARY KEY (job_id, asset_id);


-- Name: asset_cleanup_jobs asset_cleanup_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_jobs
    ADD CONSTRAINT asset_cleanup_jobs_pkey PRIMARY KEY (id);


-- Name: asset_cleanup_objects asset_cleanup_objects_object_key_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_objects
    ADD CONSTRAINT asset_cleanup_objects_object_key_key UNIQUE (object_key);


-- Name: asset_cleanup_objects asset_cleanup_objects_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_objects
    ADD CONSTRAINT asset_cleanup_objects_pkey PRIMARY KEY (job_id, asset_id, version, variant, generation_attempt);


-- Name: asset_cleanup_requests asset_cleanup_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_requests
    ADD CONSTRAINT asset_cleanup_requests_pkey PRIMARY KEY (project_id, principal_id, request_key);


-- Name: asset_content_references asset_content_references_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_content_references
    ADD CONSTRAINT asset_content_references_pkey PRIMARY KEY (project_id, asset_id, source_kind, source_id);


-- Name: asset_create_requests asset_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_create_requests
    ADD CONSTRAINT asset_create_requests_pkey PRIMARY KEY (principal_id, project_id, request_key);


-- Name: asset_folder_create_requests asset_folder_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folder_create_requests
    ADD CONSTRAINT asset_folder_create_requests_pkey PRIMARY KEY (principal_id, project_id, request_key);


-- Name: asset_folders asset_folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folders
    ADD CONSTRAINT asset_folders_pkey PRIMARY KEY (id);


-- Name: asset_folders asset_folders_project_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folders
    ADD CONSTRAINT asset_folders_project_id_id_key UNIQUE (project_id, id);


-- Name: asset_list_snapshots asset_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_list_snapshots
    ADD CONSTRAINT asset_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: asset_move_requests asset_move_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_move_requests
    ADD CONSTRAINT asset_move_requests_pkey PRIMARY KEY (principal_id, project_id, request_key);


-- Name: asset_preview_attempts asset_preview_attempts_large_key_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_attempts
    ADD CONSTRAINT asset_preview_attempts_large_key_key UNIQUE (large_key);


-- Name: asset_preview_attempts asset_preview_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_attempts
    ADD CONSTRAINT asset_preview_attempts_pkey PRIMARY KEY (asset_id, version, attempt);


-- Name: asset_preview_attempts asset_preview_attempts_thumbnail_key_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_attempts
    ADD CONSTRAINT asset_preview_attempts_thumbnail_key_key UNIQUE (thumbnail_key);


-- Name: asset_preview_backfill asset_preview_backfill_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_backfill
    ADD CONSTRAINT asset_preview_backfill_pkey PRIMARY KEY (singleton);


-- Name: asset_preview_jobs asset_preview_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_jobs
    ADD CONSTRAINT asset_preview_jobs_pkey PRIMARY KEY (asset_id, version);


-- Name: asset_query_cursors asset_query_cursors_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_query_cursors
    ADD CONSTRAINT asset_query_cursors_pkey PRIMARY KEY (handle);


-- Name: asset_version_create_requests asset_version_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_create_requests
    ADD CONSTRAINT asset_version_create_requests_pkey PRIMARY KEY (principal_id, asset_id, request_key);


-- Name: asset_version_list_snapshots asset_version_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_list_snapshots
    ADD CONSTRAINT asset_version_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: asset_versions asset_versions_object_key_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_versions
    ADD CONSTRAINT asset_versions_object_key_key UNIQUE (object_key);


-- Name: asset_versions asset_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_versions
    ADD CONSTRAINT asset_versions_pkey PRIMARY KEY (asset_id, version);


-- Name: assets assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);


-- Name: auth_login_selections auth_login_selections_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_login_selections
    ADD CONSTRAINT auth_login_selections_pkey PRIMARY KEY (token_hash);


-- Name: auth_login_throttles auth_login_throttles_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_login_throttles
    ADD CONSTRAINT auth_login_throttles_pkey PRIMARY KEY (identifier_hash);


-- Name: auth_sessions auth_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);


-- Name: auth_sessions auth_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_token_hash_key UNIQUE (token_hash);


-- Name: core_change_audit core_change_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.core_change_audit
    ADD CONSTRAINT core_change_audit_pkey PRIMARY KEY (event_id);


-- Name: document_annotation_comments document_annotation_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_pkey PRIMARY KEY (id);


-- Name: document_annotation_mentions document_annotation_mentions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_pkey PRIMARY KEY (comment_id, mentioned_user_id);


-- Name: document_annotation_threads document_annotation_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_pkey PRIMARY KEY (id);


-- Name: document_create_requests document_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_create_requests
    ADD CONSTRAINT document_create_requests_pkey PRIMARY KEY (principal_id, space_id, request_key);


-- Name: document_duplicate_requests document_duplicate_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_duplicate_requests
    ADD CONSTRAINT document_duplicate_requests_pkey PRIMARY KEY (principal_id, document_id, request_key);


-- Name: document_editorial_decisions document_editorial_decisions_document_id_locale_sequence_no_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_document_id_locale_sequence_no_key UNIQUE (document_id, locale, sequence_no);


-- Name: document_editorial_decisions document_editorial_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_pkey PRIMARY KEY (id);


-- Name: document_list_snapshots document_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_list_snapshots
    ADD CONSTRAINT document_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: document_revisions document_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_revisions
    ADD CONSTRAINT document_revisions_pkey PRIMARY KEY (document_id, locale, revision_no);


-- Name: document_role_grants document_role_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_role_grants
    ADD CONSTRAINT document_role_grants_pkey PRIMARY KEY (document_id, user_id);


-- Name: document_transfer_jobs document_transfer_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_transfer_jobs
    ADD CONSTRAINT document_transfer_jobs_pkey PRIMARY KEY (id);


-- Name: document_variant_create_requests document_variant_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variant_create_requests
    ADD CONSTRAINT document_variant_create_requests_pkey PRIMARY KEY (principal_id, document_id, request_key);


-- Name: document_variants document_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variants
    ADD CONSTRAINT document_variants_pkey PRIMARY KEY (document_id, locale);


-- Name: document_working_copies document_working_copies_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_working_copies
    ADD CONSTRAINT document_working_copies_pkey PRIMARY KEY (document_id, locale);


-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


-- Name: documents documents_space_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_space_id_id_key UNIQUE (space_id, id);


-- Name: faq_categories faq_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_categories
    ADD CONSTRAINT faq_categories_pkey PRIMARY KEY (id);


-- Name: faq_category_assignments faq_category_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_category_assignments
    ADD CONSTRAINT faq_category_assignments_pkey PRIMARY KEY (faq_id, category_id);


-- Name: faq_editorial_decisions faq_editorial_decisions_faq_id_locale_sequence_no_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_editorial_decisions
    ADD CONSTRAINT faq_editorial_decisions_faq_id_locale_sequence_no_key UNIQUE (faq_id, locale, sequence_no);


-- Name: faq_editorial_decisions faq_editorial_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_editorial_decisions
    ADD CONSTRAINT faq_editorial_decisions_pkey PRIMARY KEY (id);


-- Name: faq_list_snapshots faq_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_list_snapshots
    ADD CONSTRAINT faq_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: faq_requests faq_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_requests
    ADD CONSTRAINT faq_requests_pkey PRIMARY KEY (principal_id, scope, operation, request_key);


-- Name: faq_revision_action_requests faq_revision_action_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_action_requests
    ADD CONSTRAINT faq_revision_action_requests_pkey PRIMARY KEY (principal_id, faq_id, locale, operation, request_key);


-- Name: faq_revision_list_snapshots faq_revision_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_list_snapshots
    ADD CONSTRAINT faq_revision_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: faq_revisions faq_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revisions
    ADD CONSTRAINT faq_revisions_pkey PRIMARY KEY (faq_id, locale, revision_no);


-- Name: faq_variants faq_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_variants
    ADD CONSTRAINT faq_variants_pkey PRIMARY KEY (faq_id, locale);


-- Name: faq_working_copies faq_working_copies_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_working_copies
    ADD CONSTRAINT faq_working_copies_pkey PRIMARY KEY (faq_id, locale);


-- Name: faqs faqs_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faqs
    ADD CONSTRAINT faqs_pkey PRIMARY KEY (id);


-- Name: identity_credentials identity_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_credentials
    ADD CONSTRAINT identity_credentials_pkey PRIMARY KEY (token_hash);


-- Name: identity_provider_accounts identity_provider_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_provider_accounts
    ADD CONSTRAINT identity_provider_accounts_pkey PRIMARY KEY (provider_id, user_id);


-- Name: identity_provider_accounts identity_provider_accounts_provider_id_subject_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_provider_accounts
    ADD CONSTRAINT identity_provider_accounts_provider_id_subject_key UNIQUE (provider_id, subject);


-- Name: mermaid_render_cache mermaid_render_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.mermaid_render_cache
    ADD CONSTRAINT mermaid_render_cache_pkey PRIMARY KEY (project_id, code_sha256);


-- Name: oidc_login_states oidc_login_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.oidc_login_states
    ADD CONSTRAINT oidc_login_states_pkey PRIMARY KEY (state_hash);


-- Name: organization_ai_settings organization_ai_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_ai_settings
    ADD CONSTRAINT organization_ai_settings_pkey PRIMARY KEY (organization_id);


-- Name: organization_change_audit organization_change_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_audit
    ADD CONSTRAINT organization_change_audit_pkey PRIMARY KEY (event_id);


-- Name: organization_change_outbox organization_change_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_outbox
    ADD CONSTRAINT organization_change_outbox_pkey PRIMARY KEY (id);


-- Name: organization_identity_providers organization_identity_providers_id_organization_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_identity_providers
    ADD CONSTRAINT organization_identity_providers_id_organization_id_key UNIQUE (id, organization_id);


-- Name: organization_identity_providers organization_identity_providers_organization_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_identity_providers
    ADD CONSTRAINT organization_identity_providers_organization_id_key UNIQUE (organization_id);


-- Name: organization_identity_providers organization_identity_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_identity_providers
    ADD CONSTRAINT organization_identity_providers_pkey PRIMARY KEY (id);


-- Name: organization_memberships organization_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_pkey PRIMARY KEY (organization_id, user_id);


-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);


-- Name: outbox_events outbox_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_pkey PRIMARY KEY (id);


-- Name: project_ai_settings project_ai_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_ai_settings
    ADD CONSTRAINT project_ai_settings_pkey PRIMARY KEY (project_id);


-- Name: project_create_requests project_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_create_requests
    ADD CONSTRAINT project_create_requests_pkey PRIMARY KEY (principal_id, request_key);


-- Name: project_governance_snapshots project_governance_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_governance_snapshots
    ADD CONSTRAINT project_governance_snapshots_pkey PRIMARY KEY (handle);


-- Name: project_list_snapshots project_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_list_snapshots
    ADD CONSTRAINT project_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: project_memberships project_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT project_memberships_pkey PRIMARY KEY (project_id, user_id);


-- Name: project_site_pins project_site_pins_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_site_pins
    ADD CONSTRAINT project_site_pins_pkey PRIMARY KEY (project_id);


-- Name: project_team_role_grants project_team_role_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_team_role_grants
    ADD CONSTRAINT project_team_role_grants_pkey PRIMARY KEY (project_id, team_id);


-- Name: projects projects_id_organization; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_id_organization UNIQUE (id, organization_id);


-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


-- Name: publication_activation_requests publication_activation_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activation_requests
    ADD CONSTRAINT publication_activation_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: publication_activations publication_activations_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_pkey PRIMARY KEY (id);


-- Name: publication_api_payloads publication_api_payloads_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_api_payloads
    ADD CONSTRAINT publication_api_payloads_pkey PRIMARY KEY (publication_id, api_definition_id, locale);


-- Name: publication_api_payloads publication_api_payloads_publication_id_path_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_api_payloads
    ADD CONSTRAINT publication_api_payloads_publication_id_path_key UNIQUE (publication_id, path);


-- Name: publication_build_artifacts publication_build_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_artifacts
    ADD CONSTRAINT publication_build_artifacts_pkey PRIMARY KEY (build_id);


-- Name: publication_build_inbox publication_build_inbox_build_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_inbox
    ADD CONSTRAINT publication_build_inbox_build_id_key UNIQUE (build_id);


-- Name: publication_build_inbox publication_build_inbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_inbox
    ADD CONSTRAINT publication_build_inbox_pkey PRIMARY KEY (consumer, event_id);


-- Name: publication_build_intents publication_build_intents_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_pkey PRIMARY KEY (id);


-- Name: publication_build_list_snapshots publication_build_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_list_snapshots
    ADD CONSTRAINT publication_build_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: publication_build_requests publication_build_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_requests
    ADD CONSTRAINT publication_build_requests_pkey PRIMARY KEY (principal_id, publication_id, request_key);


-- Name: publication_builds publication_builds_id_publication_id_site_id_project_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_id_publication_id_site_id_project_id_key UNIQUE (id, publication_id, site_id, project_id);


-- Name: publication_builds publication_builds_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_pkey PRIMARY KEY (id);


-- Name: publication_builds publication_builds_site_build_no_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_site_build_no_key UNIQUE (site_id, build_no);


-- Name: publication_create_requests publication_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_create_requests
    ADD CONSTRAINT publication_create_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: publication_faq_payloads publication_faq_payloads_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_faq_payloads
    ADD CONSTRAINT publication_faq_payloads_pkey PRIMARY KEY (publication_id, faq_id, locale);


-- Name: publication_faq_payloads publication_faq_payloads_publication_id_path_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_faq_payloads
    ADD CONSTRAINT publication_faq_payloads_publication_id_path_key UNIQUE (publication_id, path);


-- Name: publication_history_list_snapshots publication_history_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_history_list_snapshots
    ADD CONSTRAINT publication_history_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: publication_list_snapshots publication_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_list_snapshots
    ADD CONSTRAINT publication_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: publication_reference_diagnostics publication_reference_diagnostics_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_reference_diagnostics
    ADD CONSTRAINT publication_reference_diagnostics_pkey PRIMARY KEY (publication_id);


-- Name: publication_rollback_requests publication_rollback_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollback_requests
    ADD CONSTRAINT publication_rollback_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: publication_rollbacks publication_rollbacks_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_pkey PRIMARY KEY (id);


-- Name: publications publications_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_pkey PRIMARY KEY (id);


-- Name: publications publications_project_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_project_id_id_key UNIQUE (project_id, id);


-- Name: publications publications_site_snapshot_no_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_site_snapshot_no_key UNIQUE (site_id, snapshot_no);


-- Name: revision_action_requests revision_action_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_action_requests
    ADD CONSTRAINT revision_action_requests_pkey PRIMARY KEY (principal_id, document_id, locale, operation, request_key);


-- Name: revision_list_snapshots revision_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_list_snapshots
    ADD CONSTRAINT revision_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: search_projection_inbox search_projection_inbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.search_projection_inbox
    ADD CONSTRAINT search_projection_inbox_pkey PRIMARY KEY (consumer, event_id);


-- Name: search_query_metrics search_query_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.search_query_metrics
    ADD CONSTRAINT search_query_metrics_pkey PRIMARY KEY (id);


-- Name: site_activation_heads site_activation_heads_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_activation_heads
    ADD CONSTRAINT site_activation_heads_pkey PRIMARY KEY (site_id);


-- Name: site_ai_settings site_ai_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_ai_settings
    ADD CONSTRAINT site_ai_settings_pkey PRIMARY KEY (site_id);


-- Name: site_audience_confirmation_requests site_audience_confirmation_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmation_requests
    ADD CONSTRAINT site_audience_confirmation_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: site_audience_confirmations site_audience_confirmations_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmations
    ADD CONSTRAINT site_audience_confirmations_pkey PRIMARY KEY (id);


-- Name: site_audience_confirmations site_audience_confirmations_site_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmations
    ADD CONSTRAINT site_audience_confirmations_site_id_key UNIQUE (site_id);


-- Name: site_create_requests site_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_create_requests
    ADD CONSTRAINT site_create_requests_pkey PRIMARY KEY (principal_id, project_id, request_key);


-- Name: site_deactivate_requests site_deactivate_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivate_requests
    ADD CONSTRAINT site_deactivate_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: site_deactivations site_deactivations_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_pkey PRIMARY KEY (id);


-- Name: site_deactivations site_deactivations_site_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_site_id_key UNIQUE (site_id);


-- Name: site_entrypoint_create_requests site_entrypoint_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoint_create_requests
    ADD CONSTRAINT site_entrypoint_create_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: site_entrypoints site_entrypoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoints
    ADD CONSTRAINT site_entrypoints_pkey PRIMARY KEY (id);


-- Name: site_list_snapshots site_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_list_snapshots
    ADD CONSTRAINT site_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: site_navigation site_navigation_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_navigation
    ADD CONSTRAINT site_navigation_pkey PRIMARY KEY (site_id);


-- Name: site_preview_requests site_preview_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_preview_requests
    ADD CONSTRAINT site_preview_requests_pkey PRIMARY KEY (principal_id, site_id, request_key);


-- Name: site_previews site_previews_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_previews
    ADD CONSTRAINT site_previews_pkey PRIMARY KEY (id);


-- Name: site_runtime_create_requests site_runtime_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtime_create_requests
    ADD CONSTRAINT site_runtime_create_requests_pkey PRIMARY KEY (principal_id, organization_id, request_key);


-- Name: site_runtimes site_runtimes_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtimes
    ADD CONSTRAINT site_runtimes_pkey PRIMARY KEY (id);


-- Name: site_sources site_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_sources
    ADD CONSTRAINT site_sources_pkey PRIMARY KEY (site_id);


-- Name: site_theme site_theme_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_theme
    ADD CONSTRAINT site_theme_pkey PRIMARY KEY (site_id);


-- Name: sites sites_org_slug_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_org_slug_key UNIQUE (organization_id, slug);


-- Name: sites sites_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_pkey PRIMARY KEY (id);


-- Name: sites sites_project_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_project_id_id_key UNIQUE (project_id, id);


-- Name: snippet_list_snapshots snippet_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_list_snapshots
    ADD CONSTRAINT snippet_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: snippet_requests snippet_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_requests
    ADD CONSTRAINT snippet_requests_pkey PRIMARY KEY (principal_id, scope, operation, request_key);


-- Name: snippet_revisions snippet_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_revisions
    ADD CONSTRAINT snippet_revisions_pkey PRIMARY KEY (snippet_id, revision_no, locale);


-- Name: snippet_working_copies snippet_working_copies_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_working_copies
    ADD CONSTRAINT snippet_working_copies_pkey PRIMARY KEY (snippet_id, locale);


-- Name: snippets snippets_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippets
    ADD CONSTRAINT snippets_pkey PRIMARY KEY (id);


-- Name: space_create_requests space_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_create_requests
    ADD CONSTRAINT space_create_requests_pkey PRIMARY KEY (principal_id, project_id, request_key);


-- Name: space_folder_create_requests space_folder_create_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_folder_create_requests
    ADD CONSTRAINT space_folder_create_requests_pkey PRIMARY KEY (principal_id, space_id, request_key);


-- Name: space_list_snapshots space_list_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_list_snapshots
    ADD CONSTRAINT space_list_snapshots_pkey PRIMARY KEY (handle);


-- Name: space_nodes space_nodes_document_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_document_id_key UNIQUE (document_id);


-- Name: space_nodes space_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_pkey PRIMARY KEY (id);


-- Name: space_nodes space_nodes_space_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_space_id_id_key UNIQUE (space_id, id);


-- Name: space_nodes space_nodes_space_slug_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_space_slug_key UNIQUE (space_id, slug);


-- Name: space_owner_candidate_snapshots space_owner_candidate_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_owner_candidate_snapshots
    ADD CONSTRAINT space_owner_candidate_snapshots_pkey PRIMARY KEY (handle);


-- Name: space_role_grants space_role_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_role_grants
    ADD CONSTRAINT space_role_grants_pkey PRIMARY KEY (space_id, user_id);


-- Name: space_team_role_grants space_team_role_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_pkey PRIMARY KEY (space_id, team_id);


-- Name: spaces spaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT spaces_pkey PRIMARY KEY (id);


-- Name: spaces spaces_project_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT spaces_project_id_id_key UNIQUE (project_id, id);


-- Name: spaces spaces_project_slug_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT spaces_project_slug_key UNIQUE (project_id, slug);


-- Name: team_memberships team_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_pkey PRIMARY KEY (team_id, user_id);


-- Name: teams teams_id_organization; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_id_organization UNIQUE (id, organization_id);


-- Name: teams teams_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_organization_id_name_key UNIQUE (organization_id, name);


-- Name: teams teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_pkey PRIMARY KEY (id);


-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


-- Name: ai_chunk_embedding_cache_last_used_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_chunk_embedding_cache_last_used_idx ON public.ai_chunk_embedding_cache USING btree (organization_id, last_used_at);


-- Name: ai_chunk_projection_inbox_project; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_chunk_projection_inbox_project ON public.ai_chunk_projection_inbox USING btree (consumer, project_id);


-- Name: ai_chunk_projection_inbox_retry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_chunk_projection_inbox_retry ON public.ai_chunk_projection_inbox USING btree (available_at, attempts) WHERE (processed_at IS NULL);


-- Name: ai_jobs_org_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_jobs_org_created ON public.ai_jobs USING btree (organization_id, created_at DESC);


-- Name: ai_jobs_project_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_jobs_project_created ON public.ai_jobs USING btree (project_id, created_at DESC);


-- Name: ai_jobs_worker_claim; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_jobs_worker_claim ON public.ai_jobs USING btree (status, available_at);


-- Name: ai_usage_events_org_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_usage_events_org_created ON public.ai_usage_events USING btree (organization_id, created_at);


-- Name: ai_usage_events_project_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX ai_usage_events_project_created ON public.ai_usage_events USING btree (project_id, created_at) WHERE (project_id IS NOT NULL);


-- Name: analytics_daily_feedback_site_day; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_daily_feedback_site_day ON public.analytics_daily_feedback USING btree (site_id, day);


-- Name: analytics_daily_page_views_site_day; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_daily_page_views_site_day ON public.analytics_daily_page_views USING btree (site_id, day);


-- Name: analytics_daily_searches_admin; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX analytics_daily_searches_admin ON public.analytics_daily_searches USING btree (day, project_id) WHERE (surface = 'admin'::text);


-- Name: analytics_daily_searches_day; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_daily_searches_day ON public.analytics_daily_searches USING btree (day, surface);


-- Name: analytics_daily_searches_reader; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX analytics_daily_searches_reader ON public.analytics_daily_searches USING btree (day, site_id, publication_id) WHERE (surface = 'reader'::text);


-- Name: analytics_feedback_votes_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_feedback_votes_created ON public.analytics_feedback_votes USING btree (created_at);


-- Name: analytics_feedback_votes_site_route; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_feedback_votes_site_route ON public.analytics_feedback_votes USING btree (site_id, route);


-- Name: analytics_page_views_occurred; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_page_views_occurred ON public.analytics_page_views USING btree (occurred_at);


-- Name: analytics_page_views_site_occurred; Type: INDEX; Schema: public; Owner: -

CREATE INDEX analytics_page_views_site_occurred ON public.analytics_page_views USING btree (site_id, occurred_at);


-- Name: api_definition_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definition_list_snapshots_expiry ON public.api_definition_list_snapshots USING btree (expires_at);


-- Name: api_definition_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definition_requests_expiry ON public.api_definition_requests USING btree (completed_at);


-- Name: api_definition_revision_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definition_revision_list_snapshots_expiry ON public.api_definition_revision_list_snapshots USING btree (expires_at);


-- Name: api_definition_revisions_recent; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definition_revisions_recent ON public.api_definition_revisions USING btree (api_definition_id, revision_no DESC);


-- Name: api_definitions_owner_team; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definitions_owner_team ON public.api_definitions USING btree (owner_team_id) WHERE (owner_team_id IS NOT NULL);


-- Name: api_definitions_owner_user; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definitions_owner_user ON public.api_definitions USING btree (owner_user_id) WHERE (owner_user_id IS NOT NULL);


-- Name: api_definitions_project_deleted_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definitions_project_deleted_idx ON public.api_definitions USING btree (project_id, deleted_at DESC, id) WHERE (deleted_at IS NOT NULL);


-- Name: api_definitions_project_lifecycle; Type: INDEX; Schema: public; Owner: -

CREATE INDEX api_definitions_project_lifecycle ON public.api_definitions USING btree (project_id, lifecycle, updated_at DESC, id);


-- Name: api_definitions_project_slug_active_key; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX api_definitions_project_slug_active_key ON public.api_definitions USING btree (project_id, slug) WHERE (deleted_at IS NULL);


-- Name: asset_cleanup_asset_list_scope; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_asset_list_scope ON public.asset_list_snapshots USING btree (project_id);


-- Name: asset_cleanup_candidate_state; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_candidate_state ON public.asset_cleanup_candidates USING btree (job_id, state, asset_id);


-- Name: asset_cleanup_due_objects; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_due_objects ON public.asset_cleanup_objects USING btree (job_id, available_at, asset_id, version) WHERE ((deleted_at IS NULL) AND (attempts < 3));


-- Name: asset_cleanup_one_active; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX asset_cleanup_one_active ON public.asset_cleanup_jobs USING btree (project_id) WHERE (state = ANY (ARRAY['scanning'::text, 'awaiting_confirmation'::text, 'running'::text, 'failed'::text]));


-- Name: asset_cleanup_preview_rechecks; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_preview_rechecks ON public.asset_cleanup_objects USING btree (recheck_at, object_key) WHERE ((deleted_at IS NOT NULL) AND (recheck_at IS NOT NULL));


-- Name: asset_cleanup_project_history; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_project_history ON public.asset_cleanup_jobs USING btree (project_id, started_at DESC, id);


-- Name: asset_cleanup_retired_identity; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX asset_cleanup_retired_identity ON public.asset_cleanup_candidates USING btree (asset_id) WHERE (retired_at IS NOT NULL);


-- Name: asset_cleanup_runnable; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_runnable ON public.asset_cleanup_jobs USING btree (updated_at, id) WHERE (state = ANY (ARRAY['scanning'::text, 'running'::text]));


-- Name: asset_cleanup_scan; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_scan ON public.assets USING btree (project_id, id COLLATE "C");


-- Name: asset_cleanup_version_list_scope; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_cleanup_version_list_scope ON public.asset_version_list_snapshots USING btree (asset_id);


-- Name: asset_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_create_requests_expiry ON public.asset_create_requests USING btree (completed_at);


-- Name: asset_folder_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_folder_create_requests_expiry ON public.asset_folder_create_requests USING btree (completed_at);


-- Name: asset_folders_name_unique; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX asset_folders_name_unique ON public.asset_folders USING btree (project_id, lower(name));


-- Name: asset_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_list_snapshots_expiry ON public.asset_list_snapshots USING btree (expires_at);


-- Name: asset_move_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_move_requests_expiry ON public.asset_move_requests USING btree (completed_at);


-- Name: asset_preview_backfill_order; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_preview_backfill_order ON public.asset_versions USING btree (asset_id COLLATE "C", version);


-- Name: asset_preview_jobs_due; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_preview_jobs_due ON public.asset_preview_jobs USING btree (available_at, asset_id, version) WHERE (state = ANY (ARRAY['pending'::text, 'retrying'::text]));


-- Name: asset_query_cursors_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_query_cursors_expiry ON public.asset_query_cursors USING btree (expires_at, handle);


-- Name: asset_version_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_version_create_requests_expiry ON public.asset_version_create_requests USING btree (completed_at);


-- Name: asset_version_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX asset_version_list_snapshots_expiry ON public.asset_version_list_snapshots USING btree (expires_at);


-- Name: assets_project_folder; Type: INDEX; Schema: public; Owner: -

CREATE INDEX assets_project_folder ON public.assets USING btree (project_id, folder_id, id);


-- Name: auth_login_selections_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX auth_login_selections_expiry ON public.auth_login_selections USING btree (expires_at);


-- Name: auth_login_throttles_window; Type: INDEX; Schema: public; Owner: -

CREATE INDEX auth_login_throttles_window ON public.auth_login_throttles USING btree (window_started_at);


-- Name: auth_sessions_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX auth_sessions_expiry ON public.auth_sessions USING btree (expires_at);


-- Name: auth_sessions_user; Type: INDEX; Schema: public; Owner: -

CREATE INDEX auth_sessions_user ON public.auth_sessions USING btree (user_id, organization_id);


-- Name: core_change_audit_project_time; Type: INDEX; Schema: public; Owner: -

CREATE INDEX core_change_audit_project_time ON public.core_change_audit USING btree (project_id, occurred_at, event_id);


-- Name: document_annotation_comments_idempotency_idx; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX document_annotation_comments_idempotency_idx ON public.document_annotation_comments USING btree (thread_id, idempotency_principal_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


-- Name: document_annotation_comments_one_root_per_thread_idx; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX document_annotation_comments_one_root_per_thread_idx ON public.document_annotation_comments USING btree (thread_id) WHERE (is_root = true);


-- Name: document_annotation_comments_thread_order_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_annotation_comments_thread_order_idx ON public.document_annotation_comments USING btree (thread_id, created_at, id);


-- Name: document_annotation_mentions_inbox_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_annotation_mentions_inbox_idx ON public.document_annotation_mentions USING btree (mentioned_user_id, project_id, read_at, created_at DESC);


-- Name: document_annotation_threads_doc_locale_status_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_annotation_threads_doc_locale_status_idx ON public.document_annotation_threads USING btree (document_id, locale, status, last_activity_at DESC) WHERE (deleted_at IS NULL);


-- Name: document_annotation_threads_idempotency_idx; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX document_annotation_threads_idempotency_idx ON public.document_annotation_threads USING btree (document_id, idempotency_principal_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


-- Name: document_annotation_threads_project_status_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_annotation_threads_project_status_idx ON public.document_annotation_threads USING btree (project_id, status, last_activity_at DESC) WHERE (deleted_at IS NULL);


-- Name: document_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_create_requests_expiry ON public.document_create_requests USING btree (completed_at);


-- Name: document_duplicate_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_duplicate_requests_expiry ON public.document_duplicate_requests USING btree (completed_at);


-- Name: document_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_list_snapshots_expiry ON public.document_list_snapshots USING btree (expires_at);


-- Name: document_transfer_jobs_expires_cleanup; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_transfer_jobs_expires_cleanup ON public.document_transfer_jobs USING btree (expires_at) WHERE (artifact_storage_key IS NOT NULL);


-- Name: document_transfer_jobs_project_created; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_transfer_jobs_project_created ON public.document_transfer_jobs USING btree (project_id, created_at DESC);


-- Name: document_transfer_jobs_worker_claim; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_transfer_jobs_worker_claim ON public.document_transfer_jobs USING btree (status, available_at);


-- Name: document_variant_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_variant_create_requests_expiry ON public.document_variant_create_requests USING btree (completed_at);


-- Name: document_variants_deleted_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX document_variants_deleted_idx ON public.document_variants USING btree (document_id, deleted_at DESC, locale) WHERE (deleted_at IS NOT NULL);


-- Name: documents_space_deleted_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX documents_space_deleted_idx ON public.documents USING btree (space_id, deleted_at DESC, id) WHERE (deleted_at IS NOT NULL);


-- Name: documents_space_slug_active_key; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX documents_space_slug_active_key ON public.documents USING btree (space_id, slug) WHERE ((deleted_at IS NULL) AND (slug IS NOT NULL));


-- Name: faq_categories_project_name; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX faq_categories_project_name ON public.faq_categories USING btree (project_id, lower(name));


-- Name: faq_categories_project_order; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faq_categories_project_order ON public.faq_categories USING btree (project_id, sort_order, name);


-- Name: faq_category_assignments_category; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faq_category_assignments_category ON public.faq_category_assignments USING btree (category_id, faq_id);


-- Name: faq_revision_action_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faq_revision_action_requests_expiry ON public.faq_revision_action_requests USING btree (completed_at);


-- Name: faq_revision_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faq_revision_list_snapshots_expiry ON public.faq_revision_list_snapshots USING btree (expires_at);


-- Name: faq_variants_deleted_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faq_variants_deleted_idx ON public.faq_variants USING btree (faq_id, deleted_at DESC, locale) WHERE (deleted_at IS NOT NULL);


-- Name: faqs_project_deleted_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX faqs_project_deleted_idx ON public.faqs USING btree (project_id, deleted_at DESC, id) WHERE (deleted_at IS NOT NULL);


-- Name: identity_credentials_id_unique; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX identity_credentials_id_unique ON public.identity_credentials USING btree (id);


-- Name: identity_credentials_org; Type: INDEX; Schema: public; Owner: -

CREATE INDEX identity_credentials_org ON public.identity_credentials USING btree (organization_id, id) WHERE (organization_id IS NOT NULL);


-- Name: identity_provider_accounts_user; Type: INDEX; Schema: public; Owner: -

CREATE INDEX identity_provider_accounts_user ON public.identity_provider_accounts USING btree (user_id, organization_id);


-- Name: oidc_login_states_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX oidc_login_states_expiry ON public.oidc_login_states USING btree (expires_at);


-- Name: organization_change_audit_scope_time; Type: INDEX; Schema: public; Owner: -

CREATE INDEX organization_change_audit_scope_time ON public.organization_change_audit USING btree (organization_id, occurred_at, event_id);


-- Name: organization_identity_providers_org; Type: INDEX; Schema: public; Owner: -

CREATE INDEX organization_identity_providers_org ON public.organization_identity_providers USING btree (organization_id);


-- Name: outbox_events_pending; Type: INDEX; Schema: public; Owner: -

CREATE INDEX outbox_events_pending ON public.outbox_events USING btree (available_at, id) WHERE (processed_at IS NULL);


-- Name: project_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX project_create_requests_expiry ON public.project_create_requests USING btree (completed_at);


-- Name: project_governance_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX project_governance_snapshots_expiry ON public.project_governance_snapshots USING btree (expires_at);


-- Name: project_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX project_list_snapshots_expiry ON public.project_list_snapshots USING btree (expires_at);


-- Name: publication_build_intent_replay; Type: INDEX; Schema: public; Owner: -

CREATE INDEX publication_build_intent_replay ON public.publication_build_intents USING btree (principal_id, publication_id, request_key, completed_at DESC);


-- Name: publication_build_list_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX publication_build_list_expiry ON public.publication_build_list_snapshots USING btree (expires_at);


-- Name: publication_list_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX publication_list_expiry ON public.publication_list_snapshots USING btree (expires_at);


-- Name: publication_rollback_site; Type: INDEX; Schema: public; Owner: -

CREATE INDEX publication_rollback_site ON public.publication_rollbacks USING btree (site_id, build_id, rolled_back_at, id);


-- Name: revision_action_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX revision_action_requests_expiry ON public.revision_action_requests USING btree (completed_at);


-- Name: revision_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX revision_list_snapshots_expiry ON public.revision_list_snapshots USING btree (expires_at);


-- Name: search_projection_inbox_project; Type: INDEX; Schema: public; Owner: -

CREATE INDEX search_projection_inbox_project ON public.search_projection_inbox USING btree (consumer, project_id);


-- Name: search_query_metrics_project_time; Type: INDEX; Schema: public; Owner: -

CREATE INDEX search_query_metrics_project_time ON public.search_query_metrics USING btree (project_id, occurred_at) WHERE (project_id IS NOT NULL);


-- Name: search_query_metrics_site_time; Type: INDEX; Schema: public; Owner: -

CREATE INDEX search_query_metrics_site_time ON public.search_query_metrics USING btree (site_id, occurred_at) WHERE (site_id IS NOT NULL);


-- Name: search_query_metrics_surface_time; Type: INDEX; Schema: public; Owner: -

CREATE INDEX search_query_metrics_surface_time ON public.search_query_metrics USING btree (surface, occurred_at);


-- Name: site_entrypoints_host_base_path_unreleased; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX site_entrypoints_host_base_path_unreleased ON public.site_entrypoints USING btree (host, base_path) WHERE (state <> 'released'::text);


-- Name: site_entrypoints_lookup; Type: INDEX; Schema: public; Owner: -

CREATE INDEX site_entrypoints_lookup ON public.site_entrypoints USING btree (host, priority DESC, id);


-- Name: site_entrypoints_one_managed_default; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX site_entrypoints_one_managed_default ON public.site_entrypoints USING btree (site_id) WHERE ((kind = 'managed_default'::text) AND (state <> 'released'::text));


-- Name: site_entrypoints_one_primary; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX site_entrypoints_one_primary ON public.site_entrypoints USING btree (site_id) WHERE ((state = 'active'::text) AND is_primary);


-- Name: site_entrypoints_site; Type: INDEX; Schema: public; Owner: -

CREATE INDEX site_entrypoints_site ON public.site_entrypoints USING btree (site_id) WHERE ((state = 'active'::text) AND verified);


-- Name: site_list_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX site_list_expiry ON public.site_list_snapshots USING btree (expires_at);


-- Name: site_runtimes_one_active_default; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX site_runtimes_one_active_default ON public.site_runtimes USING btree (organization_id) WHERE ((state = 'active'::text) AND is_default);


-- Name: site_runtimes_org; Type: INDEX; Schema: public; Owner: -

CREATE INDEX site_runtimes_org ON public.site_runtimes USING btree (organization_id, created_at, id COLLATE "C");


-- Name: space_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX space_create_requests_expiry ON public.space_create_requests USING btree (completed_at);


-- Name: space_folder_create_requests_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX space_folder_create_requests_expiry ON public.space_folder_create_requests USING btree (completed_at);


-- Name: space_list_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX space_list_snapshots_expiry ON public.space_list_snapshots USING btree (expires_at);


-- Name: space_nodes_parent_position_idx; Type: INDEX; Schema: public; Owner: -

CREATE INDEX space_nodes_parent_position_idx ON public.space_nodes USING btree (space_id, parent_node_id, "position");


-- Name: space_owner_candidate_snapshots_expiry; Type: INDEX; Schema: public; Owner: -

CREATE INDEX space_owner_candidate_snapshots_expiry ON public.space_owner_candidate_snapshots USING btree (expires_at);


-- Name: spaces_id_project_unique; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX spaces_id_project_unique ON public.spaces USING btree (id, project_id);


-- Name: team_memberships_user; Type: INDEX; Schema: public; Owner: -

CREATE INDEX team_memberships_user ON public.team_memberships USING btree (user_id, organization_id);


-- Name: teams_organization_name; Type: INDEX; Schema: public; Owner: -

CREATE INDEX teams_organization_name ON public.teams USING btree (organization_id, name, id);


-- Name: users_email_unique; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX users_email_unique ON public.users USING btree (email) WHERE (email IS NOT NULL);


-- Name: users_username_unique; Type: INDEX; Schema: public; Owner: -

CREATE UNIQUE INDEX users_username_unique ON public.users USING btree (username) WHERE (username IS NOT NULL);


-- Name: snippet_revisions a_snippet_revision_lock; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER a_snippet_revision_lock BEFORE INSERT OR UPDATE ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_snippet_revision_lock();


-- Name: api_definition_revisions api_definition_revisions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER api_definition_revisions_immutable BEFORE DELETE OR UPDATE ON public.api_definition_revisions FOR EACH ROW EXECUTE FUNCTION public.core_api_definition_revision_immutable();


-- Name: api_definition_revisions api_definition_revisions_next; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER api_definition_revisions_next BEFORE INSERT ON public.api_definition_revisions FOR EACH ROW EXECUTE FUNCTION public.core_api_definition_revision_next();


-- Name: api_definition_revisions api_definition_revisions_touch; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER api_definition_revisions_touch AFTER INSERT ON public.api_definition_revisions FOR EACH ROW EXECUTE FUNCTION public.core_api_definition_revision_touch();


-- Name: api_definitions api_definitions_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER api_definitions_guard BEFORE INSERT OR UPDATE ON public.api_definitions FOR EACH ROW EXECUTE FUNCTION public.core_api_definition_guard();


-- Name: api_definitions api_definitions_owner_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER api_definitions_owner_guard BEFORE INSERT OR UPDATE ON public.api_definitions FOR EACH ROW EXECUTE FUNCTION public.core_api_definition_owner_guard();


-- Name: document_revisions asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE ON public.document_revisions FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('body', 'documents', 'document_id', 'document_id,locale,revision_no');


-- Name: document_working_copies asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE OR UPDATE OF body ON public.document_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('body', 'documents', 'document_id', 'document_id,locale');


-- Name: faq_revisions asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE ON public.faq_revisions FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('answer', 'faqs', 'faq_id', 'faq_id,locale,revision_no');


-- Name: faq_working_copies asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE OR UPDATE OF answer ON public.faq_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('answer', 'faqs', 'faq_id', 'faq_id,locale');


-- Name: publication_faq_payloads asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE ON public.publication_faq_payloads FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('content', 'publications', 'publication_id', 'publication_id,faq_id,locale');


-- Name: publications asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE ON public.publications FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('manifest', '', '', 'id');


-- Name: snippet_revisions asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('body', 'snippets', 'snippet_id', 'snippet_id,locale,revision_no');


-- Name: snippet_working_copies asset_references; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_references AFTER INSERT OR DELETE OR UPDATE OF body ON public.snippet_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('body', 'snippets', 'snippet_id', 'snippet_id,locale');


-- Name: asset_versions asset_versions_enqueue_preview; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_versions_enqueue_preview AFTER INSERT ON public.asset_versions FOR EACH ROW EXECUTE FUNCTION public.core_enqueue_asset_preview();


-- Name: asset_versions asset_versions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_versions_immutable BEFORE DELETE OR UPDATE ON public.asset_versions FOR EACH ROW EXECUTE FUNCTION public.core_asset_version_immutable();


-- Name: asset_versions asset_versions_monotonic_insert; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_versions_monotonic_insert BEFORE INSERT ON public.asset_versions FOR EACH ROW EXECUTE FUNCTION public.core_asset_version_next();


-- Name: asset_versions asset_versions_rotate_asset; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER asset_versions_rotate_asset AFTER INSERT ON public.asset_versions FOR EACH ROW EXECUTE FUNCTION public.core_asset_version_added();


-- Name: assets assets_project_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER assets_project_immutable BEFORE UPDATE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.core_asset_project_immutable();


-- Name: assets assets_retirement_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER assets_retirement_guard BEFORE DELETE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.core_asset_retirement_guard();


-- Name: assets assets_reuse_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER assets_reuse_guard BEFORE INSERT ON public.assets FOR EACH ROW EXECUTE FUNCTION public.core_asset_reuse_guard();


-- Name: core_change_audit core_change_audit_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER core_change_audit_immutable BEFORE DELETE OR UPDATE ON public.core_change_audit FOR EACH ROW EXECUTE FUNCTION public.core_change_immutable();


-- Name: outbox_events core_change_envelope_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER core_change_envelope_immutable BEFORE DELETE OR UPDATE ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.core_change_immutable();


-- Name: document_variants document_approval_context_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_approval_context_changed AFTER UPDATE OF approved_revision ON public.document_variants FOR EACH ROW EXECUTE FUNCTION public.rotate_document_approval_context();


-- Name: document_variants document_editorial_context_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_editorial_context_changed BEFORE UPDATE ON public.document_variants FOR EACH ROW EXECUTE FUNCTION public.rotate_document_editorial_context();


-- Name: document_editorial_decisions document_editorial_decisions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_editorial_decisions_immutable BEFORE DELETE OR UPDATE ON public.document_editorial_decisions FOR EACH ROW EXECUTE FUNCTION public.immutable_editorial_decision();


-- Name: document_role_grants document_grants_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_grants_generation AFTER INSERT OR DELETE OR UPDATE ON public.document_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: document_role_grants document_grants_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_grants_scope BEFORE UPDATE ON public.document_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_permission_scope_immutable();


-- Name: documents document_mode_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_mode_generation AFTER UPDATE OF permission_mode ON public.documents FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: document_revisions document_revisions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_revisions_immutable BEFORE DELETE OR UPDATE ON public.document_revisions FOR EACH ROW EXECUTE FUNCTION public.core_document_revision_immutable();


-- Name: document_revisions document_revisions_monotonic_insert; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_revisions_monotonic_insert BEFORE INSERT ON public.document_revisions FOR EACH ROW EXECUTE FUNCTION public.core_document_revision_next();


-- Name: documents document_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER document_scope BEFORE UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.core_permission_scope_immutable();


-- Name: faq_variants faq_approval_context_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_approval_context_changed AFTER UPDATE OF approved_revision ON public.faq_variants FOR EACH ROW EXECUTE FUNCTION public.rotate_faq_approval_context();


-- Name: faq_revisions faq_archive_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_archive_guard BEFORE INSERT ON public.faq_revisions FOR EACH ROW EXECUTE FUNCTION public.faq_archive_guard();


-- Name: faq_variants faq_archive_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_archive_guard BEFORE INSERT OR UPDATE ON public.faq_variants FOR EACH ROW EXECUTE FUNCTION public.faq_archive_guard();


-- Name: faq_working_copies faq_archive_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_archive_guard BEFORE INSERT OR UPDATE ON public.faq_working_copies FOR EACH ROW EXECUTE FUNCTION public.faq_archive_guard();


-- Name: faq_category_assignments faq_category_assignment_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_category_assignment_guard BEFORE INSERT OR DELETE OR UPDATE ON public.faq_category_assignments FOR EACH ROW EXECUTE FUNCTION public.faq_category_assignment_guard();


-- Name: faq_categories faq_category_identity_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_category_identity_guard BEFORE UPDATE ON public.faq_categories FOR EACH ROW EXECUTE FUNCTION public.faq_category_identity_guard();


-- Name: faq_categories faq_category_write_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_category_write_guard BEFORE INSERT OR UPDATE ON public.faq_categories FOR EACH ROW EXECUTE FUNCTION public.faq_category_write_guard();


-- Name: faq_variants faq_editorial_context_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_editorial_context_changed BEFORE UPDATE ON public.faq_variants FOR EACH ROW EXECUTE FUNCTION public.rotate_faq_editorial_context();


-- Name: faq_editorial_decisions faq_editorial_decisions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_editorial_decisions_immutable BEFORE DELETE OR UPDATE ON public.faq_editorial_decisions FOR EACH ROW EXECUTE FUNCTION public.immutable_faq_editorial_decision();


-- Name: faqs faq_identity_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_identity_guard BEFORE UPDATE ON public.faqs FOR EACH ROW EXECUTE FUNCTION public.faq_identity_guard();


-- Name: faq_revisions faq_revisions_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_revisions_immutable BEFORE DELETE OR UPDATE ON public.faq_revisions FOR EACH ROW EXECUTE FUNCTION public.core_faq_revision_immutable();


-- Name: faq_revisions faq_revisions_monotonic_insert; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER faq_revisions_monotonic_insert BEFORE INSERT ON public.faq_revisions FOR EACH ROW EXECUTE FUNCTION public.core_faq_revision_next();


-- Name: identity_credentials identity_credentials_id; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER identity_credentials_id BEFORE INSERT ON public.identity_credentials FOR EACH ROW EXECUTE FUNCTION public.core_identity_credential_id();


-- Name: organization_memberships organization_administrator_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_administrator_guard BEFORE DELETE OR UPDATE ON public.organization_memberships FOR EACH ROW EXECUTE FUNCTION public.core_last_project_administrator();


-- Name: organization_ai_settings organization_ai_settings_shape; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_ai_settings_shape BEFORE INSERT OR UPDATE ON public.organization_ai_settings FOR EACH ROW EXECUTE FUNCTION public.core_organization_ai_settings_shape();


-- Name: organization_change_audit organization_change_audit_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_change_audit_immutable BEFORE DELETE OR UPDATE ON public.organization_change_audit FOR EACH ROW EXECUTE FUNCTION public.core_organization_change_immutable();


-- Name: organization_change_outbox organization_change_outbox_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_change_outbox_immutable BEFORE DELETE OR UPDATE ON public.organization_change_outbox FOR EACH ROW EXECUTE FUNCTION public.core_organization_change_immutable();


-- Name: organization_memberships organization_memberships_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_memberships_generation AFTER INSERT OR DELETE OR UPDATE ON public.organization_memberships FOR EACH ROW EXECUTE FUNCTION public.advance_organization_permissions();


-- Name: organizations organization_profile_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_profile_change AFTER UPDATE ON public.organizations FOR EACH ROW WHEN (((old.metadata_version)::text IS DISTINCT FROM (new.metadata_version)::text)) EXECUTE FUNCTION public.core_capture_organization_profile();


-- Name: organizations organization_profile_version; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER organization_profile_version BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.core_guard_organization_profile();


-- Name: project_memberships project_administrator_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER project_administrator_guard BEFORE DELETE OR UPDATE ON public.project_memberships FOR EACH ROW EXECUTE FUNCTION public.core_last_project_administrator();


-- Name: project_memberships project_memberships_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER project_memberships_generation AFTER INSERT OR DELETE OR UPDATE ON public.project_memberships FOR EACH ROW EXECUTE FUNCTION public.advance_organization_permissions();


-- Name: project_team_role_grants project_team_administrator_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER project_team_administrator_guard BEFORE DELETE OR UPDATE ON public.project_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_last_project_administrator();


-- Name: project_team_role_grants project_team_grants_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER project_team_grants_generation AFTER INSERT OR DELETE OR UPDATE ON public.project_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: project_team_role_grants project_team_grants_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER project_team_grants_scope BEFORE UPDATE ON public.project_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_team_grant_scope_immutable();


-- Name: projects projects_organization_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER projects_organization_immutable BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.protect_project_organization();


-- Name: publication_activations publication_activation_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_activation_scope BEFORE INSERT ON public.publication_activations FOR EACH ROW EXECUTE FUNCTION public.core_activation_scope();


-- Name: publication_activations publication_activations_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_activations_immutable BEFORE DELETE OR UPDATE ON public.publication_activations FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: publication_api_payloads publication_api_payloads_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_api_payloads_immutable BEFORE DELETE OR UPDATE ON public.publication_api_payloads FOR EACH ROW EXECUTE FUNCTION public.core_publication_api_payload_immutable();


-- Name: publication_api_payloads publication_api_payloads_target_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_api_payloads_target_guard BEFORE INSERT ON public.publication_api_payloads FOR EACH ROW EXECUTE FUNCTION public.core_publication_api_payload_target_guard();


-- Name: publication_build_artifacts publication_build_artifacts_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_build_artifacts_immutable BEFORE DELETE OR UPDATE ON public.publication_build_artifacts FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: publication_builds publication_build_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_build_guard BEFORE INSERT OR DELETE OR UPDATE ON public.publication_builds FOR EACH ROW EXECUTE FUNCTION public.core_publication_build_guard();


-- Name: publication_build_intents publication_build_intent_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_build_intent_scope BEFORE INSERT OR DELETE OR UPDATE ON public.publication_build_intents FOR EACH ROW EXECUTE FUNCTION public.core_activation_scope();


-- Name: publication_faq_payloads publication_faq_payloads_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_faq_payloads_immutable BEFORE DELETE OR UPDATE ON public.publication_faq_payloads FOR EACH ROW EXECUTE FUNCTION public.core_publication_faq_payload_immutable();


-- Name: publication_reference_diagnostics publication_reference_diagnostics_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_reference_diagnostics_immutable BEFORE DELETE OR UPDATE ON public.publication_reference_diagnostics FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: publication_rollbacks publication_rollback_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_rollback_scope BEFORE INSERT ON public.publication_rollbacks FOR EACH ROW EXECUTE FUNCTION public.core_rollback_scope();


-- Name: publication_rollbacks publication_rollbacks_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publication_rollbacks_immutable BEFORE DELETE OR UPDATE ON public.publication_rollbacks FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: publications publications_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publications_immutable BEFORE DELETE OR UPDATE ON public.publications FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: publications publications_snapshot_no_monotonic_insert; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER publications_snapshot_no_monotonic_insert BEFORE INSERT ON public.publications FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_no_guard();


-- Name: site_activation_heads site_activation_head_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_activation_head_scope BEFORE INSERT OR DELETE OR UPDATE ON public.site_activation_heads FOR EACH ROW EXECUTE FUNCTION public.core_activation_scope();


-- Name: sites site_activation_pointer_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE CONSTRAINT TRIGGER site_activation_pointer_guard AFTER INSERT OR UPDATE ON public.sites DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_activation_pointer();


-- Name: site_theme site_appearance_shape; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_appearance_shape BEFORE INSERT OR UPDATE ON public.site_theme FOR EACH ROW EXECUTE FUNCTION public.core_site_appearance_shape();


-- Name: site_audience_confirmations site_audience_confirmation_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_audience_confirmation_scope BEFORE INSERT OR UPDATE ON public.site_audience_confirmations FOR EACH ROW EXECUTE FUNCTION public.core_site_audience_confirmation_scope();


-- Name: site_audience_confirmations site_audience_confirmation_shape; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_audience_confirmation_shape BEFORE INSERT OR UPDATE ON public.site_audience_confirmations FOR EACH ROW EXECUTE FUNCTION public.core_site_audience_confirmation_shape();


-- Name: site_deactivations site_deactivation_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_deactivation_scope BEFORE INSERT ON public.site_deactivations FOR EACH ROW EXECUTE FUNCTION public.core_site_deactivation_scope();


-- Name: site_deactivations site_deactivations_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_deactivations_immutable BEFORE DELETE OR UPDATE ON public.site_deactivations FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: site_entrypoints site_entrypoints_identity; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_entrypoints_identity BEFORE DELETE OR UPDATE ON public.site_entrypoints FOR EACH ROW EXECUTE FUNCTION public.core_site_entrypoint_identity();


-- Name: site_entrypoints site_entrypoints_scope_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_entrypoints_scope_guard BEFORE INSERT OR UPDATE ON public.site_entrypoints FOR EACH ROW EXECUTE FUNCTION public.core_site_entrypoint_scope_guard();


-- Name: site_navigation site_navigation_shape; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_navigation_shape BEFORE INSERT OR UPDATE ON public.site_navigation FOR EACH ROW EXECUTE FUNCTION public.core_site_navigation_shape();


-- Name: project_site_pins site_pin_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_pin_scope BEFORE INSERT OR UPDATE ON public.project_site_pins FOR EACH ROW EXECUTE FUNCTION public.core_site_pin_scope();


-- Name: site_previews site_preview_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_preview_scope BEFORE INSERT ON public.site_previews FOR EACH ROW EXECUTE FUNCTION public.core_site_preview_scope();


-- Name: site_previews site_previews_immutable; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_previews_immutable BEFORE DELETE OR UPDATE ON public.site_previews FOR EACH ROW EXECUTE FUNCTION public.core_publication_snapshot_immutable();


-- Name: sites site_rollback_pointer_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE CONSTRAINT TRIGGER site_rollback_pointer_guard AFTER UPDATE ON public.sites DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.core_rollback_pointer();


-- Name: site_runtimes site_runtimes_identity_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_runtimes_identity_guard BEFORE DELETE OR UPDATE ON public.site_runtimes FOR EACH ROW EXECUTE FUNCTION public.core_site_runtime_identity_guard();


-- Name: sites site_serving_state_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_serving_state_guard BEFORE UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.core_site_serving_state();


-- Name: site_sources site_source_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_source_scope BEFORE INSERT OR UPDATE ON public.site_sources FOR EACH ROW EXECUTE FUNCTION public.core_site_source_scope();


-- Name: site_theme site_theme_shape; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER site_theme_shape BEFORE INSERT OR UPDATE ON public.site_theme FOR EACH ROW EXECUTE FUNCTION public.core_site_theme_shape();


-- Name: sites sites_identity_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER sites_identity_guard BEFORE UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.core_site_identity_guard();


-- Name: sites sites_org_slug_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER sites_org_slug_guard BEFORE INSERT OR UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.core_guard_site_org_and_slug();


-- Name: snippet_working_copies snippet_draft_basis; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippet_draft_basis BEFORE INSERT OR UPDATE ON public.snippet_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_snippet_draft_basis();


-- Name: snippet_working_copies snippet_draft_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippet_draft_changed AFTER INSERT OR UPDATE ON public.snippet_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_snippet_changed();


-- Name: snippet_revisions snippet_revision_changed; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippet_revision_changed AFTER INSERT OR UPDATE ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_snippet_changed();


-- Name: snippet_revisions snippet_revisions_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippet_revisions_guard BEFORE DELETE OR UPDATE ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_snippet_revision_guard();


-- Name: snippet_revisions snippet_revisions_monotonic_insert; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippet_revisions_monotonic_insert BEFORE INSERT ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_snippet_revision_next();


-- Name: snippets snippets_identity_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER snippets_identity_guard BEFORE UPDATE ON public.snippets FOR EACH ROW EXECUTE FUNCTION public.core_snippet_identity_guard();


-- Name: space_role_grants space_grants_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_grants_generation AFTER INSERT OR DELETE OR UPDATE ON public.space_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: space_role_grants space_grants_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_grants_scope BEFORE UPDATE ON public.space_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_permission_scope_immutable();


-- Name: spaces space_metadata_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_metadata_guard BEFORE INSERT OR UPDATE OF slug, owner_user_id, owner_team_id ON public.spaces FOR EACH ROW EXECUTE FUNCTION public.core_guard_space_metadata();


-- Name: spaces space_mode_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_mode_generation AFTER UPDATE OF permission_mode ON public.spaces FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: space_nodes space_node_hierarchy; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_node_hierarchy BEFORE INSERT OR UPDATE ON public.space_nodes FOR EACH ROW EXECUTE FUNCTION public.core_space_node_hierarchy();


-- Name: spaces space_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_scope BEFORE UPDATE ON public.spaces FOR EACH ROW EXECUTE FUNCTION public.core_permission_scope_immutable();


-- Name: space_team_role_grants space_team_grants_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_team_grants_generation AFTER INSERT OR DELETE OR UPDATE ON public.space_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: space_team_role_grants space_team_grants_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER space_team_grants_scope BEFORE UPDATE ON public.space_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_team_grant_scope_immutable();


-- Name: teams team_administrator_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER team_administrator_guard BEFORE DELETE OR UPDATE ON public.teams FOR EACH ROW EXECUTE FUNCTION public.core_last_project_administrator();


-- Name: team_memberships team_membership_administrator_guard; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER team_membership_administrator_guard BEFORE DELETE OR UPDATE ON public.team_memberships FOR EACH ROW EXECUTE FUNCTION public.core_last_project_administrator();


-- Name: team_memberships team_memberships_generation; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER team_memberships_generation AFTER INSERT OR DELETE OR UPDATE ON public.team_memberships FOR EACH ROW EXECUTE FUNCTION public.core_scope_permissions_generation();


-- Name: team_memberships team_memberships_scope; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER team_memberships_scope BEFORE UPDATE ON public.team_memberships FOR EACH ROW EXECUTE FUNCTION public.core_team_grant_scope_immutable();


-- Name: api_definition_revisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.api_definition_revisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('api_definition_revision');


-- Name: api_definitions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.api_definitions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('api_definition');


-- Name: asset_folders z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.asset_folders FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('asset_folder');


-- Name: asset_versions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.asset_versions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('asset_version');


-- Name: assets z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('asset');


-- Name: document_editorial_decisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.document_editorial_decisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('editorial_decision');


-- Name: document_revisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.document_revisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_revision');


-- Name: document_role_grants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.document_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_grant');


-- Name: document_variants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.document_variants FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_variant');


-- Name: document_working_copies z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.document_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_working_copy');


-- Name: documents z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document');


-- Name: faq_categories z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_categories FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_category_change('faq_category');


-- Name: faq_category_assignments z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_category_assignments FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_category_change('faq_category_assignment');


-- Name: faq_editorial_decisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_editorial_decisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_change('faq_editorial_decision');


-- Name: faq_revisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_revisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_change('faq_revision');


-- Name: faq_variants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_variants FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_change('faq_variant');


-- Name: faq_working_copies z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faq_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_change('faq_working_copy');


-- Name: faqs z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.faqs FOR EACH ROW EXECUTE FUNCTION public.core_capture_faq_change('faq');


-- Name: project_memberships z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.project_memberships FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('project_membership');


-- Name: project_site_pins z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.project_site_pins FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_pins');


-- Name: project_team_role_grants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.project_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('project_membership');


-- Name: projects z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('project');


-- Name: publication_activations z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.publication_activations FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('publication_activation');


-- Name: publication_build_intents z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.publication_build_intents FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('publication_build_intent');


-- Name: publication_builds z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.publication_builds FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('publication_build');


-- Name: publication_rollbacks z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.publication_rollbacks FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('publication_rollback');


-- Name: publications z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.publications FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('publication_snapshot');


-- Name: site_audience_confirmations z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE ON public.site_audience_confirmations FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_audience_confirmation');


-- Name: site_deactivations z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.site_deactivations FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_deactivation');


-- Name: site_entrypoints z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.site_entrypoints FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_entrypoint');


-- Name: site_navigation z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.site_navigation FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_navigation');


-- Name: site_previews z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT ON public.site_previews FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_preview');


-- Name: site_sources z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.site_sources FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_sources');


-- Name: site_theme z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.site_theme FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site_theme');


-- Name: sites z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('site');


-- Name: snippet_revisions z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.snippet_revisions FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('snippet_revision');


-- Name: snippet_working_copies z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.snippet_working_copies FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('snippet_working_copy');


-- Name: snippets z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.snippets FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('snippet');


-- Name: space_nodes z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.space_nodes FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('space_node');


-- Name: space_role_grants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.space_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('space_grant');


-- Name: space_team_role_grants z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.space_team_role_grants FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('space_grant');


-- Name: spaces z_core_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_core_change AFTER INSERT OR DELETE OR UPDATE ON public.spaces FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('space');


-- Name: site_runtimes z_organization_site_runtime_change; Type: TRIGGER; Schema: public; Owner: -

CREATE TRIGGER z_organization_site_runtime_change AFTER INSERT OR UPDATE ON public.site_runtimes FOR EACH ROW EXECUTE FUNCTION public.core_capture_site_runtime();


-- Name: ai_chunk_embedding_cache ai_chunk_embedding_cache_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_chunk_embedding_cache
    ADD CONSTRAINT ai_chunk_embedding_cache_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: ai_jobs ai_jobs_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: ai_jobs ai_jobs_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: ai_jobs ai_jobs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_jobs
    ADD CONSTRAINT ai_jobs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: ai_usage_events ai_usage_events_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: ai_usage_events ai_usage_events_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: ai_usage_events ai_usage_events_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


-- Name: ai_usage_events ai_usage_events_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE SET NULL;


-- Name: api_definition_list_snapshots api_definition_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_list_snapshots
    ADD CONSTRAINT api_definition_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: api_definition_requests api_definition_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_requests
    ADD CONSTRAINT api_definition_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: api_definition_requests api_definition_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_requests
    ADD CONSTRAINT api_definition_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: api_definition_revision_list_snapshots api_definition_revision_list_snapshots_api_definition_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revision_list_snapshots
    ADD CONSTRAINT api_definition_revision_list_snapshots_api_definition_id_fkey FOREIGN KEY (api_definition_id) REFERENCES public.api_definitions(id);


-- Name: api_definition_revision_list_snapshots api_definition_revision_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revision_list_snapshots
    ADD CONSTRAINT api_definition_revision_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: api_definition_revisions api_definition_revisions_api_definition_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revisions
    ADD CONSTRAINT api_definition_revisions_api_definition_id_fkey FOREIGN KEY (api_definition_id) REFERENCES public.api_definitions(id);


-- Name: api_definition_revisions api_definition_revisions_imported_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definition_revisions
    ADD CONSTRAINT api_definition_revisions_imported_by_fkey FOREIGN KEY (imported_by) REFERENCES public.users(id);


-- Name: api_definitions api_definitions_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id);


-- Name: api_definitions api_definitions_owner_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_owner_team_id_fkey FOREIGN KEY (owner_team_id) REFERENCES public.teams(id);


-- Name: api_definitions api_definitions_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id);


-- Name: api_definitions api_definitions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.api_definitions
    ADD CONSTRAINT api_definitions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_cleanup_candidates asset_cleanup_candidates_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_candidates
    ADD CONSTRAINT asset_cleanup_candidates_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.asset_cleanup_jobs(id);


-- Name: asset_cleanup_jobs asset_cleanup_jobs_confirmed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_jobs
    ADD CONSTRAINT asset_cleanup_jobs_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES public.users(id);


-- Name: asset_cleanup_jobs asset_cleanup_jobs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_jobs
    ADD CONSTRAINT asset_cleanup_jobs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_cleanup_jobs asset_cleanup_jobs_started_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_jobs
    ADD CONSTRAINT asset_cleanup_jobs_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.users(id);


-- Name: asset_cleanup_objects asset_cleanup_objects_job_id_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_objects
    ADD CONSTRAINT asset_cleanup_objects_job_id_asset_id_fkey FOREIGN KEY (job_id, asset_id) REFERENCES public.asset_cleanup_candidates(job_id, asset_id);


-- Name: asset_cleanup_requests asset_cleanup_requests_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_requests
    ADD CONSTRAINT asset_cleanup_requests_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.asset_cleanup_jobs(id);


-- Name: asset_cleanup_requests asset_cleanup_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_requests
    ADD CONSTRAINT asset_cleanup_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_cleanup_requests asset_cleanup_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_cleanup_requests
    ADD CONSTRAINT asset_cleanup_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_content_references asset_content_references_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_content_references
    ADD CONSTRAINT asset_content_references_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_create_requests asset_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_create_requests
    ADD CONSTRAINT asset_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_create_requests asset_create_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_create_requests
    ADD CONSTRAINT asset_create_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_folder_create_requests asset_folder_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folder_create_requests
    ADD CONSTRAINT asset_folder_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_folder_create_requests asset_folder_create_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folder_create_requests
    ADD CONSTRAINT asset_folder_create_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_folders asset_folders_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_folders
    ADD CONSTRAINT asset_folders_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: asset_list_snapshots asset_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_list_snapshots
    ADD CONSTRAINT asset_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_list_snapshots asset_list_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_list_snapshots
    ADD CONSTRAINT asset_list_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_move_requests asset_move_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_move_requests
    ADD CONSTRAINT asset_move_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_move_requests asset_move_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_move_requests
    ADD CONSTRAINT asset_move_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: asset_preview_attempts asset_preview_attempts_asset_id_version_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_attempts
    ADD CONSTRAINT asset_preview_attempts_asset_id_version_fkey FOREIGN KEY (asset_id, version) REFERENCES public.asset_preview_jobs(asset_id, version) ON DELETE CASCADE;


-- Name: asset_preview_jobs asset_preview_jobs_asset_id_version_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_preview_jobs
    ADD CONSTRAINT asset_preview_jobs_asset_id_version_fkey FOREIGN KEY (asset_id, version) REFERENCES public.asset_versions(asset_id, version) ON DELETE CASCADE;


-- Name: asset_query_cursors asset_query_cursors_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_query_cursors
    ADD CONSTRAINT asset_query_cursors_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id) ON DELETE CASCADE;


-- Name: asset_query_cursors asset_query_cursors_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_query_cursors
    ADD CONSTRAINT asset_query_cursors_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: asset_version_create_requests asset_version_create_requests_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_create_requests
    ADD CONSTRAINT asset_version_create_requests_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.assets(id);


-- Name: asset_version_create_requests asset_version_create_requests_asset_id_version_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_create_requests
    ADD CONSTRAINT asset_version_create_requests_asset_id_version_fkey FOREIGN KEY (asset_id, version) REFERENCES public.asset_versions(asset_id, version);


-- Name: asset_version_create_requests asset_version_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_create_requests
    ADD CONSTRAINT asset_version_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_version_list_snapshots asset_version_list_snapshots_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_list_snapshots
    ADD CONSTRAINT asset_version_list_snapshots_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.assets(id);


-- Name: asset_version_list_snapshots asset_version_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_version_list_snapshots
    ADD CONSTRAINT asset_version_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: asset_versions asset_versions_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.asset_versions
    ADD CONSTRAINT asset_versions_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.assets(id);


-- Name: assets assets_folder_same_project; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_folder_same_project FOREIGN KEY (project_id, folder_id) REFERENCES public.asset_folders(project_id, id);


-- Name: assets assets_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: auth_login_selections auth_login_selections_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_login_selections
    ADD CONSTRAINT auth_login_selections_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


-- Name: auth_sessions auth_sessions_organization_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_organization_id_user_id_fkey FOREIGN KEY (organization_id, user_id) REFERENCES public.organization_memberships(organization_id, user_id) ON DELETE CASCADE;


-- Name: auth_sessions auth_sessions_provider_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_provider_id_organization_id_fkey FOREIGN KEY (provider_id, organization_id) REFERENCES public.organization_identity_providers(id, organization_id) ON DELETE CASCADE;


-- Name: core_change_audit core_change_audit_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.core_change_audit
    ADD CONSTRAINT core_change_audit_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);


-- Name: core_change_audit core_change_audit_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.core_change_audit
    ADD CONSTRAINT core_change_audit_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.outbox_events(id);


-- Name: core_change_audit core_change_audit_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.core_change_audit
    ADD CONSTRAINT core_change_audit_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: document_annotation_comments document_annotation_comments_author_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_annotation_comments document_annotation_comments_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


-- Name: document_annotation_comments document_annotation_comments_idempotency_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_idempotency_principal_id_fkey FOREIGN KEY (idempotency_principal_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_annotation_comments document_annotation_comments_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: document_annotation_comments document_annotation_comments_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: document_annotation_comments document_annotation_comments_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_comments
    ADD CONSTRAINT document_annotation_comments_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_comment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_comment_id_fkey FOREIGN KEY (comment_id) REFERENCES public.document_annotation_comments(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_mentioned_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_mentioned_user_id_fkey FOREIGN KEY (mentioned_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: document_annotation_mentions document_annotation_mentions_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_mentions
    ADD CONSTRAINT document_annotation_mentions_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE;


-- Name: document_annotation_threads document_annotation_threads_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_annotation_threads document_annotation_threads_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


-- Name: document_annotation_threads document_annotation_threads_idempotency_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_idempotency_principal_id_fkey FOREIGN KEY (idempotency_principal_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_annotation_threads document_annotation_threads_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: document_annotation_threads document_annotation_threads_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: document_annotation_threads document_annotation_threads_resolved_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_resolved_by_user_id_fkey FOREIGN KEY (resolved_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_annotation_threads document_annotation_threads_variant_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_annotation_threads
    ADD CONSTRAINT document_annotation_threads_variant_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale) ON DELETE CASCADE;


-- Name: document_create_requests document_create_requests_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_create_requests
    ADD CONSTRAINT document_create_requests_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id);


-- Name: document_create_requests document_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_create_requests
    ADD CONSTRAINT document_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: document_create_requests document_create_requests_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_create_requests
    ADD CONSTRAINT document_create_requests_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: document_duplicate_requests document_duplicate_requests_created_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_duplicate_requests
    ADD CONSTRAINT document_duplicate_requests_created_document_id_fkey FOREIGN KEY (created_document_id) REFERENCES public.documents(id);


-- Name: document_duplicate_requests document_duplicate_requests_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_duplicate_requests
    ADD CONSTRAINT document_duplicate_requests_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id);


-- Name: document_duplicate_requests document_duplicate_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_duplicate_requests
    ADD CONSTRAINT document_duplicate_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: document_editorial_decisions document_editorial_decisions_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);


-- Name: document_editorial_decisions document_editorial_decisions_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: document_editorial_decisions document_editorial_decisions_document_id_locale_revision_n_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_document_id_locale_revision_n_fkey FOREIGN KEY (document_id, locale, revision_no) REFERENCES public.document_revisions(document_id, locale, revision_no);


-- Name: document_list_snapshots document_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_list_snapshots
    ADD CONSTRAINT document_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: document_list_snapshots document_list_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_list_snapshots
    ADD CONSTRAINT document_list_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: document_revisions document_revisions_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_revisions
    ADD CONSTRAINT document_revisions_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: document_role_grants document_role_grants_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_role_grants
    ADD CONSTRAINT document_role_grants_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id);


-- Name: document_role_grants document_role_grants_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_role_grants
    ADD CONSTRAINT document_role_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


-- Name: document_transfer_jobs document_transfer_jobs_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_transfer_jobs
    ADD CONSTRAINT document_transfer_jobs_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: document_transfer_jobs document_transfer_jobs_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_transfer_jobs
    ADD CONSTRAINT document_transfer_jobs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: document_transfer_jobs document_transfer_jobs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_transfer_jobs
    ADD CONSTRAINT document_transfer_jobs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: document_transfer_jobs document_transfer_jobs_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_transfer_jobs
    ADD CONSTRAINT document_transfer_jobs_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE SET NULL;


-- Name: document_variant_create_requests document_variant_create_requests_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variant_create_requests
    ADD CONSTRAINT document_variant_create_requests_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id);


-- Name: document_variant_create_requests document_variant_create_requests_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variant_create_requests
    ADD CONSTRAINT document_variant_create_requests_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: document_variant_create_requests document_variant_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variant_create_requests
    ADD CONSTRAINT document_variant_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: document_variants document_variants_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variants
    ADD CONSTRAINT document_variants_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id);


-- Name: document_variants document_variants_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variants
    ADD CONSTRAINT document_variants_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id);


-- Name: document_variants document_variants_document_id_locale_approved_revision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variants
    ADD CONSTRAINT document_variants_document_id_locale_approved_revision_fkey FOREIGN KEY (document_id, locale, approved_revision) REFERENCES public.document_revisions(document_id, locale, revision_no);


-- Name: document_variants document_variants_document_id_locale_review_revision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_variants
    ADD CONSTRAINT document_variants_document_id_locale_review_revision_fkey FOREIGN KEY (document_id, locale, review_revision) REFERENCES public.document_revisions(document_id, locale, revision_no);


-- Name: document_working_copies document_working_copies_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.document_working_copies
    ADD CONSTRAINT document_working_copies_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: documents documents_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id);


-- Name: documents documents_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id);


-- Name: documents documents_project_id_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_project_id_space_id_fkey FOREIGN KEY (project_id, space_id) REFERENCES public.spaces(project_id, id);


-- Name: faq_categories faq_categories_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_categories
    ADD CONSTRAINT faq_categories_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: faq_category_assignments faq_category_assignments_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_category_assignments
    ADD CONSTRAINT faq_category_assignments_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.faq_categories(id);


-- Name: faq_category_assignments faq_category_assignments_faq_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_category_assignments
    ADD CONSTRAINT faq_category_assignments_faq_id_fkey FOREIGN KEY (faq_id) REFERENCES public.faqs(id);


-- Name: faq_editorial_decisions faq_editorial_decisions_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_editorial_decisions
    ADD CONSTRAINT faq_editorial_decisions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);


-- Name: faq_editorial_decisions faq_editorial_decisions_faq_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_editorial_decisions
    ADD CONSTRAINT faq_editorial_decisions_faq_id_locale_fkey FOREIGN KEY (faq_id, locale) REFERENCES public.faq_variants(faq_id, locale);


-- Name: faq_editorial_decisions faq_editorial_decisions_faq_id_locale_revision_no_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_editorial_decisions
    ADD CONSTRAINT faq_editorial_decisions_faq_id_locale_revision_no_fkey FOREIGN KEY (faq_id, locale, revision_no) REFERENCES public.faq_revisions(faq_id, locale, revision_no);


-- Name: faq_revision_action_requests faq_revision_action_requests_faq_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_action_requests
    ADD CONSTRAINT faq_revision_action_requests_faq_id_locale_fkey FOREIGN KEY (faq_id, locale) REFERENCES public.faq_variants(faq_id, locale);


-- Name: faq_revision_action_requests faq_revision_action_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_action_requests
    ADD CONSTRAINT faq_revision_action_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: faq_revision_list_snapshots faq_revision_list_snapshots_faq_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_list_snapshots
    ADD CONSTRAINT faq_revision_list_snapshots_faq_id_locale_fkey FOREIGN KEY (faq_id, locale) REFERENCES public.faq_variants(faq_id, locale);


-- Name: faq_revision_list_snapshots faq_revision_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revision_list_snapshots
    ADD CONSTRAINT faq_revision_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: faq_revisions faq_revisions_faq_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_revisions
    ADD CONSTRAINT faq_revisions_faq_id_locale_fkey FOREIGN KEY (faq_id, locale) REFERENCES public.faq_variants(faq_id, locale);


-- Name: faq_variants faq_variants_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_variants
    ADD CONSTRAINT faq_variants_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id);


-- Name: faq_variants faq_variants_faq_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_variants
    ADD CONSTRAINT faq_variants_faq_id_fkey FOREIGN KEY (faq_id) REFERENCES public.faqs(id);


-- Name: faq_variants faq_variants_faq_id_locale_approved_revision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_variants
    ADD CONSTRAINT faq_variants_faq_id_locale_approved_revision_fkey FOREIGN KEY (faq_id, locale, approved_revision) REFERENCES public.faq_revisions(faq_id, locale, revision_no);


-- Name: faq_variants faq_variants_faq_id_locale_review_revision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_variants
    ADD CONSTRAINT faq_variants_faq_id_locale_review_revision_fkey FOREIGN KEY (faq_id, locale, review_revision) REFERENCES public.faq_revisions(faq_id, locale, revision_no);


-- Name: faq_working_copies faq_working_copies_faq_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faq_working_copies
    ADD CONSTRAINT faq_working_copies_faq_id_locale_fkey FOREIGN KEY (faq_id, locale) REFERENCES public.faq_variants(faq_id, locale);


-- Name: faqs faqs_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faqs
    ADD CONSTRAINT faqs_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.users(id);


-- Name: faqs faqs_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.faqs
    ADD CONSTRAINT faqs_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: identity_credentials identity_credentials_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_credentials
    ADD CONSTRAINT identity_credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


-- Name: identity_credentials identity_credentials_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_credentials
    ADD CONSTRAINT identity_credentials_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: identity_credentials identity_credentials_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_credentials
    ADD CONSTRAINT identity_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


-- Name: identity_provider_accounts identity_provider_accounts_provider_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_provider_accounts
    ADD CONSTRAINT identity_provider_accounts_provider_id_organization_id_fkey FOREIGN KEY (provider_id, organization_id) REFERENCES public.organization_identity_providers(id, organization_id) ON DELETE CASCADE;


-- Name: identity_provider_accounts identity_provider_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.identity_provider_accounts
    ADD CONSTRAINT identity_provider_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


-- Name: mermaid_render_cache mermaid_render_cache_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.mermaid_render_cache
    ADD CONSTRAINT mermaid_render_cache_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


-- Name: mermaid_render_cache mermaid_render_cache_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.mermaid_render_cache
    ADD CONSTRAINT mermaid_render_cache_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: oidc_login_states oidc_login_states_provider_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.oidc_login_states
    ADD CONSTRAINT oidc_login_states_provider_id_organization_id_fkey FOREIGN KEY (provider_id, organization_id) REFERENCES public.organization_identity_providers(id, organization_id) ON DELETE CASCADE;


-- Name: organization_ai_settings organization_ai_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_ai_settings
    ADD CONSTRAINT organization_ai_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: organization_change_audit organization_change_audit_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_audit
    ADD CONSTRAINT organization_change_audit_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id);


-- Name: organization_change_audit organization_change_audit_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_audit
    ADD CONSTRAINT organization_change_audit_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.organization_change_outbox(id);


-- Name: organization_change_audit organization_change_audit_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_audit
    ADD CONSTRAINT organization_change_audit_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: organization_change_outbox organization_change_outbox_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_change_outbox
    ADD CONSTRAINT organization_change_outbox_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: organization_identity_providers organization_identity_providers_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_identity_providers
    ADD CONSTRAINT organization_identity_providers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


-- Name: organization_memberships organization_memberships_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: organization_memberships organization_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.organization_memberships
    ADD CONSTRAINT organization_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


-- Name: outbox_events outbox_events_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_ai_settings project_ai_settings_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_ai_settings
    ADD CONSTRAINT project_ai_settings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


-- Name: project_create_requests project_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_create_requests
    ADD CONSTRAINT project_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: project_create_requests project_create_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_create_requests
    ADD CONSTRAINT project_create_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_governance_snapshots project_governance_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_governance_snapshots
    ADD CONSTRAINT project_governance_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: project_governance_snapshots project_governance_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_governance_snapshots
    ADD CONSTRAINT project_governance_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_list_snapshots project_list_snapshots_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_list_snapshots
    ADD CONSTRAINT project_list_snapshots_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: project_list_snapshots project_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_list_snapshots
    ADD CONSTRAINT project_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: project_memberships project_memberships_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT project_memberships_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_memberships project_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_memberships
    ADD CONSTRAINT project_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


-- Name: project_site_pins project_site_pins_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_site_pins
    ADD CONSTRAINT project_site_pins_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_team_role_grants project_team_role_grants_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_team_role_grants
    ADD CONSTRAINT project_team_role_grants_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: project_team_role_grants project_team_role_grants_project_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_team_role_grants
    ADD CONSTRAINT project_team_role_grants_project_id_organization_id_fkey FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id);


-- Name: project_team_role_grants project_team_role_grants_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_team_role_grants
    ADD CONSTRAINT project_team_role_grants_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


-- Name: project_team_role_grants project_team_role_grants_team_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.project_team_role_grants
    ADD CONSTRAINT project_team_role_grants_team_id_organization_id_fkey FOREIGN KEY (team_id, organization_id) REFERENCES public.teams(id, organization_id) ON DELETE CASCADE;


-- Name: projects projects_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: publication_activation_requests publication_activation_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activation_requests
    ADD CONSTRAINT publication_activation_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_activation_requests publication_activation_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activation_requests
    ADD CONSTRAINT publication_activation_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_activations publication_activations_activated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_activated_by_fkey FOREIGN KEY (activated_by) REFERENCES public.users(id);


-- Name: publication_activations publication_activations_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: publication_activations publication_activations_previous_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_previous_build_id_fkey FOREIGN KEY (previous_build_id) REFERENCES public.publication_builds(id);


-- Name: publication_activations publication_activations_previous_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_previous_publication_id_fkey FOREIGN KEY (previous_publication_id) REFERENCES public.publications(id);


-- Name: publication_activations publication_activations_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: publication_activations publication_activations_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_activations publication_activations_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_activations
    ADD CONSTRAINT publication_activations_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_api_payloads publication_api_payloads_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_api_payloads
    ADD CONSTRAINT publication_api_payloads_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_build_artifacts publication_build_artifacts_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_artifacts
    ADD CONSTRAINT publication_build_artifacts_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: publication_build_inbox publication_build_inbox_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_inbox
    ADD CONSTRAINT publication_build_inbox_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: publication_build_intents publication_build_intents_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_id_fkey FOREIGN KEY (id) REFERENCES public.publication_builds(id);


-- Name: publication_build_intents publication_build_intents_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_build_intents publication_build_intents_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: publication_build_intents publication_build_intents_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_build_intents publication_build_intents_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_intents
    ADD CONSTRAINT publication_build_intents_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_build_list_snapshots publication_build_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_list_snapshots
    ADD CONSTRAINT publication_build_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_build_list_snapshots publication_build_list_snapshots_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_list_snapshots
    ADD CONSTRAINT publication_build_list_snapshots_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_build_requests publication_build_requests_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_requests
    ADD CONSTRAINT publication_build_requests_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: publication_build_requests publication_build_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_requests
    ADD CONSTRAINT publication_build_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_build_requests publication_build_requests_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_build_requests
    ADD CONSTRAINT publication_build_requests_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_builds publication_builds_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


-- Name: publication_builds publication_builds_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: publication_builds publication_builds_project_id_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_project_id_publication_id_fkey FOREIGN KEY (project_id, publication_id) REFERENCES public.publications(project_id, id);


-- Name: publication_builds publication_builds_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_builds publication_builds_retry_of_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_retry_of_fkey FOREIGN KEY (retry_of) REFERENCES public.publication_builds(id);


-- Name: publication_builds publication_builds_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_builds
    ADD CONSTRAINT publication_builds_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_create_requests publication_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_create_requests
    ADD CONSTRAINT publication_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_create_requests publication_create_requests_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_create_requests
    ADD CONSTRAINT publication_create_requests_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_create_requests publication_create_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_create_requests
    ADD CONSTRAINT publication_create_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_faq_payloads publication_faq_payloads_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_faq_payloads
    ADD CONSTRAINT publication_faq_payloads_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_history_list_snapshots publication_history_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_history_list_snapshots
    ADD CONSTRAINT publication_history_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_history_list_snapshots publication_history_list_snapshots_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_history_list_snapshots
    ADD CONSTRAINT publication_history_list_snapshots_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_list_snapshots publication_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_list_snapshots
    ADD CONSTRAINT publication_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_list_snapshots publication_list_snapshots_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_list_snapshots
    ADD CONSTRAINT publication_list_snapshots_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_reference_diagnostics publication_reference_diagnostics_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_reference_diagnostics
    ADD CONSTRAINT publication_reference_diagnostics_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_rollback_requests publication_rollback_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollback_requests
    ADD CONSTRAINT publication_rollback_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: publication_rollback_requests publication_rollback_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollback_requests
    ADD CONSTRAINT publication_rollback_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publication_rollbacks publication_rollbacks_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: publication_rollbacks publication_rollbacks_previous_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_previous_build_id_fkey FOREIGN KEY (previous_build_id) REFERENCES public.publication_builds(id);


-- Name: publication_rollbacks publication_rollbacks_previous_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_previous_publication_id_fkey FOREIGN KEY (previous_publication_id) REFERENCES public.publications(id);


-- Name: publication_rollbacks publication_rollbacks_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: publication_rollbacks publication_rollbacks_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: publication_rollbacks publication_rollbacks_rolled_back_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_rolled_back_by_fkey FOREIGN KEY (rolled_back_by) REFERENCES public.users(id);


-- Name: publication_rollbacks publication_rollbacks_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publication_rollbacks
    ADD CONSTRAINT publication_rollbacks_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: publications publications_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


-- Name: publications publications_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: publications publications_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.publications
    ADD CONSTRAINT publications_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: revision_action_requests revision_action_requests_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_action_requests
    ADD CONSTRAINT revision_action_requests_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: revision_action_requests revision_action_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_action_requests
    ADD CONSTRAINT revision_action_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: revision_list_snapshots revision_list_snapshots_document_id_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_list_snapshots
    ADD CONSTRAINT revision_list_snapshots_document_id_locale_fkey FOREIGN KEY (document_id, locale) REFERENCES public.document_variants(document_id, locale);


-- Name: revision_list_snapshots revision_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.revision_list_snapshots
    ADD CONSTRAINT revision_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_activation_heads site_activation_heads_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_activation_heads
    ADD CONSTRAINT site_activation_heads_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: site_activation_heads site_activation_heads_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_activation_heads
    ADD CONSTRAINT site_activation_heads_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_ai_settings site_ai_settings_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_ai_settings
    ADD CONSTRAINT site_ai_settings_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE CASCADE;


-- Name: site_audience_confirmation_requests site_audience_confirmation_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmation_requests
    ADD CONSTRAINT site_audience_confirmation_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_audience_confirmation_requests site_audience_confirmation_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmation_requests
    ADD CONSTRAINT site_audience_confirmation_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_audience_confirmations site_audience_confirmations_confirmed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmations
    ADD CONSTRAINT site_audience_confirmations_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES public.users(id);


-- Name: site_audience_confirmations site_audience_confirmations_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmations
    ADD CONSTRAINT site_audience_confirmations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: site_audience_confirmations site_audience_confirmations_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_audience_confirmations
    ADD CONSTRAINT site_audience_confirmations_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_create_requests site_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_create_requests
    ADD CONSTRAINT site_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_create_requests site_create_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_create_requests
    ADD CONSTRAINT site_create_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: site_create_requests site_create_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_create_requests
    ADD CONSTRAINT site_create_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_deactivate_requests site_deactivate_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivate_requests
    ADD CONSTRAINT site_deactivate_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_deactivate_requests site_deactivate_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivate_requests
    ADD CONSTRAINT site_deactivate_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_deactivations site_deactivations_build_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_build_id_fkey FOREIGN KEY (build_id) REFERENCES public.publication_builds(id);


-- Name: site_deactivations site_deactivations_deactivated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_deactivated_by_fkey FOREIGN KEY (deactivated_by) REFERENCES public.users(id);


-- Name: site_deactivations site_deactivations_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: site_deactivations site_deactivations_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: site_deactivations site_deactivations_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_deactivations
    ADD CONSTRAINT site_deactivations_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_entrypoint_create_requests site_entrypoint_create_requests_entrypoint_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoint_create_requests
    ADD CONSTRAINT site_entrypoint_create_requests_entrypoint_id_fkey FOREIGN KEY (entrypoint_id) REFERENCES public.site_entrypoints(id);


-- Name: site_entrypoint_create_requests site_entrypoint_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoint_create_requests
    ADD CONSTRAINT site_entrypoint_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_entrypoint_create_requests site_entrypoint_create_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoint_create_requests
    ADD CONSTRAINT site_entrypoint_create_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_entrypoints site_entrypoints_runtime_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoints
    ADD CONSTRAINT site_entrypoints_runtime_id_fkey FOREIGN KEY (runtime_id) REFERENCES public.site_runtimes(id);


-- Name: site_entrypoints site_entrypoints_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_entrypoints
    ADD CONSTRAINT site_entrypoints_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_list_snapshots site_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_list_snapshots
    ADD CONSTRAINT site_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_list_snapshots site_list_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_list_snapshots
    ADD CONSTRAINT site_list_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: site_navigation site_navigation_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_navigation
    ADD CONSTRAINT site_navigation_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_preview_requests site_preview_requests_preview_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_preview_requests
    ADD CONSTRAINT site_preview_requests_preview_id_fkey FOREIGN KEY (preview_id) REFERENCES public.site_previews(id);


-- Name: site_preview_requests site_preview_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_preview_requests
    ADD CONSTRAINT site_preview_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_preview_requests site_preview_requests_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_preview_requests
    ADD CONSTRAINT site_preview_requests_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_previews site_previews_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_previews
    ADD CONSTRAINT site_previews_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


-- Name: site_previews site_previews_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_previews
    ADD CONSTRAINT site_previews_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: site_previews site_previews_publication_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_previews
    ADD CONSTRAINT site_previews_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES public.publications(id);


-- Name: site_previews site_previews_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_previews
    ADD CONSTRAINT site_previews_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_runtime_create_requests site_runtime_create_requests_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtime_create_requests
    ADD CONSTRAINT site_runtime_create_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: site_runtime_create_requests site_runtime_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtime_create_requests
    ADD CONSTRAINT site_runtime_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: site_runtime_create_requests site_runtime_create_requests_runtime_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtime_create_requests
    ADD CONSTRAINT site_runtime_create_requests_runtime_id_fkey FOREIGN KEY (runtime_id) REFERENCES public.site_runtimes(id);


-- Name: site_runtimes site_runtimes_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_runtimes
    ADD CONSTRAINT site_runtimes_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: site_sources site_sources_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_sources
    ADD CONSTRAINT site_sources_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: site_theme site_theme_site_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.site_theme
    ADD CONSTRAINT site_theme_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id);


-- Name: sites sites_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


-- Name: sites sites_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id);


-- Name: sites sites_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: snippet_list_snapshots snippet_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_list_snapshots
    ADD CONSTRAINT snippet_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: snippet_requests snippet_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_requests
    ADD CONSTRAINT snippet_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: snippet_revisions snippet_revisions_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_revisions
    ADD CONSTRAINT snippet_revisions_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id);


-- Name: snippet_revisions snippet_revisions_snippet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_revisions
    ADD CONSTRAINT snippet_revisions_snippet_id_fkey FOREIGN KEY (snippet_id) REFERENCES public.snippets(id);


-- Name: snippet_working_copies snippet_working_copies_snippet_id_approved_revision_locale_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_working_copies
    ADD CONSTRAINT snippet_working_copies_snippet_id_approved_revision_locale_fkey FOREIGN KEY (snippet_id, approved_revision, locale) REFERENCES public.snippet_revisions(snippet_id, revision_no, locale);


-- Name: snippet_working_copies snippet_working_copies_snippet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippet_working_copies
    ADD CONSTRAINT snippet_working_copies_snippet_id_fkey FOREIGN KEY (snippet_id) REFERENCES public.snippets(id);


-- Name: snippets snippets_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.snippets
    ADD CONSTRAINT snippets_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: space_create_requests space_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_create_requests
    ADD CONSTRAINT space_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: space_create_requests space_create_requests_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_create_requests
    ADD CONSTRAINT space_create_requests_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: space_create_requests space_create_requests_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_create_requests
    ADD CONSTRAINT space_create_requests_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: space_folder_create_requests space_folder_create_requests_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_folder_create_requests
    ADD CONSTRAINT space_folder_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: space_folder_create_requests space_folder_create_requests_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_folder_create_requests
    ADD CONSTRAINT space_folder_create_requests_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: space_list_snapshots space_list_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_list_snapshots
    ADD CONSTRAINT space_list_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: space_list_snapshots space_list_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_list_snapshots
    ADD CONSTRAINT space_list_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: space_nodes space_nodes_space_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_space_id_document_id_fkey FOREIGN KEY (space_id, document_id) REFERENCES public.documents(space_id, id);


-- Name: space_nodes space_nodes_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: space_nodes space_nodes_space_id_parent_node_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_nodes
    ADD CONSTRAINT space_nodes_space_id_parent_node_id_fkey FOREIGN KEY (space_id, parent_node_id) REFERENCES public.space_nodes(space_id, id);


-- Name: space_owner_candidate_snapshots space_owner_candidate_snapshots_principal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_owner_candidate_snapshots
    ADD CONSTRAINT space_owner_candidate_snapshots_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id);


-- Name: space_owner_candidate_snapshots space_owner_candidate_snapshots_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_owner_candidate_snapshots
    ADD CONSTRAINT space_owner_candidate_snapshots_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: space_role_grants space_role_grants_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_role_grants
    ADD CONSTRAINT space_role_grants_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: space_role_grants space_role_grants_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_role_grants
    ADD CONSTRAINT space_role_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


-- Name: space_team_role_grants space_team_role_grants_project_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_project_id_organization_id_fkey FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id);


-- Name: space_team_role_grants space_team_role_grants_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id);


-- Name: space_team_role_grants space_team_role_grants_space_id_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_space_id_project_id_fkey FOREIGN KEY (space_id, project_id) REFERENCES public.spaces(id, project_id);


-- Name: space_team_role_grants space_team_role_grants_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


-- Name: space_team_role_grants space_team_role_grants_team_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.space_team_role_grants
    ADD CONSTRAINT space_team_role_grants_team_id_organization_id_fkey FOREIGN KEY (team_id, organization_id) REFERENCES public.teams(id, organization_id) ON DELETE CASCADE;


-- Name: spaces spaces_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT spaces_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id);


-- Name: team_memberships team_memberships_organization_id_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_organization_id_user_id_fkey FOREIGN KEY (organization_id, user_id) REFERENCES public.organization_memberships(organization_id, user_id) ON DELETE CASCADE;


-- Name: team_memberships team_memberships_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


-- Name: team_memberships team_memberships_team_id_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_team_id_organization_id_fkey FOREIGN KEY (team_id, organization_id) REFERENCES public.teams(id, organization_id) ON DELETE CASCADE;


-- Name: teams teams_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);

-- Initial singleton state row required for asset preview backfill tracking.
INSERT INTO public.asset_preview_backfill DEFAULT VALUES;
