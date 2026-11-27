-- Controlled Publication snapshot, build history and rollback record deletion.
-- Historical migrations 0001..0064 remain byte-for-byte unchanged.
-- Keeps table count at 132 and z_core_change trigger count at 42.

-- 1. Allow clearing previous pointers on surviving rollback rows when an older
-- historical snapshot or build is deleted.
ALTER TABLE public.publication_rollbacks
  ALTER COLUMN previous_publication_id DROP NOT NULL,
  ALTER COLUMN previous_build_id DROP NOT NULL;

-- 2. Controlled immutability exemption: ordinary direct SQL UPDATE/DELETE
-- remains rejected with the existing error messages; DELETE (and clearing
-- previous pointers / retry_of) is permitted only inside an explicit Core
-- deletion transaction with docfabric.publication_delete_confirmed = 'true'
-- and only for non-active, non-running records.
CREATE OR REPLACE FUNCTION public.core_publication_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE OR REPLACE FUNCTION public.core_publication_faq_payload_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Publication FAQ payloads are immutable';
END $$;

CREATE OR REPLACE FUNCTION public.core_publication_api_payload_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.publication_delete_confirmed', true), '') = 'true' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Publication API payloads are immutable';
END $$;

CREATE OR REPLACE FUNCTION public.core_publication_build_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE OR REPLACE FUNCTION public.core_activation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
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

-- 3. Release asset_content_references when snapshots/FAQ payloads are deleted.
DROP TRIGGER asset_references ON public.publications;
CREATE TRIGGER asset_references
  AFTER INSERT OR DELETE ON public.publications
  FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('manifest', '', '', 'id');

DROP TRIGGER asset_references ON public.publication_faq_payloads;
CREATE TRIGGER asset_references
  AFTER INSERT OR DELETE ON public.publication_faq_payloads
  FOR EACH ROW EXECUTE FUNCTION public.core_track_asset_references('content', 'publications', 'publication_id', 'publication_id,faq_id,locale');
