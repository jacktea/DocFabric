-- P3-T002: Site draft content sources (Space/Collection scopes only).
-- One replaceable JSON list per Site; resolution recomputes from current
-- document state and stores nothing. No FAQ/API source, ACL or Publication.
CREATE TABLE site_sources (
  site_id core_id PRIMARY KEY REFERENCES sites(id),
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array'),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Same-Space scope rule mirrors the application validation; duplicates are
-- rejected here too so trusted direct SQL cannot park illegal configuration.
CREATE FUNCTION core_site_source_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry jsonb;
  seen text[];
  scope text;
/* Core trigger body */ BEGIN
  IF NEW.sources IS NULL OR jsonb_typeof(NEW.sources) <> 'array'
     OR jsonb_array_length(NEW.sources) > 20 THEN
    RAISE EXCEPTION 'Site sources are a bounded array';
  END IF;
  seen := ARRAY[]::text[];
  FOR entry IN SELECT jsonb_array_elements(NEW.sources) LOOP
    IF entry->>'kind' NOT IN ('space','collection') THEN
      RAISE EXCEPTION 'Unknown site source kind';
    END IF;
    IF (entry->>'kind') = 'space' AND (entry->>'collectionId') IS NOT NULL THEN
      RAISE EXCEPTION 'Space sources carry no Collection';
    END IF;
    scope := (entry->>'kind') || ':' || (entry->>'spaceId') || ':' || coalesce(entry->>'collectionId','');
    IF scope = ANY(seen) THEN
      RAISE EXCEPTION 'Duplicate site source scope';
    END IF;
    seen := seen || scope;
    IF (entry->>'kind') = 'collection' AND NOT EXISTS (
      SELECT 1 FROM collections c JOIN spaces s ON s.id = c.space_id
      WHERE c.id = (entry->>'collectionId')
        AND c.space_id = (entry->>'spaceId')
        AND s.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id)) THEN
      RAISE EXCEPTION 'Collection source must reference a Collection in the named Space of the same Project';
    END IF;
    IF (entry->>'kind') = 'space' AND NOT EXISTS (
      SELECT 1 FROM spaces s
      WHERE s.id = (entry->>'spaceId')
        AND s.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id)) THEN
      RAISE EXCEPTION 'Space source must belong to the Site Project';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER site_source_scope BEFORE INSERT OR UPDATE ON site_sources
  FOR EACH ROW EXECUTE FUNCTION core_site_source_scope();
-- site_sources keys by site_id only, so the P1-T011 producer learns the new
-- shape without changing any delivered behavior for existing kinds.
CREATE OR REPLACE FUNCTION core_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
  ELSIF kind = 'site_sources' THEN
    SELECT project_id INTO project_key FROM sites WHERE id=source->>'site_id';
    target_key := source->>'site_id';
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
-- Metadata-only producer, paired with audit in the same transaction.
CREATE TRIGGER z_core_change AFTER INSERT OR UPDATE OR DELETE ON site_sources
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('site_sources');
