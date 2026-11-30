-- Derived Mermaid render cache for PDF / Word document exports (amends ADR-061).
-- Historical migrations 0001..0066 remain byte-for-byte unchanged. Brings the
-- manifest to 67 migrations / 134 public tables / 42 z_core_change triggers.
--
-- Stores deduplicated, project-scoped PNG renders keyed by sha256 of canonical
-- Mermaid source code so browser-rendered diagrams (using a fixed light print
-- theme) are embedded directly during PDF (Typst) and Word (.docx) export
-- without modifying KDoc V1 or polluting user-visible Project Assets.

CREATE TABLE public.mermaid_render_cache (
  project_id core_id NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code_sha256 text NOT NULL,
  renderer_version smallint NOT NULL DEFAULT 1,
  object_key text NOT NULL,
  media_type text NOT NULL DEFAULT 'image/png',
  byte_size bigint NOT NULL,
  width_px integer NOT NULL,
  height_px integer NOT NULL,
  image_sha256 text NOT NULL,
  created_by_user_id core_id REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, code_sha256),
  CONSTRAINT mermaid_render_cache_code_sha256_check CHECK (
    code_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT mermaid_render_cache_renderer_version_check CHECK (
    renderer_version >= 1
  ),
  CONSTRAINT mermaid_render_cache_object_key_check CHECK (
    char_length(btrim(object_key)) BETWEEN 1 AND 1024
  ),
  CONSTRAINT mermaid_render_cache_media_type_check CHECK (
    media_type = 'image/png'
  ),
  CONSTRAINT mermaid_render_cache_byte_size_check CHECK (
    byte_size > 0 AND byte_size <= 8388608
  ),
  CONSTRAINT mermaid_render_cache_dimensions_check CHECK (
    width_px > 0 AND width_px <= 16384 AND height_px > 0 AND height_px <= 16384
  ),
  CONSTRAINT mermaid_render_cache_image_sha256_check CHECK (
    image_sha256 ~ '^[0-9a-f]{64}$'
  )
);
