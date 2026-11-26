-- P2-T086 (ADR-060): Content two-stage deletion (Trash -> Purge), single-variant
-- removal, partial unique slugs, controlled immutability exemption triggers,
-- publication_api_payloads FK decoupling, asset reference cleanup on revision
-- delete, and deleted-entity guards on space_nodes/site_sources/site_navigation.
-- Historical migrations 0001..0062 remain byte-for-byte unchanged.

-- 1. Soft-delete columns, paired NULL checks, and partial trash indexes.
ALTER TABLE public.documents
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by core_id REFERENCES public.users(id),
  ADD COLUMN deleted_from_parent_node_id core_id,
  ADD CONSTRAINT documents_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  ADD CONSTRAINT documents_deleted_parent_check CHECK (deleted_at IS NOT NULL OR deleted_from_parent_node_id IS NULL);
CREATE INDEX documents_space_deleted_idx
  ON public.documents(space_id, deleted_at DESC, id)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.document_variants
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by core_id REFERENCES public.users(id),
  ADD CONSTRAINT document_variants_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
CREATE INDEX document_variants_deleted_idx
  ON public.document_variants(document_id, deleted_at DESC, locale)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.faqs
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by core_id REFERENCES public.users(id),
  ADD CONSTRAINT faqs_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
CREATE INDEX faqs_project_deleted_idx
  ON public.faqs(project_id, deleted_at DESC, id)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.faq_variants
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by core_id REFERENCES public.users(id),
  ADD CONSTRAINT faq_variants_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
CREATE INDEX faq_variants_deleted_idx
  ON public.faq_variants(faq_id, deleted_at DESC, locale)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.api_definitions
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by core_id REFERENCES public.users(id),
  ADD CONSTRAINT api_definitions_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
CREATE INDEX api_definitions_project_deleted_idx
  ON public.api_definitions(project_id, deleted_at DESC, id)
  WHERE deleted_at IS NOT NULL;

-- 2. Partial unique slug indexes: moving to trash immediately releases the slug.
ALTER TABLE public.documents DROP CONSTRAINT documents_space_slug_key;
CREATE UNIQUE INDEX documents_space_slug_active_key
  ON public.documents(space_id, slug)
  WHERE deleted_at IS NULL AND slug IS NOT NULL;

ALTER TABLE public.api_definitions DROP CONSTRAINT api_definitions_project_id_slug_key;
CREATE UNIQUE INDEX api_definitions_project_slug_active_key
  ON public.api_definitions(project_id, slug)
  WHERE deleted_at IS NULL;

