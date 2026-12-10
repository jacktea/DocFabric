-- Forward migration 0003: Site SEO & AI-Ready distribution settings and
-- real-time per-Site path redirects (ADR-068 / P3-T044).
-- Preserves 0001_core.sql and 0002_drawings.sql byte-for-byte; adds 2 tables
-- (140 -> 142) and keeps 42 z_core_change triggers unchanged.

CREATE TABLE public.site_distribution_settings (
    site_id public.core_id NOT NULL,
    robots_disallow_all boolean DEFAULT false NOT NULL,
    robots_extra_rules text DEFAULT ''::text NOT NULL,
    llms_txt_enabled boolean DEFAULT true NOT NULL,
    llms_full_txt_enabled boolean DEFAULT true NOT NULL,
    llms_full_max_bytes integer DEFAULT 2097152 NOT NULL,
    markdown_endpoints_enabled boolean DEFAULT true NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT site_distribution_settings_pkey PRIMARY KEY (site_id),
    CONSTRAINT site_distribution_settings_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE CASCADE,
    CONSTRAINT site_distribution_settings_robots_extra_rules_check CHECK (char_length(robots_extra_rules) <= 4000),
    CONSTRAINT site_distribution_settings_llms_full_max_bytes_check CHECK (llms_full_max_bytes >= 65536 AND llms_full_max_bytes <= 10485760)
);

CREATE TABLE public.site_redirects (
    id public.core_id NOT NULL,
    site_id public.core_id NOT NULL,
    source_path text NOT NULL,
    target_path text NOT NULL,
    status_code smallint DEFAULT 301 NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    metadata_version public.core_token NOT NULL,
    created_by_user_id public.core_id,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT site_redirects_pkey PRIMARY KEY (id),
    CONSTRAINT site_redirects_site_source_key UNIQUE (site_id, source_path),
    CONSTRAINT site_redirects_site_id_fkey FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE CASCADE,
    CONSTRAINT site_redirects_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT site_redirects_status_code_check CHECK (status_code IN (301, 302, 307, 308)),
    CONSTRAINT site_redirects_source_path_check CHECK (char_length(source_path) >= 1 AND char_length(source_path) <= 512 AND left(source_path, 1) = '/'::text AND source_path <> '/'::text),
    CONSTRAINT site_redirects_target_path_check CHECK (btrim(target_path) <> ''::text AND char_length(target_path) >= 1 AND char_length(target_path) <= 1024),
    CONSTRAINT site_redirects_distinct_paths_check CHECK (source_path <> target_path),
    CONSTRAINT site_redirects_note_check CHECK (char_length(note) <= 200)
);

CREATE INDEX site_redirects_site_updated_idx
    ON public.site_redirects USING btree (site_id, updated_at DESC, id);
