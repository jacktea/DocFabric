-- P3-T009: rollback appends history without changing the 0024 activation contract.
CREATE TABLE publication_rollbacks (
 id core_id PRIMARY KEY,
 site_id core_id NOT NULL REFERENCES sites(id),
 project_id core_id NOT NULL REFERENCES projects(id),
 publication_id core_id NOT NULL REFERENCES publications(id),
 build_id core_id NOT NULL REFERENCES publication_builds(id),
 previous_publication_id core_id NOT NULL REFERENCES publications(id),
 previous_build_id core_id NOT NULL REFERENCES publication_builds(id),
 rolled_back_by core_id NOT NULL REFERENCES users(id),
 rolled_back_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 policy_changed boolean NOT NULL,
 policy_confirmed boolean NOT NULL,
 reason text NOT NULL CHECK(char_length(reason)<=500),
 metadata_version core_token NOT NULL,
 CHECK(NOT policy_changed OR policy_confirmed),
 CHECK(build_id<>previous_build_id)
);
CREATE TRIGGER publication_rollbacks_immutable BEFORE UPDATE OR DELETE ON publication_rollbacks
 FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TRIGGER z_core_change AFTER INSERT ON publication_rollbacks
 FOR EACH ROW EXECUTE FUNCTION core_capture_change('publication_rollback');
CREATE TABLE publication_rollback_requests (
 principal_id core_id NOT NULL REFERENCES users(id),
 site_id core_id NOT NULL REFERENCES sites(id),
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 response_body jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(principal_id,site_id,request_key)
);
CREATE TABLE publication_history_list_snapshots (
 handle core_token PRIMARY KEY,
 principal_id core_id NOT NULL REFERENCES users(id),
 site_id core_id NOT NULL REFERENCES sites(id),
 page_limit integer NOT NULL CHECK(page_limit BETWEEN 1 AND 100),
 permission_generation bigint NOT NULL,
 items jsonb NOT NULL,
 page_offset integer NOT NULL CHECK(page_offset>=0),
 expires_at timestamptz NOT NULL
);
CREATE FUNCTION core_rollback_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b publication_builds; old_build publication_builds;
/* Core trigger body */ BEGIN
 SELECT * INTO b FROM publication_builds WHERE id=NEW.build_id;
 SELECT * INTO old_build FROM publication_builds WHERE id=NEW.previous_build_id;
 IF b.id IS NULL OR old_build.id IS NULL OR b.state<>'succeeded' OR old_build.state<>'succeeded'
    OR (b.site_id,b.project_id,b.publication_id) IS DISTINCT FROM (NEW.site_id,NEW.project_id,NEW.publication_id)
    OR (old_build.site_id,old_build.project_id,old_build.publication_id) IS DISTINCT FROM (NEW.site_id,NEW.project_id,NEW.previous_publication_id)
    OR NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=b.id)
    OR NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=old_build.id)
    OR NOT EXISTS(SELECT 1 FROM sites s JOIN site_activation_heads h ON h.site_id=s.id
                  WHERE s.id=NEW.site_id AND s.current_publication_id=NEW.publication_id AND h.build_id=NEW.build_id)
 THEN RAISE EXCEPTION 'Rollback needs exact same-Site successful current and target artifacts'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER publication_rollback_scope BEFORE INSERT ON publication_rollbacks
 FOR EACH ROW EXECUTE FUNCTION core_rollback_scope();
-- Additional deferred guard; leave the historical function and SQL untouched.
CREATE FUNCTION core_rollback_pointer() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
 IF current_setting('docfabric.operation',true)='publication-rollback' AND NOT EXISTS(
 SELECT 1 FROM sites s JOIN site_activation_heads h ON h.site_id=s.id JOIN publication_builds b ON b.id=h.build_id
 WHERE s.id=NEW.id AND b.site_id=s.id AND b.publication_id=s.current_publication_id AND b.state='succeeded')
 THEN RAISE EXCEPTION 'Rollback pointer needs exact build head'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER site_rollback_pointer_guard AFTER UPDATE ON sites
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core_rollback_pointer();
CREATE INDEX publication_rollback_site ON publication_rollbacks(site_id,build_id,rolled_back_at,id);
