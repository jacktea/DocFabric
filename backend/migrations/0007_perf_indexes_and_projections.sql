-- Forward migration 0007: Performance indexes and precomputed projection columns (Wave 1 P8-T013).
-- Preserves 0001_core.sql through 0006_document_expiry_indexes.sql byte-for-byte.
-- Adds no tables and no z_core_change triggers (stays at 146 public tables / 42 z_core_change triggers).
-- NOTE: Per migration runner guard, PL/pgSQL DECLARE/BEGIN must remain on the same line as AS $$.

ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.documents d
SET updated_at = GREATEST(
    d.created_at,
    COALESCE((
        SELECT MAX(w.updated_at)
        FROM public.document_working_copies w
        WHERE w.document_id = d.id
    ), d.created_at)
);

CREATE OR REPLACE FUNCTION public.touch_document_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS documents_touch_updated_at ON public.documents;
CREATE TRIGGER documents_touch_updated_at
    BEFORE UPDATE ON public.documents
    FOR EACH ROW EXECUTE FUNCTION public.touch_document_updated_at();

ALTER TABLE public.document_working_copies
    ADD COLUMN IF NOT EXISTS has_unapproved_changes boolean NOT NULL DEFAULT true;

UPDATE public.document_working_copies w
SET has_unapproved_changes = COALESCE((
    SELECT CASE
        WHEN v.approved_revision IS NULL THEN TRUE
        ELSE (
            w.title IS DISTINCT FROM dr.title
            OR w.audience IS DISTINCT FROM dr.audience
            OR w.body IS DISTINCT FROM dr.body
        )
    END
    FROM public.document_variants v
    LEFT JOIN public.document_revisions dr
        ON dr.document_id = v.document_id
        AND dr.locale = v.locale
        AND dr.revision_no = v.approved_revision
    WHERE v.document_id = w.document_id
      AND v.locale = w.locale
), TRUE);

CREATE OR REPLACE FUNCTION public.compute_working_copy_unapproved_changes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.title IS NOT DISTINCT FROM OLD.title
     AND NEW.audience IS NOT DISTINCT FROM OLD.audience
     AND NEW.body IS NOT DISTINCT FROM OLD.body
     AND NEW.version IS NOT DISTINCT FROM OLD.version THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE((
    SELECT CASE
      WHEN v.approved_revision IS NULL OR dr.document_id IS NULL THEN TRUE
      ELSE (
        NEW.title IS DISTINCT FROM dr.title
        OR NEW.audience IS DISTINCT FROM dr.audience
        OR NEW.body IS DISTINCT FROM dr.body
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

DROP TRIGGER IF EXISTS document_working_copies_unapproved_changes ON public.document_working_copies;
CREATE TRIGGER document_working_copies_unapproved_changes
    BEFORE INSERT OR UPDATE ON public.document_working_copies
    FOR EACH ROW EXECUTE FUNCTION public.compute_working_copy_unapproved_changes();

-- Core entity list, keyset, and filter composite indexes.
CREATE INDEX IF NOT EXISTS documents_project_active_id_idx
    ON public.documents USING btree (project_id, id COLLATE "C")
    WHERE (deleted_at IS NULL);

CREATE INDEX IF NOT EXISTS documents_project_updated_idx
    ON public.documents USING btree (project_id, updated_at DESC, id COLLATE "C")
    WHERE (deleted_at IS NULL);

CREATE INDEX IF NOT EXISTS documents_space_updated_idx
    ON public.documents USING btree (space_id, updated_at DESC, id COLLATE "C")
    WHERE (deleted_at IS NULL);

CREATE INDEX IF NOT EXISTS projects_organization_id_idx
    ON public.projects USING btree (organization_id, id COLLATE "C");

CREATE INDEX IF NOT EXISTS faqs_project_active_id_idx
    ON public.faqs USING btree (project_id, id COLLATE "C")
    WHERE (deleted_at IS NULL);

CREATE INDEX IF NOT EXISTS snippets_project_id_idx
    ON public.snippets USING btree (project_id, id COLLATE "C");

CREATE INDEX IF NOT EXISTS outbox_events_project_type_occurred_idx
    ON public.outbox_events USING btree (project_id, event_type, occurred_at DESC);

CREATE INDEX IF NOT EXISTS publication_activations_site_build_idx
    ON public.publication_activations USING btree (site_id, build_id, activated_at, id);

CREATE INDEX IF NOT EXISTS publication_builds_publication_id_idx
    ON public.publication_builds USING btree (publication_id, id COLLATE "C");

CREATE INDEX IF NOT EXISTS site_previews_site_id_idx
    ON public.site_previews USING btree (site_id, id COLLATE "C");

CREATE INDEX IF NOT EXISTS document_annotation_mentions_thread_user_idx
    ON public.document_annotation_mentions USING btree (thread_id, mentioned_user_id);

CREATE INDEX IF NOT EXISTS ai_jobs_project_created_id_idx
    ON public.ai_jobs USING btree (project_id, created_at DESC, id COLLATE "C" DESC);

CREATE INDEX IF NOT EXISTS document_transfer_jobs_project_created_id_idx
    ON public.document_transfer_jobs USING btree (project_id, created_at DESC, id COLLATE "C" DESC);

CREATE INDEX IF NOT EXISTS webhook_deliveries_sub_pending_fifo_idx
    ON public.webhook_deliveries USING btree (subscription_id, created_at, id)
    WHERE (state = 'pending');

CREATE INDEX IF NOT EXISTS webhook_deliveries_terminal_created_idx
    ON public.webhook_deliveries USING btree (created_at, id)
    WHERE (state IN ('succeeded', 'dead'));

CREATE INDEX IF NOT EXISTS webhook_deliveries_org_created_id_desc_idx
    ON public.webhook_deliveries USING btree (organization_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS asset_versions_sha256_idx
    ON public.asset_versions USING btree (sha256);

CREATE INDEX IF NOT EXISTS space_nodes_space_kind_idx
    ON public.space_nodes USING btree (space_id, kind);

-- Missing expiry indexes on the remaining 3 snapshot tables (out of 17).
CREATE INDEX IF NOT EXISTS faq_list_snapshots_expiry
    ON public.faq_list_snapshots USING btree (expires_at);

CREATE INDEX IF NOT EXISTS publication_history_list_snapshots_expiry
    ON public.publication_history_list_snapshots USING btree (expires_at);

CREATE INDEX IF NOT EXISTS snippet_list_snapshots_expiry
    ON public.snippet_list_snapshots USING btree (expires_at);
