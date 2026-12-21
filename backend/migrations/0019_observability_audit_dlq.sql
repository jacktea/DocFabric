-- Forward migration 0019: v1.2-A observability, audit export and DLQ/replay
-- foundation (ADR-080 / P8-T035). Adds Outbox DLQ replay/discard columns and
-- indexes, webhook delivery replay counters and indexes, audit query indexes,
-- extends the organization audit operation whitelist (9 existing + 5 ops),
-- and adds the ops_replay_requests idempotency table.
-- Preserves 0001_core.sql through 0018_editorial_productivity.sql byte-for-byte.
-- Adds 1 public table (135 -> 136); keeps 45 z_core_change triggers unchanged.

ALTER TABLE public.outbox_events
  ADD COLUMN replay_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_replayed_at timestamp with time zone,
  ADD COLUMN last_replayed_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN discarded_at timestamp with time zone,
  ADD COLUMN discarded_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN discard_reason text;

ALTER TABLE public.outbox_events
  ADD CONSTRAINT outbox_events_replay_count_check CHECK (replay_count >= 0),
  ADD CONSTRAINT outbox_events_replay_state_check
    CHECK ((last_replayed_at IS NULL) = (replay_count = 0)),
  ADD CONSTRAINT outbox_events_discard_reason_check
    CHECK (discard_reason IS NULL OR (char_length(btrim(discard_reason)) >= 1 AND char_length(discard_reason) <= 500)),
  ADD CONSTRAINT outbox_events_discard_state_check
    CHECK ((discarded_at IS NULL) = (discard_reason IS NULL)),
  ADD CONSTRAINT outbox_events_discard_unprocessed_check
    CHECK (discarded_at IS NULL OR processed_at IS NULL);

-- Active dead-letter queue listing and keyset ordering.
CREATE INDEX outbox_events_dlq_idx
  ON public.outbox_events (occurred_at DESC, id DESC)
  WHERE processed_at IS NULL AND discarded_at IS NULL AND attempts > 0;

-- Audit/DLQ lookup by core change target kind/id.
CREATE INDEX outbox_events_core_audit_target_idx
  ON public.outbox_events (project_id, (payload->'target'->>'kind'), (payload->'target'->>'id'), occurred_at DESC, id DESC)
  WHERE event_type = 'core.change.v1';

ALTER TABLE public.webhook_deliveries
  ADD COLUMN replay_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_replayed_at timestamp with time zone,
  ADD COLUMN last_replayed_by_user_id public.core_id REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.webhook_deliveries
  ADD CONSTRAINT webhook_deliveries_replay_count_check CHECK (replay_count >= 0),
  ADD CONSTRAINT webhook_deliveries_replay_state_check
    CHECK ((last_replayed_at IS NULL) = (replay_count = 0));

CREATE INDEX webhook_deliveries_org_state_created_idx
  ON public.webhook_deliveries (organization_id, state, created_at DESC, id DESC);

CREATE INDEX webhook_deliveries_project_state_created_idx
  ON public.webhook_deliveries (project_id, state, created_at DESC, id DESC)
  WHERE project_id IS NOT NULL;

-- Project-level audit query indexes.
CREATE INDEX core_change_audit_project_time_desc_idx
  ON public.core_change_audit (project_id, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_actor_time_idx
  ON public.core_change_audit (project_id, actor_id, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_op_time_idx
  ON public.core_change_audit (project_id, operation, occurred_at DESC, event_id DESC);
CREATE INDEX core_change_audit_project_mutation_idx
  ON public.core_change_audit (project_id, mutation_id);

-- Organization-level audit query indexes.
CREATE INDEX organization_change_audit_org_time_desc_idx
  ON public.organization_change_audit (organization_id, occurred_at DESC, event_id DESC);
CREATE INDEX organization_change_audit_org_actor_time_idx
  ON public.organization_change_audit (organization_id, actor_id, occurred_at DESC, event_id DESC);
CREATE INDEX organization_change_audit_org_op_time_idx
  ON public.organization_change_audit (organization_id, operation, occurred_at DESC, event_id DESC);

-- Extend the organization audit whitelist (9 existing + 5 operations).
ALTER TABLE public.organization_change_audit
  DROP CONSTRAINT organization_change_audit_operation_check;

ALTER TABLE public.organization_change_audit
  ADD CONSTRAINT organization_change_audit_operation_check CHECK (operation = ANY (ARRAY[
    'organization-profile-update'::text,
    'site-runtime-create'::text,
    'site-runtime-update'::text,
    'notification-subscription-create'::text,
    'notification-subscription-update'::text,
    'notification-subscription-delete'::text,
    'notification-subscription-rotate'::text,
    'notification-subscription-test'::text,
    'notification-smtp-settings-update'::text,
    'audit-log-export'::text,
    'outbox-dlq-replay'::text,
    'outbox-dlq-discard'::text,
    'webhook-delivery-replay'::text,
    'webhook-delivery-bulk-replay'::text
  ]));

CREATE TABLE public.ops_replay_requests (
  principal_id public.core_id NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  scope_key text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response_status integer NOT NULL,
  response_body jsonb NOT NULL,
  completed_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ops_replay_requests_pkey PRIMARY KEY (principal_id, scope_key, operation, request_key),
  CONSTRAINT ops_replay_requests_operation_check CHECK (operation = ANY (ARRAY[
    'outbox-dlq-replay'::text,
    'outbox-dlq-bulk-replay'::text,
    'outbox-dlq-discard'::text,
    'webhook-delivery-replay'::text,
    'webhook-delivery-bulk-replay'::text
  ])),
  CONSTRAINT ops_replay_requests_status_check CHECK (response_status >= 200 AND response_status <= 299),
  CONSTRAINT ops_replay_requests_body_check CHECK (jsonb_typeof(response_body) = 'object'::text)
);

CREATE INDEX ops_replay_requests_completed_idx
  ON public.ops_replay_requests (completed_at);
