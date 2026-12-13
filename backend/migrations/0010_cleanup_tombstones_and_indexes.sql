-- Forward migration 0010: Object cleanup retry tombstones and operational
-- history cleanup indexes (P8-T028 Scope #2).
-- Preserves 0001_core.sql through 0009_ai_job_translation_checkpoint.sql
-- byte-for-byte. Adds one table (object_cleanup_tombstones) and 16 indexes;
-- no z_core_change trigger is added.

CREATE TABLE IF NOT EXISTS public.object_cleanup_tombstones (
    object_key text NOT NULL,
    source_kind text NOT NULL,
    source_id text,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT object_cleanup_tombstones_pkey PRIMARY KEY (object_key),
    CONSTRAINT object_cleanup_tombstones_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT object_cleanup_tombstones_source_kind_check CHECK ((source_kind = ANY (ARRAY['drawing'::text, 'transfer'::text])))
);

CREATE INDEX IF NOT EXISTS object_cleanup_tombstones_due_idx
    ON public.object_cleanup_tombstones USING btree (source_kind, available_at, object_key);

-- Missing completed_at indexes on the remaining 13 idempotency *_requests tables
-- swept by worker history_cleanup.go.
CREATE INDEX IF NOT EXISTS faq_requests_expiry
    ON public.faq_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS publication_activation_requests_expiry
    ON public.publication_activation_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS publication_build_requests_expiry
    ON public.publication_build_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS publication_create_requests_expiry
    ON public.publication_create_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS publication_rollback_requests_expiry
    ON public.publication_rollback_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_audience_confirmation_requests_expiry
    ON public.site_audience_confirmation_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_create_requests_expiry
    ON public.site_create_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_deactivate_requests_expiry
    ON public.site_deactivate_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_entrypoint_create_requests_expiry
    ON public.site_entrypoint_create_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_preview_requests_expiry
    ON public.site_preview_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS site_runtime_create_requests_expiry
    ON public.site_runtime_create_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS snippet_requests_expiry
    ON public.snippet_requests USING btree (completed_at);

CREATE INDEX IF NOT EXISTS webhook_subscription_create_requests_expiry
    ON public.webhook_subscription_create_requests USING btree (completed_at);

-- Partial index for revoked auth_sessions swept separately from expires_at.
CREATE INDEX IF NOT EXISTS auth_sessions_revoked_expiry
    ON public.auth_sessions USING btree (revoked_at)
    WHERE (revoked_at IS NOT NULL);

-- Leading occurred_at index for analytics 90-day raw purge on search_query_metrics.
CREATE INDEX IF NOT EXISTS search_query_metrics_occurred_at_idx
    ON public.search_query_metrics USING btree (occurred_at);
