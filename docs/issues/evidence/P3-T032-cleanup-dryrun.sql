BEGIN;

CREATE TEMP TABLE p3t032_before AS
SELECT 'document_working_copies' AS tbl, document_id||'/'||locale AS rec,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)) AS text_hash,
       body::text AS before_text
FROM document_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2'
UNION ALL
SELECT 'document_revisions', document_id||'/'||locale||'/'||revision_no,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)),
       body::text
FROM document_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2'
UNION ALL
SELECT 'faq_working_copies', faq_id||'/'||locale,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(answer,'$.**.text') x)),
       answer::text
FROM faq_working_copies WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2'
UNION ALL
SELECT 'faq_revisions', faq_id||'/'||locale||'/'||revision_no,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(answer,'$.**.text') x)),
       answer::text
FROM faq_revisions WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2'
UNION ALL
SELECT 'snippet_working_copies', snippet_id||'/'||locale,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)),
       body::text
FROM snippet_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2'
UNION ALL
SELECT 'snippet_revisions', snippet_id||'/'||locale||'/'||revision_no,
       md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)),
       body::text
FROM snippet_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';

SELECT 'before_rows='||count(*) FROM p3t032_before;
SELECT 'before_has_label='||count(*) FROM p3t032_before WHERE before_text LIKE '%"label"%';

ALTER TABLE document_revisions DISABLE TRIGGER USER;
ALTER TABLE faq_revisions DISABLE TRIGGER USER;
ALTER TABLE snippet_revisions DISABLE TRIGGER USER;

CREATE OR REPLACE FUNCTION pg_temp.strip_cross_site(node jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  result jsonb := '{}'::jsonb;
  arr jsonb := '[]'::jsonb;
  k text;
  v jsonb;
  newmarks jsonb;
BEGIN
  CASE jsonb_typeof(node)
    WHEN 'object' THEN
      IF node->>'type' = 'crossSiteDocumentRef' THEN
        RETURN jsonb_build_object(
          'type','paragraph',
          'attrs','{}'::jsonb,
          'content', jsonb_build_array(jsonb_build_object(
            'type','text',
            'text', COALESCE(node->'attrs'->>'label','')
          ))
        );
      END IF;
      FOR k, v IN SELECT * FROM jsonb_each(node) LOOP
        IF k = 'marks' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO newmarks
          FROM jsonb_array_elements(v) AS m(x)
          WHERE x->>'type' <> 'crossSiteDocumentLink';
          IF jsonb_array_length(newmarks) > 0 THEN
            result := result || jsonb_build_object(k, newmarks);
          END IF;
        ELSIF k = 'content' AND jsonb_typeof(v) = 'array' THEN
          SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
          FROM jsonb_array_elements(v) AS c(x);
          result := result || jsonb_build_object(k, arr);
        ELSE
          result := result || jsonb_build_object(k, v);
        END IF;
      END LOOP;
      RETURN result;
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.strip_cross_site(x)), '[]'::jsonb) INTO arr
      FROM jsonb_array_elements(node) AS a(x);
      RETURN arr;
    ELSE
      RETURN node;
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.normalize_kdoc(node jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN node->>'schema' = 'kdoc' AND node->>'version' = '2'
    THEN pg_temp.strip_cross_site(node) || '{"version":1}'::jsonb
    ELSE pg_temp.strip_cross_site(node) END
$$;

UPDATE document_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE document_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE faq_working_copies SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE faq_revisions SET answer = pg_temp.normalize_kdoc(answer)
WHERE answer::text LIKE '%crossSite%' OR answer->>'version' = '2';
UPDATE snippet_working_copies SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';
UPDATE snippet_revisions SET body = pg_temp.normalize_kdoc(body)
WHERE body::text LIKE '%crossSite%' OR body->>'version' = '2';

SELECT 'after_cross_site='||(
  (SELECT count(*) FROM document_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version'='2')
 + (SELECT count(*) FROM document_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version'='2')
 + (SELECT count(*) FROM faq_working_copies WHERE answer::text LIKE '%crossSite%' OR answer->>'version'='2')
 + (SELECT count(*) FROM faq_revisions WHERE answer::text LIKE '%crossSite%' OR answer->>'version'='2')
 + (SELECT count(*) FROM snippet_working_copies WHERE body::text LIKE '%crossSite%' OR body->>'version'='2')
 + (SELECT count(*) FROM snippet_revisions WHERE body::text LIKE '%crossSite%' OR body->>'version'='2'));
SELECT 'text_preserved='||(
  SELECT count(*) FROM p3t032_before b
  JOIN (
    SELECT 'document_working_copies' tbl, document_id||'/'||locale rec,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)) text_hash FROM document_working_copies
    UNION ALL SELECT 'document_revisions', document_id||'/'||locale||'/'||revision_no,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)) FROM document_revisions
    UNION ALL SELECT 'faq_working_copies', faq_id||'/'||locale,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(answer,'$.**.text') x)) FROM faq_working_copies
    UNION ALL SELECT 'faq_revisions', faq_id||'/'||locale||'/'||revision_no,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(answer,'$.**.text') x)) FROM faq_revisions
    UNION ALL SELECT 'snippet_working_copies', snippet_id||'/'||locale,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)) FROM snippet_working_copies
    UNION ALL SELECT 'snippet_revisions', snippet_id||'/'||locale||'/'||revision_no,
           md5((SELECT string_agg(x::text,'') FROM jsonb_path_query(body,'$.**.text') x)) FROM snippet_revisions
  ) a USING (tbl, rec)
  WHERE b.text_hash = a.text_hash);
SELECT 'version_one='||(
  (SELECT count(*) FROM document_working_copies WHERE body->>'version'='1')
 + (SELECT count(*) FROM document_revisions WHERE body->>'version'='1')
 + (SELECT count(*) FROM faq_working_copies WHERE answer->>'version'='1')
 + (SELECT count(*) FROM faq_revisions WHERE answer->>'version'='1')
 + (SELECT count(*) FROM snippet_working_copies WHERE body->>'version'='1')
 + (SELECT count(*) FROM snippet_revisions WHERE body->>'version'='1'));

ALTER TABLE document_revisions ENABLE TRIGGER USER;
ALTER TABLE faq_revisions ENABLE TRIGGER USER;
ALTER TABLE snippet_revisions ENABLE TRIGGER USER;

ROLLBACK;
