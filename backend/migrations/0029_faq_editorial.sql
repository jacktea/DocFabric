-- P5-T001: Project-owned FAQ content and exact editorial history.
CREATE TABLE faqs (
 id core_id PRIMARY KEY, project_id core_id NOT NULL REFERENCES projects(id),
 metadata_version core_token NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE faq_variants (
  faq_id core_id NOT NULL REFERENCES faqs(id),
  locale core_locale NOT NULL,
  editorial_state core_editorial_state NOT NULL DEFAULT 'draft',
  approved_revision core_revision,
  review_revision core_revision,
  PRIMARY KEY (faq_id, locale)
);
CREATE TABLE faq_working_copies (
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  version core_token NOT NULL,
  question text NOT NULL,
  audience core_audience NOT NULL,
  applicable_product_version_ids jsonb NOT NULL,
  answer jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (faq_id, locale),
  FOREIGN KEY (faq_id, locale) REFERENCES faq_variants(faq_id, locale),
  CHECK (jsonb_typeof(applicable_product_version_ids) = 'array'),
  CHECK (jsonb_typeof(answer) = 'object')
);
CREATE TABLE faq_revisions (
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  revision_no core_revision NOT NULL,
  source_working_copy_version core_token NOT NULL,
  question text NOT NULL,
  audience core_audience NOT NULL,
  applicable_product_version_ids jsonb NOT NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (faq_id, locale, revision_no),
  FOREIGN KEY (faq_id, locale) REFERENCES faq_variants(faq_id, locale),
  CHECK (jsonb_typeof(applicable_product_version_ids) = 'array'),
  CHECK (jsonb_typeof(answer) = 'object')
);
ALTER TABLE faq_variants ADD FOREIGN KEY (faq_id, locale, approved_revision)
  REFERENCES faq_revisions(faq_id, locale, revision_no);
ALTER TABLE faq_variants ADD FOREIGN KEY (faq_id, locale, review_revision)
  REFERENCES faq_revisions(faq_id, locale, revision_no);

-- P1-T006: immutable decisions and durable, transaction-bound protocol state.
ALTER TABLE faq_variants ADD COLUMN editorial_version core_token NOT NULL
  DEFAULT md5(random()::text || clock_timestamp()::text);
CREATE TABLE faq_editorial_decisions (
  id core_id PRIMARY KEY,
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  sequence_no core_revision NOT NULL,
  action text NOT NULL CHECK (action IN ('submit','approve','return','archive')),
  revision_no core_revision,
  actor_id core_id NOT NULL REFERENCES users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(faq_id,locale,sequence_no),
  FOREIGN KEY(faq_id,locale) REFERENCES faq_variants(faq_id,locale),
  FOREIGN KEY(faq_id,locale,revision_no) REFERENCES faq_revisions(faq_id,locale,revision_no),
  CHECK ((action='archive') = (revision_no IS NULL)),
  CHECK (action <> 'return' OR (reason IS NOT NULL AND length(btrim(reason)) > 0))
);
CREATE FUNCTION immutable_faq_editorial_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;
CREATE TRIGGER faq_editorial_decisions_immutable BEFORE UPDATE OR DELETE
  ON faq_editorial_decisions FOR EACH ROW EXECUTE FUNCTION immutable_faq_editorial_decision();
CREATE FUNCTION rotate_faq_editorial_context() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF ROW(NEW.editorial_state,NEW.review_revision,NEW.approved_revision)
    IS DISTINCT FROM ROW(OLD.editorial_state,OLD.review_revision,OLD.approved_revision) THEN
    NEW.editorial_version := md5(random()::text || clock_timestamp()::text || OLD.editorial_version);
    UPDATE faqs SET metadata_version=md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id=NEW.faq_id;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER faq_editorial_context_changed BEFORE UPDATE ON faq_variants
  FOR EACH ROW EXECUTE FUNCTION rotate_faq_editorial_context();
CREATE TABLE faq_revision_action_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  operation text NOT NULL CHECK (operation IN ('revision-create','editorial-action')),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(principal_id,faq_id,locale,operation,request_key),
  FOREIGN KEY(faq_id,locale) REFERENCES faq_variants(faq_id,locale)
);
CREATE INDEX faq_revision_action_requests_expiry ON faq_revision_action_requests(completed_at);
CREATE TABLE faq_revision_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  revision_filter text NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array'),
  page_offset integer NOT NULL CHECK (page_offset>=0),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY(faq_id,locale) REFERENCES faq_variants(faq_id,locale)
);
CREATE INDEX faq_revision_list_snapshots_expiry ON faq_revision_list_snapshots(expires_at);
-- P1-T005: an approval-context change invalidates every previously read draft
-- token, including A -> B -> A. Approval actions themselves belong to T006.
-- No Revision is created and immutable history is never modified.
CREATE FUNCTION rotate_faq_approval_context() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.approved_revision IS DISTINCT FROM OLD.approved_revision THEN
    UPDATE faq_working_copies
      SET version = md5(random()::text || clock_timestamp()::text || version)
      WHERE faq_id = NEW.faq_id AND locale = NEW.locale;
    UPDATE faqs
      SET metadata_version = md5(random()::text || clock_timestamp()::text || metadata_version)
      WHERE id = NEW.faq_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER faq_approval_context_changed
  AFTER UPDATE OF approved_revision ON faq_variants
  FOR EACH ROW EXECUTE FUNCTION rotate_faq_approval_context();
-- P0-T013: storage-level data constraints. No service, workflow or publication logic.
-- Variant editorial pointers must name an exact target when the state requires one.
ALTER TABLE public.faq_variants ADD CONSTRAINT faq_variants_review_state_target
  CHECK (editorial_state <> 'in_review' OR review_revision IS NOT NULL);
