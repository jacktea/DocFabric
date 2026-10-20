-- P1-T008: preserve the original immutable revision/one-time approval guards.
ALTER TABLE snippets ADD COLUMN lifecycle core_lifecycle NOT NULL DEFAULT 'active';
ALTER TABLE snippets ADD COLUMN metadata_version text NOT NULL DEFAULT 'migrated';

CREATE TABLE snippet_working_copies (
 snippet_id core_id NOT NULL REFERENCES snippets(id),
 locale core_locale NOT NULL,
 version text NOT NULL,
 body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
 approved_revision core_revision,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(snippet_id,locale),
 FOREIGN KEY(snippet_id,approved_revision,locale) REFERENCES snippet_revisions(snippet_id,revision_no,locale)
);
CREATE TABLE snippet_requests (
 principal_id core_id NOT NULL REFERENCES users(id),
 scope text NOT NULL,
 operation text NOT NULL,
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 response_body jsonb NOT NULL,
 response_etag text NOT NULL,
 response_status integer NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(principal_id,scope,operation,request_key)
);
CREATE TABLE snippet_list_snapshots (
 handle text PRIMARY KEY,
 principal_id core_id NOT NULL REFERENCES users(id),
 scope text NOT NULL,
 page_limit integer NOT NULL CHECK(page_limit BETWEEN 1 AND 100),
 permission_generation bigint NOT NULL,
 items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
 page_offset integer NOT NULL CHECK(page_offset>=0),
 expires_at timestamptz NOT NULL
);
CREATE FUNCTION core_snippet_identity_guard() RETURNS trigger AS $guard$ BEGIN
 IF OLD.id<>NEW.id OR OLD.project_id<>NEW.project_id THEN
  RAISE EXCEPTION 'Snippet identity and Project are immutable';
 END IF;
 IF OLD.lifecycle='archived' AND NEW.lifecycle<>'archived' THEN
  RAISE EXCEPTION 'Snippet archive is terminal';
 END IF;
 RETURN NEW;
END; $guard$ LANGUAGE plpgsql;
CREATE TRIGGER snippets_identity_guard BEFORE UPDATE ON snippets
 FOR EACH ROW EXECUTE FUNCTION core_snippet_identity_guard();

CREATE FUNCTION core_snippet_changed() RETURNS trigger AS $changed$ BEGIN
 UPDATE snippets SET metadata_version=md5(random()::text||clock_timestamp()::text)
 WHERE id=NEW.snippet_id;
 RETURN NEW;
END; $changed$ LANGUAGE plpgsql;
CREATE TRIGGER snippet_draft_changed AFTER INSERT OR UPDATE ON snippet_working_copies
 FOR EACH ROW EXECUTE FUNCTION core_snippet_changed();
CREATE TRIGGER snippet_revision_changed AFTER INSERT OR UPDATE ON snippet_revisions
 FOR EACH ROW EXECUTE FUNCTION core_snippet_changed();

CREATE FUNCTION core_snippet_draft_basis() RETURNS trigger AS $basis$ BEGIN
 IF NEW.approved_revision IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM snippet_revisions r WHERE r.snippet_id=NEW.snippet_id
  AND r.locale=NEW.locale AND r.revision_no=NEW.approved_revision
  AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
 ) THEN RAISE EXCEPTION 'Snippet approved basis must be an approved exact Locale revision';
 END IF;
 IF TG_OP='INSERT' OR NEW.body IS DISTINCT FROM OLD.body
    OR NEW.approved_revision IS DISTINCT FROM OLD.approved_revision THEN
  NEW.version=md5(random()::text||clock_timestamp()::text);
 END IF;
 RETURN NEW;
END; $basis$ LANGUAGE plpgsql;
CREATE TRIGGER snippet_draft_basis BEFORE INSERT OR UPDATE ON snippet_working_copies
 FOR EACH ROW EXECUTE FUNCTION core_snippet_draft_basis();

-- Serialize trusted SQL writers before the original monotonic insert guard.
CREATE FUNCTION core_snippet_revision_lock() RETURNS trigger AS $lock$ BEGIN
 PERFORM 1 FROM snippets WHERE id=NEW.snippet_id FOR UPDATE;
 RETURN NEW;
END; $lock$ LANGUAGE plpgsql;
CREATE TRIGGER a_snippet_revision_lock BEFORE INSERT OR UPDATE ON snippet_revisions
 FOR EACH ROW EXECUTE FUNCTION core_snippet_revision_lock();
