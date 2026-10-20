-- P1-T011: private identity/version notifications and paired successful-change
-- audit. No historic backfill, public feed, business consumer or new permission.
CREATE TABLE core_change_audit (
  event_id core_id PRIMARY KEY REFERENCES outbox_events(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  actor_id core_id NOT NULL REFERENCES users(id),
  operation text NOT NULL,
  mutation_id text NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX core_change_audit_project_time ON core_change_audit(project_id,occurred_at,event_id);

CREATE FUNCTION core_change_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_TABLE_NAME = 'core_change_audit' THEN
    RAISE EXCEPTION 'core change audit is immutable';
  END IF;
  IF OLD.event_type = 'core.change.v1' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
    IF ROW(NEW.id,NEW.project_id,NEW.event_type,NEW.aggregate_id,NEW.payload,NEW.occurred_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.project_id,OLD.event_type,OLD.aggregate_id,OLD.payload,OLD.occurred_at) THEN
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER core_change_audit_immutable BEFORE UPDATE OR DELETE ON core_change_audit
  FOR EACH ROW EXECUTE FUNCTION core_change_immutable();
CREATE TRIGGER core_change_envelope_immutable BEFORE UPDATE OR DELETE ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION core_change_immutable();

CREATE FUNCTION core_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
  target_key := coalesce(source->>'id',source->>'document_id',source->>'snippet_id',source->>'asset_id',source->>'space_id',source->>'project_id');
  project_key := source->>'project_id';
  IF kind = 'project' THEN project_key := target_key;
  ELSIF kind IN ('space_grant','collection') THEN
    SELECT project_id INTO project_key FROM spaces WHERE id=source->>'space_id';
  ELSIF kind IN ('document_variant','document_working_copy','document_revision','editorial_decision','document_grant','collection_membership') THEN
    SELECT project_id INTO project_key FROM documents WHERE id=source->>'document_id';
    target_key := source->>'document_id';
  ELSIF kind IN ('snippet_working_copy','snippet_revision') THEN
    SELECT project_id INTO project_key FROM snippets WHERE id=source->>'snippet_id';
  ELSIF kind = 'asset_version' THEN
    SELECT project_id INTO project_key FROM assets WHERE id=source->>'asset_id';
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind',kind,'id',target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale',source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId',source->'user_id'); END IF;
  IF kind = 'collection_membership' THEN target := target || jsonb_build_object('relatedId',source->'collection_id'); END IF;
  IF kind = 'editorial_decision' THEN target := target || jsonb_build_object('relatedId',source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion',source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion',source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision',source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision',source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision',source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence',source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion',source->'source_working_copy_version'); END IF;
  IF kind IN ('document_working_copy','snippet_working_copy') THEN versions := versions || jsonb_build_object('workingCopyVersion',source->'version'); END IF;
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

-- Alphabetical z suffix ensures existing AFTER version/generation triggers run
-- first. Each row notification describes its actual source change, not a full
-- final aggregate snapshot or a global transaction ordering guarantee.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON projects FOR EACH ROW EXECUTE FUNCTION core_capture_change('project');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON project_versions FOR EACH ROW EXECUTE FUNCTION core_capture_change('project_version');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON spaces FOR EACH ROW EXECUTE FUNCTION core_capture_change('space');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON collections FOR EACH ROW EXECUTE FUNCTION core_capture_change('collection');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION core_capture_change('document');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON collection_documents FOR EACH ROW EXECUTE FUNCTION core_capture_change('collection_membership');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON document_variants FOR EACH ROW EXECUTE FUNCTION core_capture_change('document_variant');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON document_working_copies FOR EACH ROW EXECUTE FUNCTION core_capture_change('document_working_copy');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON document_revisions FOR EACH ROW EXECUTE FUNCTION core_capture_change('document_revision');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON document_editorial_decisions FOR EACH ROW EXECUTE FUNCTION core_capture_change('editorial_decision');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON assets FOR EACH ROW EXECUTE FUNCTION core_capture_change('asset');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON asset_versions FOR EACH ROW EXECUTE FUNCTION core_capture_change('asset_version');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON snippets FOR EACH ROW EXECUTE FUNCTION core_capture_change('snippet');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON snippet_working_copies FOR EACH ROW EXECUTE FUNCTION core_capture_change('snippet_working_copy');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON snippet_revisions FOR EACH ROW EXECUTE FUNCTION core_capture_change('snippet_revision');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON project_memberships FOR EACH ROW EXECUTE FUNCTION core_capture_change('project_membership');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON space_role_grants FOR EACH ROW EXECUTE FUNCTION core_capture_change('space_grant');
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON document_role_grants FOR EACH ROW EXECUTE FUNCTION core_capture_change('document_grant');
