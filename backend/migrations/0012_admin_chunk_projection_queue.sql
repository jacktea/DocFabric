-- Forward migration 0012: Admin chunk projection delay/quiet-window coalescing queue
-- (P8-T031). Preserves 0001_core.sql through 0011_space_folder_labels.sql byte-for-byte.
-- Adds one table (admin_chunk_projection_queue) and two indexes; no z_core_change trigger
-- and no foreign keys to projects or outbox_events are added so high-concurrency draft
-- coalescing and FOR UPDATE SKIP LOCKED claims never contend on parent share locks or
-- self-deadlock.

CREATE TABLE IF NOT EXISTS public.admin_chunk_projection_queue (
    project_id public.core_id NOT NULL,
    entity_kind text NOT NULL,
    entity_id public.core_id NOT NULL,
    locale text DEFAULT ''::text NOT NULL,
    dirty_version bigint DEFAULT 1 NOT NULL,
    first_dirty_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    last_dirty_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    last_event_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT admin_chunk_projection_queue_pkey PRIMARY KEY (project_id, entity_kind, entity_id, locale),
    CONSTRAINT admin_chunk_projection_queue_entity_kind_check CHECK ((entity_kind = ANY (ARRAY['document'::text, 'faq'::text, 'api_contract'::text]))),
    CONSTRAINT admin_chunk_projection_queue_locale_check CHECK (((locale = ''::text) OR ((char_length(locale) <= 32) AND (locale ~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$'::text)))),
    CONSTRAINT admin_chunk_projection_queue_dirty_version_check CHECK ((dirty_version >= 1)),
    CONSTRAINT admin_chunk_projection_queue_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT admin_chunk_projection_queue_last_error_check CHECK (((last_error IS NULL) OR (char_length(last_error) <= 2000)))
);

CREATE INDEX IF NOT EXISTS admin_chunk_projection_queue_due_idx
    ON public.admin_chunk_projection_queue USING btree (available_at, attempts, project_id, entity_kind, entity_id, locale);

CREATE INDEX IF NOT EXISTS admin_chunk_projection_queue_project_idx
    ON public.admin_chunk_projection_queue USING btree (project_id);
