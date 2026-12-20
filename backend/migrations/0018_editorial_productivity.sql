-- Forward migration 0018: v1.2-C editorial productivity foundation
-- (ADR-079 / P2-T158). Adds document_templates and project_editorial_settings,
-- extends document_variants (assigned reviewer pointer), document_editorial_decisions
-- (reviewer_user_id) and revision_action_requests (assign-reviewer / bulk-submit-review).
-- Preserves 0001_core.sql through 0017_drop_legacy_list_snapshots.sql byte-for-byte.
-- Adds 3 public tables (132 -> 135) and 3 z_core_change triggers (42 -> 45).

CREATE TABLE public.document_template_categories (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_template_categories_pkey PRIMARY KEY (id),
    CONSTRAINT document_template_categories_name_check CHECK (((name = btrim(name)) AND (char_length(name) >= 1) AND (char_length(name) <= 60))),
    CONSTRAINT document_template_categories_sort_order_check CHECK (sort_order >= 0),
    CONSTRAINT document_template_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT document_template_categories_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_template_categories_project_org_fkey FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT document_template_categories_project_id_key UNIQUE (project_id, id)
);

CREATE UNIQUE INDEX document_template_categories_project_name_uidx
    ON public.document_template_categories USING btree (project_id, lower(name));

CREATE INDEX document_template_categories_project_order_idx
    ON public.document_template_categories USING btree (project_id, sort_order, id);

CREATE FUNCTION public.core_document_template_category_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF ROW(NEW.id, NEW.organization_id, NEW.project_id)
     IS DISTINCT FROM ROW(OLD.id, OLD.organization_id, OLD.project_id) THEN
    RAISE EXCEPTION 'Document template category identity, organization and project are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'document_template_categories_identity_immutable';
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER document_template_categories_identity_guard
    BEFORE UPDATE ON public.document_template_categories
    FOR EACH ROW EXECUTE FUNCTION public.core_document_template_category_identity_guard();

CREATE FUNCTION public.core_reset_template_category_on_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  UPDATE public.document_templates
     SET category = 'custom'::text,
         custom_category_id = NULL,
         metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version),
         updated_at = clock_timestamp()
   WHERE project_id = OLD.project_id
     AND custom_category_id = OLD.id;
  RETURN OLD;
END; $$;

CREATE TRIGGER document_template_categories_reset_templates
    BEFORE DELETE ON public.document_template_categories
    FOR EACH ROW EXECUTE FUNCTION public.core_reset_template_category_on_delete();

CREATE TRIGGER z_core_change
    AFTER INSERT OR DELETE OR UPDATE ON public.document_template_categories
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_template_category');

CREATE TABLE public.document_templates (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id NOT NULL,
    space_id public.core_id,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    category text DEFAULT 'custom'::text NOT NULL,
    custom_category_id public.core_id,
    locale public.core_locale NOT NULL,
    default_audience public.core_audience DEFAULT 'Internal'::public.core_audience NOT NULL,
    title_pattern text DEFAULT ''::text NOT NULL,
    body jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT document_templates_pkey PRIMARY KEY (id),
    CONSTRAINT document_templates_name_check CHECK (((name = btrim(name)) AND (char_length(name) >= 1) AND (char_length(name) <= 120))),
    CONSTRAINT document_templates_description_check CHECK (char_length(description) <= 500),
    CONSTRAINT document_templates_category_check CHECK ((((custom_category_id IS NULL) AND (category = ANY (ARRAY['prd'::text, 'sop'::text, 'postmortem'::text, 'release_notes'::text, 'custom'::text]))) OR ((custom_category_id IS NOT NULL) AND (category = (custom_category_id)::text)))),
    CONSTRAINT document_templates_title_pattern_check CHECK (char_length(title_pattern) <= 200),
    CONSTRAINT document_templates_body_check CHECK (jsonb_typeof(body) = 'object'::text),
    CONSTRAINT document_templates_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT document_templates_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE,
    CONSTRAINT document_templates_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE CASCADE,
    CONSTRAINT document_templates_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT document_templates_project_org_fkey FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT document_templates_project_space_fkey FOREIGN KEY (project_id, space_id) REFERENCES public.spaces(project_id, id) ON DELETE CASCADE,
    CONSTRAINT document_templates_project_category_fkey FOREIGN KEY (project_id, custom_category_id) REFERENCES public.document_template_categories(project_id, id)
);

CREATE INDEX document_templates_project_custom_category_idx
    ON public.document_templates USING btree (project_id, custom_category_id)
    WHERE (custom_category_id IS NOT NULL);

CREATE UNIQUE INDEX document_templates_project_name_uidx
    ON public.document_templates USING btree (project_id, lower(name))
    WHERE (space_id IS NULL);

CREATE UNIQUE INDEX document_templates_space_name_uidx
    ON public.document_templates USING btree (space_id, lower(name))
    WHERE (space_id IS NOT NULL);

