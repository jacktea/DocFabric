-- Forward migration 0006: Document expiry/review scan indexes (perf-bugfix batch 3).
-- Preserves 0001_core.sql through 0005_outbound_webhooks.sql byte-for-byte.
-- EmitDocumentExpiryEvents (internal/worker/webhook_expiry.go) filters documents
-- by review_date / expiration_date with deleted_at IS NULL, but neither column
-- had an index, so the daily scan full-scanned documents and joined projects /
-- spaces for every row. Partial btree indexes give each OR branch of the
-- due-window predicate an index scan; candidates then join active projects and
-- spaces only. Adds no tables, columns or triggers (146 tables / 42 z_core_change
-- triggers unchanged).

CREATE INDEX IF NOT EXISTS documents_expiration_due_idx
    ON public.documents USING btree (expiration_date)
    WHERE (deleted_at IS NULL) AND (expiration_date IS NOT NULL);

CREATE INDEX IF NOT EXISTS documents_review_due_idx
    ON public.documents USING btree (review_date)
    WHERE (deleted_at IS NULL) AND (review_date IS NOT NULL);
