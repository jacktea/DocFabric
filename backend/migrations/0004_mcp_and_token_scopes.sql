-- Forward migration 0004: Reader MCP toggle and API token access scopes (ADR-069 / P3-T050).
-- Preserves 0001_core.sql, 0002_drawings.sql, and 0003_site_seo_and_redirects.sql byte-for-byte;
-- keeps 142 tables and 42 z_core_change triggers unchanged.

ALTER TABLE public.site_distribution_settings
    ADD COLUMN mcp_enabled boolean DEFAULT true NOT NULL;

ALTER TABLE public.identity_credentials
    ADD COLUMN access_scope text DEFAULT 'read_write'::text NOT NULL,
    ADD CONSTRAINT identity_credentials_access_scope_check
        CHECK (access_scope = ANY (ARRAY['read_only'::text, 'read_write'::text]));
