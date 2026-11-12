-- P2-T035: transactional reference ledger and durable cleanup journal.
-- The backfill and trigger installation commit together. An upgrade unable to
-- decode a retained FAQ payload fails before enabling the cleanup worker.
CREATE TABLE asset_cleanup_jobs (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  started_by core_id NOT NULL REFERENCES users(id),
  confirmed_by core_id REFERENCES users(id),
  confirmed_at timestamptz,
  state text NOT NULL DEFAULT 'scanning' CHECK (state IN
    ('scanning','awaiting_confirmation','running','completed','failed','cancelled')),
  scan_after text NOT NULL DEFAULT '',
  scanned_count integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL))
);
CREATE UNIQUE INDEX asset_cleanup_one_active ON asset_cleanup_jobs(project_id)
  WHERE state IN ('scanning','awaiting_confirmation','running','failed');
CREATE INDEX asset_cleanup_project_history ON asset_cleanup_jobs(project_id, started_at DESC, id);
CREATE INDEX asset_cleanup_runnable ON asset_cleanup_jobs(updated_at, id)
  WHERE state IN ('scanning','running');

CREATE TABLE asset_cleanup_requests (
  project_id core_id NOT NULL REFERENCES projects(id),
  principal_id core_id NOT NULL REFERENCES users(id),
  request_key text NOT NULL,
  job_id core_id NOT NULL REFERENCES asset_cleanup_jobs(id),
  PRIMARY KEY (project_id, principal_id, request_key)
);

CREATE TABLE asset_cleanup_candidates (
  job_id core_id NOT NULL REFERENCES asset_cleanup_jobs(id),
  asset_id core_id NOT NULL,
  name text NOT NULL,
  metadata_version core_token NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN
    ('pending','reclaiming','deleted','skipped','failed')),
  retired_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (job_id, asset_id),
  CHECK ((retired_at IS NOT NULL) = (state IN ('reclaiming','deleted','failed')))
);
CREATE INDEX asset_cleanup_candidate_state ON asset_cleanup_candidates(job_id, state, asset_id);
CREATE UNIQUE INDEX asset_cleanup_retired_identity ON asset_cleanup_candidates(asset_id)
  WHERE retired_at IS NOT NULL;
CREATE TABLE asset_cleanup_objects (
  job_id core_id NOT NULL,
  asset_id core_id NOT NULL,
  version core_revision NOT NULL,
  object_key text NOT NULL UNIQUE,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= attempts),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  PRIMARY KEY (job_id, asset_id, version),
  FOREIGN KEY (job_id, asset_id) REFERENCES asset_cleanup_candidates(job_id, asset_id)
);
CREATE INDEX asset_cleanup_due_objects ON asset_cleanup_objects(job_id, available_at, asset_id, version)
  WHERE deleted_at IS NULL AND attempts < 3;

CREATE TABLE asset_content_references (
  project_id core_id NOT NULL REFERENCES projects(id),
  asset_id core_id NOT NULL,
  source_kind text NOT NULL,
  source_id text NOT NULL,
  PRIMARY KEY (project_id, asset_id, source_kind, source_id)
);
CREATE INDEX asset_cleanup_scan ON assets(project_id, id COLLATE "C");
CREATE INDEX asset_cleanup_asset_list_scope ON asset_list_snapshots(project_id);
CREATE INDEX asset_cleanup_version_list_scope ON asset_version_list_snapshots(asset_id);
-- Keep successful create keys for their normal replay window. A matching
-- replay for a retired identity now yields the existing masked 404.
ALTER TABLE asset_create_requests DROP CONSTRAINT asset_create_requests_asset_id_fkey;

