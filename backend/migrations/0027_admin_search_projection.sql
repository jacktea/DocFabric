-- P4-T002: admin search projection consumer state. Outbox delivery is
-- at-least-once (ADR-002/ADR-023); the per-consumer inbox turns redelivery
-- into exactly-once projection, mirroring publication_build_inbox. No reader
-- index, no query handler and no permission state live here: the admin index
-- stores no ACL (ADR-030), so permission changes need no durable search side
-- state. One event can project several documents (for example a Space event),
-- so the inbox records the located project rather than a single document key.
CREATE TABLE search_projection_inbox (
  consumer text NOT NULL,
  -- The Outbox claim transaction holds this row FOR UPDATE; a cross-connection
  -- foreign key here would need KEY SHARE and deadlock the worker against its
  -- own claim (same reason publication_build_inbox carries no event FK).
  event_id core_id NOT NULL,
  project_id core_id NOT NULL,
  projected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer, event_id)
);
CREATE INDEX search_projection_inbox_project ON search_projection_inbox(consumer, project_id);
