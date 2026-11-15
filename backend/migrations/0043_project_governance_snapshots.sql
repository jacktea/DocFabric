-- P8-T003: short-lived snapshot rows for the project governance list cursor.
--
-- The governance list itself is derived per request from current Document
-- metadata, current editorial pointers, the current WorkingCopies/Revisions and
-- P8-T002 health resolution. Only the opaque continuation cursor is stored here,
-- with the same principal/project/scope/limit/permission_generation binding and
-- 15-minute lifetime as the existing list snapshots. No governance result, health
-- row or editorial state is persisted, and this table is never read as an
-- authorization source.
CREATE TABLE project_governance_snapshots (
  handle text PRIMARY KEY,
  principal_id core_id NOT NULL REFERENCES users(id),
  project_id core_id NOT NULL REFERENCES projects(id),
  scope text NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 100),
  permission_generation bigint NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  evaluated_on date NOT NULL,
  total integer NOT NULL CHECK (total >= 0),
  page_offset integer NOT NULL CHECK (page_offset >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX project_governance_snapshots_expiry ON project_governance_snapshots(expires_at);
