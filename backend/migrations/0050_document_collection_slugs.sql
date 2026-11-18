-- P2-T073: optional metadata for existing identities, allocated by Core on
-- creation. Legacy NULLs get a deterministic short route in new snapshots.
ALTER TABLE documents
  ADD COLUMN slug text,
  ADD CONSTRAINT documents_slug_shape CHECK (
    length(slug) BETWEEN 1 AND 64 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  ADD CONSTRAINT documents_space_slug_key UNIQUE (space_id, slug);

ALTER TABLE collections
  ADD COLUMN slug text,
  ADD CONSTRAINT collections_slug_shape CHECK (
    length(slug) BETWEEN 1 AND 64 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  ADD CONSTRAINT collections_space_slug_key UNIQUE (space_id, slug);
