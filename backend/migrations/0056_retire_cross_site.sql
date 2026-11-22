-- P3-T032 (ADR-055, 2026-11-21): retire cross-site document references.
-- The author-facing cross-site syntax, explicit Site-target picker, Reader V2
-- envelopes and follow/arrive handoff runtime are removed without a
-- compatibility layer. These three server-private tables have no remaining
-- consumer; stored editorial V2 bodies are rewritten separately in the
-- maintenance window before deploying this code (see
-- docs/plans/document-links-excerpts-plan.md §4). site_entrypoints stays.
DROP TABLE publication_cross_site_candidates;
DROP TABLE cross_site_handoffs;
DROP TABLE cross_site_target_snapshots;
