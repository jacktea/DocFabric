-- Forward migration 0020: Multi-type documents (kdoc | file | board) and
-- standalone board core tables (ADR-082 / P2-E36 / P2-T170).
-- Preserves 0001_core.sql through 0019_observability_audit_dlq.sql byte-for-byte.
-- Adds 6 public tables (136 -> 142) and keeps 45 z_core_change triggers unchanged.

ALTER TABLE public.documents
    ADD COLUMN document_kind text DEFAULT 'kdoc'::text NOT NULL,
    ADD COLUMN description text DEFAULT ''::text NOT NULL;

ALTER TABLE public.documents
    ADD CONSTRAINT documents_document_kind_check
        CHECK (document_kind = ANY (ARRAY['kdoc'::text, 'file'::text, 'board'::text])),
    ADD CONSTRAINT documents_description_check
        CHECK (char_length(description) <= 2000);

CREATE FUNCTION public.core_document_kind_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.document_kind IS DISTINCT FROM OLD.document_kind THEN
    RAISE EXCEPTION 'documents.document_kind is immutable: % -> %', OLD.document_kind, NEW.document_kind
      USING ERRCODE = '23514', CONSTRAINT = 'documents_kind_immutable';
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER documents_kind_immutable
    BEFORE UPDATE OF document_kind ON public.documents
    FOR EACH ROW EXECUTE FUNCTION public.core_document_kind_immutable();

CREATE OR REPLACE FUNCTION public.core_space_node_hierarchy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  parent_kind text;
  parent_doc_id public.core_id;
  parent_doc_kind text;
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
  IF NEW.parent_node_id IS NOT NULL THEN
    SELECT kind, document_id INTO parent_kind, parent_doc_id
      FROM public.space_nodes
     WHERE space_id = NEW.space_id AND id = NEW.parent_node_id;
    IF FOUND THEN
      IF parent_kind = 'document' AND parent_doc_id IS NOT NULL THEN
        SELECT document_kind INTO parent_doc_kind
          FROM public.documents
         WHERE id = parent_doc_id;
        IF FOUND AND parent_doc_kind IN ('file', 'board') THEN
          RAISE EXCEPTION 'File and board documents cannot have child nodes'
            USING ERRCODE = '23514';
        END IF;
      END IF;
      IF NEW.kind = 'folder' AND parent_kind <> 'folder' THEN
        RAISE EXCEPTION 'Folder nodes may only be placed at the Space root or under another folder';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.core_require_document_kind() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected_kind text := TG_ARGV[0];
  actual_kind text;
  actual_project public.core_id;
/* Core trigger body */ BEGIN
  SELECT document_kind, project_id INTO actual_kind, actual_project
    FROM public.documents
   WHERE id = NEW.document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Document not found: %', NEW.document_id USING ERRCODE = '23503';
  END IF;
  IF actual_kind <> expected_kind THEN
    RAISE EXCEPTION 'Only % documents are allowed in % (got %)', expected_kind, TG_TABLE_NAME, actual_kind
      USING ERRCODE = '23514';
  END IF;
  IF TG_NARGS >= 2 AND TG_ARGV[1] = 'check_project' THEN
    IF NEW.project_id IS DISTINCT FROM actual_project THEN
      RAISE EXCEPTION 'project_id mismatch for %: expected %, got %', TG_TABLE_NAME, actual_project, NEW.project_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER document_variants_kdoc_only
    BEFORE INSERT ON public.document_variants
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('kdoc');

CREATE TRIGGER document_working_copies_kdoc_only
    BEFORE INSERT ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('kdoc');

CREATE TRIGGER document_revisions_kdoc_only
    BEFORE INSERT ON public.document_revisions
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('kdoc');

-- ---- File documents domain tables ----

