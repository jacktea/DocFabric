-- Forward migration 0013: WorkingCopy & Revision body_sha256 digest columns,
-- O(1) has_unapproved_changes comparison, lightweight asset/drawing reference
-- tracking on document_working_copies, and HOT fillfactor/autovacuum tuning.
-- Preserves 0001_core.sql through 0012_admin_chunk_projection_queue.sql byte-for-byte.
-- Adds no tables and no z_core_change triggers (stays at 149 public tables / 42 z_core_change triggers).
-- NOTE: Per migration runner guard, PL/pgSQL / DO blocks must never place BEGIN at line start or after ';'.

CREATE OR REPLACE FUNCTION public.core_jsonb_sha256(val jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $$ SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(val::text, 'UTF8')), 'hex'); $$;

-- 1. document_revisions.body_sha256 + deterministic backfill + BEFORE INSERT maintenance
ALTER TABLE public.document_revisions
    ADD COLUMN IF NOT EXISTS body_sha256 text;

ALTER TABLE public.document_revisions
    DISABLE TRIGGER document_revisions_immutable;

UPDATE public.document_revisions
SET body_sha256 = public.core_jsonb_sha256(body)
WHERE body_sha256 IS NULL;

ALTER TABLE public.document_revisions
    ENABLE TRIGGER document_revisions_immutable;

ALTER TABLE public.document_revisions
    ALTER COLUMN body_sha256 SET NOT NULL;

DO $dr_sha_chk$ BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.document_revisions'::regclass
      AND conname = 'document_revisions_body_sha256_check'
  ) THEN
    ALTER TABLE public.document_revisions
        ADD CONSTRAINT document_revisions_body_sha256_check
        CHECK (body_sha256 ~ '^[0-9a-f]{64}$'::text);
  END IF;
END $dr_sha_chk$;

CREATE OR REPLACE FUNCTION public.compute_document_revision_body_sha256() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  precomputed text := nullif(current_setting('docfabric.precomputed_revision_body_sha256', true), '');
/* Core trigger body */ BEGIN
  IF NEW.body_sha256 IS NOT NULL AND NEW.body_sha256 !~ '^[0-9a-f]{64}$'::text THEN
    RETURN NEW;
  END IF;
  IF NEW.body_sha256 IS NOT NULL AND precomputed = NEW.body_sha256 THEN
    PERFORM set_config('docfabric.precomputed_revision_body_sha256', '', true);
    RETURN NEW;
  END IF;
  IF precomputed IS NOT NULL THEN
    PERFORM set_config('docfabric.precomputed_revision_body_sha256', '', true);
  END IF;
  NEW.body_sha256 := public.core_jsonb_sha256(NEW.body);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS document_revisions_body_sha256 ON public.document_revisions;
CREATE TRIGGER document_revisions_body_sha256
    BEFORE INSERT ON public.document_revisions
    FOR EACH ROW EXECUTE FUNCTION public.compute_document_revision_body_sha256();

-- 2. document_working_copies.body_sha256, asset_ref_ids, drawing_refs + deterministic backfill
ALTER TABLE public.document_working_copies
    ADD COLUMN IF NOT EXISTS body_sha256 text,
    ADD COLUMN IF NOT EXISTS asset_ref_ids text[] NOT NULL DEFAULT '{}'::text[],
    ADD COLUMN IF NOT EXISTS drawing_refs text[] NOT NULL DEFAULT '{}'::text[];

UPDATE public.document_working_copies
SET body_sha256 = public.core_jsonb_sha256(body),
    asset_ref_ids = COALESCE(ARRAY(
      SELECT id FROM unnest(public.core_asset_reference_ids(body)) AS id ORDER BY id COLLATE "C"
    ), '{}'::text[]),
    drawing_refs = COALESCE((
      SELECT array_agg(r.drawing_id || ':' || r.version::text ORDER BY r.drawing_id COLLATE "C", r.version)
      FROM public.core_drawing_references(body) AS r
    ), '{}'::text[])
WHERE body_sha256 IS NULL;

ALTER TABLE public.document_working_copies
    ALTER COLUMN body_sha256 SET NOT NULL;

DO $wc_sha_chk$ BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.document_working_copies'::regclass
      AND conname = 'document_working_copies_body_sha256_check'
  ) THEN
    ALTER TABLE public.document_working_copies
        ADD CONSTRAINT document_working_copies_body_sha256_check
        CHECK (body_sha256 ~ '^[0-9a-f]{64}$'::text);
  END IF;
END $wc_sha_chk$;

-- Runs before document_working_copies_unapproved_changes (alphabetical trigger order)
-- and only on body/digest/reference column writes, avoiding work on version-only updates.
CREATE OR REPLACE FUNCTION public.compute_working_copy_body_meta() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected_meta text;
  precomputed text := nullif(current_setting('docfabric.precomputed_wc_meta', true), '');
