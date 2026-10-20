-- P1-T005: an approval-context change invalidates every previously read draft
-- token, including A -> B -> A. Approval actions themselves belong to T006.
-- No Revision is created and immutable history is never modified.
CREATE FUNCTION rotate_document_approval_context() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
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
CREATE TRIGGER document_approval_context_changed
  AFTER UPDATE OF approved_revision ON document_variants
  FOR EACH ROW EXECUTE FUNCTION rotate_document_approval_context();
