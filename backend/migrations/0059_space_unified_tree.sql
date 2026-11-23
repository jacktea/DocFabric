-- P2-T074 (ADR-056): unified single-parent Space tree (space_nodes),
-- duplication/variant idempotency tables, lossless upgrade from Collections,
-- subtree-based site_sources/site_navigation, and complete Collection retirement.

CREATE TABLE space_nodes (
  id core_id PRIMARY KEY,
  space_id core_id NOT NULL REFERENCES spaces(id),
  kind text NOT NULL CHECK (kind IN ('folder', 'document')),
  parent_node_id core_id,
  position integer NOT NULL CHECK (position >= 1),
  name text,
  slug text,
  document_id core_id,
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (space_id, id),
  UNIQUE (document_id),
  FOREIGN KEY (space_id, parent_node_id) REFERENCES space_nodes(space_id, id),
  FOREIGN KEY (space_id, document_id) REFERENCES documents(space_id, id),
  CONSTRAINT space_nodes_no_self_parent CHECK (parent_node_id IS NULL OR parent_node_id <> id),
  CONSTRAINT space_nodes_kind_fields CHECK (
    (kind = 'folder' AND name IS NOT NULL AND length(btrim(name)) BETWEEN 1 AND 200 AND document_id IS NULL)
    OR
    (kind = 'document' AND document_id IS NOT NULL AND id = document_id AND name IS NULL AND slug IS NULL)
  ),
  CONSTRAINT space_nodes_slug_shape CHECK (
    slug IS NULL OR (length(slug) BETWEEN 1 AND 64 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
  ),
  CONSTRAINT space_nodes_space_slug_key UNIQUE (space_id, slug)
);
CREATE INDEX space_nodes_parent_position_idx ON space_nodes(space_id, parent_node_id, position);

-- Enforce immutable identity/kind/space and forbid placing a folder under a document.
CREATE FUNCTION core_space_node_hierarchy() RETURNS trigger LANGUAGE plpgsql AS $$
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
            FROM space_nodes
           WHERE space_id = NEW.space_id AND id = NEW.parent_node_id
          UNION ALL
          SELECT n.parent_node_id
            FROM space_nodes n
            JOIN anc ON n.space_id = NEW.space_id AND n.id = anc.pid
           WHERE anc.pid IS NOT NULL
        )
        SELECT 1 FROM anc WHERE pid = NEW.id
      ) THEN
        RAISE EXCEPTION 'Space node hierarchy cannot contain a cycle';
      END IF;
    END IF;
  END IF;
  IF NEW.kind = 'folder' AND NEW.parent_node_id IS NOT NULL THEN
    SELECT kind INTO parent_kind
      FROM space_nodes
     WHERE space_id = NEW.space_id AND id = NEW.parent_node_id;
    IF FOUND AND parent_kind <> 'folder' THEN
      RAISE EXCEPTION 'Folder nodes may only be placed at the Space root or under another folder';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER space_node_hierarchy
  BEFORE INSERT OR UPDATE ON space_nodes
  FOR EACH ROW EXECUTE FUNCTION core_space_node_hierarchy();

-- Durable 24h idempotent replay tables for folder creation, document duplication
-- and locale variant creation. node_id in space_folder_create_requests omits a
-- foreign key so deleting an empty folder is never blocked by replay records.
CREATE TABLE space_folder_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  space_id core_id NOT NULL REFERENCES spaces(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  node_id core_id NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, space_id, request_key)
);
CREATE INDEX space_folder_create_requests_expiry ON space_folder_create_requests(completed_at);

CREATE TABLE document_duplicate_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  document_id core_id NOT NULL REFERENCES documents(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  created_document_id core_id NOT NULL REFERENCES documents(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, document_id, request_key)
);
CREATE INDEX document_duplicate_requests_expiry ON document_duplicate_requests(completed_at);

CREATE TABLE document_variant_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  document_id core_id NOT NULL REFERENCES documents(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  locale core_locale NOT NULL,
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, document_id, request_key),
  FOREIGN KEY (document_id, locale) REFERENCES document_variants(document_id, locale)
);
CREATE INDEX document_variant_create_requests_expiry ON document_variant_create_requests(completed_at);

-- Lossless migration of existing collections and documents into space_nodes.
INSERT INTO space_nodes(
  id, space_id, kind, parent_node_id, position, name, slug, document_id, metadata_version
)
SELECT
  c.id,
  c.space_id,
  'folder',
  NULL,
  c.position,
  c.name,
  c.slug,
  NULL,
  c.metadata_version
FROM collections c;

UPDATE space_nodes n
SET parent_node_id = c.parent_id
FROM collections c
WHERE n.id = c.id AND c.parent_id IS NOT NULL;