CREATE TABLE public.document_file_states (
    document_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    current_version public.core_revision NOT NULL,
    editorial_state public.core_editorial_state DEFAULT 'draft'::public.core_editorial_state NOT NULL,
    review_version public.core_revision,
    approved_version public.core_revision,
    editorial_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    assigned_reviewer_user_id public.core_id,
    assigned_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_file_states_pkey PRIMARY KEY (document_id),
    CONSTRAINT document_file_states_title_check CHECK (char_length(title) <= 200),
    CONSTRAINT document_file_states_approved_state_target CHECK ((editorial_state <> 'approved'::public.core_editorial_state) OR (approved_version IS NOT NULL)),
    CONSTRAINT document_file_states_review_state_target CHECK ((editorial_state <> 'in_review'::public.core_editorial_state) OR (review_version IS NOT NULL)),
    CONSTRAINT document_file_states_assigned_pair_check CHECK ((assigned_reviewer_user_id IS NULL) = (assigned_at IS NULL)),
    CONSTRAINT document_file_states_assigned_reviewer_state_check CHECK ((assigned_reviewer_user_id IS NULL) OR (editorial_state = 'in_review'::public.core_editorial_state)),
    CONSTRAINT document_file_states_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_file_states_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_file_states_assigned_reviewer_fkey FOREIGN KEY (assigned_reviewer_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX document_file_states_project_updated_idx
    ON public.document_file_states USING btree (project_id, updated_at DESC, document_id);

CREATE INDEX document_file_states_assigned_reviewer_idx
    ON public.document_file_states USING btree (assigned_reviewer_user_id, document_id)
    WHERE ((editorial_state = 'in_review'::public.core_editorial_state) AND (assigned_reviewer_user_id IS NOT NULL));

CREATE TABLE public.document_file_versions (
    document_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    project_id public.core_id NOT NULL,
    object_key text NOT NULL,
    original_filename text NOT NULL,
    extension text DEFAULT ''::text NOT NULL,
    declared_media_type text NOT NULL,
    media_type text NOT NULL,
    byte_size bigint NOT NULL,
    sha256 text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    restored_from_version public.core_revision,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_file_versions_pkey PRIMARY KEY (document_id, version),
    CONSTRAINT document_file_versions_object_key_check CHECK (btrim(object_key) <> ''::text AND char_length(object_key) <= 1024),
    CONSTRAINT document_file_versions_filename_check CHECK (btrim(original_filename) <> ''::text AND char_length(original_filename) <= 255),
    CONSTRAINT document_file_versions_extension_check CHECK (char_length(extension) <= 32 AND (extension = ''::text OR extension ~ '^\.[a-z0-9]+$'::text)),
    CONSTRAINT document_file_versions_declared_media_check CHECK (btrim(declared_media_type) <> ''::text AND char_length(declared_media_type) <= 255),
    CONSTRAINT document_file_versions_media_check CHECK (btrim(media_type) <> ''::text AND char_length(media_type) <= 255),
    CONSTRAINT document_file_versions_byte_size_check CHECK (byte_size >= 1),
    CONSTRAINT document_file_versions_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT document_file_versions_note_check CHECK (char_length(note) <= 500),
    CONSTRAINT document_file_versions_restored_check CHECK (restored_from_version IS NULL OR restored_from_version < version),
    CONSTRAINT document_file_versions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_file_versions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_file_versions_created_by_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX document_file_versions_project_created_idx
    ON public.document_file_versions USING btree (project_id, created_at DESC);

CREATE INDEX document_file_versions_object_key_idx
    ON public.document_file_versions USING btree (object_key);

ALTER TABLE public.document_file_states
    ADD CONSTRAINT document_file_states_review_version_fkey
        FOREIGN KEY (document_id, review_version) REFERENCES public.document_file_versions(document_id, version) DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT document_file_states_approved_version_fkey
        FOREIGN KEY (document_id, approved_version) REFERENCES public.document_file_versions(document_id, version) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.document_file_editorial_decisions (
    id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    sequence_no public.core_revision NOT NULL,
    action text NOT NULL,
    version public.core_revision,
    actor_id public.core_id NOT NULL,
    reviewer_user_id public.core_id,
    reason text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_file_editorial_decisions_pkey PRIMARY KEY (id),
    CONSTRAINT document_file_editorial_decisions_doc_seq_key UNIQUE (document_id, sequence_no),
    CONSTRAINT document_file_editorial_decisions_action_check CHECK (action = ANY (ARRAY['submit'::text, 'approve'::text, 'return'::text, 'archive'::text, 'assign_reviewer'::text])),
    CONSTRAINT document_file_editorial_decisions_archive_version_check CHECK ((action <> 'archive'::text) OR (version IS NULL)),
    CONSTRAINT document_file_editorial_decisions_decision_version_check CHECK ((action NOT IN ('submit'::text, 'approve'::text, 'return'::text)) OR (version IS NOT NULL)),
    CONSTRAINT document_file_editorial_decisions_return_reason_check CHECK ((action <> 'return'::text) OR (reason IS NOT NULL AND length(btrim(reason)) > 0)),
    CONSTRAINT document_file_editorial_decisions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_file_editorial_decisions_reviewer_fkey FOREIGN KEY (reviewer_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE FUNCTION public.core_document_file_state_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.document_id IS DISTINCT FROM OLD.document_id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'document_file_states identity and project are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.assigned_reviewer_user_id IS NULL AND OLD.assigned_reviewer_user_id IS NOT NULL THEN
    NEW.assigned_at := NULL;
  END IF;
  IF ROW(NEW.editorial_state, NEW.review_version, NEW.approved_version, NEW.assigned_reviewer_user_id)
     IS DISTINCT FROM ROW(OLD.editorial_state, OLD.review_version, OLD.approved_version, OLD.assigned_reviewer_user_id) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE public.documents
       SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version)
     WHERE id = NEW.document_id;
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_file_version_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected bigint;
/* Core trigger body */ BEGIN
  expected := coalesce((SELECT max(version) FROM public.document_file_versions WHERE document_id = NEW.document_id), 0) + 1;
  IF NEW.version <> expected THEN
    RAISE EXCEPTION 'document file version must be exactly the current maximum plus one: expected %, got %', expected, NEW.version
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_file_version_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id) THEN
      RETURN OLD;
    END IF;
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id AND d.deleted_at IS NOT NULL) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'document_file_versions rows are immutable: % %', OLD.document_id, OLD.version
    USING ERRCODE = '23514';
END; $$;

CREATE FUNCTION public.core_document_file_decision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected bigint;
/* Core trigger body */ BEGIN
  expected := coalesce((SELECT max(sequence_no) FROM public.document_file_editorial_decisions WHERE document_id = NEW.document_id), 0) + 1;
  IF NEW.sequence_no <> expected THEN
    RAISE EXCEPTION 'document file editorial decision sequence_no must be max+1: expected %, got %', expected, NEW.sequence_no
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_file_decision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id) THEN
      RETURN OLD;
    END IF;
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id AND d.deleted_at IS NOT NULL) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'document_file_editorial_decisions rows are immutable: %', OLD.id
    USING ERRCODE = '23514';
