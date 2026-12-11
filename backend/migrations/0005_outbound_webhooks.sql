-- Forward migration 0005: Outbound webhooks and external notification delivery
-- (ADR-071 / P3-T064).
-- Preserves 0001_core.sql, 0002_drawings.sql, 0003_site_seo_and_redirects.sql and
-- 0004_mcp_and_token_scopes.sql byte-for-byte. Adds 4 tables (142 -> 146), one
-- fan-out trigger on outbox_events, and extends the organization audit operation
-- whitelist for notification subscription / SMTP settings changes. Keeps the 42
-- z_core_change triggers unchanged.

-- Organization-scoped SMTP server for the email notification channel. A missing
-- row reads as authoritative defaults (enabled=false, security='starttls').
CREATE TABLE public.notification_smtp_settings (
    organization_id public.core_id NOT NULL,
    host text DEFAULT ''::text NOT NULL,
    port integer DEFAULT 587 NOT NULL,
    username text,
    password_encrypted text,
    from_address text DEFAULT ''::text NOT NULL,
    from_name text,
    security text DEFAULT 'starttls'::text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT notification_smtp_settings_pkey PRIMARY KEY (organization_id),
    CONSTRAINT notification_smtp_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT notification_smtp_settings_host_check CHECK (char_length(host) <= 255),
    CONSTRAINT notification_smtp_settings_port_check CHECK (port >= 1 AND port <= 65535),
    CONSTRAINT notification_smtp_settings_username_check CHECK (username IS NULL OR char_length(username) <= 255),
    CONSTRAINT notification_smtp_settings_password_encrypted_check CHECK (password_encrypted IS NULL OR password_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'::text),
    CONSTRAINT notification_smtp_settings_credentials_check CHECK ((username IS NULL) = (password_encrypted IS NULL)),
    CONSTRAINT notification_smtp_settings_from_address_check CHECK (char_length(from_address) <= 320),
    CONSTRAINT notification_smtp_settings_from_name_check CHECK (from_name IS NULL OR char_length(from_name) <= 120),
    CONSTRAINT notification_smtp_settings_security_check CHECK (security = ANY (ARRAY['starttls'::text, 'tls'::text, 'none'::text]))
);

-- Organization-level (project_id IS NULL) or project-level notification
-- subscriptions. event_filters shape: {"business": ["<kind>", ...], "raw": bool}.
CREATE TABLE public.webhook_subscriptions (
    id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id,
    name text NOT NULL,
    channel text NOT NULL,
    target_url text,
    recipients text[],
    event_filters jsonb NOT NULL,
    secret_encrypted text,
    secret_prefix text,
    enabled boolean DEFAULT true NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_by_user_id public.core_id NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT webhook_subscriptions_pkey PRIMARY KEY (id),
    CONSTRAINT webhook_subscriptions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT webhook_subscriptions_project_id_organization_id_fkey FOREIGN KEY (project_id, organization_id) REFERENCES public.projects(id, organization_id) ON DELETE CASCADE,
    CONSTRAINT webhook_subscriptions_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE RESTRICT,
    CONSTRAINT webhook_subscriptions_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 120),
    CONSTRAINT webhook_subscriptions_channel_check CHECK (channel = ANY (ARRAY['webhook'::text, 'feishu'::text, 'wecom'::text, 'dingtalk'::text, 'slack'::text, 'smtp'::text])),
    CONSTRAINT webhook_subscriptions_target_url_check CHECK (target_url IS NULL OR (char_length(target_url) >= 8 AND char_length(target_url) <= 2048)),
    CONSTRAINT webhook_subscriptions_channel_target_check CHECK ((channel = 'smtp'::text) = (target_url IS NULL)),
    CONSTRAINT webhook_subscriptions_channel_recipients_check CHECK ((channel = 'smtp'::text) = (recipients IS NOT NULL)),
    CONSTRAINT webhook_subscriptions_recipients_check CHECK (recipients IS NULL OR array_length(recipients, 1) >= 1 AND array_length(recipients, 1) <= 20),
    CONSTRAINT webhook_subscriptions_event_filters_check CHECK (jsonb_typeof(event_filters) = 'object'::text),
    CONSTRAINT webhook_subscriptions_secret_encrypted_check CHECK (secret_encrypted IS NULL OR secret_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'::text),
    CONSTRAINT webhook_subscriptions_secret_prefix_check CHECK (secret_prefix IS NULL OR char_length(secret_prefix) <= 16)
);

CREATE INDEX webhook_subscriptions_organization_idx
    ON public.webhook_subscriptions USING btree (organization_id, created_at DESC, id);

CREATE INDEX webhook_subscriptions_project_idx
    ON public.webhook_subscriptions USING btree (project_id, created_at DESC, id)
    WHERE project_id IS NOT NULL;

-- At-least-once delivery queue. Rows are created by the outbox fan-out trigger
-- (regular deliveries) or directly by the Core test-delivery action (is_test).
CREATE TABLE public.webhook_deliveries (
    id public.core_id NOT NULL,
    subscription_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    project_id public.core_id,
    event_id public.core_id,
    event_type text NOT NULL,
    event_kind text,
    payload jsonb NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 8 NOT NULL,
    available_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    last_attempt_at timestamp with time zone,
    completed_at timestamp with time zone,
    response_status integer,
    error_code text,
    error_message text,
    duration_ms integer,
    is_test boolean DEFAULT false NOT NULL,
    triggered_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT webhook_deliveries_pkey PRIMARY KEY (id),
    CONSTRAINT webhook_deliveries_subscription_event_key UNIQUE (subscription_id, event_id),
    CONSTRAINT webhook_deliveries_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES public.webhook_subscriptions(id) ON DELETE CASCADE,
    CONSTRAINT webhook_deliveries_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT webhook_deliveries_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.outbox_events(id) ON DELETE CASCADE,
    CONSTRAINT webhook_deliveries_triggered_by_user_id_fkey FOREIGN KEY (triggered_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT webhook_deliveries_event_type_check CHECK (event_type = ANY (ARRAY['notification.event.v1'::text, 'core.change.v1'::text])),
    CONSTRAINT webhook_deliveries_state_check CHECK (state = ANY (ARRAY['pending'::text, 'succeeded'::text, 'dead'::text])),
    CONSTRAINT webhook_deliveries_attempts_check CHECK (attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts),
    CONSTRAINT webhook_deliveries_response_status_check CHECK (response_status IS NULL OR (response_status >= 100 AND response_status <= 599)),
    CONSTRAINT webhook_deliveries_error_code_check CHECK (error_code IS NULL OR error_code = ANY (ARRAY['CHANNEL_CONFIG_INVALID'::text, 'CHANNEL_AUTH_FAILED'::text, 'CHANNEL_RATE_LIMITED'::text, 'CHANNEL_UNAVAILABLE'::text, 'CHANNEL_RESPONSE_INVALID'::text, 'SSRF_BLOCKED'::text, 'PAYLOAD_TOO_LARGE'::text, 'INTERNAL_ERROR'::text])),
    CONSTRAINT webhook_deliveries_error_message_check CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
    CONSTRAINT webhook_deliveries_duration_ms_check CHECK (duration_ms IS NULL OR duration_ms >= 0),
    CONSTRAINT webhook_deliveries_payload_check CHECK (jsonb_typeof(payload) = 'object'::text),
    CONSTRAINT webhook_deliveries_kind_check CHECK ((event_type = 'notification.event.v1'::text) = (event_kind IS NOT NULL))
);

CREATE INDEX webhook_deliveries_pending_idx
    ON public.webhook_deliveries USING btree (available_at, id)
    WHERE state = 'pending'::text;

CREATE INDEX webhook_deliveries_subscription_created_idx
    ON public.webhook_deliveries USING btree (subscription_id, created_at DESC, id);

CREATE INDEX webhook_deliveries_organization_created_idx
    ON public.webhook_deliveries USING btree (organization_id, created_at DESC, id);

CREATE INDEX webhook_deliveries_project_created_idx
    ON public.webhook_deliveries USING btree (project_id, created_at DESC, id)
    WHERE project_id IS NOT NULL;

-- Idempotent subscription creation (24 hours). A replay re-reads the
-- subscription and returns its current signing secret decrypted in process, so
-- no plaintext is ever persisted here. The row disappears with the subscription
-- it created, which turns a replay after a delete into a fresh request.
CREATE TABLE public.webhook_subscription_create_requests (
    principal_id public.core_id NOT NULL,
    organization_id public.core_id NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    subscription_id public.core_id NOT NULL,
    completed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT webhook_subscription_create_requests_pkey PRIMARY KEY (principal_id, organization_id, request_key),
    CONSTRAINT webhook_subscription_create_requests_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES public.users(id) ON DELETE CASCADE,
    CONSTRAINT webhook_subscription_create_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT webhook_subscription_create_requests_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES public.webhook_subscriptions(id) ON DELETE CASCADE
);

-- Same-transaction fan-out: every outbox envelope is matched against enabled
-- subscriptions (organization-level for the event organization plus project-level
-- for the event project) and expanded into idempotent delivery rows. The unique
-- (subscription_id, event_id) index makes re-dispatch a no-op.
CREATE FUNCTION public.webhook_fanout() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  event_org core_id;
  business_kind text;
/* webhook fan-out body */ BEGIN
  -- A row inserted as already processed is an audit-only ledger entry (a
  -- notification configuration change), not part of the observable stream.
  IF NEW.processed_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.event_type = 'notification.event.v1' THEN
    business_kind := NEW.payload->>'kind';
    IF business_kind IS NULL THEN
      RETURN NULL;
    END IF;
  ELSIF NEW.event_type <> 'core.change.v1' THEN
    RETURN NULL;
  END IF;

  SELECT p.organization_id INTO event_org FROM public.projects p WHERE p.id = NEW.project_id;
  IF event_org IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.webhook_deliveries (
      id, subscription_id, organization_id, project_id, event_id, event_type,
      event_kind, payload, state, attempts, max_attempts, available_at, created_at)
  SELECT 'whd_' || replace(gen_random_uuid()::text, '-', ''),
         s.id, s.organization_id, NEW.project_id, NEW.id, NEW.event_type,
         business_kind, NEW.payload, 'pending', 0, 8, clock_timestamp(), clock_timestamp()
    FROM public.webhook_subscriptions s
   WHERE s.enabled
     AND (s.project_id = NEW.project_id OR (s.project_id IS NULL AND s.organization_id = event_org))
     AND ((NEW.event_type = 'notification.event.v1'
           AND jsonb_exists(s.event_filters->'business', business_kind))
          OR (NEW.event_type = 'core.change.v1'
              AND COALESCE((s.event_filters->>'raw')::boolean, false)))
  ON CONFLICT (subscription_id, event_id) DO NOTHING;
  RETURN NULL;
END $$;

CREATE TRIGGER z_webhook_fanout
    AFTER INSERT ON public.outbox_events
    FOR EACH ROW EXECUTE FUNCTION public.webhook_fanout();

-- Business notification emission (ADR-071 D3): editorial decisions, annotation
-- mentions and publication activations expand into notification.event.v1 outbox
-- envelopes in the same transaction; the fan-out trigger above turns matching
-- envelopes into pending delivery rows. Only event metadata, a summary and a
-- console deep link are emitted - never bodies, annotation text or credentials.
CREATE FUNCTION public.core_insert_notification_event(
    p_kind text, p_org text, p_project text, p_target_kind text, p_target_id text,
    p_locale text, p_revision bigint, p_actor text, p_title text, p_summary text, p_deeplink text)
    RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  display text;
  target jsonb;
  happened timestamptz := clock_timestamp();
/* notification emit body */ BEGIN
  IF p_kind IS NULL OR p_org IS NULL OR p_project IS NULL OR p_actor IS NULL OR p_target_id IS NULL THEN
    RETURN;
  END IF;
  SELECT coalesce(nullif(btrim(u.display_name), ''), u.id) INTO display FROM public.users u WHERE u.id = p_actor;
  target := jsonb_build_object('kind', p_target_kind, 'id', p_target_id);
  IF p_locale IS NOT NULL THEN
    target := target || jsonb_build_object('locale', p_locale);
  END IF;
  IF p_revision IS NOT NULL THEN
    target := target || jsonb_build_object('revision', p_revision);
  END IF;
  INSERT INTO public.outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at)
    VALUES (gen_random_uuid()::text, p_project, 'notification.event.v1', p_target_id,
      jsonb_build_object(
        'kind', p_kind, 'organizationId', p_org, 'projectId', p_project, 'target', target,
        'actor', jsonb_build_object('userId', p_actor, 'displayName', coalesce(display, '')),
        'title', coalesce(p_title, ''), 'summary', coalesce(p_summary, ''),
        'occurredAt', to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'deepLink', p_deeplink),
      happened)
    ON CONFLICT (id) DO NOTHING;
END $$;

CREATE FUNCTION public.core_capture_editorial_notification() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  kind text;
  verb text;
  org_key text;
  project_key text;
  target_kind text;
  target_id text;
  title_key text;
  actor_name text;
  space_key text;
/* editorial notify body */ BEGIN
  IF NEW.action NOT IN ('submit', 'approve', 'return') THEN
    RETURN NULL;
  END IF;
  kind := CASE NEW.action WHEN 'submit' THEN 'revision.submitted' WHEN 'approve' THEN 'revision.approved' ELSE 'revision.returned' END;
  verb := CASE NEW.action WHEN 'submit' THEN '提交审阅' WHEN 'approve' THEN '批准修订' ELSE '退回修订' END;
  IF TG_TABLE_NAME = 'document_editorial_decisions' THEN
    target_kind := 'document';
    target_id := NEW.document_id;
    SELECT d.project_id, d.space_id, p.organization_id INTO project_key, space_key, org_key
      FROM public.documents d JOIN public.projects p ON p.id = d.project_id
     WHERE d.id = NEW.document_id;
    SELECT w.title INTO title_key FROM public.document_working_copies w
     WHERE w.document_id = NEW.document_id AND w.locale = NEW.locale;
  ELSE
    target_kind := 'faq';
    target_id := NEW.faq_id;
    SELECT f.project_id, p.organization_id INTO project_key, org_key
      FROM public.faqs f JOIN public.projects p ON p.id = f.project_id
     WHERE f.id = NEW.faq_id;
    SELECT w.question INTO title_key FROM public.faq_working_copies w
     WHERE w.faq_id = NEW.faq_id AND w.locale = NEW.locale;
  END IF;
  IF project_key IS NULL OR org_key IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(nullif(btrim(u.display_name), ''), u.id) INTO actor_name FROM public.users u WHERE u.id = NEW.actor_id;
  PERFORM public.core_insert_notification_event(
    kind, org_key, project_key, target_kind, target_id, NEW.locale, NEW.revision_no, NEW.actor_id,
    title_key,
    coalesce(actor_name, NEW.actor_id) || ' ' || verb || '：' || coalesce(title_key, target_id),
    -- Console deep links follow the hash routes the console actually parses:
    -- a Document review page, a FAQ editor (not the Document deep link), and
    -- the Document deep link as the fallback for a Document without a Space.
    CASE
      WHEN target_kind = 'faq'
        THEN '/projects/' || project_key || '/faq?faqId=' || target_id || '&locale=' || NEW.locale
      WHEN space_key IS NOT NULL
        THEN '/projects/' || project_key || '/spaces/' || space_key || '/docs/' || target_id || '/review?locale=' || NEW.locale
      ELSE '/projects/' || project_key || '/documents/' || target_id || '?locale=' || NEW.locale || '&mode=review'
    END);
  RETURN NULL;
END $$;

CREATE TRIGGER z_notify_editorial_documents
    AFTER INSERT ON public.document_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_editorial_notification();

CREATE TRIGGER z_notify_editorial_faqs
    AFTER INSERT ON public.faq_editorial_decisions
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_editorial_notification();

CREATE FUNCTION public.core_capture_mention_notification() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  author text;
  actor_name text;
  title_key text;
/* mention notify body */ BEGIN
  SELECT c.author_user_id INTO author FROM public.document_annotation_comments c WHERE c.id = NEW.comment_id;
  IF author IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT w.title INTO title_key FROM public.document_working_copies w
    JOIN public.projects p ON p.id = NEW.project_id
   WHERE w.document_id = NEW.document_id
   ORDER BY (w.locale = p.default_locale) DESC, w.locale
   LIMIT 1;
  SELECT coalesce(nullif(btrim(u.display_name), ''), u.id) INTO actor_name FROM public.users u WHERE u.id = author;
  PERFORM public.core_insert_notification_event(
    'annotation.mentioned', NEW.organization_id, NEW.project_id, 'document', NEW.document_id,
    NULL, NULL, author, title_key,
    coalesce(actor_name, author) || ' 在批注中提到了你：' || coalesce(title_key, NEW.document_id),
    '/projects/' || NEW.project_id || '/documents/' || NEW.document_id);
  RETURN NULL;
END $$;

CREATE TRIGGER z_notify_annotation_mentions
    AFTER INSERT ON public.document_annotation_mentions
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_mention_notification();

CREATE FUNCTION public.core_capture_activation_notification() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  org_key text;
  site_name text;
  actor_name text;
/* activation notify body */ BEGIN
  SELECT p.organization_id, coalesce(nullif(btrim(s.draft->>'name'), ''), s.slug) INTO org_key, site_name
    FROM public.sites s JOIN public.projects p ON p.id = s.project_id
   WHERE s.id = NEW.site_id;
  IF org_key IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(nullif(btrim(u.display_name), ''), u.id) INTO actor_name FROM public.users u WHERE u.id = NEW.activated_by;
  PERFORM public.core_insert_notification_event(
    'site.activated', org_key, NEW.project_id, 'publication', NEW.publication_id,
    NULL, NULL, NEW.activated_by, site_name,
    coalesce(actor_name, NEW.activated_by) || CASE WHEN NEW.mode = 'automatic' THEN ' 自动激活了站点发布：' ELSE ' 激活了站点发布：' END || coalesce(site_name, NEW.site_id),
    -- The console locates a Site through ?siteId= and opens its publishing tab.
    '/projects/' || NEW.project_id || '/sites?siteId=' || NEW.site_id || '&siteTab=publications');
  RETURN NULL;
END $$;

CREATE TRIGGER z_notify_publication_activations
    AFTER INSERT ON public.publication_activations
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_activation_notification();

-- Paired transactional audit for notification configuration and test deliveries.
-- Project-scoped rows land in the immutable Core ledger as a standard
-- core.change.v1 envelope (api/events/change.schema.json, target kind
-- webhook_subscription), pre-marked processed so the Worker outbox loop never
-- claims them, plus core_change_audit. Organization-scoped rows land in the
-- paired organization ledger as a core.notification-settings.change.v1 event
-- (api/events/organization-profile-change.schema.json). No envelope carries a
-- target URL, a recipient or a secret. The operation name comes from the
-- authenticated request context set by the Core transaction. A write without
-- that context (operator SQL, migration replay) and a change that cascades
-- from another entity's operation write no audit row, like z_core_change.
CREATE FUNCTION public.core_capture_webhook_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  actor text := nullif(current_setting('docfabric.actor_id', true), '');
  operation_name text := nullif(current_setting('docfabric.operation', true), '');
  mutation text := nullif(current_setting('docfabric.mutation_id', true), '');
  event_key uuid := gen_random_uuid();
  happened timestamptz := clock_timestamp();
  occurred text := to_char(happened AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  source jsonb;
  project_key text;
  org_key text;
  subscription_key text;
  version_key text;
  delivery_key text;
  change_name text := CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END;
  target jsonb;
  payload jsonb;
/* webhook audit body */ BEGIN
  IF operation_name IS NULL OR operation_name NOT IN (
       'notification-subscription-create', 'notification-subscription-update', 'notification-subscription-delete',
       'notification-subscription-rotate', 'notification-subscription-test', 'notification-smtp-settings-update') THEN
    RETURN NULL;
  END IF;
  -- The operation is a notification operation from here on, so each one audits
  -- exactly the row change it is allowed to make. Anything else is an
  -- implementation defect and aborts instead of attributing an unrelated row
  -- change to the operation.
  IF TG_TABLE_NAME = 'webhook_subscriptions' THEN
    IF NOT ((operation_name = 'notification-subscription-create' AND TG_OP = 'INSERT')
         OR (operation_name IN ('notification-subscription-update', 'notification-subscription-rotate') AND TG_OP = 'UPDATE')
         OR (operation_name = 'notification-subscription-delete' AND TG_OP = 'DELETE')) THEN
      RAISE EXCEPTION 'notification operation % may not % webhook_subscriptions', operation_name, lower(TG_OP);
    END IF;
    IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN
      RETURN NULL;
    END IF;
    source := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    project_key := source->>'project_id';
    org_key := source->>'organization_id';
    subscription_key := source->>'id';
    version_key := source->>'metadata_version';
  ELSIF TG_TABLE_NAME = 'webhook_deliveries' THEN
    IF operation_name IS DISTINCT FROM 'notification-subscription-test' OR TG_OP <> 'INSERT' OR NOT NEW.is_test THEN
      RAISE EXCEPTION 'notification operation % may not insert a delivery', operation_name;
    END IF;
    project_key := NEW.project_id;
    org_key := NEW.organization_id;
    subscription_key := NEW.subscription_id;
    SELECT metadata_version INTO version_key FROM public.webhook_subscriptions WHERE id = subscription_key;
    delivery_key := NEW.id;
  ELSIF TG_TABLE_NAME = 'notification_smtp_settings' THEN
    IF operation_name IS DISTINCT FROM 'notification-smtp-settings-update' THEN
      RAISE EXCEPTION 'notification operation % may not write SMTP settings', operation_name;
    END IF;
    org_key := NEW.organization_id;
    version_key := NEW.metadata_version;
  ELSE
    RETURN NULL;
  END IF;
  IF actor IS NULL OR mutation IS NULL OR org_key IS NULL OR version_key IS NULL THEN
    RAISE EXCEPTION 'invalid notification change context';
  END IF;
  IF project_key IS NOT NULL THEN
    target := jsonb_build_object('kind', 'webhook_subscription', 'id', subscription_key);
    IF delivery_key IS NOT NULL THEN
      target := target || jsonb_build_object('relatedId', delivery_key);
    END IF;
    payload := jsonb_build_object('id', event_key::text, 'eventType', 'core.change.v1', 'schemaVersion', 1,
      'projectId', project_key, 'actorId', actor, 'mutationId', mutation, 'operation', operation_name,
      'occurredAt', occurred, 'change', change_name, 'target', target,
      'versions', jsonb_build_object('metadataVersion', version_key));
    INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
      VALUES (event_key::text, project_key, 'core.change.v1', subscription_key, payload, happened, happened);
    INSERT INTO core_change_audit (event_id, project_id, actor_id, operation, mutation_id, occurred_at)
      VALUES (event_key::text, project_key, actor, operation_name, mutation, happened);
  ELSE
    payload := jsonb_build_object('id', event_key, 'eventType', 'core.notification-settings.change.v1', 'schemaVersion', 1,
      'organizationId', org_key, 'actorId', actor, 'mutationId', mutation, 'operation', operation_name,
      'occurredAt', occurred, 'change', change_name, 'metadataVersion', version_key);
    IF subscription_key IS NOT NULL THEN
      payload := payload || jsonb_build_object('subscriptionId', subscription_key);
    END IF;
    INSERT INTO organization_change_outbox (id, organization_id, payload, occurred_at)
      VALUES (event_key, org_key, payload, happened);
    INSERT INTO organization_change_audit (event_id, organization_id, actor_id, operation, mutation_id, occurred_at)
      VALUES (event_key, org_key, actor, operation_name, mutation, happened);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER z_webhook_audit_subscriptions
    AFTER INSERT OR UPDATE OR DELETE ON public.webhook_subscriptions
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_webhook_change();

CREATE TRIGGER z_webhook_audit_deliveries
    AFTER INSERT ON public.webhook_deliveries
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_webhook_change();

CREATE TRIGGER z_webhook_audit_smtp
    AFTER INSERT OR UPDATE ON public.notification_smtp_settings
    FOR EACH ROW EXECUTE FUNCTION public.core_capture_webhook_change();

-- Organization-level notification changes are paired into the organization audit
-- ledger; extend the closed operation whitelist (immutable rows are unaffected).
ALTER TABLE public.organization_change_audit
    DROP CONSTRAINT organization_change_audit_operation_check;

ALTER TABLE public.organization_change_audit
    ADD CONSTRAINT organization_change_audit_operation_check
        CHECK (operation = ANY (ARRAY['organization-profile-update'::text, 'site-runtime-create'::text, 'site-runtime-update'::text, 'notification-subscription-create'::text, 'notification-subscription-update'::text, 'notification-subscription-delete'::text, 'notification-subscription-rotate'::text, 'notification-subscription-test'::text, 'notification-smtp-settings-update'::text]));
