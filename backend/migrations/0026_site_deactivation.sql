-- P3-T012: explicit one-way Site serving deactivation (ADR-029). Public reads
-- pause; drafts, builds, activation, rollback and every historical artifact
-- stay exactly as they are. Archive keeps sites serving; this is the take-down.
ALTER TABLE sites ADD COLUMN serving_state text NOT NULL DEFAULT 'serving'
 CHECK(serving_state IN ('serving','deactivated'));
CREATE TABLE site_deactivations (
 id core_id PRIMARY KEY,
 site_id core_id NOT NULL UNIQUE REFERENCES sites(id),
 project_id core_id NOT NULL REFERENCES projects(id),
 publication_id core_id REFERENCES publications(id),
 build_id core_id REFERENCES publication_builds(id),
 deactivated_by core_id NOT NULL REFERENCES users(id),
 deactivated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reason text NOT NULL CHECK(char_length(reason)<=500),
 metadata_version core_token NOT NULL
);
CREATE TRIGGER site_deactivations_immutable BEFORE UPDATE OR DELETE ON site_deactivations
 FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TRIGGER z_core_change AFTER INSERT ON site_deactivations
 FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_deactivation');
CREATE TABLE site_deactivate_requests (
 principal_id core_id NOT NULL REFERENCES users(id),
 site_id core_id NOT NULL REFERENCES sites(id),
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 response_body jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(principal_id,site_id,request_key)
);
-- The record binds one same-Project Site and, when a head exists, the exact
-- publication/build pair that was live when serving paused. Trusted direct SQL
-- cannot park a half pair or a foreign head.
CREATE FUNCTION core_site_deactivation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s sites; b core_id;
/* Core trigger body */ BEGIN
 SELECT * INTO s FROM sites WHERE id=NEW.site_id;
 IF s.id IS NULL OR s.project_id<>NEW.project_id THEN RAISE EXCEPTION 'Deactivation must bind one same-Project Site'; END IF;
 SELECT build_id INTO b FROM site_activation_heads WHERE site_id=NEW.site_id;
 IF (NEW.publication_id IS NULL)<>(NEW.build_id IS NULL)
    OR (NEW.publication_id IS NOT NULL AND (s.current_publication_id IS DISTINCT FROM NEW.publication_id OR b IS DISTINCT FROM NEW.build_id)) THEN
  RAISE EXCEPTION 'Deactivation head capture must equal the live head'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER site_deactivation_scope BEFORE INSERT ON site_deactivations
 FOR EACH ROW EXECUTE FUNCTION core_site_deactivation_scope();
-- serving_state only moves forward, only through the deactivation command, and
-- only together with its record. There is no restore path in this contract.
CREATE FUNCTION core_site_serving_state() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
 IF NEW.serving_state=OLD.serving_state THEN RETURN NEW; END IF;
 IF OLD.serving_state='deactivated' OR NEW.serving_state<>'deactivated' THEN
  RAISE EXCEPTION 'Serving state only deactivates; no restore path'; END IF;
 IF current_setting('docfabric.operation',true)<>'site-deactivate'
    OR NOT EXISTS(SELECT 1 FROM site_deactivations WHERE site_id=NEW.id) THEN
  RAISE EXCEPTION 'Deactivation requires the explicit site-deactivate command'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER site_serving_state_guard BEFORE UPDATE ON sites
 FOR EACH ROW EXECUTE FUNCTION core_site_serving_state();
