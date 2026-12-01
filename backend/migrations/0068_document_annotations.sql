-- P2-T115 (ADR-062 D2): document inline/block annotations, comments and @mentions.
-- Historical migrations 0001..0067 remain byte-for-byte unchanged. Brings the
-- manifest to 68 migrations / 137 public tables / 42 z_core_change triggers.
--
-- Pure external dual-factor anchor storage (text_range + block) decoupled from
-- KDoc V1, WorkingCopy ETags and Revisions. Intentionally registers NO
-- z_core_change trigger and emits NO outbox_events so annotations never pollute
-- search indexes, exports or Site publications.

CREATE TABLE public.document_annotation_threads (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  locale core_locale NOT NULL,
  status text NOT NULL DEFAULT 'open',
  created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  resolved_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  anchor_kind text NOT NULL,
  anchor_payload jsonb NOT NULL,
  anchor_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  comment_count integer NOT NULL DEFAULT 0,
  last_activity_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_version core_token NOT NULL DEFAULT 'v1',
  idempotency_principal_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  idempotency_key text,
  idempotency_fingerprint text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_annotation_threads_variant_fkey FOREIGN KEY (document_id, locale)
    REFERENCES public.document_variants(document_id, locale) ON DELETE CASCADE,
  CONSTRAINT document_annotation_threads_status_check CHECK (
    status IN ('open', 'resolved')
  ),
  CONSTRAINT document_annotation_threads_resolved_state_check CHECK (
    (status = 'open' AND resolved_at IS NULL AND resolved_by_user_id IS NULL)
    OR (status = 'resolved' AND resolved_at IS NOT NULL)
  ),
  CONSTRAINT document_annotation_threads_anchor_kind_check CHECK (
    anchor_kind IN ('text_range', 'block')
  ),
  CONSTRAINT document_annotation_threads_anchor_payload_check CHECK (
    jsonb_typeof(anchor_payload) = 'object'
  ),
  CONSTRAINT document_annotation_threads_anchor_context_check CHECK (
    jsonb_typeof(anchor_context) = 'object'
  ),
  CONSTRAINT document_annotation_threads_comment_count_check CHECK (
    comment_count >= 0
  ),
  CONSTRAINT document_annotation_threads_idempotency_pair_check CHECK (
    (idempotency_key IS NULL AND idempotency_principal_id IS NULL AND idempotency_fingerprint IS NULL)
    OR (
      idempotency_key IS NOT NULL
      AND idempotency_principal_id IS NOT NULL
      AND idempotency_fingerprint IS NOT NULL
      AND char_length(btrim(idempotency_key)) BETWEEN 1 AND 128
    )
  )
);

CREATE INDEX document_annotation_threads_doc_locale_status_idx
  ON public.document_annotation_threads(document_id, locale, status, last_activity_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX document_annotation_threads_project_status_idx
  ON public.document_annotation_threads(project_id, status, last_activity_at DESC)
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX document_annotation_threads_idempotency_idx
  ON public.document_annotation_threads(document_id, idempotency_principal_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE public.document_annotation_comments (
  id core_id PRIMARY KEY,
  thread_id core_id NOT NULL REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE,
  organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  author_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  is_root boolean NOT NULL DEFAULT false,
  body text NOT NULL,
  edited_at timestamptz,
  metadata_version core_token NOT NULL DEFAULT 'v1',
  idempotency_principal_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  idempotency_key text,
  idempotency_fingerprint text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_annotation_comments_body_check CHECK (
    char_length(btrim(body)) BETWEEN 1 AND 4000
  ),
  CONSTRAINT document_annotation_comments_idempotency_pair_check CHECK (
    (idempotency_key IS NULL AND idempotency_principal_id IS NULL AND idempotency_fingerprint IS NULL)
    OR (
      idempotency_key IS NOT NULL
      AND idempotency_principal_id IS NOT NULL
      AND idempotency_fingerprint IS NOT NULL
      AND char_length(btrim(idempotency_key)) BETWEEN 1 AND 128
    )
  )
);

-- Every thread owns at most one undeletable root comment (`is_root = true`).
CREATE UNIQUE INDEX document_annotation_comments_one_root_per_thread_idx
  ON public.document_annotation_comments(thread_id)
  WHERE is_root = true;

CREATE INDEX document_annotation_comments_thread_order_idx
  ON public.document_annotation_comments(thread_id, created_at ASC, id ASC);

CREATE UNIQUE INDEX document_annotation_comments_idempotency_idx
  ON public.document_annotation_comments(thread_id, idempotency_principal_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE public.document_annotation_mentions (
  comment_id core_id NOT NULL REFERENCES public.document_annotation_comments(id) ON DELETE CASCADE,
  thread_id core_id NOT NULL REFERENCES public.document_annotation_threads(id) ON DELETE CASCADE,
  organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  document_id core_id NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  mentioned_user_id core_id NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (comment_id, mentioned_user_id)
);

CREATE INDEX document_annotation_mentions_inbox_idx
  ON public.document_annotation_mentions(mentioned_user_id, project_id, read_at, created_at DESC);