INSERT INTO space_nodes(
  id, space_id, kind, parent_node_id, position, name, slug, document_id, metadata_version, created_at
)
SELECT
  d.id,
  d.space_id,
  'document',
  picked.collection_id,
  1,
  NULL,
  NULL,
  d.id,
  d.metadata_version,
  d.created_at
FROM documents d
LEFT JOIN LATERAL (
  SELECT cd.collection_id
    FROM collection_documents cd
   WHERE cd.document_id = d.id AND cd.space_id = d.space_id
   ORDER BY cd.is_primary DESC, cd.collection_id COLLATE "C" ASC
   LIMIT 1
) picked ON true;

UPDATE space_nodes n
SET position = ranked.rn
FROM (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY space_id, parent_node_id
      ORDER BY CASE WHEN kind = 'folder' THEN 0 ELSE 1 END, position ASC, id COLLATE "C" ASC
    ) AS rn
  FROM space_nodes
) ranked
WHERE n.id = ranked.id;

-- Replace site_sources and site_navigation triggers before rewriting existing rows.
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
        SELECT 1 FROM faq_categories c
        WHERE c.id = (entry->>'categoryId')
          AND c.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id)) THEN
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
        SELECT 1 FROM api_definitions d
        WHERE d.id = (entry->>'apiDefinitionId')
          AND d.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id)) THEN
        RAISE EXCEPTION 'API definition source must belong to the Site Project';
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
        SELECT 1 FROM space_nodes n JOIN spaces s ON s.id = n.space_id
        WHERE n.id = (entry->>'rootNodeId')
          AND n.space_id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id))
    ) THEN
      RAISE EXCEPTION 'Subtree source must reference a Space node in the named Space of the same Project';
    END IF;
    IF (entry->>'kind') = 'space' AND (
      (entry->>'spaceId') IS NULL OR NOT EXISTS (
        SELECT 1 FROM spaces s
        WHERE s.id = (entry->>'spaceId')
          AND s.project_id = (SELECT project_id FROM sites WHERE id = NEW.site_id))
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
  SELECT project_id INTO project FROM sites WHERE id = NEW.site_id;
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
           SELECT 1 FROM documents d JOIN spaces s ON s.id = d.space_id
           WHERE d.id = (entry.node->>'documentId')
             AND s.project_id = project) THEN
        RAISE EXCEPTION 'Page nodes link a Document of the Site Project';
      END IF;
    ELSE
      IF jsonb_typeof(entry.node->'children') IS DISTINCT FROM 'null'
         OR (entry.node->>'documentId') IS NOT NULL
         OR (entry.node->>'spaceId') IS NULL
         OR (entry.node->>'rootNodeId') IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM space_nodes n JOIN spaces s2 ON s2.id = n.space_id
           WHERE n.id = (entry.node->>'rootNodeId')
             AND n.space_id = (entry.node->>'spaceId')
             AND s2.project_id = project) THEN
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

-- Rewrite existing site_sources and site_navigation entries in-place to subtree.
UPDATE site_sources
SET sources = coalesce(
  (
    SELECT jsonb_agg(
      CASE
        WHEN elem->>'kind' = 'collection'
          THEN (elem - 'collectionId') || jsonb_build_object('kind', 'subtree', 'rootNodeId', elem->'collectionId')
        ELSE (elem - 'collectionId') || jsonb_build_object('rootNodeId', NULL)
      END
      ORDER BY ord
    )
    FROM jsonb_array_elements(sources) WITH ORDINALITY AS t(elem, ord)
  ),
  '[]'::jsonb
)
WHERE jsonb_array_length(sources) > 0;

