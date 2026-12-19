-- Raise site navigation node safety ceiling to 100000 so runtime
-- DOCFABRIC_SITE_NAVIGATION_MAX_NODES controls the effective cap without
-- requiring a migration on every config change.
-- Preserves 0001_core.sql through 0015_space_single_docx_export_job.sql byte-for-byte.
-- Forward-only migration; keeps depth limit (4) and uniqueness checks intact.

CREATE OR REPLACE FUNCTION public.core_site_navigation_shape() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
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
  IF stats.total > 100000 THEN
    RAISE EXCEPTION 'Site navigation is bounded at 100000 nodes';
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
END $_$;
