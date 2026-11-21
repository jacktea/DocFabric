-- P3-T033: build-time document link and excerpt resolution diagnostics.
--
-- One immutable row per Publication snapshot. The manifest stays the only
-- reader input; this table is a publisher-only read model reached through the
-- authenticated Publication detail operation, and it never carries target
-- identity for a target the snapshot composer could not read.
CREATE TABLE publication_reference_diagnostics (
  publication_id core_id PRIMARY KEY REFERENCES publications(id),
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  truncated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER publication_reference_diagnostics_immutable BEFORE UPDATE OR DELETE ON publication_reference_diagnostics
  FOR EACH ROW EXECUTE FUNCTION core_publication_snapshot_immutable();
