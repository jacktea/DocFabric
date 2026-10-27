-- P3-T011: administrator confirmation that a public Site may expose the exact
-- non-Public Audience classifications it currently pins (ADR-003 rule 7).
-- Governance record, never content: the snapshot gate re-derives coverage
-- under the Site lock, so a stale confirmation simply stops authorizing.
CREATE TABLE site_audience_confirmations (
  id core_id PRIMARY KEY,
  site_id core_id NOT NULL UNIQUE REFERENCES sites(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  covered jsonb NOT NULL CHECK (jsonb_typeof(covered) = 'array'),
  confirmed_by core_id NOT NULL REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_version core_token NOT NULL
);
CREATE FUNCTION core_site_audience_confirmation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF NOT EXISTS (SELECT 1 FROM sites WHERE id=NEW.site_id AND project_id=NEW.project_id) THEN
    RAISE EXCEPTION 'Confirmation must bind one same-Project Site';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_audience_confirmation_scope BEFORE INSERT OR UPDATE ON site_audience_confirmations
  FOR EACH ROW EXECUTE FUNCTION core_site_audience_confirmation_scope();
-- Closed coverage shape mirrors the contract: an array of unique
-- {documentId, audience} pairs over the five-value Audience enum, so trusted
-- direct SQL cannot park other shapes or classifications either.
CREATE FUNCTION core_site_audience_confirmation_shape() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair jsonb;
  seen text[] := '{}';
  key text;
  audience text;
/* Core trigger body */ BEGIN
  IF NEW.covered IS NULL OR jsonb_typeof(NEW.covered) <> 'array' THEN
    RAISE EXCEPTION 'Covered classifications are an array';
  END IF;
  FOR pair IN SELECT * FROM jsonb_array_elements(NEW.covered) LOOP
    IF jsonb_typeof(pair) <> 'object' THEN
      RAISE EXCEPTION 'Covered entries are objects';
    END IF;
    IF NOT (pair ? 'documentId' AND pair ? 'audience')
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(pair) k WHERE k NOT IN ('documentId','audience')) THEN
      RAISE EXCEPTION 'Covered entries carry exactly documentId and audience';
    END IF;
    IF pair->>'documentId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
      RAISE EXCEPTION 'Covered documentId is a core id';
    END IF;
    audience := pair->>'audience';
    IF audience NOT IN ('Public','Customer','Partner','Internal','Private') THEN
      RAISE EXCEPTION 'Covered audience is a contract classification';
    END IF;
    key := pair->>'documentId' || '/' || audience;
    IF key = ANY(seen) THEN
      RAISE EXCEPTION 'Covered pairs are unique';
    END IF;
    seen := seen || key;
  END LOOP;
  IF array_length(seen, 1) IS NULL THEN
    RAISE EXCEPTION 'Covered classifications are non-empty';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_audience_confirmation_shape BEFORE INSERT OR UPDATE ON site_audience_confirmations
  FOR EACH ROW EXECUTE FUNCTION core_site_audience_confirmation_shape();
-- Metadata-only producer (id/project_id live on the row, so the base
-- P1-T011 capture function needs no kind branch). Paired with audit in the
-- same transaction; a re-confirmation is an UPDATE with a fresh token.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE ON site_audience_confirmations
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_audience_confirmation');
CREATE TABLE site_audience_confirmation_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  site_id core_id NOT NULL REFERENCES sites(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_body jsonb NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id,site_id,request_key)
);