-- 3. Controlled immutability exemption triggers: ordinary UPDATE/DELETE stay
-- forbidden; DELETE is allowed only inside an explicit purge transaction when
-- docfabric.purge_confirmed = 'true' and the owning entity/variant is trashed.
CREATE OR REPLACE FUNCTION core_document_revision_immutable() RETURNS trigger AS $document_revision_immutable$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.documents d
         JOIN public.document_variants v ON v.document_id = d.id
        WHERE d.id = OLD.document_id
          AND v.locale = OLD.locale
          AND (d.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'document_revisions rows are immutable: % % %', OLD.document_id, OLD.locale, OLD.revision_no;
END;
$document_revision_immutable$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION immutable_editorial_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.documents d
         JOIN public.document_variants v ON v.document_id = d.id
        WHERE d.id = OLD.document_id
          AND v.locale = OLD.locale
          AND (d.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;

CREATE OR REPLACE FUNCTION core_faq_revision_immutable() RETURNS trigger AS $faq_revision_immutable$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.faqs f
         JOIN public.faq_variants v ON v.faq_id = f.id
        WHERE f.id = OLD.faq_id
          AND v.locale = OLD.locale
          AND (f.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'faq_revisions rows are immutable: % % %', OLD.faq_id, OLD.locale, OLD.revision_no;
END;
$faq_revision_immutable$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION immutable_faq_editorial_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.faqs f
         JOIN public.faq_variants v ON v.faq_id = f.id
        WHERE f.id = OLD.faq_id
          AND v.locale = OLD.locale
          AND (f.deleted_at IS NOT NULL OR v.deleted_at IS NOT NULL)
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'editorial decisions are immutable';
END; $$;

CREATE OR REPLACE FUNCTION core_api_definition_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE'
     AND nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
     AND EXISTS (
       SELECT 1
         FROM public.api_definitions d
        WHERE d.id = OLD.api_definition_id
          AND d.deleted_at IS NOT NULL
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'API definition revision is immutable';
END $$;

-- 4. Allow archived FAQ variants and archived API definitions to be trashed,
-- restored/reopened (with safe reset to draft / slug reallocation), and purged.
-- Archived Projects continue to freeze all FAQ/API mutations.
CREATE OR REPLACE FUNCTION faq_archive_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f core_id; loc core_locale; st core_editorial_state; faq_trashed boolean; var_trashed boolean;
/* Core trigger body */ BEGIN
  f := coalesce(to_jsonb(NEW)->>'faq_id', to_jsonb(NEW)->>'id');
  IF EXISTS (
    SELECT 1 FROM public.faqs JOIN public.projects ON projects.id = faqs.project_id
     WHERE faqs.id = f AND projects.lifecycle = 'archived'
  ) THEN
    RAISE EXCEPTION 'Archived Project freezes FAQ';
  END IF;
  IF TG_TABLE_NAME = 'faqs' THEN
    RETURN NEW;
  END IF;
  loc := NEW.locale;
  SELECT editorial_state, (deleted_at IS NOT NULL) INTO st, var_trashed
    FROM public.faq_variants WHERE faq_id = f AND locale = loc;
  SELECT (deleted_at IS NOT NULL) INTO faq_trashed FROM public.faqs WHERE id = f;
  IF TG_TABLE_NAME IN ('faq_working_copies', 'faq_revisions') THEN
    IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
       AND (coalesce(faq_trashed, false) OR coalesce(var_trashed, false)) THEN
      RETURN NEW;
    END IF;
    IF coalesce(faq_trashed, false) OR coalesce(var_trashed, false) THEN
      RAISE EXCEPTION 'Trashed FAQ Locale is frozen';
    END IF;
  END IF;
  IF st = 'archived' THEN
    IF TG_TABLE_NAME = 'faq_variants' AND TG_OP = 'UPDATE' THEN
      IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
         AND NEW.editorial_state = OLD.editorial_state
         AND NEW.review_revision IS NOT DISTINCT FROM OLD.review_revision
         AND NEW.approved_revision IS NOT DISTINCT FROM OLD.approved_revision THEN
        RETURN NEW;
      END IF;
      IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
         AND NEW.editorial_state = 'draft'
         AND NEW.review_revision IS NULL
         AND NEW.approved_revision IS NULL THEN
        RETURN NEW;
      END IF;
      IF nullif(current_setting('docfabric.purge_confirmed', true), '') = 'true'
         AND (OLD.deleted_at IS NOT NULL OR coalesce(faq_trashed, false)) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'Archived FAQ Locale is frozen';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION core_api_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.id IS DISTINCT FROM NEW.id OR OLD.project_id IS DISTINCT FROM NEW.project_id THEN
      RAISE EXCEPTION 'API definition identity, Project and slug are immutable';
    END IF;
    IF OLD.slug IS DISTINCT FROM NEW.slug
       AND NOT (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'API definition identity, Project and slug are immutable';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT core_api_definition_project_active(NEW.project_id) THEN
    RAISE EXCEPTION 'Project is archived';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.lifecycle = 'archived' AND NEW IS DISTINCT FROM OLD THEN
    IF NOT (
      (
        (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND NEW.slug = OLD.slug)
        OR
        (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
      )
      AND NEW.name = OLD.name
      AND NEW.description = OLD.description
      AND NEW.lifecycle = OLD.lifecycle
      AND NEW.owner_user_id IS NOT DISTINCT FROM OLD.owner_user_id
      AND NEW.owner_team_id IS NOT DISTINCT FROM OLD.owner_team_id
    ) THEN
      RAISE EXCEPTION 'archived API definition is immutable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION core_api_definition_revision_next() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.revision_no <> coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
      WHERE api_definition_id = NEW.api_definition_id), 0) + 1 THEN
    RAISE EXCEPTION 'API definition revision must be exactly the current maximum plus one: expected %, got %',
      coalesce((SELECT max(revision_no) FROM public.api_definition_revisions
        WHERE api_definition_id = NEW.api_definition_id), 0) + 1, NEW.revision_no;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.api_definitions
      WHERE id = NEW.api_definition_id AND lifecycle = 'active' AND deleted_at IS NULL
        AND project_id IN (SELECT id FROM public.projects WHERE lifecycle = 'active')) THEN
    RAISE EXCEPTION 'API definition revision target is archived or deleted';
  END IF;
  RETURN NEW;
END $$;

-- 5. Exclude trashed entities from space_nodes, site_sources, and site_navigation.
CREATE OR REPLACE FUNCTION core_space_node_hierarchy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_kind text;
/* Core trigger body */ BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id
       OR NEW.space_id <> OLD.space_id
       OR NEW.kind <> OLD.kind
       OR NEW.document_id IS DISTINCT FROM OLD.document_id THEN
      RAISE EXCEPTION 'Space node identity, space and kind are immutable';
    END IF;
    IF NEW.parent_node_id IS NOT NULL THEN
      IF EXISTS (
        WITH RECURSIVE anc AS (
          SELECT parent_node_id AS pid
            FROM public.space_nodes
           WHERE space_id = NEW.space_id AND id = NEW.parent_node_id
          UNION ALL
          SELECT n.parent_node_id
            FROM public.space_nodes n
            JOIN anc ON n.space_id = NEW.space_id AND n.id = anc.pid
           WHERE anc.pid IS NOT NULL
        )
        SELECT 1 FROM anc WHERE pid = NEW.id
      ) THEN
        RAISE EXCEPTION 'Space node hierarchy cannot contain a cycle';
      END IF;
    END IF;
  END IF;
  IF NEW.kind = 'document' THEN
    IF EXISTS (
      SELECT 1 FROM public.documents d
       WHERE d.id = NEW.document_id AND d.deleted_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Deleted Document cannot be placed in Space tree';
    END IF;
  END IF;
  IF NEW.kind = 'folder' AND NEW.parent_node_id IS NOT NULL THEN
    SELECT kind INTO parent_kind
      FROM public.space_nodes
     WHERE space_id = NEW.space_id AND id = NEW.parent_node_id;
    IF FOUND AND parent_kind <> 'folder' THEN
      RAISE EXCEPTION 'Folder nodes may only be placed at the Space root or under another folder';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION core_site_source_scope() RETURNS trigger LANGUAGE plpgsql AS $$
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
  FOR entry IN SELECT * FROM jsonb_array_elements(NEW.sources) LOOP
    IF entry ? 'collectionId' THEN
      RAISE EXCEPTION 'Legacy collectionId is retired; use rootNodeId';
    END IF;
    IF entry->>'kind' NOT IN ('space','subtree','faq_category','api_definition') THEN
      RAISE EXCEPTION 'Unknown site source kind';
    END IF;
    IF (entry->>'kind') = 'faq_category' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'rootNodeId') IS NOT NULL THEN
        RAISE EXCEPTION 'FAQ category sources carry no Space or subtree root';
      END IF;
      IF (entry->>'categoryId') IS NULL THEN
        RAISE EXCEPTION 'FAQ category source requires a categoryId';
      END IF;
      IF (entry ? 'apiDefinitionId') AND (entry->>'apiDefinitionId') IS NOT NULL THEN
        RAISE EXCEPTION 'Only API definition sources carry an apiDefinitionId';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.faq_categories c
        WHERE c.id = (entry->>'categoryId')
          AND c.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)) THEN
        RAISE EXCEPTION 'FAQ category source must belong to the Site Project';
      END IF;
      scope := 'faq_category:' || (entry->>'categoryId');
      IF scope = ANY(seen) THEN
        RAISE EXCEPTION 'Duplicate site source scope';
      END IF;
      seen := seen || scope;
      CONTINUE;
    END IF;
    IF (entry->>'kind') = 'api_definition' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'rootNodeId') IS NOT NULL
         OR ((entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL) THEN
        RAISE EXCEPTION 'API definition sources carry no Space, subtree root or FAQ category';
      END IF;
      IF (entry->>'apiDefinitionId') IS NULL THEN
        RAISE EXCEPTION 'API definition source requires an apiDefinitionId';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.api_definitions d
        WHERE d.id = (entry->>'apiDefinitionId')
          AND d.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)
          AND d.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'API definition source must belong to the Site Project and not be deleted';
      END IF;
      scope := 'api_definition:' || (entry->>'apiDefinitionId');
      IF scope = ANY(seen) THEN
        RAISE EXCEPTION 'Duplicate site source scope';
      END IF;
      seen := seen || scope;
      CONTINUE;
    END IF;
    IF (entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL THEN
      RAISE EXCEPTION 'Only FAQ category sources carry a categoryId';
    END IF;
    IF (entry ? 'apiDefinitionId') AND (entry->>'apiDefinitionId') IS NOT NULL THEN
      RAISE EXCEPTION 'Only API definition sources carry an apiDefinitionId';
    END IF;
    IF (entry->>'kind') = 'space' AND (entry->>'rootNodeId') IS NOT NULL THEN
      RAISE EXCEPTION 'Space sources carry no rootNodeId';
    END IF;
    scope := (entry->>'kind') || ':' || coalesce(entry->>'spaceId','') || ':' || coalesce(entry->>'rootNodeId','');
    IF scope = ANY(seen) THEN
      RAISE EXCEPTION 'Duplicate site source scope';
    END IF;
    seen := seen || scope;
    IF (entry->>'kind') = 'subtree' AND (
      (entry->>'spaceId') IS NULL OR (entry->>'rootNodeId') IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.space_nodes n
        JOIN public.spaces s ON s.id = n.space_id
        LEFT JOIN public.documents d ON d.id = n.document_id
        WHERE n.id = (entry->>'rootNodeId')
          AND n.space_id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id)
          AND (n.kind <> 'document' OR d.deleted_at IS NULL))
    ) THEN
      RAISE EXCEPTION 'Subtree source must reference a Space node in the named Space of the same Project';
    END IF;
    IF (entry->>'kind') = 'space' AND (
      (entry->>'spaceId') IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.spaces s
        WHERE s.id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM public.sites WHERE id = NEW.site_id))
    ) THEN
      RAISE EXCEPTION 'Space source must belong to the Site Project';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION core_site_navigation_shape() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stats record;
  entry record;
  project core_id;