/* Core trigger body */ BEGIN
  IF NEW.body_sha256 IS NOT NULL AND NEW.body_sha256 !~ '^[0-9a-f]{64}$'::text THEN
    RETURN NEW;
  END IF;
  NEW.asset_ref_ids := COALESCE(NEW.asset_ref_ids, '{}'::text[]);
  NEW.drawing_refs := COALESCE(NEW.drawing_refs, '{}'::text[]);
  IF NEW.body_sha256 IS NOT NULL AND precomputed IS NOT NULL THEN
    expected_meta := NEW.body_sha256
      || '|' || COALESCE(array_to_string(NEW.asset_ref_ids, ','), '')
      || '|' || COALESCE(array_to_string(NEW.drawing_refs, ','), '');
    PERFORM set_config('docfabric.precomputed_wc_meta', '', true);
    IF precomputed = expected_meta THEN
      RETURN NEW;
    END IF;
  ELSIF precomputed IS NOT NULL THEN
    PERFORM set_config('docfabric.precomputed_wc_meta', '', true);
  END IF;
  NEW.body_sha256 := public.core_jsonb_sha256(NEW.body);
  NEW.asset_ref_ids := COALESCE(ARRAY(
    SELECT id FROM unnest(public.core_asset_reference_ids(NEW.body)) AS id ORDER BY id COLLATE "C"
  ), '{}'::text[]);
  NEW.drawing_refs := COALESCE((
    SELECT array_agg(r.drawing_id || ':' || r.version::text ORDER BY r.drawing_id COLLATE "C", r.version)
    FROM public.core_drawing_references(NEW.body) AS r
  ), '{}'::text[]);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS document_working_copies_a_precomputed_meta ON public.document_working_copies;
CREATE TRIGGER document_working_copies_a_precomputed_meta
    BEFORE INSERT OR UPDATE OF body, body_sha256, asset_ref_ids, drawing_refs ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.compute_working_copy_body_meta();

-- 3. O(1) has_unapproved_changes comparison via body_sha256 instead of JSONB deep compare
CREATE OR REPLACE FUNCTION public.compute_working_copy_unapproved_changes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.title IS NOT DISTINCT FROM OLD.title
     AND NEW.audience IS NOT DISTINCT FROM OLD.audience
     AND NEW.body_sha256 IS NOT DISTINCT FROM OLD.body_sha256
     AND NEW.version IS NOT DISTINCT FROM OLD.version THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE((
    SELECT CASE
      WHEN v.approved_revision IS NULL OR dr.document_id IS NULL THEN TRUE
      ELSE (
        NEW.title IS DISTINCT FROM dr.title
        OR NEW.audience IS DISTINCT FROM dr.audience
        OR NEW.body_sha256 IS DISTINCT FROM dr.body_sha256
      )
    END
    FROM public.document_variants v
    LEFT JOIN public.document_revisions dr
      ON dr.document_id = v.document_id
     AND dr.locale = v.locale
     AND dr.revision_no = v.approved_revision
    WHERE v.document_id = NEW.document_id
      AND v.locale = NEW.locale
  ), TRUE) INTO NEW.has_unapproved_changes;
  RETURN NEW;
END;
$$;

-- 4. Lightweight Asset & Drawing reference tracking on document_working_copies
-- (eliminates 4x full-tree jsonb_path_query '$.**' scans per draft save while
-- preserving FOR KEY SHARE + retired asset tombstone guard and fallback accuracy).
CREATE OR REPLACE FUNCTION public.core_track_document_wc_asset_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  project_key text;
  source_key text;
  doc_id text;
  loc text;
  new_ids text[] := '{}'::text[];
  old_ids text[] := '{}'::text[];
  added_ids text[] := '{}'::text[];
  removed_ids text[] := '{}'::text[];
