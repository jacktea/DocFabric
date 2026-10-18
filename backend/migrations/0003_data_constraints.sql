-- P0-T013: storage-level data constraints. No service, workflow or publication logic.
-- Variant editorial pointers must name an exact target when the state requires one.
ALTER TABLE public.document_variants ADD CONSTRAINT document_variants_review_state_target
  CHECK (editorial_state <> 'in_review' OR review_revision IS NOT NULL);
ALTER TABLE public.document_variants ADD CONSTRAINT document_variants_approved_state_target
  CHECK (editorial_state <> 'approved' OR approved_revision IS NOT NULL);

-- Saved document history: exact key, complete snapshot, no ordinary rewrite or erase.
CREATE FUNCTION core_document_revision_immutable() RETURNS trigger AS $document_revision_immutable$ BEGIN
  RAISE EXCEPTION 'document_revisions rows are immutable: % % %', OLD.document_id, OLD.locale, OLD.revision_no;
END;
$document_revision_immutable$ LANGUAGE plpgsql;
CREATE TRIGGER document_revisions_immutable
  BEFORE UPDATE OR DELETE ON public.document_revisions
  FOR EACH ROW EXECUTE FUNCTION core_document_revision_immutable();

-- Allocation is per (document_id, locale): the next saved revision is exactly max + 1.
-- Concurrent allocators still collide on the primary key; this guard closes gaps and skips.
CREATE FUNCTION core_document_revision_next() RETURNS trigger AS $document_revision_next$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.document_revisions
      WHERE document_id = NEW.document_id AND locale = NEW.locale), 0) + 1 THEN
    RAISE EXCEPTION 'document revision_no must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.document_revisions
        WHERE document_id = NEW.document_id AND locale = NEW.locale), 0) + 1, NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$document_revision_next$ LANGUAGE plpgsql;
CREATE TRIGGER document_revisions_monotonic_insert
  BEFORE INSERT ON public.document_revisions
  FOR EACH ROW EXECUTE FUNCTION core_document_revision_next();

-- Asset history: old publications keep pinning their exact versions.
CREATE FUNCTION core_asset_version_immutable() RETURNS trigger AS $asset_version_immutable$ BEGIN
  RAISE EXCEPTION 'asset_versions rows are immutable: % %', OLD.asset_id, OLD.version;
END;
$asset_version_immutable$ LANGUAGE plpgsql;
CREATE TRIGGER asset_versions_immutable
  BEFORE UPDATE OR DELETE ON public.asset_versions
  FOR EACH ROW EXECUTE FUNCTION core_asset_version_immutable();

-- Snippet history: identity, body and creation stay fixed; the paired approval
-- (approved_at, approved_by) may only be set once, never changed or cleared.
CREATE FUNCTION core_snippet_revision_guard() RETURNS trigger AS $snippet_revision_guard$ BEGIN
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
$snippet_revision_guard$ LANGUAGE plpgsql;
CREATE TRIGGER snippet_revisions_guard
  BEFORE UPDATE OR DELETE ON public.snippet_revisions
  FOR EACH ROW EXECUTE FUNCTION core_snippet_revision_guard();

-- A snippet revision is one logical revision across locales: allocation is per
-- snippet_id. A row may open revision max + 1 or add one more locale snapshot to
-- the current maximum revision; backfilling older revisions is history rewrite.
CREATE FUNCTION core_snippet_revision_next() RETURNS trigger AS $snippet_revision_next$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.snippet_revisions
      WHERE snippet_id = NEW.snippet_id), 0) + 1
    AND NOT (NEW.revision_no = coalesce((SELECT max(revision_no) FROM public.snippet_revisions
      WHERE snippet_id = NEW.snippet_id), -1)) THEN
    RAISE EXCEPTION 'snippet revision_no must extend the current revision or open the next one: maximum %, got %',
      (SELECT max(revision_no) FROM public.snippet_revisions WHERE snippet_id = NEW.snippet_id), NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$snippet_revision_next$ LANGUAGE plpgsql;
CREATE TRIGGER snippet_revisions_monotonic_insert
  BEFORE INSERT ON public.snippet_revisions
  FOR EACH ROW EXECUTE FUNCTION core_snippet_revision_next();
