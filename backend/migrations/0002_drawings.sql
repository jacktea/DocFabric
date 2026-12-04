-- Forward migration 0002: Project-scoped Drawing Board identity, append-only
-- immutable revisions (ViewSchema JSON + SVG + optional PNG), content reference
-- ledger, archive guards and KDoc/Publication reference tracking triggers.
-- Preserves 0001_core.sql byte-for-byte; adds 3 tables (137 -> 140) and keeps
-- 42 z_core_change triggers unchanged.

CREATE TABLE public.drawings (
    id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    current_version public.core_revision NOT NULL,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT drawings_pkey PRIMARY KEY (id),
    CONSTRAINT drawings_id_project_key UNIQUE (id, project_id),
    CONSTRAINT drawings_title_check CHECK (char_length(title) <= 200),
    CONSTRAINT drawings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT drawings_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX drawings_project_updated_idx
    ON public.drawings USING btree (project_id, updated_at DESC, id);

CREATE TABLE public.drawing_revisions (
    drawing_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    project_id public.core_id NOT NULL,
    schema_object_key text NOT NULL,
    schema_sha256 text NOT NULL,
    schema_byte_size bigint NOT NULL,
    svg_object_key text NOT NULL,
    svg_sha256 text NOT NULL,
    svg_byte_size bigint NOT NULL,
    png_object_key text,
    png_sha256 text,
    png_byte_size bigint,
    width_px integer NOT NULL,
    height_px integer NOT NULL,
    extracted_text text DEFAULT ''::text NOT NULL,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT drawing_revisions_pkey PRIMARY KEY (drawing_id, version),
    CONSTRAINT drawing_revisions_schema_object_key_key UNIQUE (schema_object_key),
    CONSTRAINT drawing_revisions_svg_object_key_key UNIQUE (svg_object_key),
    CONSTRAINT drawing_revisions_png_object_key_key UNIQUE (png_object_key),
    CONSTRAINT drawing_revisions_schema_object_key_check CHECK (btrim(schema_object_key) <> ''::text AND char_length(schema_object_key) <= 1024),
    CONSTRAINT drawing_revisions_schema_sha256_check CHECK (schema_sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT drawing_revisions_schema_byte_size_check CHECK (schema_byte_size >= 1 AND schema_byte_size <= 4194304),
    CONSTRAINT drawing_revisions_svg_object_key_check CHECK (btrim(svg_object_key) <> ''::text AND char_length(svg_object_key) <= 1024),
    CONSTRAINT drawing_revisions_svg_sha256_check CHECK (svg_sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT drawing_revisions_svg_byte_size_check CHECK (svg_byte_size >= 1 AND svg_byte_size <= 4194304),
    CONSTRAINT drawing_revisions_png_sha256_check CHECK (png_sha256 IS NULL OR png_sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT drawing_revisions_png_byte_size_check CHECK (png_byte_size IS NULL OR (png_byte_size >= 1 AND png_byte_size <= 8388608)),
    CONSTRAINT drawing_revisions_png_tuple_check CHECK (
        (png_object_key IS NULL AND png_sha256 IS NULL AND png_byte_size IS NULL)
        OR (png_object_key IS NOT NULL AND btrim(png_object_key) <> ''::text AND char_length(png_object_key) <= 1024 AND png_sha256 IS NOT NULL AND png_byte_size IS NOT NULL)
    ),
    CONSTRAINT drawing_revisions_width_px_check CHECK (width_px >= 1 AND width_px <= 16384),
    CONSTRAINT drawing_revisions_height_px_check CHECK (height_px >= 1 AND height_px <= 16384),
    CONSTRAINT drawing_revisions_extracted_text_check CHECK (char_length(extracted_text) <= 32768),
    CONSTRAINT drawing_revisions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT drawing_revisions_drawing_project_fkey FOREIGN KEY (drawing_id, project_id) REFERENCES public.drawings(id, project_id) ON DELETE CASCADE,
    CONSTRAINT drawing_revisions_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX drawing_revisions_project_created_idx
    ON public.drawing_revisions USING btree (project_id, created_at DESC);

CREATE TABLE public.drawing_content_references (
    project_id public.core_id NOT NULL,
    drawing_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    source_kind text NOT NULL,
    source_id text NOT NULL,
    CONSTRAINT drawing_content_references_pkey PRIMARY KEY (project_id, drawing_id, version, source_kind, source_id),
    CONSTRAINT drawing_content_references_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE
);

CREATE INDEX drawing_content_references_lookup_idx
    ON public.drawing_content_references USING btree (drawing_id, version);

CREATE FUNCTION public.core_drawing_identity_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'Drawing identity and Project are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_drawing_archive_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  p public.core_id;
/* Core trigger body */ BEGIN
  IF nullif(current_setting('docfabric.drawing_cleanup', true), '') = 'true' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  p := CASE WHEN TG_OP = 'DELETE' THEN OLD.project_id ELSE NEW.project_id END;
  IF EXISTS (SELECT 1 FROM public.projects WHERE id = p AND lifecycle = 'archived') THEN
    RAISE EXCEPTION 'Archived Project freezes drawings' USING ERRCODE='23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_drawing_revision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected bigint;
/* Core trigger body */ BEGIN
  expected := coalesce((SELECT max(version) FROM public.drawing_revisions WHERE drawing_id = NEW.drawing_id), 0) + 1;
  IF NEW.version <> expected THEN
    RAISE EXCEPTION 'drawing revision version must be exactly the current maximum plus one: expected %, got %', expected, NEW.version USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_drawing_revision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.drawings d WHERE d.id = OLD.drawing_id) THEN
      RETURN OLD;
    END IF;
    IF nullif(current_setting('docfabric.drawing_cleanup', true), '') = 'true'
       AND NOT EXISTS (
         SELECT 1 FROM public.drawing_content_references r
         WHERE r.drawing_id = OLD.drawing_id AND r.version = OLD.version
       ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'drawing_revisions rows are immutable: % %', OLD.drawing_id, OLD.version USING ERRCODE='23514';
END; $$;

CREATE FUNCTION public.core_drawing_references(content jsonb)
    RETURNS TABLE(drawing_id text, version bigint)
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $_$
  SELECT DISTINCT
    item->>'drawingId' AS drawing_id,
    (item->>'version')::bigint AS version
  FROM jsonb_path_query(
    content,
    'strict $.** ? (@.type() == "object" && exists (@.drawingId) && exists (@.version))'
  ) AS item
  WHERE jsonb_typeof(item->'drawingId') = 'string'
    AND (item->>'drawingId') ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
    AND jsonb_typeof(item->'version') = 'number'
    AND (item->>'version') ~ '^[1-9][0-9]{0,15}$'
    AND (item->>'version')::bigint BETWEEN 1 AND 9007199254740991
  ORDER BY 1, 2
$_$;

CREATE FUNCTION public.core_track_drawing_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  project_key text;
  source_key text;
  row_data jsonb;
  new_refs text[] := '{}';
  old_refs text[] := '{}';
/* Core trigger body */ BEGIN
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;

  IF TG_OP <> 'DELETE' THEN
    SELECT coalesce(array_agg(r.drawing_id || ':' || r.version::text ORDER BY r.drawing_id, r.version), '{}')
      INTO new_refs
      FROM public.core_drawing_references(
        CASE WHEN TG_ARGV[0] = 'content' THEN convert_from((row_data->>'content')::bytea, 'UTF8')::jsonb
             ELSE row_data->TG_ARGV[0] END
      ) AS r;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT coalesce(array_agg(r.drawing_id || ':' || r.version::text ORDER BY r.drawing_id, r.version), '{}')
      INTO old_refs
      FROM public.core_drawing_references(
        CASE WHEN TG_ARGV[0] = 'content' THEN convert_from((to_jsonb(OLD)->>'content')::bytea, 'UTF8')::jsonb
             ELSE to_jsonb(OLD)->TG_ARGV[0] END
      ) AS r;
  END IF;
  IF new_refs = old_refs THEN
    RETURN NULL;
  END IF;
  IF TG_ARGV[1] = '' THEN
    project_key := row_data->>'project_id';
  ELSE
    EXECUTE format('SELECT project_id FROM public.%I WHERE id=$1', TG_ARGV[1])
      INTO project_key USING row_data->>TG_ARGV[2];
  END IF;
  IF project_key IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'Missing project for drawing reference tracking on %', TG_TABLE_NAME;
  END IF;
  SELECT jsonb_agg(row_data->key ORDER BY ordinal)::text INTO source_key
    FROM unnest(string_to_array(TG_ARGV[3], ',')) WITH ORDINALITY AS keys(key, ordinal);

  DELETE FROM public.drawing_content_references
    WHERE project_id = project_key
      AND source_kind = TG_TABLE_NAME
      AND source_id = source_key
      AND (drawing_id || ':' || version::text) = ANY(old_refs)
      AND NOT ((drawing_id || ':' || version::text) = ANY(new_refs));

  INSERT INTO public.drawing_content_references(project_id, drawing_id, version, source_kind, source_id)
    SELECT project_key, split_part(ref, ':', 1), split_part(ref, ':', 2)::bigint, TG_TABLE_NAME, source_key
    FROM unnest(new_refs) AS ref
    WHERE NOT (ref = ANY(old_refs))
    ON CONFLICT DO NOTHING;

  RETURN NULL;
END $_$;

CREATE TRIGGER drawings_project_immutable
    BEFORE UPDATE ON public.drawings
    FOR EACH ROW EXECUTE FUNCTION public.core_drawing_identity_immutable();

CREATE TRIGGER drawings_archive_guard
    BEFORE INSERT OR DELETE OR UPDATE ON public.drawings
    FOR EACH ROW EXECUTE FUNCTION public.core_drawing_archive_guard();

CREATE TRIGGER drawing_revisions_archive_guard
    BEFORE INSERT OR DELETE OR UPDATE ON public.drawing_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_drawing_archive_guard();

CREATE TRIGGER drawing_revisions_monotonic_insert
    BEFORE INSERT ON public.drawing_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_drawing_revision_next();

CREATE TRIGGER drawing_revisions_immutable
    BEFORE DELETE OR UPDATE ON public.drawing_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_drawing_revision_immutable();

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE ON public.document_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('body', 'documents', 'document_id', 'document_id,locale,revision_no');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE OR UPDATE OF body ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('body', 'documents', 'document_id', 'document_id,locale');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE ON public.faq_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('answer', 'faqs', 'faq_id', 'faq_id,locale,revision_no');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE OR UPDATE OF answer ON public.faq_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('answer', 'faqs', 'faq_id', 'faq_id,locale');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE ON public.publication_faq_payloads
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('content', 'publications', 'publication_id', 'publication_id,faq_id,locale');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE ON public.publications
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('manifest', '', '', 'id');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE ON public.snippet_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('body', 'snippets', 'snippet_id', 'snippet_id,locale,revision_no');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE OR UPDATE OF body ON public.snippet_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('body', 'snippets', 'snippet_id', 'snippet_id,locale');
