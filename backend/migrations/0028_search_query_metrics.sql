-- P4-T006: raw search query detail for the two physically isolated query
-- surfaces (ADR-031, frozen rule 10). One row is one successful search
-- request (HTTP 200 with a real result set); refusal, invalid input and
-- engine outage write nothing. The surface CHECK keeps the admin and reader
-- metrics apart at the storage layer: an admin row never carries a Site or
-- Publication, and a reader row never carries a Project or an editorial
-- filter. zero_result is generated so the frozen rule-10 numerator can never
-- disagree with the recorded total.
CREATE TABLE search_query_metrics (
  id bigserial PRIMARY KEY,
  surface text NOT NULL CHECK (surface IN ('admin', 'reader')),
  -- Admin scope: the project whose permission-trimmed query ran.
  project_id core_id,
  -- Reader scope: the exact Site and the database head at query time.
  site_id core_id,
  publication_id core_id,
  -- Trimmed search term, stored caps at 200 characters. The reader API caps
  -- q at 200; the admin API does not, so only the stored copy is capped.
  query_text text NOT NULL CHECK (char_length(btrim(query_text)) BETWEEN 1 AND 200),
  locale_filter core_locale,
  -- Admin-only filters; the reader surface accepts only locale.
  kind_filter text,
  editorial_state_filter core_editorial_state,
  space_filter core_id,
  product_version_filter core_id,
  result_total integer NOT NULL CHECK (result_total >= 0),
  zero_result boolean GENERATED ALWAYS AS (result_total = 0) STORED,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT search_query_metrics_surface_isolation CHECK (
    (surface = 'admin' AND project_id IS NOT NULL
      AND site_id IS NULL AND publication_id IS NULL)
    OR
    (surface = 'reader' AND project_id IS NULL
      AND site_id IS NOT NULL AND publication_id IS NOT NULL)
  ),
  CONSTRAINT search_query_metrics_reader_filters CHECK (
    surface = 'admin'
    OR (kind_filter IS NULL
      AND editorial_state_filter IS NULL
      AND space_filter IS NULL
      AND product_version_filter IS NULL)
  )
);
-- Retention deletion walks occurred_at; Phase 8 aggregates per surface and
-- per scope, so the two partial indexes match the only admitted queries.
CREATE INDEX search_query_metrics_surface_time
  ON search_query_metrics(surface, occurred_at);
CREATE INDEX search_query_metrics_project_time
  ON search_query_metrics(project_id, occurred_at) WHERE project_id IS NOT NULL;
CREATE INDEX search_query_metrics_site_time
  ON search_query_metrics(site_id, occurred_at) WHERE site_id IS NOT NULL;
