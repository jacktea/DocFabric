-- P9-T007 (ADR-059 D6): Dual-index semantic chunk embedding cache and idempotent
-- outbox projection inbox. Historical migrations 0001..0063 remain byte-for-byte
-- unchanged. Brings manifest to 64 migrations / 132 public tables.

-- 1. Embedding vector cache keyed by (organization_id, embedding_model_key, content_hash).
-- Avoids duplicate Embedding HTTP requests when unchanged document sections are
-- saved repeatedly or rebuilt.
CREATE TABLE public.ai_chunk_embedding_cache (
  organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  embedding_model_key text NOT NULL CHECK (char_length(btrim(embedding_model_key)) BETWEEN 1 AND 256),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  dimensions integer NOT NULL CHECK (dimensions BETWEEN 1 AND 32768),
  vector real[] NOT NULL CHECK (cardinality(vector) = dimensions),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, embedding_model_key, content_hash)
);

CREATE INDEX ai_chunk_embedding_cache_last_used_idx
  ON public.ai_chunk_embedding_cache(organization_id, last_used_at);

-- 2. Idempotent chunk projection consumer inbox, mirroring search_projection_inbox
-- (0027). Intentionally carries NO foreign key to outbox_events because the
-- worker claim transaction holds outbox_events rows FOR UPDATE; a cross-connection
-- FK check would acquire KEY SHARE and self-deadlock.
CREATE TABLE public.ai_chunk_projection_inbox (
  consumer text NOT NULL CHECK (char_length(btrim(consumer)) BETWEEN 1 AND 128),
  event_id core_id NOT NULL,
  project_id core_id NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 2000),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer, event_id)
);

CREATE INDEX ai_chunk_projection_inbox_project
  ON public.ai_chunk_projection_inbox(consumer, project_id);

CREATE INDEX ai_chunk_projection_inbox_retry
  ON public.ai_chunk_projection_inbox(available_at, attempts)
  WHERE processed_at IS NULL;
