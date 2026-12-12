-- Forward migration 0008: analytics incremental dirty-day tracking and
-- retention/cleanup index support (Wave 4 P8-T022).
-- Preserves 0001_core.sql through 0007_perf_indexes_and_projections.sql
-- byte-for-byte. Adds one table (analytics_event_days) and four indexes; no
-- z_core_change trigger is added.
--
-- The analytics writers mark the UTC day of every accepted event in
-- analytics_event_days. The hourly retention job reads those markers instead
-- of scanning the whole 90-day raw detail window, recomputes only marked days
-- (plus the current day and a short self-heal window) in one short transaction
-- per day, and clears the marker in the same transaction. The marker is a
-- single row per day, so its write cost is independent of the event volume.

CREATE TABLE public.analytics_event_days (
    day date NOT NULL,
    page_views boolean DEFAULT false NOT NULL,
    feedback boolean DEFAULT false NOT NULL,
    searches boolean DEFAULT false NOT NULL,
    marked_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT analytics_event_days_flags_check CHECK ((page_views OR feedback OR searches))
);

ALTER TABLE ONLY public.analytics_event_days
    ADD CONSTRAINT analytics_event_days_pkey PRIMARY KEY (day);

-- Reader current-day search aggregation filters (surface='reader', site_id,
-- occurred_at). The existing site/project index is partial on the admin
-- surface (project_id IS NOT NULL), so the reader report path had no matching
-- index.
CREATE INDEX IF NOT EXISTS search_query_metrics_reader_site_time
    ON public.search_query_metrics USING btree (site_id, occurred_at)
    WHERE ((surface = 'reader'::text) AND (site_id IS NOT NULL));

-- Current-day feedback tally and per-route report aggregation filter site and
-- created_at; the existing (site_id, route) index cannot prune by time.
CREATE INDEX IF NOT EXISTS analytics_feedback_votes_site_created
    ON public.analytics_feedback_votes USING btree (site_id, created_at);

-- Processed outbox rows are the retention job's delete target. The pending
-- claim index is partial on processed_at IS NULL and cannot serve it.
CREATE INDEX IF NOT EXISTS outbox_events_processed
    ON public.outbox_events USING btree (processed_at)
    WHERE (processed_at IS NOT NULL);

-- ai_usage_events retention deletes by created_at alone; the two existing
-- composite indexes are scoped by organization/project and cannot prune the
-- global 90-day boundary scan.
CREATE INDEX IF NOT EXISTS ai_usage_events_created
    ON public.ai_usage_events USING btree (created_at);

-- Core change envelopes stay immutable for every ordinary DELETE/UPDATE. The
-- retention job deletes only already-processed outbox rows and opts in per
-- transaction through the transaction-local GUC
-- docfabric.purge_processed_outbox. core_change_audit remains immutable
-- unconditionally, and an unprocessed envelope (or a plain DELETE without the
-- opt-in) still raises.
CREATE OR REPLACE FUNCTION public.core_change_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  IF TG_TABLE_NAME = 'core_change_audit' THEN
    RAISE EXCEPTION 'core change audit is immutable';
  END IF;
  IF OLD.event_type = 'core.change.v1' THEN
    IF TG_OP = 'DELETE' THEN
      IF nullif(current_setting('docfabric.purge_processed_outbox', true), '') = 'true'
         AND OLD.processed_at IS NOT NULL THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
    IF ROW(NEW.id,NEW.project_id,NEW.event_type,NEW.aggregate_id,NEW.payload,NEW.occurred_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.project_id,OLD.event_type,OLD.aggregate_id,OLD.payload,OLD.occurred_at) THEN
      RAISE EXCEPTION 'core change envelope is immutable';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