CREATE FUNCTION core_asset_reference_ids(content jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY(
    SELECT DISTINCT item #>> '{}'
    FROM jsonb_path_query(content, 'strict $.** ? (@.type() == "object" && exists (@.assetId)).assetId') AS item
    WHERE jsonb_typeof(item) = 'string' AND (item #>> '{}') ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
    ORDER BY 1
  )
$$;

CREATE FUNCTION core_track_asset_references() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$;

CREATE TRIGGER asset_references AFTER INSERT OR UPDATE OF body OR DELETE ON document_working_copies
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('body','documents','document_id','document_id,locale');
CREATE TRIGGER asset_references AFTER INSERT ON document_revisions
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('body','documents','document_id','document_id,locale,revision_no');
CREATE TRIGGER asset_references AFTER INSERT OR UPDATE OF answer OR DELETE ON faq_working_copies
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('answer','faqs','faq_id','faq_id,locale');
CREATE TRIGGER asset_references AFTER INSERT ON faq_revisions
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('answer','faqs','faq_id','faq_id,locale,revision_no');
CREATE TRIGGER asset_references AFTER INSERT OR UPDATE OF body OR DELETE ON snippet_working_copies
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('body','snippets','snippet_id','snippet_id,locale');
CREATE TRIGGER asset_references AFTER INSERT ON snippet_revisions
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('body','snippets','snippet_id','snippet_id,locale,revision_no');
CREATE TRIGGER asset_references AFTER INSERT ON publications
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('manifest','','','id');
CREATE TRIGGER asset_references AFTER INSERT ON publication_faq_payloads
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('content','publications','publication_id','publication_id,faq_id,locale');

-- The manifest covers its resource inventory and every binding. The FAQ
-- payload adds its own answer and binding set. API payloads only carry an
-- OpenAPI contract and have no DocFabric Asset references. Every preview
-- has a foreign key to its immutable Publication, including expired previews.
INSERT INTO asset_content_references(project_id,asset_id,source_kind,source_id)
SELECT project_id, asset_id, source_kind, source_id FROM (
  SELECT p.project_id, 'document_working_copies' AS source_kind, jsonb_build_array(s.document_id, s.locale)::text AS source_id, s.body AS content
    FROM document_working_copies s JOIN documents p ON p.id=s.document_id
  UNION ALL
  SELECT p.project_id, 'document_revisions' AS source_kind, jsonb_build_array(s.document_id, s.locale, s.revision_no)::text AS source_id, s.body AS content
    FROM document_revisions s JOIN documents p ON p.id=s.document_id
  UNION ALL
  SELECT p.project_id, 'faq_working_copies' AS source_kind, jsonb_build_array(s.faq_id, s.locale)::text AS source_id, s.answer AS content
    FROM faq_working_copies s JOIN faqs p ON p.id=s.faq_id
  UNION ALL
  SELECT p.project_id, 'faq_revisions' AS source_kind, jsonb_build_array(s.faq_id, s.locale, s.revision_no)::text AS source_id, s.answer AS content
    FROM faq_revisions s JOIN faqs p ON p.id=s.faq_id
  UNION ALL
  SELECT p.project_id, 'snippet_working_copies' AS source_kind, jsonb_build_array(s.snippet_id, s.locale)::text AS source_id, s.body AS content
    FROM snippet_working_copies s JOIN snippets p ON p.id=s.snippet_id
  UNION ALL
  SELECT p.project_id, 'snippet_revisions' AS source_kind, jsonb_build_array(s.snippet_id, s.locale, s.revision_no)::text AS source_id, s.body AS content
    FROM snippet_revisions s JOIN snippets p ON p.id=s.snippet_id
  UNION ALL
  SELECT s.project_id, 'publications' AS source_kind, jsonb_build_array(s.id)::text AS source_id, s.manifest AS content
    FROM publications s
  UNION ALL
  SELECT p.project_id, 'publication_faq_payloads' AS source_kind, jsonb_build_array(s.publication_id, s.faq_id, s.locale)::text AS source_id, convert_from(s.content,'UTF8')::jsonb AS content
    FROM publication_faq_payloads s JOIN publications p ON p.id=s.publication_id
) AS source
CROSS JOIN LATERAL unnest(core_asset_reference_ids(source.content)) AS asset_id;

-- A version can be erased only after its exact object is recorded in the
-- retirement transaction. Ordinary updates and deletes stay prohibited.
CREATE OR REPLACE FUNCTION core_asset_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM asset_cleanup_objects o
    WHERE o.asset_id=OLD.asset_id AND o.version=OLD.version AND o.object_key=OLD.object_key
  ) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'asset_versions rows are immutable: % %', OLD.asset_id, OLD.version;
END $$;

CREATE FUNCTION core_asset_retirement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER assets_retirement_guard BEFORE DELETE ON assets
  FOR EACH ROW EXECUTE FUNCTION core_asset_retirement_guard();


-- A retired identity cannot be reused while any recorded object is pending.
CREATE FUNCTION core_asset_reuse_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF EXISTS (
    SELECT 1 FROM asset_cleanup_candidates WHERE asset_id=NEW.id AND retired_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Retired Asset identity cannot be reused';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_reuse_guard BEFORE INSERT ON assets
  FOR EACH ROW EXECUTE FUNCTION core_asset_reuse_guard();