END; $$;

CREATE TRIGGER document_file_states_kind_guard
    BEFORE INSERT ON public.document_file_states
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('file', 'check_project');

CREATE TRIGGER document_file_states_update_guard
    BEFORE UPDATE ON public.document_file_states
    FOR EACH ROW EXECUTE FUNCTION public.core_document_file_state_update();

CREATE TRIGGER document_file_versions_kind_guard
    BEFORE INSERT ON public.document_file_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('file', 'check_project');

CREATE TRIGGER document_file_versions_monotonic_insert
    BEFORE INSERT ON public.document_file_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_file_version_next();

CREATE TRIGGER document_file_versions_immutable
    BEFORE DELETE OR UPDATE ON public.document_file_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_file_version_immutable();

CREATE TRIGGER document_file_editorial_decisions_kind_guard
    BEFORE INSERT ON public.document_file_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('file');

CREATE TRIGGER document_file_editorial_decisions_monotonic_insert
    BEFORE INSERT ON public.document_file_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_file_decision_next();

CREATE TRIGGER document_file_editorial_decisions_immutable
    BEFORE DELETE OR UPDATE ON public.document_file_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_file_decision_immutable();

-- ---- Standalone board documents domain tables ----

CREATE TABLE public.document_board_states (
    document_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    draft_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    draft_schema_object_key text NOT NULL,
    draft_schema_sha256 text NOT NULL,
    draft_schema_byte_size bigint NOT NULL,
    draft_svg_object_key text NOT NULL,
    draft_svg_sha256 text NOT NULL,
    draft_svg_byte_size bigint NOT NULL,
    draft_width_px integer NOT NULL,
    draft_height_px integer NOT NULL,
    draft_extracted_text text DEFAULT ''::text NOT NULL,
    draft_updated_by_user_id public.core_id,
    draft_updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    has_unapproved_changes boolean DEFAULT true NOT NULL,
    current_version public.core_revision,
    editorial_state public.core_editorial_state DEFAULT 'draft'::public.core_editorial_state NOT NULL,
    review_version public.core_revision,
    approved_version public.core_revision,
    editorial_version public.core_token DEFAULT md5(((random())::text || (clock_timestamp())::text)) NOT NULL,
    assigned_reviewer_user_id public.core_id,
    assigned_at timestamp with time zone,
    CONSTRAINT document_board_states_pkey PRIMARY KEY (document_id),
    CONSTRAINT document_board_states_title_check CHECK (char_length(title) <= 200),
    CONSTRAINT document_board_states_draft_schema_key_check CHECK (btrim(draft_schema_object_key) <> ''::text AND char_length(draft_schema_object_key) <= 1024),
    CONSTRAINT document_board_states_draft_schema_sha256_check CHECK (draft_schema_sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT document_board_states_draft_schema_size_check CHECK (draft_schema_byte_size >= 1 AND draft_schema_byte_size <= 4194304),
    CONSTRAINT document_board_states_draft_svg_key_check CHECK (btrim(draft_svg_object_key) <> ''::text AND char_length(draft_svg_object_key) <= 1024),
    CONSTRAINT document_board_states_draft_svg_sha256_check CHECK (draft_svg_sha256 ~ '^[0-9a-f]{64}$'::text),
    CONSTRAINT document_board_states_draft_svg_size_check CHECK (draft_svg_byte_size >= 1 AND draft_svg_byte_size <= 4194304),
    CONSTRAINT document_board_states_draft_width_check CHECK (draft_width_px >= 1 AND draft_width_px <= 16384),
    CONSTRAINT document_board_states_draft_height_check CHECK (draft_height_px >= 1 AND draft_height_px <= 16384),
    CONSTRAINT document_board_states_draft_text_check CHECK (char_length(draft_extracted_text) <= 32768),
    CONSTRAINT document_board_states_approved_state_target CHECK ((editorial_state <> 'approved'::public.core_editorial_state) OR (approved_version IS NOT NULL)),
    CONSTRAINT document_board_states_review_state_target CHECK ((editorial_state <> 'in_review'::public.core_editorial_state) OR (review_version IS NOT NULL)),
    CONSTRAINT document_board_states_assigned_pair_check CHECK ((assigned_reviewer_user_id IS NULL) = (assigned_at IS NULL)),
    CONSTRAINT document_board_states_assigned_reviewer_state_check CHECK ((assigned_reviewer_user_id IS NULL) OR (editorial_state = 'in_review'::public.core_editorial_state)),
    CONSTRAINT document_board_states_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_board_states_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_board_states_draft_updated_by_fkey FOREIGN KEY (draft_updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT document_board_states_assigned_reviewer_fkey FOREIGN KEY (assigned_reviewer_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX document_board_states_project_updated_idx
    ON public.document_board_states USING btree (project_id, draft_updated_at DESC, document_id);

CREATE INDEX document_board_states_draft_schema_key_idx
    ON public.document_board_states USING btree (draft_schema_object_key);

CREATE INDEX document_board_states_draft_svg_key_idx
    ON public.document_board_states USING btree (draft_svg_object_key);

CREATE TABLE public.document_board_versions (
    document_id public.core_id NOT NULL,
    version public.core_revision NOT NULL,
    project_id public.core_id NOT NULL,
    drawing_id public.core_id NOT NULL,
    drawing_version public.core_revision NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    restored_from_version public.core_revision,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_board_versions_pkey PRIMARY KEY (document_id, version),
    CONSTRAINT document_board_versions_note_check CHECK (char_length(note) <= 500),
    CONSTRAINT document_board_versions_restored_check CHECK (restored_from_version IS NULL OR restored_from_version < version),
    CONSTRAINT document_board_versions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_board_versions_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_board_versions_drawing_project_fkey FOREIGN KEY (drawing_id, project_id) REFERENCES public.drawings(id, project_id),
    CONSTRAINT document_board_versions_drawing_revision_fkey FOREIGN KEY (drawing_id, drawing_version) REFERENCES public.drawing_revisions(drawing_id, version),
    CONSTRAINT document_board_versions_created_by_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX document_board_versions_project_created_idx
    ON public.document_board_versions USING btree (project_id, created_at DESC);

CREATE INDEX document_board_versions_drawing_idx
    ON public.document_board_versions USING btree (drawing_id, drawing_version);

ALTER TABLE public.document_board_states
    ADD CONSTRAINT document_board_states_current_version_fkey
        FOREIGN KEY (document_id, current_version) REFERENCES public.document_board_versions(document_id, version) DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT document_board_states_review_version_fkey
        FOREIGN KEY (document_id, review_version) REFERENCES public.document_board_versions(document_id, version) DEFERRABLE INITIALLY DEFERRED,
    ADD CONSTRAINT document_board_states_approved_version_fkey
        FOREIGN KEY (document_id, approved_version) REFERENCES public.document_board_versions(document_id, version) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.document_board_editorial_decisions (
    id public.core_id NOT NULL,
    document_id public.core_id NOT NULL,
    sequence_no public.core_revision NOT NULL,
    action text NOT NULL,
    version public.core_revision,
    actor_id public.core_id NOT NULL,
    reviewer_user_id public.core_id,
    reason text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_board_editorial_decisions_pkey PRIMARY KEY (id),
    CONSTRAINT document_board_editorial_decisions_doc_seq_key UNIQUE (document_id, sequence_no),
    CONSTRAINT document_board_editorial_decisions_action_check CHECK (action = ANY (ARRAY['submit'::text, 'approve'::text, 'return'::text, 'archive'::text, 'assign_reviewer'::text])),
    CONSTRAINT document_board_editorial_decisions_archive_version_check CHECK ((action <> 'archive'::text) OR (version IS NULL)),
    CONSTRAINT document_board_editorial_decisions_decision_version_check CHECK ((action NOT IN ('submit'::text, 'approve'::text, 'return'::text)) OR (version IS NOT NULL)),
    CONSTRAINT document_board_editorial_decisions_return_reason_check CHECK ((action <> 'return'::text) OR (reason IS NOT NULL AND length(btrim(reason)) > 0)),
    CONSTRAINT document_board_editorial_decisions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE,
    CONSTRAINT document_board_editorial_decisions_reviewer_fkey FOREIGN KEY (reviewer_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE FUNCTION public.core_document_board_state_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.document_id IS DISTINCT FROM OLD.document_id OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'document_board_states identity and project are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.assigned_reviewer_user_id IS NULL AND OLD.assigned_reviewer_user_id IS NOT NULL THEN
    NEW.assigned_at := NULL;
  END IF;
  IF ROW(NEW.editorial_state, NEW.review_version, NEW.approved_version, NEW.assigned_reviewer_user_id)
     IS DISTINCT FROM ROW(OLD.editorial_state, OLD.review_version, OLD.approved_version, OLD.assigned_reviewer_user_id) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE public.documents
       SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version)
     WHERE id = NEW.document_id;
  END IF;
  NEW.draft_updated_at := clock_timestamp();
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_board_version_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected bigint;
/* Core trigger body */ BEGIN
  expected := coalesce((SELECT max(version) FROM public.document_board_versions WHERE document_id = NEW.document_id), 0) + 1;
  IF NEW.version <> expected THEN
    RAISE EXCEPTION 'document board version must be exactly the current maximum plus one: expected %, got %', expected, NEW.version
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_board_version_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id) THEN
      RETURN OLD;
    END IF;
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id AND d.deleted_at IS NOT NULL) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'document_board_versions rows are immutable: % %', OLD.document_id, OLD.version
    USING ERRCODE = '23514';
END; $$;

CREATE FUNCTION public.core_document_board_decision_next() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  expected bigint;
/* Core trigger body */ BEGIN
  expected := coalesce((SELECT max(sequence_no) FROM public.document_board_editorial_decisions WHERE document_id = NEW.document_id), 0) + 1;
  IF NEW.sequence_no <> expected THEN
    RAISE EXCEPTION 'document board editorial decision sequence_no must be max+1: expected %, got %', expected, NEW.sequence_no
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;

CREATE FUNCTION public.core_document_board_decision_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id) THEN
      RETURN OLD;
    END IF;
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id AND d.deleted_at IS NOT NULL) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'document_board_editorial_decisions rows are immutable: %', OLD.id
    USING ERRCODE = '23514';
END; $$;

CREATE FUNCTION public.core_track_board_version_drawing_references() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  source_key text;
/* Core trigger body */ BEGIN
  IF TG_OP = 'INSERT' THEN
    source_key := jsonb_build_array(NEW.document_id, NEW.version)::text;
    INSERT INTO public.drawing_content_references(project_id, drawing_id, version, source_kind, source_id)
      VALUES (NEW.project_id, NEW.drawing_id, NEW.drawing_version, 'document_board_versions', source_key)
      ON CONFLICT DO NOTHING;
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    source_key := jsonb_build_array(OLD.document_id, OLD.version)::text;
    DELETE FROM public.drawing_content_references
     WHERE project_id = OLD.project_id
       AND drawing_id = OLD.drawing_id
       AND version = OLD.drawing_version
       AND source_kind = 'document_board_versions'
       AND source_id = source_key;
    RETURN NULL;
  END IF;
  RETURN NULL;
END; $$;

CREATE TRIGGER document_board_states_kind_guard
    BEFORE INSERT ON public.document_board_states
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('board', 'check_project');

CREATE TRIGGER document_board_states_update_guard
    BEFORE UPDATE ON public.document_board_states
    FOR EACH ROW EXECUTE FUNCTION public.core_document_board_state_update();

CREATE TRIGGER document_board_versions_kind_guard
    BEFORE INSERT ON public.document_board_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('board', 'check_project');

CREATE TRIGGER document_board_versions_monotonic_insert
    BEFORE INSERT ON public.document_board_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_board_version_next();

CREATE TRIGGER document_board_versions_immutable
    BEFORE DELETE OR UPDATE ON public.document_board_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_board_version_immutable();

CREATE TRIGGER document_board_versions_drawing_references
    AFTER INSERT OR DELETE ON public.document_board_versions
    FOR EACH ROW EXECUTE FUNCTION public.core_track_board_version_drawing_references();

CREATE TRIGGER document_board_editorial_decisions_kind_guard
    BEFORE INSERT ON public.document_board_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_require_document_kind('board');

CREATE TRIGGER document_board_editorial_decisions_monotonic_insert
    BEFORE INSERT ON public.document_board_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_board_decision_next();

CREATE TRIGGER document_board_editorial_decisions_immutable
    BEFORE DELETE OR UPDATE ON public.document_board_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_document_board_decision_immutable();
