-- P0-T015: outbox worker failure bookkeeping. No producer, indexer or site builder.
-- The delivered outbox_events columns already schedule work (available_at,
-- processed_at, attempts). This forward migration adds the last_error record the
-- worker writes on each failed attempt; it rewrites no delivered migration.
ALTER TABLE public.outbox_events ADD COLUMN last_error text;
