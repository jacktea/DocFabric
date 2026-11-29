-- P2-T103 (ADR-061 D2): document import/export transfer job foundation.
-- Historical migrations 0001..0065 remain byte-for-byte unchanged. Brings the
-- manifest to 66 migrations / 133 public tables / 42 z_core_change triggers.
--
-- One durable job table backs the asynchronous export pipeline of Phase 2
-- batch P2-E24 and is reused unchanged by the Phase 2 batch P2-E25 import
-- pipeline: `direction`, `import_markdown_zip` and `preview_payload` are
-- reserved here so stage 2 needs no duplicate table. Job rows are metadata
-- only; document bodies, package bytes and staging details stay in RustFS
-- (`transfer/exports/...`, `transfer/imports/...`) and are never persisted
-- here.

CREATE TABLE public.document_transfer_jobs (
  id core_id PRIMARY KEY,
  organization_id core_id NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  space_id core_id REFERENCES public.spaces(id) ON DELETE SET NULL,
  created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  direction text NOT NULL,
  job_type text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  input_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  preview_payload jsonb,
  result_payload jsonb,
  artifact_storage_key text,
  artifact_media_type text,
  artifact_filename text,
  artifact_size_bytes bigint,
  artifact_sha256 text,
  expires_at timestamptz NOT NULL,
  progress_current integer NOT NULL DEFAULT 0,
  progress_total integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_transfer_jobs_direction_check CHECK (
    direction IN ('export', 'import')
  ),
  CONSTRAINT document_transfer_jobs_job_type_check CHECK (
    job_type IN (
      'export_document_pdf',
      'export_space_pdf',
      'export_space_docx_zip',
      'export_space_markdown_zip',
      'import_markdown_zip'
    )
  ),
  CONSTRAINT document_transfer_jobs_status_check CHECK (
    status IN (
      'pending_confirm',
      'queued',
      'running',
      'succeeded',
      'failed',
      'cancelled',
      'expired'
    )
  ),
  -- Direction and job type are one closed pair: a stage-2 import job can never
  -- masquerade as an export (nor the reverse), so a Worker claim cannot pick a
  -- row whose producer contract does not exist.
  CONSTRAINT document_transfer_jobs_direction_type_check CHECK (
    (direction = 'export' AND job_type IN (
      'export_document_pdf',
      'export_space_pdf',
      'export_space_docx_zip',
      'export_space_markdown_zip'
    ))
    OR (direction = 'import' AND job_type = 'import_markdown_zip')
  ),
  -- `pending_confirm` is the stage-2 two-step import preview state only; an
  -- export job is created already queued.
  CONSTRAINT document_transfer_jobs_direction_status_check CHECK (
    status <> 'pending_confirm' OR direction = 'import'
  ),
  CONSTRAINT document_transfer_jobs_input_payload_check CHECK (
    jsonb_typeof(input_payload) = 'object'
  ),
  CONSTRAINT document_transfer_jobs_preview_payload_check CHECK (
    preview_payload IS NULL OR jsonb_typeof(preview_payload) = 'object'
  ),
  CONSTRAINT document_transfer_jobs_result_payload_check CHECK (
    result_payload IS NULL OR jsonb_typeof(result_payload) = 'object'
  ),
  -- Artifact metadata is all-or-nothing: a partial tuple would let a download
  -- advertise bytes with no digest (or the reverse).
  CONSTRAINT document_transfer_jobs_artifact_shape_check CHECK (
    (
      artifact_storage_key IS NULL
      AND artifact_media_type IS NULL
      AND artifact_filename IS NULL
      AND artifact_size_bytes IS NULL
      AND artifact_sha256 IS NULL
    )
    OR (
      artifact_storage_key IS NOT NULL
      AND artifact_media_type IS NOT NULL
      AND artifact_filename IS NOT NULL
      AND artifact_size_bytes IS NOT NULL
      AND artifact_sha256 IS NOT NULL
      AND char_length(btrim(artifact_storage_key)) BETWEEN 1 AND 1024
      AND artifact_media_type ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$'
      AND char_length(artifact_media_type) <= 255
      AND char_length(btrim(artifact_filename)) BETWEEN 1 AND 255
      AND artifact_size_bytes >= 0
      AND artifact_sha256 ~ '^[0-9a-f]{64}$'
    )
  ),
  -- A succeeded export must carry the artifact it promises; an expired job must
  -- still reference the stored object so cleanup can delete it.
  CONSTRAINT document_transfer_jobs_succeeded_artifact_check CHECK (
    status <> 'succeeded' OR direction <> 'export' OR artifact_storage_key IS NOT NULL
  ),
  CONSTRAINT document_transfer_jobs_expired_artifact_check CHECK (
    status <> 'expired' OR artifact_storage_key IS NOT NULL
  ),
  CONSTRAINT document_transfer_jobs_progress_check CHECK (
    progress_current >= 0 AND progress_total >= 0
  ),
  CONSTRAINT document_transfer_jobs_attempts_check CHECK (
    attempts >= 0 AND max_attempts >= 1
  ),
  CONSTRAINT document_transfer_jobs_expiry_check CHECK (
    expires_at > created_at
  ),
  CONSTRAINT document_transfer_jobs_error_code_check CHECK (
    error_code IS NULL OR char_length(btrim(error_code)) BETWEEN 1 AND 64
  ),
  CONSTRAINT document_transfer_jobs_error_message_check CHECK (
    error_message IS NULL OR char_length(error_message) <= 1000
  )
);

-- Worker claim: oldest available queued job first, one index-only scan.
CREATE INDEX document_transfer_jobs_worker_claim
  ON public.document_transfer_jobs(status, available_at);

-- Project task drawer: newest first, the only list order the contract exposes.
CREATE INDEX document_transfer_jobs_project_created
  ON public.document_transfer_jobs(project_id, created_at DESC);

-- Periodic artifact retention sweep: only rows that still own an object.
CREATE INDEX document_transfer_jobs_expires_cleanup
  ON public.document_transfer_jobs(expires_at)
  WHERE artifact_storage_key IS NOT NULL;