ALTER TABLE public.faq_variants ADD CONSTRAINT faq_variants_approved_state_target
  CHECK (editorial_state <> 'approved' OR approved_revision IS NOT NULL);

-- Saved faq history: exact key, complete snapshot, no ordinary rewrite or erase.
CREATE FUNCTION core_faq_revision_immutable() RETURNS trigger AS $faq_revision_immutable$ BEGIN
  RAISE EXCEPTION 'faq_revisions rows are immutable: % % %', OLD.faq_id, OLD.locale, OLD.revision_no;
END;
$faq_revision_immutable$ LANGUAGE plpgsql;
CREATE TRIGGER faq_revisions_immutable
  BEFORE UPDATE OR DELETE ON public.faq_revisions
  FOR EACH ROW EXECUTE FUNCTION core_faq_revision_immutable();

-- Allocation is per (faq_id, locale): the next saved revision is exactly max + 1.
-- Concurrent allocators still collide on the primary key; this guard closes gaps and skips.
CREATE FUNCTION core_faq_revision_next() RETURNS trigger AS $faq_revision_next$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.faq_revisions
      WHERE faq_id = NEW.faq_id AND locale = NEW.locale), 0) + 1 THEN
    RAISE EXCEPTION 'faq revision_no must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.faq_revisions
        WHERE faq_id = NEW.faq_id AND locale = NEW.locale), 0) + 1, NEW.revision_no;
  END IF;
  RETURN NEW;
END;
$faq_revision_next$ LANGUAGE plpgsql;
CREATE TRIGGER faq_revisions_monotonic_insert
  BEFORE INSERT ON public.faq_revisions
  FOR EACH ROW EXECUTE FUNCTION core_faq_revision_next();


CREATE TABLE faq_requests (LIKE snippet_requests INCLUDING ALL);
CREATE TABLE faq_list_snapshots (LIKE snippet_list_snapshots INCLUDING ALL);
ALTER TABLE faq_list_snapshots ADD COLUMN kind text NOT NULL;
CREATE FUNCTION faq_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.id<>OLD.id OR NEW.project_id<>OLD.project_id THEN RAISE EXCEPTION 'FAQ identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER faq_identity_guard BEFORE UPDATE ON faqs FOR EACH ROW EXECUTE FUNCTION faq_identity_guard();
CREATE FUNCTION faq_archive_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f core_id; loc core_locale; st core_editorial_state;
/* Core trigger body */ BEGIN
 f := coalesce(to_jsonb(NEW)->>'faq_id',to_jsonb(NEW)->>'id');
 IF EXISTS(SELECT 1 FROM faqs JOIN projects ON projects.id=faqs.project_id WHERE faqs.id=f AND projects.lifecycle='archived') THEN
 RAISE EXCEPTION 'Archived Project freezes FAQ'; END IF;
 IF TG_TABLE_NAME='faqs' THEN RETURN NEW; END IF;
 loc:=NEW.locale;
 SELECT editorial_state INTO st FROM faq_variants WHERE faq_id=f AND locale=loc;
 IF st='archived' THEN RAISE EXCEPTION 'Archived FAQ Locale is frozen'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER faq_archive_guard BEFORE INSERT OR UPDATE ON faq_variants FOR EACH ROW EXECUTE FUNCTION faq_archive_guard();
CREATE TRIGGER faq_archive_guard BEFORE INSERT OR UPDATE ON faq_working_copies FOR EACH ROW EXECUTE FUNCTION faq_archive_guard();
CREATE TRIGGER faq_archive_guard BEFORE INSERT ON faq_revisions FOR EACH ROW EXECUTE FUNCTION faq_archive_guard();

CREATE FUNCTION core_capture_faq_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
  -- Only authenticated Core transactions establish this context. Trusted direct
  -- operator/bootstrap SQL is outside this producer, not an end-user bypass API.
  IF actor IS NULL AND operation_name IS NULL AND mutation IS NULL THEN RETURN NULL; END IF;
  IF actor IS NULL OR operation_name IS NULL OR mutation IS NULL THEN
    RAISE EXCEPTION 'incomplete Core change context';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  target_key := coalesce(source->>'faq_id',source->>'id');
  SELECT project_id INTO project_key FROM faqs WHERE id=target_key;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind',kind,'id',target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale',source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId',source->'user_id'); END IF;
  IF kind = 'collection_membership' THEN target := target || jsonb_build_object('relatedId',source->'collection_id'); END IF;
  IF kind = 'faq_editorial_decision' THEN target := target || jsonb_build_object('relatedId',source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion',source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision',source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision',source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision',source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence',source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion',source->'source_working_copy_version'); END IF;
  IF kind = 'faq_working_copy' THEN versions := versions || jsonb_build_object('workingCopyVersion',source->'version'); END IF;
  IF kind = 'asset_version' THEN versions := versions || jsonb_build_object('assetVersion',source->'version'); END IF;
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

CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faqs FOR EACH ROW EXECUTE FUNCTION core_capture_faq_change('faq');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_variants FOR EACH ROW EXECUTE FUNCTION core_capture_faq_change('faq_variant');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_working_copies FOR EACH ROW EXECUTE FUNCTION core_capture_faq_change('faq_working_copy');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_revisions FOR EACH ROW EXECUTE FUNCTION core_capture_faq_change('faq_revision');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON faq_editorial_decisions FOR EACH ROW EXECUTE FUNCTION core_capture_faq_change('faq_editorial_decision');