/* Core trigger body */ BEGIN
  IF NEW.nodes IS NULL OR jsonb_typeof(NEW.nodes) <> 'array' THEN
    RAISE EXCEPTION 'Site navigation is an array';
  END IF;
  SELECT project_id INTO project FROM public.sites WHERE id = NEW.site_id;
  FOR entry IN
    WITH RECURSIVE walk AS (
      SELECT node_entry AS node, 1 AS depth
        FROM jsonb_array_elements(NEW.nodes) AS node_entry
      UNION ALL
      SELECT child, walk.depth + 1
        FROM walk, jsonb_array_elements(
          CASE WHEN jsonb_typeof(walk.node->'children') = 'array'
            THEN walk.node->'children' ELSE '[]'::jsonb END) child
       WHERE walk.depth < 32
    )
    SELECT node FROM walk
  LOOP
    IF entry.node ? 'collectionId' THEN
      RAISE EXCEPTION 'Legacy collectionId is retired; use rootNodeId';
    END IF;
    IF (entry.node->>'kind') NOT IN ('group','page','subtree') THEN
      RAISE EXCEPTION 'Unknown navigation node kind';
    END IF;
    IF (entry.node->>'nodeId') IS NULL OR (entry.node->>'label') IS NULL
       OR (entry.node->>'route') IS NULL
       OR (entry.node->>'route') !~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
       OR (entry.node->>'route') = '/' THEN
      RAISE EXCEPTION 'Navigation nodes need an id, label and non-home route';
    END IF;
    IF (entry.node->>'kind') = 'group' THEN
      IF jsonb_typeof(entry.node->'children') IS DISTINCT FROM 'array'
         OR (entry.node->>'documentId') IS NOT NULL
         OR (entry.node->>'spaceId') IS NOT NULL
         OR (entry.node->>'rootNodeId') IS NOT NULL THEN
        RAISE EXCEPTION 'Group nodes carry only children';
      END IF;
    ELSIF (entry.node->>'kind') = 'page' THEN
      IF jsonb_typeof(entry.node->'children') IS NULL
         OR jsonb_typeof(entry.node->'children') NOT IN ('array','null')
         OR (entry.node->>'documentId') IS NULL
         OR (entry.node->>'spaceId') IS NOT NULL
         OR (entry.node->>'rootNodeId') IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM public.documents d JOIN public.spaces s ON s.id = d.space_id
           WHERE d.id = (entry.node->>'documentId')
             AND s.project_id = project
             AND d.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'Page nodes link a Document of the Site Project';
      END IF;
    ELSE
      IF jsonb_typeof(entry.node->'children') IS DISTINCT FROM 'null'
         OR (entry.node->>'documentId') IS NOT NULL
         OR (entry.node->>'spaceId') IS NULL
         OR (entry.node->>'rootNodeId') IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM public.space_nodes n
           JOIN public.spaces s2 ON s2.id = n.space_id
           LEFT JOIN public.documents d2 ON d2.id = n.document_id
           WHERE n.id = (entry.node->>'rootNodeId')
             AND n.space_id = (entry.node->>'spaceId')
             AND s2.project_id = project
             AND (n.kind <> 'document' OR d2.deleted_at IS NULL)) THEN
        RAISE EXCEPTION 'Subtree references name a Space node in the named Space of the Site Project';
      END IF;
    END IF;
  END LOOP;
  WITH RECURSIVE walk AS (
    SELECT node_entry AS node, 1 AS depth
      FROM jsonb_array_elements(NEW.nodes) AS node_entry
    UNION ALL
    SELECT child, walk.depth + 1
      FROM walk, jsonb_array_elements(
        CASE WHEN jsonb_typeof(walk.node->'children') = 'array'
          THEN walk.node->'children' ELSE '[]'::jsonb END) child
     WHERE walk.depth < 32
  )
  SELECT count(*) AS total,
         count(DISTINCT node->>'nodeId') AS ids,
         count(DISTINCT node->>'route') AS routes,
         coalesce(max(depth), 0) AS depth
    INTO stats
    FROM walk;
  IF stats.total > 200 THEN
    RAISE EXCEPTION 'Site navigation is bounded at 200 nodes';
  END IF;
  IF stats.depth > 4 THEN
    RAISE EXCEPTION 'Site navigation depth is bounded at 4';
  END IF;
  IF stats.total <> stats.ids THEN
    RAISE EXCEPTION 'Navigation node ids are tree-unique';
  END IF;
  IF stats.total <> stats.routes THEN
    RAISE EXCEPTION 'Navigation routes are tree-unique';
  END IF;
  RETURN NEW;
