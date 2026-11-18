-- P2-T070: Site-scoped monotonically increasing sequence numbers for Publication
-- snapshots and builds. Preserves existing manifests, themes, summaries and
-- build artifacts byte-for-byte.

ALTER TABLE publications
  ADD COLUMN snapshot_no integer;

ALTER TABLE publications DISABLE TRIGGER publications_immutable;
ALTER TABLE publications DISABLE TRIGGER z_core_change;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY created_at, id COLLATE "C") AS seq
  FROM publications
)
UPDATE publications p
SET snapshot_no = ranked.seq
FROM ranked
WHERE p.id = ranked.id;

ALTER TABLE publications ENABLE TRIGGER publications_immutable;
ALTER TABLE publications ENABLE TRIGGER z_core_change;

ALTER TABLE publications
  ALTER COLUMN snapshot_no SET NOT NULL,
  ADD CONSTRAINT publications_snapshot_no_positive CHECK (snapshot_no >= 1),
  ADD CONSTRAINT publications_site_snapshot_no_key UNIQUE (site_id, snapshot_no);

CREATE FUNCTION core_publication_snapshot_no_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_no integer;
/* Core trigger body */ BEGIN
  PERFORM 1 FROM sites WHERE id = NEW.site_id FOR UPDATE;
  SELECT COALESCE(MAX(snapshot_no), 0) + 1 INTO next_no
  FROM publications
  WHERE site_id = NEW.site_id;
  IF NEW.snapshot_no IS NULL THEN
    NEW.snapshot_no := next_no;
  ELSIF NEW.snapshot_no <> next_no THEN
    RAISE EXCEPTION 'Publication snapshot_no must be exactly the current maximum plus one: expected %, got %', next_no, NEW.snapshot_no;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER publications_snapshot_no_monotonic_insert
  BEFORE INSERT ON publications
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_no_guard();

ALTER TABLE publication_builds
  ADD COLUMN build_no integer;

ALTER TABLE publication_builds DISABLE TRIGGER publication_build_guard;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY created_at, id COLLATE "C") AS seq
  FROM publication_builds
)
UPDATE publication_builds b
SET build_no = ranked.seq
FROM ranked
WHERE b.id = ranked.id;

ALTER TABLE publication_builds ENABLE TRIGGER publication_build_guard;

ALTER TABLE publication_builds
  ALTER COLUMN build_no SET NOT NULL,
  ADD CONSTRAINT publication_builds_build_no_positive CHECK (build_no >= 1),
  ADD CONSTRAINT publication_builds_site_build_no_key UNIQUE (site_id, build_no);

CREATE OR REPLACE FUNCTION core_publication_build_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_no integer;
/* Core trigger body */ BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Build history is retained'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM publications p WHERE p.id = NEW.publication_id AND p.site_id = NEW.site_id AND p.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'Build snapshot scope mismatch';
    END IF;
    IF NEW.retry_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publication_builds b WHERE b.id = NEW.retry_of AND b.publication_id = NEW.publication_id AND b.site_id = NEW.site_id AND b.state = 'failed') THEN
      RAISE EXCEPTION 'Retry must reference failed build of same snapshot';
    END IF;
    IF NEW.state <> 'queued' OR NEW.error IS NOT NULL THEN RAISE EXCEPTION 'Build must start queued'; END IF;
    PERFORM 1 FROM sites WHERE id = NEW.site_id FOR UPDATE;
    SELECT COALESCE(MAX(build_no), 0) + 1 INTO next_no
    FROM publication_builds
    WHERE site_id = NEW.site_id;
    IF NEW.build_no IS NULL THEN
      NEW.build_no := next_no;
    ELSIF NEW.build_no <> next_no THEN
      RAISE EXCEPTION 'Publication build_no must be exactly the current maximum plus one: expected %, got %', next_no, NEW.build_no;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.publication_id, NEW.site_id, NEW.project_id, NEW.build_no, NEW.created_by, NEW.created_at, NEW.metadata_version, NEW.retry_of)
     IS DISTINCT FROM (OLD.id, OLD.publication_id, OLD.site_id, OLD.project_id, OLD.build_no, OLD.created_by, OLD.created_at, OLD.metadata_version, OLD.retry_of) THEN
    RAISE EXCEPTION 'Build identity is immutable';
  END IF;
  IF OLD.state IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'Terminal build is immutable'; END IF;
  IF NOT (NEW.state = 'failed' OR NEW.state = 'resolving' OR
    (OLD.state = 'resolving' AND NEW.state = 'validating') OR
    (OLD.state = 'validating' AND NEW.state = 'building') OR
    (OLD.state = 'building' AND NEW.state = 'succeeded')) THEN
    RAISE EXCEPTION 'Invalid build state transition';
  END IF;
  IF NEW.state = 'succeeded' AND NOT EXISTS(SELECT 1 FROM publication_build_artifacts WHERE build_id = NEW.id) THEN
    RAISE EXCEPTION 'Successful build requires artifact';
  END IF;
  RETURN NEW;
END $$;

UPDATE publication_create_requests r
SET response_body = r.response_body || jsonb_build_object('snapshotNo', p.snapshot_no)
FROM publications p
WHERE p.id = r.publication_id
  AND NOT (r.response_body ? 'snapshotNo');

UPDATE publication_build_requests r
SET response_body = r.response_body || jsonb_build_object('buildNo', b.build_no)
FROM publication_builds b
WHERE b.id = r.build_id
  AND NOT (r.response_body ? 'buildNo');

DELETE FROM publication_list_snapshots WHERE expires_at <= clock_timestamp();
UPDATE publication_list_snapshots s
SET items = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN p.snapshot_no IS NOT NULL THEN entry.item || jsonb_build_object('snapshotNo', p.snapshot_no)
      ELSE entry.item
    END
    ORDER BY entry.position
  )
  FROM jsonb_array_elements(s.items) WITH ORDINALITY AS entry(item, position)
  LEFT JOIN publications p ON p.id = entry.item->>'publicationId' AND p.site_id = s.site_id
), '[]'::jsonb);

DELETE FROM publication_build_list_snapshots WHERE expires_at <= clock_timestamp();
UPDATE publication_build_list_snapshots s
SET items = COALESCE((
  SELECT jsonb_agg(
    CASE
      WHEN b.build_no IS NOT NULL THEN entry.item || jsonb_build_object('buildNo', b.build_no)
      ELSE entry.item
    END
    ORDER BY entry.position
  )
  FROM jsonb_array_elements(s.items) WITH ORDINALITY AS entry(item, position)
  LEFT JOIN publication_builds b ON b.id = entry.item->>'buildId' AND b.publication_id = s.publication_id
), '[]'::jsonb);

DELETE FROM site_list_snapshots WHERE expires_at <= clock_timestamp();
UPDATE site_list_snapshots s
SET items = COALESCE((
  SELECT jsonb_agg(
    entry.item || jsonb_build_object('currentSnapshotNo', p.snapshot_no)
    ORDER BY entry.position
  )
  FROM jsonb_array_elements(s.items) WITH ORDINALITY AS entry(item, position)
  LEFT JOIN publications p ON p.id = entry.item->>'currentPublicationId' AND p.site_id = entry.item->>'siteId'
), '[]'::jsonb);
