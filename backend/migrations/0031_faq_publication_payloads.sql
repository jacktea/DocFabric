-- P5-T004: immutable FAQ payload resources fixed by one Publication snapshot.
-- The manifest already carries the FAQ identity, exact revision, Locale result,
-- Audience, question and route plus a resource envelope; this table keeps the
-- exact bytes the Worker must package and public reads must digest-verify.
-- Nothing here creates a FAQ copy, a Space membership or a second editorial
-- state: rows exist only inside a write-once Publication.
CREATE TABLE publication_faq_payloads (
  publication_id core_id NOT NULL REFERENCES publications(id),
  faq_id core_id NOT NULL,
  locale core_locale NOT NULL,
  path text NOT NULL CHECK (path ~ '^faqs/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  media_type text NOT NULL CHECK (media_type = 'application/json'),
  byte_size integer NOT NULL CHECK (byte_size > 0),
  content bytea NOT NULL,
  PRIMARY KEY (publication_id, faq_id, locale),
  UNIQUE (publication_id, path)
);
CREATE FUNCTION core_publication_faq_payload_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
/* Core trigger body */ BEGIN
  RAISE EXCEPTION 'Publication FAQ payloads are immutable';
END $$;
CREATE TRIGGER publication_faq_payloads_immutable
  BEFORE UPDATE OR DELETE ON publication_faq_payloads
  FOR EACH ROW EXECUTE FUNCTION core_publication_faq_payload_immutable();

-- P5-T004: the P3-T011 administrator confirmation covers any anonymous
-- non-Public exposure, now including FAQ Audience classifications. Extend the
-- closed coverage shape additively: every entry is exactly
-- {documentId,audience} or {faqId,audience}. Historical document rows and the
-- existing table/trigger identity remain valid byte-for-byte.
CREATE OR REPLACE FUNCTION core_site_audience_confirmation_shape() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pair jsonb;
  seen text[] := '{}';
  key text;
  audience text;
/* Core trigger body */ BEGIN
  IF NEW.covered IS NULL OR jsonb_typeof(NEW.covered) <> 'array' THEN
    RAISE EXCEPTION 'Covered classifications are an array';
  END IF;
  FOR pair IN SELECT * FROM jsonb_array_elements(NEW.covered) LOOP
    IF jsonb_typeof(pair) <> 'object' THEN
      RAISE EXCEPTION 'Covered entries are objects';
    END IF;
    IF NOT (pair ? 'audience')
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(pair) k WHERE k NOT IN ('documentId','faqId','audience')) THEN
      RAISE EXCEPTION 'Covered entries carry one identity and audience';
    END IF;
    IF (pair ? 'documentId') = (pair ? 'faqId') THEN
      RAISE EXCEPTION 'Covered entries carry exactly one of documentId or faqId';
    END IF;
    IF pair ? 'documentId' THEN
      IF pair->>'documentId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Covered documentId is a core id';
      END IF;
      key := 'document/' || (pair->>'documentId');
    ELSE
      IF pair->>'faqId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' THEN
        RAISE EXCEPTION 'Covered faqId is a core id';
      END IF;
      key := 'faq/' || (pair->>'faqId');
    END IF;
    audience := pair->>'audience';
    IF audience NOT IN ('Public','Customer','Partner','Internal','Private') THEN
      RAISE EXCEPTION 'Covered audience is a contract classification';
    END IF;
    key := key || '/' || audience;
    IF key = ANY(seen) THEN
      RAISE EXCEPTION 'Covered pairs are unique';
    END IF;
    seen := seen || key;
  END LOOP;
  IF array_length(seen, 1) IS NULL THEN
    RAISE EXCEPTION 'Covered classifications are non-empty';
  END IF;
  RETURN NEW;
END $$;

-- P5-T004: the Site draft source array now admits the independent FAQ
-- category family. FAQ entries carry no Space/Collection and bind one active
-- or archived Project category; document sources keep the P3-T002 rules. The
-- trigger identity (site_source_scope on site_sources) is unchanged.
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
    IF entry->>'kind' NOT IN ('space','collection','faq_category') THEN
      RAISE EXCEPTION 'Unknown site source kind';
    END IF;
    IF (entry->>'kind') = 'faq_category' THEN
      IF (entry->>'spaceId') IS NOT NULL OR (entry->>'collectionId') IS NOT NULL THEN
        RAISE EXCEPTION 'FAQ category sources carry no Space or Collection';
      END IF;
      IF (entry->>'categoryId') IS NULL THEN
        RAISE EXCEPTION 'FAQ category source requires a categoryId';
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
    IF (entry ? 'categoryId') AND (entry->>'categoryId') IS NOT NULL THEN
      RAISE EXCEPTION 'Only FAQ category sources carry a categoryId';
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