CREATE INDEX document_templates_project_updated_idx
    ON public.document_templates USING btree (project_id, updated_at DESC, id);

CREATE FUNCTION public.core_document_template_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF ROW(NEW.id, NEW.organization_id, NEW.project_id)
     IS DISTINCT FROM ROW(OLD.id, OLD.organization_id, OLD.project_id) THEN
    RAISE EXCEPTION 'Document template identity, organization and project are immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'document_templates_identity_immutable';
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER document_templates_identity_guard
    BEFORE UPDATE ON public.document_templates
    FOR EACH ROW EXECUTE FUNCTION public.core_document_template_identity_guard();

CREATE TRIGGER asset_references
    AFTER INSERT OR DELETE OR UPDATE OF body ON public.document_templates
    FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('body', '', '', 'id');

CREATE TRIGGER drawing_references
    AFTER INSERT OR DELETE OR UPDATE OF body ON public.document_templates
    FOR EACH ROW EXECUTE FUNCTION public.core_track_drawing_references('body', '', '', 'id');

CREATE TRIGGER z_core_change
    AFTER INSERT OR DELETE OR UPDATE ON public.document_templates
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('document_template');

CREATE TABLE public.project_editorial_settings (
    project_id public.core_id NOT NULL,
    unresolved_annotation_policy text DEFAULT 'warn'::text NOT NULL,
    rejection_templates jsonb DEFAULT '[]'::jsonb NOT NULL,
    metadata_version public.core_token NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT project_editorial_settings_pkey PRIMARY KEY (project_id),
    CONSTRAINT project_editorial_settings_unresolved_annotation_policy_check CHECK ((unresolved_annotation_policy = ANY (ARRAY['off'::text, 'warn'::text, 'block'::text]))),
    CONSTRAINT project_editorial_settings_rejection_templates_check CHECK (((jsonb_typeof(rejection_templates) = 'array'::text) AND (jsonb_array_length(rejection_templates) <= 20))),
    CONSTRAINT project_editorial_settings_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE
);

CREATE TRIGGER z_core_change
    AFTER INSERT OR DELETE OR UPDATE ON public.project_editorial_settings
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_change('project_editorial_settings');

ALTER TABLE public.document_variants
    ADD COLUMN assigned_reviewer_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN assigned_at timestamp with time zone;

ALTER TABLE public.document_variants
    ADD CONSTRAINT document_variants_assigned_pair_check
        CHECK ((assigned_reviewer_user_id IS NULL) = (assigned_at IS NULL)),
    ADD CONSTRAINT document_variants_assigned_reviewer_state_check
        CHECK ((assigned_reviewer_user_id IS NULL) OR ((editorial_state = 'in_review'::public.core_editorial_state) AND (deleted_at IS NULL)));

CREATE INDEX document_variants_assigned_reviewer_idx
    ON public.document_variants USING btree (assigned_reviewer_user_id, document_id, locale)
    WHERE ((deleted_at IS NULL) AND (editorial_state = 'in_review'::public.core_editorial_state) AND (assigned_reviewer_user_id IS NOT NULL));

CREATE OR REPLACE FUNCTION public.core_clear_document_variant_assigned_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW.assigned_reviewer_user_id IS NULL AND OLD.assigned_reviewer_user_id IS NOT NULL THEN
    NEW.assigned_at := NULL;
  END IF;
  RETURN NEW;
END; $$;

CREATE TRIGGER document_variants_clear_assigned_at
    BEFORE UPDATE ON public.document_variants
    FOR EACH ROW EXECUTE FUNCTION public.core_clear_document_variant_assigned_at();

CREATE OR REPLACE FUNCTION public.rotate_document_editorial_context() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF ROW(NEW.editorial_state,NEW.review_revision,NEW.approved_revision,NEW.assigned_reviewer_user_id)
    IS DISTINCT FROM ROW(OLD.editorial_state,OLD.review_revision,OLD.approved_revision,OLD.assigned_reviewer_user_id) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE documents SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id=NEW.document_id;
  END IF;
  RETURN NEW;
END; $$;

ALTER TABLE public.document_editorial_decisions
    ADD COLUMN reviewer_user_id public.core_id REFERENCES public.users(id);

ALTER TABLE public.document_editorial_decisions
    DROP CONSTRAINT document_editorial_decisions_action_check;

ALTER TABLE public.document_editorial_decisions
    ADD CONSTRAINT document_editorial_decisions_action_check
        CHECK ((action = ANY (ARRAY['submit'::text, 'approve'::text, 'return'::text, 'archive'::text, 'assign_reviewer'::text])));

ALTER TABLE public.revision_action_requests
    DROP CONSTRAINT revision_action_requests_operation_check;

ALTER TABLE public.revision_action_requests
    ADD CONSTRAINT revision_action_requests_operation_check
        CHECK ((operation = ANY (ARRAY['revision-create'::text, 'editorial-action'::text, 'assign-reviewer'::text, 'bulk-submit-review'::text])));
