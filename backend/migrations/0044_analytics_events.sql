-- P8-T004 reader access/feedback events and long-term daily aggregates
-- (ADR-047, frozen rule 10). Raw detail lives 90 days; the daily tables are
-- kept indefinitely. Analytics rows are observational events: they never
-- change editorial state, Revisions, Site Draft, Publications or search
-- results, and they never enter Core Events. The visitor key is a Site+UTC
-- day scoped hash, so no raw anonymous session, identity, IP or UA is stored.
CREATE TABLE analytics_page_views (
  id bigserial PRIMARY KEY,
  site_id core_id NOT NULL,
  -- The exact serving head observed when the event was accepted. A stale
  -- static export cannot choose its own publication.
  publication_id core_id NOT NULL,
  -- Publication V1 route shape; the reader sends location.pathname.
  route text NOT NULL CHECK (
    char_length(route) BETWEEN 1 AND 512
    AND route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
  ),
  -- hex(sha256("docfabric.reader.visitor.v1"|site|UTC-day|session))[:32].
  -- The raw session is never persisted.
  visitor_day_key text NOT NULL CHECK (visitor_day_key ~ '^[0-9a-f]{32}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- 90-day deletion walks occurred_at; the future Analytics read groups by
-- Site and day.
CREATE INDEX analytics_page_views_occurred
  ON analytics_page_views(occurred_at);
CREATE INDEX analytics_page_views_site_occurred
  ON analytics_page_views(site_id, occurred_at);

CREATE TABLE analytics_feedback_votes (
  id bigserial PRIMARY KEY,
  site_id core_id NOT NULL,
  publication_id core_id NOT NULL,
  route text NOT NULL CHECK (
    char_length(route) BETWEEN 1 AND 512
    AND route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
  ),
  visitor_day_key text NOT NULL CHECK (visitor_day_key ~ '^[0-9a-f]{32}$'),
  helpful boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- One current vote per anonymous session per route per UTC day. A repeated
  -- submission with the same value is a no-op; the opposite value replaces
  -- the vote without increasing the total.
  UNIQUE (site_id, route, visitor_day_key)
);
CREATE INDEX analytics_feedback_votes_created
  ON analytics_feedback_votes(created_at);
CREATE INDEX analytics_feedback_votes_site_route
  ON analytics_feedback_votes(site_id, route);

-- Long-term aggregates. A completed UTC day is read from these tables; the
-- current UTC day is read from raw detail until it becomes complete.
CREATE TABLE analytics_daily_page_views (
  day date NOT NULL,
  site_id core_id NOT NULL,
  route text NOT NULL CHECK (
    char_length(route) BETWEEN 1 AND 512
    AND route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
  ),
  page_views bigint NOT NULL CHECK (page_views >= 0),
  PRIMARY KEY (day, site_id, route)
);
CREATE INDEX analytics_daily_page_views_site_day
  ON analytics_daily_page_views(site_id, day);

CREATE TABLE analytics_daily_visitors (
  day date NOT NULL,
  site_id core_id NOT NULL,
  unique_visitors bigint NOT NULL CHECK (unique_visitors >= 0),
  PRIMARY KEY (day, site_id)
);

CREATE TABLE analytics_daily_feedback (
  day date NOT NULL,
  site_id core_id NOT NULL,
  route text NOT NULL CHECK (
    char_length(route) BETWEEN 1 AND 512
    AND route ~ '^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$'
  ),
  helpful_votes bigint NOT NULL CHECK (helpful_votes >= 0),
  total_votes bigint NOT NULL CHECK (total_votes >= helpful_votes),
  PRIMARY KEY (day, site_id, route)
);
CREATE INDEX analytics_daily_feedback_site_day
  ON analytics_daily_feedback(site_id, day);

-- Search aggregates keep ADR-031's grain: admin rows carry a Project, reader
-- rows carry the exact Site and Publication; the two surfaces never mix.
CREATE TABLE analytics_daily_searches (
  id bigserial PRIMARY KEY,
  day date NOT NULL,
  surface text NOT NULL CHECK (surface IN ('admin', 'reader')),
  project_id core_id,
  site_id core_id,
  publication_id core_id,
  searches bigint NOT NULL CHECK (searches >= 0),
  zero_results bigint NOT NULL CHECK (
    zero_results >= 0 AND zero_results <= searches
  ),
  CONSTRAINT analytics_daily_searches_surface_isolation CHECK (
    (surface = 'admin' AND project_id IS NOT NULL
      AND site_id IS NULL AND publication_id IS NULL)
    OR
    (surface = 'reader' AND project_id IS NULL
      AND site_id IS NOT NULL AND publication_id IS NOT NULL)
  )
);
-- Nullable scope columns cannot form a primary key; partial unique indexes
-- make the daily buckets exactly one per surface and attribution.
CREATE UNIQUE INDEX analytics_daily_searches_admin
  ON analytics_daily_searches(day, project_id) WHERE surface = 'admin';
CREATE UNIQUE INDEX analytics_daily_searches_reader
  ON analytics_daily_searches(day, site_id, publication_id)
  WHERE surface = 'reader';
CREATE INDEX analytics_daily_searches_day
  ON analytics_daily_searches(day, surface);