CREATE FUNCTION pg_temp.upgrade_site_nav_nodes(arr jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  elem jsonb;
  updated jsonb;
  out_arr jsonb := '[]'::jsonb;
/* Core migration helper */ BEGIN
  IF arr IS NULL OR jsonb_typeof(arr) <> 'array' THEN
    RETURN arr;
  END IF;
  FOR elem IN SELECT value FROM jsonb_array_elements(arr) LOOP
    IF elem->>'kind' = 'collection' THEN
      updated := (elem - 'collectionId') || jsonb_build_object('kind', 'subtree', 'rootNodeId', elem->'collectionId');
    ELSE
      updated := (elem - 'collectionId') || jsonb_build_object('rootNodeId', NULL);
      IF jsonb_typeof(updated->'children') = 'array' THEN
        updated := updated || jsonb_build_object('children', pg_temp.upgrade_site_nav_nodes(updated->'children'));
      END IF;
    END IF;
    out_arr := out_arr || jsonb_build_array(updated);
  END LOOP;
  RETURN out_arr;
END $$;

UPDATE site_navigation
SET nodes = pg_temp.upgrade_site_nav_nodes(nodes)
WHERE jsonb_array_length(nodes) > 0;

DROP FUNCTION pg_temp.upgrade_site_nav_nodes(jsonb);

-- Replace core_capture_change to retire collection/collection_membership and emit space_node.
CREATE OR REPLACE FUNCTION core_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id', true), '');
  operation_name text := nullif(current_setting('docfabric.operation', true), '');
  mutation text := nullif(current_setting('docfabric.mutation_id', true), '');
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
  target_key := coalesce(source->>'id', source->>'document_id', source->>'snippet_id', source->>'asset_id', source->>'space_id', source->>'project_id', source->>'team_id');
  project_key := source->>'project_id';
  IF kind = 'project' THEN project_key := target_key;
  ELSIF kind IN ('space_grant', 'space_node') THEN
    SELECT project_id INTO project_key FROM spaces WHERE id = source->>'space_id';
  ELSIF kind IN ('document_variant', 'document_working_copy', 'document_revision', 'editorial_decision', 'document_grant') THEN
    SELECT project_id INTO project_key FROM documents WHERE id = source->>'document_id';
    target_key := source->>'document_id';
  ELSIF kind IN ('snippet_working_copy', 'snippet_revision') THEN
    SELECT project_id INTO project_key FROM snippets WHERE id = source->>'snippet_id';
  ELSIF kind = 'asset_version' THEN
    SELECT project_id INTO project_key FROM assets WHERE id = source->>'asset_id';
  ELSIF kind = 'site_sources' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_navigation' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_theme' THEN
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'site_entrypoint' THEN
    IF operation_name = 'site-create' THEN RETURN NULL; END IF;
    SELECT project_id INTO project_key FROM sites WHERE id = source->>'site_id';
    target_key := source->>'site_id';
  ELSIF kind = 'api_definition_revision' THEN
    SELECT project_id INTO project_key FROM api_definitions WHERE id = source->>'api_definition_id';
    target_key := source->>'api_definition_id';
  END IF;
  IF project_key IS NULL OR target_key IS NULL THEN RAISE EXCEPTION 'missing Core change identity'; END IF;
  target := jsonb_build_object('kind', kind, 'id', target_key);
  IF source ? 'locale' THEN target := target || jsonb_build_object('locale', source->'locale'); END IF;
  IF source ? 'user_id' THEN target := target || jsonb_build_object('subjectId', source->'user_id'); END IF;
  IF source ? 'team_id' THEN target := target || jsonb_build_object('subjectId', source->'team_id'); END IF;
  IF kind = 'editorial_decision' THEN target := target || jsonb_build_object('relatedId', source->'id'); END IF;
  IF kind = 'site_entrypoint' THEN target := target || jsonb_build_object('relatedId', source->'id'); END IF;
  IF source ? 'metadata_version' THEN versions := versions || jsonb_build_object('metadataVersion', source->'metadata_version'); END IF;
  IF source ? 'editorial_version' THEN versions := versions || jsonb_build_object('editorialVersion', source->'editorial_version'); END IF;
  IF source ? 'approved_revision' THEN versions := versions || jsonb_build_object('approvedRevision', source->'approved_revision'); END IF;
  IF source ? 'review_revision' THEN versions := versions || jsonb_build_object('reviewRevision', source->'review_revision'); END IF;
  IF source ? 'revision_no' THEN versions := versions || jsonb_build_object('revision', source->'revision_no'); END IF;
  IF source ? 'sequence_no' THEN versions := versions || jsonb_build_object('sequence', source->'sequence_no'); END IF;
  IF source ? 'source_working_copy_version' THEN versions := versions || jsonb_build_object('sourceWorkingCopyVersion', source->'source_working_copy_version'); END IF;
  IF kind IN ('document_working_copy', 'snippet_working_copy') THEN versions := versions || jsonb_build_object('workingCopyVersion', source->'version'); END IF;
  IF kind = 'asset_version' THEN versions := versions || jsonb_build_object('assetVersion', source->'version'); END IF;
  envelope := jsonb_build_object('id', event_key, 'eventType', 'core.change.v1', 'schemaVersion', 1,
    'projectId', project_key, 'actorId', actor, 'mutationId', mutation, 'operation', operation_name,
    'occurredAt', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change', change_name, 'target', target, 'versions', versions);
  INSERT INTO outbox_events(id, project_id, event_type, aggregate_id, payload, occurred_at)
    VALUES (event_key, project_key, 'core.change.v1', target_key, envelope, happened);
  INSERT INTO core_change_audit(event_id, project_id, actor_id, operation, mutation_id, occurred_at)
    VALUES (event_key, project_key, actor, operation_name, mutation, happened);
  RETURN NULL;
END $$;

CREATE TRIGGER z_core_change
  AFTER INSERT OR UPDATE OR DELETE ON space_nodes
  FOR EACH ROW EXECUTE FUNCTION core_capture_change('space_node');

DROP TABLE collection_documents;
DROP TABLE collection_create_requests;
DROP TABLE collection_list_snapshots;
DROP TABLE collections;