END $$;

-- 6. Decouple publication_api_payloads from api_definition_revisions FK so
-- historical published API snapshots survive purging the source API definition,
-- while a BEFORE INSERT trigger continues validating new snapshot writes.
DO $$ DECLARE fk_name text; /* Core migration block */ BEGIN
  SELECT conname INTO fk_name
    FROM pg_constraint
   WHERE conrelid = 'public.publication_api_payloads'::regclass
     AND confrelid = 'public.api_definition_revisions'::regclass
     AND contype = 'f';
  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.publication_api_payloads DROP CONSTRAINT %I', fk_name);
  END IF;
END $$;

CREATE FUNCTION core_publication_api_payload_target_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.api_definition_revisions r
      JOIN public.api_definitions d ON d.id = r.api_definition_id
     WHERE r.api_definition_id = NEW.api_definition_id
       AND r.revision_no = NEW.definition_revision
       AND d.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Publication API payload requires an existing non-deleted API definition revision: % rev %',
      NEW.api_definition_id, NEW.definition_revision;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER publication_api_payloads_target_guard
  BEFORE INSERT ON public.publication_api_payloads
  FOR EACH ROW EXECUTE FUNCTION core_publication_api_payload_target_guard();

-- 7. Extend document_revisions and faq_revisions asset_references triggers to
-- AFTER INSERT OR DELETE so purging revisions releases orphan asset references
-- without touching immutable publications / publication_faq_payloads rows.
DROP TRIGGER asset_references ON public.document_revisions;
CREATE TRIGGER asset_references
  AFTER INSERT OR DELETE ON public.document_revisions
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('body','documents','document_id','document_id,locale,revision_no');

DROP TRIGGER asset_references ON public.faq_revisions;
CREATE TRIGGER asset_references
  AFTER INSERT OR DELETE ON public.faq_revisions
  FOR EACH ROW EXECUTE FUNCTION core_track_asset_references('answer','faqs','faq_id','faq_id,locale,revision_no');

-- 8. Allow Core outbox capture on AFTER DELETE FROM faqs by resolving project_id
-- from source JSONB before falling back to querying public.faqs (which is empty
-- during AFTER DELETE).
CREATE OR REPLACE FUNCTION core_capture_faq_change() RETURNS trigger LANGUAGE plpgsql AS $$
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
  target_key := coalesce(source->>'faq_id',source->>'id');
  project_key := nullif(source->>'project_id', '');
  IF project_key IS NULL THEN
    SELECT project_id INTO project_key FROM faqs WHERE id=target_key;
  END IF;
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
