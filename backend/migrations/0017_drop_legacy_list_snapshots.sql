-- Physically drop the 17 deactivated list snapshot tables retired by ADR-073
-- (P8-T014 stateless HMAC keyset cursors) along with their owned indexes
-- (including the 3 expiry indexes added in 0007_perf_indexes_and_projections.sql).
-- Preserves 0001_core.sql through 0016_raise_navigation_and_transfer_limits.sql
-- byte-for-byte. Zero foreign keys or z_core_change triggers reference these tables.
-- Forward-only migration; brings public table count from 149 to 132 (z_core_change stays 42).

DROP TABLE IF EXISTS public.api_definition_list_snapshots;
DROP TABLE IF EXISTS public.api_definition_revision_list_snapshots;
DROP TABLE IF EXISTS public.asset_list_snapshots;
DROP TABLE IF EXISTS public.asset_version_list_snapshots;
DROP TABLE IF EXISTS public.document_list_snapshots;
DROP TABLE IF EXISTS public.faq_list_snapshots;
DROP TABLE IF EXISTS public.faq_revision_list_snapshots;
DROP TABLE IF EXISTS public.project_governance_snapshots;
DROP TABLE IF EXISTS public.project_list_snapshots;
DROP TABLE IF EXISTS public.publication_build_list_snapshots;
DROP TABLE IF EXISTS public.publication_history_list_snapshots;
DROP TABLE IF EXISTS public.publication_list_snapshots;
DROP TABLE IF EXISTS public.revision_list_snapshots;
DROP TABLE IF EXISTS public.site_list_snapshots;
DROP TABLE IF EXISTS public.snippet_list_snapshots;
DROP TABLE IF EXISTS public.space_list_snapshots;
DROP TABLE IF EXISTS public.space_owner_candidate_snapshots;
