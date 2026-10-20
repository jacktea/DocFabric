-- P1-T004 durable create replay and management list snapshots. Domain identity,
-- Locale uniqueness and same-Space membership reuse the existing constraints.
CREATE TABLE document_create_requests (
  principal_id core_id NOT NULL REFERENCES users(id),
  space_id core_id NOT NULL REFERENCES spaces(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  document_id core_id NOT NULL REFERENCES documents(id),
  response_body jsonb NOT NULL,
  response_etag text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (principal_id, space_id, request_key)
);
CREATE TABLE document_list_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  scope text NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX document_create_requests_expiry ON document_create_requests(completed_at);
CREATE INDEX document_list_snapshots_expiry ON document_list_snapshots(expires_at);
