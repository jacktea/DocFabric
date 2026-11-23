-- P2-T080 (ADR-057): retire ProjectVersion, product version metadata columns,
-- site draft productVersionId, and search_query_metrics.product_version_filter.
-- Historical migrations 0001..0059, publications.manifest, outbox_events, and
-- core_change_audit remain untouched and immutable.

UPDATE sites
   SET draft = draft - 'productVersionId'
 WHERE draft ? 'productVersionId';

ALTER TABLE projects
  DROP COLUMN default_product_version_id;

ALTER TABLE document_working_copies
  DROP COLUMN applicable_product_version_ids;

ALTER TABLE document_revisions
  DROP COLUMN applicable_product_version_ids;

ALTER TABLE faq_working_copies
  DROP COLUMN applicable_product_version_ids;

ALTER TABLE faq_revisions
  DROP COLUMN applicable_product_version_ids;

ALTER TABLE api_definitions
  DROP COLUMN applicable_product_version_ids;

ALTER TABLE search_query_metrics
  DROP CONSTRAINT search_query_metrics_reader_filters;

ALTER TABLE search_query_metrics
  DROP COLUMN product_version_filter;

ALTER TABLE search_query_metrics
  ADD CONSTRAINT search_query_metrics_reader_filters CHECK (
    surface = 'admin'
    OR (kind_filter IS NULL
      AND editorial_state_filter IS NULL
      AND space_filter IS NULL)
  );

DROP TABLE project_version_create_requests;
DROP TABLE project_version_list_snapshots;
DROP TABLE project_versions;
DROP TYPE core_version_status;
