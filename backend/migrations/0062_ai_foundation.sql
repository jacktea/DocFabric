-- P9-T001: Phase 9 AI foundation schema (ADR-059).
-- Historical migrations 0001-0061 remain untouched. Adds Organization/Project/Site
-- AI settings (all switches default false; encrypted API key bytea columns),
-- generic async ai_jobs, and zero-content ai_usage_events metering table.

CREATE TABLE organization_ai_settings (
  organization_id core_id PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  chat_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  chat_api_key_encrypted bytea CHECK (chat_api_key_encrypted IS NULL OR octet_length(chat_api_key_encrypted) > 0),
  embedding_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  embedding_api_key_encrypted bytea CHECK (embedding_api_key_encrypted IS NULL OR octet_length(embedding_api_key_encrypted) > 0),
  vision_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  vision_api_key_encrypted bytea CHECK (vision_api_key_encrypted IS NULL OR octet_length(vision_api_key_encrypted) > 0),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION core_ai_provider_endpoint_valid(
  cfg jsonb,
  allowed_keys text[],
  slot_name text,
  require_dimensions boolean
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  temp_val numeric;
  max_tokens_val numeric;
  dims_val numeric;
/* Core helper body */ BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN
    RAISE EXCEPTION 'AI % config must be a JSON object', slot_name;
  END IF;
  IF cfg = '{}'::jsonb THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(cfg) k WHERE NOT (k = ANY(allowed_keys))) THEN
    RAISE EXCEPTION 'AI % config fields are a closed set', slot_name;
  END IF;
  IF NOT (cfg ? 'providerType') OR jsonb_typeof(cfg->'providerType') <> 'string'
     OR (cfg->>'providerType') <> 'openai_compatible' THEN
    RAISE EXCEPTION 'AI % providerType must be openai_compatible', slot_name;
  END IF;
  IF NOT (cfg ? 'baseUrl') OR jsonb_typeof(cfg->'baseUrl') <> 'string'
     OR char_length(cfg->>'baseUrl') NOT BETWEEN 1 AND 2048
     OR (cfg->>'baseUrl') !~ '^https?://[^[:space:]]+$' THEN
    RAISE EXCEPTION 'AI % baseUrl must be a valid http(s) URL', slot_name;
  END IF;
  IF NOT (cfg ? 'model') OR jsonb_typeof(cfg->'model') <> 'string'
     OR char_length(btrim(cfg->>'model')) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'AI % model must be 1..200 non-blank characters', slot_name;
  END IF;
  IF require_dimensions THEN
    IF NOT (cfg ? 'dimensions') OR jsonb_typeof(cfg->'dimensions') <> 'number' THEN
      RAISE EXCEPTION 'AI % dimensions must be an integer', slot_name;
    END IF;
    dims_val := (cfg->>'dimensions')::numeric;
    IF dims_val <> floor(dims_val) OR dims_val < 1 OR dims_val > 32768 THEN
      RAISE EXCEPTION 'AI % dimensions must be between 1 and 32768', slot_name;
    END IF;
  END IF;
  IF cfg ? 'temperature' AND jsonb_typeof(cfg->'temperature') <> 'null' THEN
    IF jsonb_typeof(cfg->'temperature') <> 'number' THEN
      RAISE EXCEPTION 'AI % temperature must be a number', slot_name;
    END IF;
    temp_val := (cfg->>'temperature')::numeric;
    IF temp_val < 0 OR temp_val > 2 THEN
      RAISE EXCEPTION 'AI % temperature must be between 0 and 2', slot_name;
    END IF;
  END IF;
  IF cfg ? 'maxOutputTokens' AND jsonb_typeof(cfg->'maxOutputTokens') <> 'null' THEN
    IF jsonb_typeof(cfg->'maxOutputTokens') <> 'number' THEN
      RAISE EXCEPTION 'AI % maxOutputTokens must be an integer', slot_name;
    END IF;
    max_tokens_val := (cfg->>'maxOutputTokens')::numeric;
    IF max_tokens_val <> floor(max_tokens_val) OR max_tokens_val < 1 OR max_tokens_val > 128000 THEN
      RAISE EXCEPTION 'AI % maxOutputTokens must be between 1 and 128000', slot_name;
    END IF;
  END IF;
END $$;

CREATE FUNCTION core_organization_ai_settings_shape() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  chat_keys text[] := ARRAY['providerType', 'baseUrl', 'model', 'temperature', 'maxOutputTokens'];
  embedding_keys text[] := ARRAY['providerType', 'baseUrl', 'model', 'dimensions'];
  vision_keys text[] := ARRAY['providerType', 'baseUrl', 'model'];
/* Core trigger body */ BEGIN
  PERFORM core_ai_provider_endpoint_valid(NEW.chat_config, chat_keys, 'chat', false);
  PERFORM core_ai_provider_endpoint_valid(NEW.embedding_config, embedding_keys, 'embedding', true);
  PERFORM core_ai_provider_endpoint_valid(NEW.vision_config, vision_keys, 'vision', false);
  RETURN NEW;
END $$;

CREATE TRIGGER organization_ai_settings_shape
  BEFORE INSERT OR UPDATE ON organization_ai_settings
  FOR EACH ROW EXECUTE FUNCTION core_organization_ai_settings_shape();

CREATE TABLE project_ai_settings (
  project_id core_id PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  authoring_enabled boolean NOT NULL DEFAULT false,
  knowledge_assistant_enabled boolean NOT NULL DEFAULT false,
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE site_ai_settings (
  site_id core_id PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  hybrid_search_enabled boolean NOT NULL DEFAULT false,
  reader_qa_enabled boolean NOT NULL DEFAULT false,
  rate_limit_rpm integer NOT NULL DEFAULT 20
    CONSTRAINT site_ai_settings_rate_limit_rpm_check CHECK (rate_limit_rpm BETWEEN 1 AND 120),
  metadata_version core_token NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE ai_jobs (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id core_id REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id core_id REFERENCES users(id) ON DELETE SET NULL,
  job_type text NOT NULL CONSTRAINT ai_jobs_job_type_check CHECK (
    job_type IN (
      'translate_variant',
      'generate_faq_drafts',
      'generate_api_guide',
      'generate_asset_alt_text'
    )
  ),
  status text NOT NULL DEFAULT 'queued' CONSTRAINT ai_jobs_status_check CHECK (
    status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')
  ),
  target_kind text NOT NULL CHECK (char_length(btrim(target_kind)) BETWEEN 1 AND 64),
  target_id core_id NOT NULL,
  input_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(input_payload) = 'object'),
  result_payload jsonb CHECK (result_payload IS NULL OR jsonb_typeof(result_payload) = 'object'),
  applied_at timestamptz,
  progress_current integer NOT NULL DEFAULT 0 CHECK (progress_current >= 0),
  progress_total integer NOT NULL DEFAULT 0 CHECK (progress_total >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  error_code text CHECK (error_code IS NULL OR char_length(btrim(error_code)) BETWEEN 1 AND 64),
  error_message text CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX ai_jobs_worker_claim
  ON ai_jobs(status, available_at);

CREATE INDEX ai_jobs_project_created
  ON ai_jobs(project_id, created_at DESC);

CREATE INDEX ai_jobs_org_created
  ON ai_jobs(organization_id, created_at DESC);

-- Zero-content metering and audit table: strictly forbids storing prompts,
-- document bodies, or generated answers.
CREATE TABLE ai_usage_events (
  id bigserial PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id core_id REFERENCES projects(id) ON DELETE SET NULL,
  site_id core_id REFERENCES sites(id) ON DELETE SET NULL,
  actor_user_id core_id REFERENCES users(id) ON DELETE SET NULL,
  session_hash text CHECK (session_hash IS NULL OR session_hash ~ '^[0-9a-f]{32,64}$'),
  feature text NOT NULL CHECK (char_length(btrim(feature)) BETWEEN 1 AND 64),
  model text NOT NULL CHECK (char_length(btrim(model)) BETWEEN 1 AND 200),
  prompt_tokens integer NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens integer NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  status text NOT NULL CHECK (status IN ('succeeded', 'failed', 'rate_limited', 'cancelled')),
  error_code text CHECK (error_code IS NULL OR char_length(btrim(error_code)) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX ai_usage_events_org_created
  ON ai_usage_events(organization_id, created_at);

CREATE INDEX ai_usage_events_project_created
  ON ai_usage_events(project_id, created_at)
  WHERE project_id IS NOT NULL;
