-- P6-T005: immutable API payload resources fixed by one Publication snapshot.
-- The manifest carries the API definition identity, exact immutable
-- DefinitionRevision, independent API version, Locale result, Audience, title,
-- route and a resource envelope; this table keeps the exact bytes the Worker
-- must package and public reads must digest-verify. Rows exist only inside a
-- write-once Publication and never create a second definition or revision.

CREATE TABLE publication_api_payloads (
  publication_id core_id NOT NULL REFERENCES publications(id),
  api_definition_id core_id NOT NULL,
  definition_revision core_revision NOT NULL CHECK (definition_revision >= 1),
  locale core_locale NOT NULL,
  path text NOT NULL CHECK (path ~ '^apis/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  media_type text NOT NULL CHECK (media_type = 'application/json'),
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 16777216),
  content bytea NOT NULL,
  FOREIGN KEY (api_definition_id, definition_revision)
    REFERENCES api_definition_revisions(api_definition_id, revision_no),
  PRIMARY KEY (publication_id, api_definition_id, locale),
  UNIQUE (publication_id, path)
);
CREATE FUNCTION core_publication_api_payload_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  RAISE EXCEPTION 'Publication API payloads are immutable';
END $$;
CREATE TRIGGER publication_api_payloads_immutable
  BEFORE UPDATE OR DELETE ON publication_api_payloads
  FOR EACH ROW EXECUTE FUNCTION core_publication_api_payload_immutable();

-- P6-T005: the Site draft source array now admits the independent Project API
-- definition family. API entries carry no Space, Collection or FAQ category
-- and bind exactly one Project definition, active or archived. Document/FAQ
-- branches keep the P5-T004 rules; the trigger identity is unchanged.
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
    IF entry->>'kind' NOT IN ('space','collection','faq_category','api_definition') THEN
      RAISE EXCEPTION 'Unknown site source kind';
    END IF;
    IF (entry->>'kind') = 'faq_category' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'collectionId') IS NOT NULL THEN
        RAISE EXCEPTION 'FAQ category sources carry no Space or Collection';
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
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'collectionId') IS NOT NULL
         OR ((entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL) THEN
        RAISE EXCEPTION 'API definition sources carry no Space, Collection or FAQ category';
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
