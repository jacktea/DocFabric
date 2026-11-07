-- P5-T002: Project-owned FAQ categories and ordinary 0..N memberships.
-- A category is organizational metadata only: no Primary, no ACL, no Space or
-- Collection semantics and no second FAQ copy. Related Documents stay typed
-- documentRef nodes inside the answer KDoc; no document content is duplicated.

CREATE TABLE faq_categories (
  id core_id PRIMARY KEY,
  project_id core_id NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  lifecycle text NOT NULL DEFAULT 'active',
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archived_at timestamptz,
  CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 200),
  CHECK (sort_order >= 0),
  CHECK (lifecycle IN ('active','archived')),
  CHECK ((lifecycle = 'archived') = (archived_at IS NOT NULL))
);
-- The namespace is Project-wide and case-insensitive; archived names stay
-- reserved so a historical reference never changes meaning.
CREATE UNIQUE INDEX faq_categories_project_name ON faq_categories(project_id, lower(name));
CREATE INDEX faq_categories_project_order ON faq_categories(project_id, sort_order, name);

CREATE TABLE faq_category_assignments (
  faq_id core_id NOT NULL REFERENCES faqs(id),
  category_id core_id NOT NULL REFERENCES faq_categories(id),
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (faq_id, category_id)
);
CREATE INDEX faq_category_assignments_category ON faq_category_assignments(category_id, faq_id);

-- FAQ identity and Project stay immutable; archive is terminal.
CREATE FUNCTION faq_category_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'FAQ category identity is immutable';
  END IF;
  IF OLD.lifecycle = 'archived' AND NEW.lifecycle <> 'archived' THEN
    RAISE EXCEPTION 'FAQ category archive is terminal';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER faq_category_identity_guard BEFORE UPDATE ON faq_categories
  FOR EACH ROW EXECUTE FUNCTION faq_category_identity_guard();

-- Project archive freezes category writes. An archived category is frozen
-- except for the one-way active -> archived transition itself.
CREATE FUNCTION faq_category_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p core_id; st text;
/* Core trigger body */ BEGIN
/* Core trigger body */ 
  p := coalesce(NEW.project_id, OLD.project_id);
  IF EXISTS (SELECT 1 FROM projects WHERE id = p AND lifecycle = 'archived') THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ categories';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    st := OLD.lifecycle;
    IF st = 'archived' AND NEW.lifecycle = 'archived' AND NEW IS NOT DISTINCT FROM OLD THEN
      RETURN NEW;
    END IF;
    IF st = 'archived' THEN
      RAISE EXCEPTION 'Archived FAQ category is frozen';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER faq_category_write_guard BEFORE INSERT OR UPDATE ON faq_categories
  FOR EACH ROW EXECUTE FUNCTION faq_category_write_guard();

-- Membership writes require one Project, an active category and an FAQ that
-- still has at least one non-archived Locale. The Project archive freeze also
-- applies to detach/delete so an archived Project cannot rewrite organization
-- metadata; category archive detaches before any further mutation.
CREATE FUNCTION faq_category_assignment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f core_id; c core_id; fp core_id; cp core_id; cs text;
/* Core trigger body */ BEGIN
/* Core trigger body */ 
  f := coalesce(NEW.faq_id, OLD.faq_id);
  c := coalesce(NEW.category_id, OLD.category_id);
  SELECT project_id INTO fp FROM faqs WHERE id = f;
  IF fp IS NULL THEN RAISE EXCEPTION 'missing FAQ identity'; END IF;
  SELECT project_id, lifecycle INTO cp, cs FROM faq_categories WHERE id = c;
  IF cp IS NULL THEN RAISE EXCEPTION 'missing FAQ category'; END IF;
  IF fp <> cp THEN RAISE EXCEPTION 'FAQ category must belong to the same Project'; END IF;
  IF EXISTS (SELECT 1 FROM projects WHERE id = fp AND lifecycle = 'archived') THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ categories';
  END IF;
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    IF cs <> 'active' THEN RAISE EXCEPTION 'Archived FAQ category cannot be assigned'; END IF;
    IF NOT EXISTS (SELECT 1 FROM faq_variants WHERE faq_id = f AND editorial_state <> 'archived') THEN
      RAISE EXCEPTION 'Archived FAQ cannot be assigned categories';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER faq_category_assignment_guard BEFORE INSERT OR UPDATE OR DELETE ON faq_category_assignments
  FOR EACH ROW EXECUTE FUNCTION faq_category_assignment_guard();

-- Category lists use the same 15-minute permission-bound snapshots. An explicit
-- filter key prevents a continuation from silently changing scope or filter.
ALTER TABLE faq_list_snapshots ADD COLUMN filter_key text NOT NULL DEFAULT '';
-- Category membership has its own concurrency basis: content WorkingCopy and
-- editorial ETags remain exact and independent.
ALTER TABLE faqs ADD COLUMN organization_version core_token NOT NULL
  DEFAULT md5(random()::text || clock_timestamp()::text);

-- Transactional events and paired immutable audits. FAQ indexing remains
-- P5-T005; both search projections classify these kinds as irrelevant.
CREATE FUNCTION core_capture_faq_category_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id',true),'');
  operation_name text := nullif(current_setting('docfabric.operation',true),'');
  mutation text := nullif(current_setting('docfabric.mutation_id',true),'');
  source jsonb;
  project_key text;
  target_key text;
  kind text := TG_ARGV[0];
  target jsonb;
  versions jsonb := '{}'::jsonb;
  envelope jsonb;
  event_key text := gen_random_uuid()::text;
  happened timestamptz := clock_timestamp();
  change_name text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
/* Core trigger body */ BEGIN
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS NULL OR mutation IS NULL THEN
    RAISE EXCEPTION 'incomplete Core change context';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF kind = 'faq_category' THEN
    target_key := source->>'id';
    SELECT project_id INTO project_key FROM faq_categories WHERE id = target_key;
    IF source ? 'metadata_version' THEN
      versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version');
    END IF;
    target := jsonb_build_object('kind',kind,'id',target_key);
  ELSIF kind = 'faq_category_assignment' THEN
    target_key := source->>'faq_id';
    SELECT project_id INTO project_key FROM faqs WHERE id = target_key;
    target := jsonb_build_object('kind',kind,'id',target_key,'relatedId',source->'category_id');
  ELSE
    RAISE EXCEPTION 'unknown FAQ category event kind: %', kind;
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  envelope := jsonb_build_object('id',event_key,'eventType','core.change.v1','schemaVersion',1,
    'projectId',project_key,'actorId',actor,'mutationId',mutation,'operation',operation_name,
    'occurredAt',to_char(happened AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change',change_name,'target',target,'versions',versions);
  INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
    VALUES(event_key,project_key,'core.change.v1',target_key,envelope,happened);
  INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
    VALUES(event_key,project_key,actor,operation_name,mutation,happened);
  RETURN NULL;
END $$;

CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_categories
  FOR EACH ROW EXECUTE FUNCTION core_capture_faq_category_change('faq_category');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_category_assignments
  FOR EACH ROW EXECUTE FUNCTION core_capture_faq_category_change('faq_category_assignment');
