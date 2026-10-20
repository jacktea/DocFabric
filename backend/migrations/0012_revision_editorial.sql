-- P1-T006: immutable decisions and durable, transaction-bound protocol state.
ALTER TABLE document_variants ADD COLUMN editorial_version core_token NOT NULL
  DEFAULT md5(random()::text || clock_timestamp()::text);
CREATE TABLE document_editorial_decisions (
  id core_id PRIMARY KEY,
  document_id core_id NOT NULL,
  locale core_locale NOT NULL,
  sequence_no core_revision NOT NULL,
  action text NOT NULL CHECK (action IN ('submit','approve','return','archive')),
  revision_no core_revision,
  actor_id core_id NOT NULL REFERENCES users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(document_id,locale,sequence_no),
  FOREIGN KEY(document_id,locale) REFERENCES document_variants(document_id,locale),
  FOREIGN KEY(document_id,locale,revision_no) REFERENCES document_revisions(document_id,locale,revision_no),
  CHECK ((action='archive') = (revision_no IS NULL)),
  CHECK (action <> 'return' OR (reason IS NOT NULL AND length(btrim(reason)) > 0))
);
CREATE FUNCTION immutable_editorial_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;
CREATE TRIGGER document_editorial_decisions_immutable BEFORE UPDATE OR DELETE
  ON document_editorial_decisions FOR EACH ROW EXECUTE FUNCTION immutable_editorial_decision();
CREATE FUNCTION rotate_document_editorial_context() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF ROW(NEW.editorial_state,NEW.review_revision,NEW.approved_revision)
    IS DISTINCT FROM ROW(OLD.editorial_state,OLD.review_revision,OLD.approved_revision) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE documents SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id=NEW.document_id;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER document_editorial_context_changed BEFORE UPDATE ON document_variants
  FOR EACH ROW EXECUTE FUNCTION rotate_document_editorial_context();
CREATE TABLE revision_action_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  document_id core_id NOT NULL,
  locale core_locale NOT NULL,
  operation text NOT NULL CHECK (operation IN ('revision-create','editorial-action')),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(principal_id,document_id,locale,operation,request_key),
  FOREIGN KEY(document_id,locale) REFERENCES document_variants(document_id,locale)
);
CREATE INDEX revision_action_requests_expiry ON revision_action_requests(completed_at);
CREATE TABLE revision_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  document_id core_id NOT NULL,
  locale core_locale NOT NULL,
  revision_filter text NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array'),
  page_offset integer NOT NULL CHECK (page_offset>=0),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY(document_id,locale) REFERENCES document_variants(document_id,locale)
);
CREATE INDEX revision_list_snapshots_expiry ON revision_list_snapshots(expires_at);