/* Core trigger body */ BEGIN
  IF TG_OP <> 'DELETE' THEN
    new_ids := COALESCE(NEW.asset_ref_ids, '{}'::text[]);
    doc_id := NEW.document_id;
    loc := NEW.locale;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    old_ids := COALESCE(OLD.asset_ref_ids, '{}'::text[]);
    IF doc_id IS NULL THEN
      doc_id := OLD.document_id;
      loc := OLD.locale;
    END IF;
  END IF;
  IF new_ids = old_ids THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(array_agg(id ORDER BY id COLLATE "C"), '{}'::text[]) INTO added_ids
    FROM unnest(new_ids) AS id
    WHERE NOT (id = ANY(old_ids));
  SELECT COALESCE(array_agg(id ORDER BY id COLLATE "C"), '{}'::text[]) INTO removed_ids
    FROM unnest(old_ids) AS id
    WHERE NOT (id = ANY(new_ids));
  IF cardinality(added_ids) = 0 AND cardinality(removed_ids) = 0 THEN
    RETURN NULL;
  END IF;

  SELECT project_id INTO project_key FROM public.documents WHERE id = doc_id;
  IF project_key IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'Missing project for asset reference tracking on %', TG_TABLE_NAME;
  END IF;
  source_key := jsonb_build_array(doc_id, loc)::text;

  IF cardinality(added_ids) > 0 THEN
    PERFORM id FROM public.assets
      WHERE project_id = project_key AND id = ANY(added_ids)
      ORDER BY id COLLATE "C"
      FOR KEY SHARE;
    IF EXISTS (
      SELECT 1
      FROM public.asset_cleanup_candidates c
      JOIN public.asset_cleanup_jobs j ON j.id = c.job_id
      WHERE j.project_id = project_key
        AND c.asset_id = ANY(added_ids)
        AND c.retired_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Referenced Asset was retired'
        USING ERRCODE = '23514', CONSTRAINT = 'asset_reference_available';
    END IF;
  END IF;

  IF cardinality(removed_ids) > 0 THEN
    DELETE FROM public.asset_content_references
      WHERE project_id = project_key
        AND source_kind = TG_TABLE_NAME
        AND source_id = source_key
        AND asset_id = ANY(removed_ids);
  END IF;

  IF cardinality(added_ids) > 0 THEN
    INSERT INTO public.asset_content_references(project_id, asset_id, source_kind, source_id)
      SELECT project_key, id, TG_TABLE_NAME, source_key
      FROM unnest(added_ids) AS id
      ON CONFLICT DO NOTHING;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.core_track_document_wc_drawing_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  project_key text;
  source_key text;
  doc_id text;
  loc text;
  new_refs text[] := '{}'::text[];
  old_refs text[] := '{}'::text[];
  added_refs text[] := '{}'::text[];
  removed_refs text[] := '{}'::text[];
/* Core trigger body */ BEGIN
  IF TG_OP <> 'DELETE' THEN
    new_refs := COALESCE(NEW.drawing_refs, '{}'::text[]);
    doc_id := NEW.document_id;
    loc := NEW.locale;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    old_refs := COALESCE(OLD.drawing_refs, '{}'::text[]);
    IF doc_id IS NULL THEN
      doc_id := OLD.document_id;
      loc := OLD.locale;
    END IF;
  END IF;
  IF new_refs = old_refs THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(array_agg(r ORDER BY r COLLATE "C"), '{}'::text[]) INTO added_refs
    FROM unnest(new_refs) AS r
    WHERE NOT (r = ANY(old_refs));
  SELECT COALESCE(array_agg(r ORDER BY r COLLATE "C"), '{}'::text[]) INTO removed_refs
    FROM unnest(old_refs) AS r
    WHERE NOT (r = ANY(new_refs));
  IF cardinality(added_refs) = 0 AND cardinality(removed_refs) = 0 THEN
    RETURN NULL;
  END IF;

  SELECT project_id INTO project_key FROM public.documents WHERE id = doc_id;
  IF project_key IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'Missing project for drawing reference tracking on %', TG_TABLE_NAME;
  END IF;
  source_key := jsonb_build_array(doc_id, loc)::text;

  IF cardinality(removed_refs) > 0 THEN
    DELETE FROM public.drawing_content_references
      WHERE project_id = project_key
        AND source_kind = TG_TABLE_NAME
        AND source_id = source_key
        AND (drawing_id || ':' || version::text) = ANY(removed_refs);
  END IF;

  IF cardinality(added_refs) > 0 THEN
    INSERT INTO public.drawing_content_references(project_id, drawing_id, version, source_kind, source_id)
      SELECT project_key, split_part(ref, ':', 1), split_part(ref, ':', 2)::bigint, TG_TABLE_NAME, source_key
      FROM unnest(added_refs) AS ref
      ON CONFLICT DO NOTHING;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS asset_references ON public.document_working_copies;
CREATE TRIGGER asset_references
    AFTER INSERT OR DELETE OR UPDATE OF body, asset_ref_ids ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_track_document_wc_asset_references();

DROP TRIGGER IF EXISTS drawing_references ON public.document_working_copies;
CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE OR UPDATE OF body, drawing_refs ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_track_document_wc_drawing_references();

-- 5. HOT & autovacuum physical storage tuning for draft table and its TOAST table
ALTER TABLE public.document_working_copies SET (
    fillfactor = 75,
    autovacuum_vacuum_scale_factor = 0.05,
    autovacuum_vacuum_threshold = 50,
    autovacuum_analyze_scale_factor = 0.05,
    autovacuum_vacuum_cost_limit = 1000,
    toast.autovacuum_vacuum_scale_factor = 0.05,
    toast.autovacuum_vacuum_threshold = 50,
    toast.autovacuum_vacuum_cost_limit = 1000
);
