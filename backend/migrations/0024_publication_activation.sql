-- P3-T008: exact successful build head; immutable activations and queue-time intent.
CREATE TABLE site_activation_heads (
 site_id core_id PRIMARY KEY REFERENCES sites(id),
 build_id core_id NOT NULL REFERENCES publication_builds(id),
 metadata_version core_token NOT NULL
);
CREATE TABLE publication_activations (
 id core_id PRIMARY KEY,
 site_id core_id NOT NULL REFERENCES sites(id),
 project_id core_id NOT NULL REFERENCES projects(id),
 publication_id core_id NOT NULL REFERENCES publications(id),
 build_id core_id NOT NULL REFERENCES publication_builds(id),
 previous_publication_id core_id REFERENCES publications(id),
 previous_build_id core_id REFERENCES publication_builds(id),
 mode text NOT NULL CHECK(mode IN ('explicit','automatic')),
 activated_by core_id NOT NULL REFERENCES users(id),
 activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 metadata_version core_token NOT NULL
);
CREATE TRIGGER publication_activations_immutable BEFORE UPDATE OR DELETE ON publication_activations
 FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
CREATE TRIGGER z_core_change AFTER INSERT ON publication_activations
 FOR EACH ROW EXECUTE FUNCTION core_capture_change('publication_activation');
CREATE TABLE publication_activation_requests (
 principal_id core_id NOT NULL REFERENCES users(id),
 site_id core_id NOT NULL REFERENCES sites(id),
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 response_body jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(principal_id,site_id,request_key)
);
CREATE TABLE publication_build_intents (
 id core_id PRIMARY KEY REFERENCES publication_builds(id),
 project_id core_id NOT NULL REFERENCES projects(id),
 site_id core_id NOT NULL REFERENCES sites(id),
 publication_id core_id NOT NULL REFERENCES publications(id),
 principal_id core_id NOT NULL REFERENCES users(id),
 request_key text NOT NULL,
 fingerprint text NOT NULL,
 auto_activate boolean NOT NULL,
 comparison_basis text NOT NULL,
 status text NOT NULL CHECK(status IN ('not_requested','pending','activated','warnings','superseded','build_failed','unavailable')),
 response_body jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 metadata_version core_token NOT NULL
);
CREATE TRIGGER z_core_change AFTER INSERT ON publication_build_intents
 FOR EACH ROW EXECUTE FUNCTION core_capture_change('publication_build_intent');
CREATE FUNCTION core_activation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b publication_builds; s sites;
/* Core trigger body */ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Activation history and choices are retained'; END IF;
 IF TG_TABLE_NAME='publication_build_intents' THEN
  SELECT * INTO b FROM publication_builds WHERE id=NEW.id;
  IF b.id IS NULL OR (b.project_id,b.site_id,b.publication_id,b.created_by) IS DISTINCT FROM
     (NEW.project_id,NEW.site_id,NEW.publication_id,NEW.principal_id) THEN RAISE EXCEPTION 'Intent build scope mismatch'; END IF;
  IF TG_OP='INSERT' THEN
   IF b.state<>'queued' OR NEW.status<>(CASE WHEN NEW.auto_activate THEN 'pending' ELSE 'not_requested' END) THEN RAISE EXCEPTION 'Intent must be chosen before processing'; END IF;
  ELSE
   IF (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') OR OLD.status<>'pending' OR NEW.status IN ('pending','not_requested') THEN RAISE EXCEPTION 'Intent options immutable; one terminal outcome'; END IF;
  END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO b FROM publication_builds WHERE id=NEW.build_id;
 SELECT * INTO s FROM sites WHERE id=NEW.site_id;
 IF b.id IS NULL OR b.state<>'succeeded' OR b.site_id<>NEW.site_id OR b.project_id<>s.project_id
    OR b.publication_id IS DISTINCT FROM s.current_publication_id
    OR NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id=b.id) THEN RAISE EXCEPTION 'Active head requires exact same-Site successful artifact'; END IF;
 IF TG_TABLE_NAME='publication_activations' THEN
  IF (NEW.previous_publication_id IS NULL)<>(NEW.previous_build_id IS NULL) OR (NEW.previous_build_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publication_builds WHERE id=NEW.previous_build_id AND site_id=NEW.site_id AND publication_id=NEW.previous_publication_id AND state='succeeded')) THEN RAISE EXCEPTION 'Previous activation scope mismatch'; END IF;
  IF NEW.mode='automatic' AND (NOT EXISTS(SELECT 1 FROM publication_build_intents WHERE id=NEW.build_id AND auto_activate AND status='pending') OR jsonb_array_length(b.warnings)>0 OR EXISTS(SELECT 1 FROM publications p,unnest(ARRAY['hidden','fallback','archivedSpaces','navDroppedPages']) k WHERE p.id=b.publication_id AND coalesce((p.summary->>k)::integer,0)>0)) THEN RAISE EXCEPTION 'Automatic activation requires queue-time intent and zero warnings'; END IF;
  IF (NEW.project_id,NEW.publication_id) IS DISTINCT FROM (b.project_id,b.publication_id)
    OR NOT EXISTS(SELECT 1 FROM site_activation_heads WHERE site_id=NEW.site_id AND build_id=NEW.build_id) THEN RAISE EXCEPTION 'Activation scope mismatch'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER publication_build_intent_scope BEFORE INSERT OR UPDATE OR DELETE ON publication_build_intents
 FOR EACH ROW EXECUTE FUNCTION core_activation_scope();
CREATE TRIGGER site_activation_head_scope BEFORE INSERT OR UPDATE OR DELETE ON site_activation_heads
 FOR EACH ROW EXECUTE FUNCTION core_activation_scope();
CREATE TRIGGER publication_activation_scope BEFORE INSERT ON publication_activations
 FOR EACH ROW EXECUTE FUNCTION core_activation_scope();
-- Cross-row consistency is deferred so the pointer and exact build change together.
CREATE FUNCTION core_activation_pointer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p core_id;
/* Core trigger body */ BEGIN
 IF coalesce(current_setting('docfabric.operation',true),'') NOT IN ('publication-activate','publication-auto-activate') THEN RETURN NULL; END IF;
 SELECT current_publication_id INTO p FROM sites WHERE id=NEW.id;
 IF p IS NOT NULL AND NOT EXISTS(SELECT 1 FROM site_activation_heads h JOIN publication_builds b ON b.id=h.build_id
   WHERE h.site_id=NEW.id AND b.site_id=NEW.id AND b.publication_id=p AND b.state='succeeded') THEN RAISE EXCEPTION 'Publication pointer needs exact build head'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER site_activation_pointer_guard AFTER INSERT OR UPDATE ON sites
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core_activation_pointer();
CREATE INDEX publication_build_intent_replay ON publication_build_intents(principal_id,publication_id,request_key,completed_at DESC);
