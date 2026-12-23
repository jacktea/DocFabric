# PostgreSQL Migrations — v1.0 Baseline

## v1.0 Baseline Squash (Pre-Release Consolidation)

Prior to the initial v1.0 release (with no live production deployments), the 70 pre-release development migrations (`0001`–`0070`) were squashed into a single clean baseline file `0001_core.sql` (**1 migration / 137 public tables including `schema_migrations` / 42 `z_core_change` triggers / 1 singleton row in `asset_preview_backfill`**).

- Retired development-era tables (`collections`, `collection_documents`, `collection_create_requests`, `collection_list_snapshots`, `project_versions`, `project_version_create_requests`, `project_version_list_snapshots`, `publication_cross_site_candidates`, `cross_site_handoffs`, `cross_site_target_snapshots`), superseded function definitions, and historical table-to-table backfill DML are eliminated from the baseline.
- The resulting schema was verified with `pg_dump --schema-only` to be semantically identical to running the historical `0001`–`0070` chain.
- **From v1.0 onward, `0001_core.sql` is frozen**: all subsequent schema changes must be delivered as strict forward-only incremental migrations (`0002_*`, `0003_*`, ...).

## 0020 — Multi-type documents and standalone board (`0020_multi_type_documents.sql`)

Forward `0020_multi_type_documents.sql` (`P2-T170` / `ADR-082`) preserves `0001_core.sql` through `0019_observability_audit_dlq.sql` byte-for-byte and brings the manifest to **20 migrations / 142 public tables including `schema_migrations` / 45 `z_core_change` triggers** (no `z_core_change` triggers added). It adds:

- `public.documents`: `document_kind text NOT NULL DEFAULT 'kdoc'` (`CHECK IN ('kdoc','file','board')`, immutable via `documents_kind_immutable` trigger) and `description text NOT NULL DEFAULT ''` (`CHECK char_length(description) <= 2000`).
- `public.core_space_node_hierarchy()` upgraded to reject mounting any child node under a `document` whose `document_kind IN ('file','board')` (`ERRCODE '23514'`).
- `public.core_require_document_kind()` triggers preventing non-`kdoc` documents from entering `document_variants`, `document_working_copies`, or `document_revisions`.
- File document tables: `document_file_states`, `document_file_versions` (monotonic `+1`, immutable, cascade-only or confirmed-purge delete, non-unique `object_key` for restore-as-latest), and `document_file_editorial_decisions`.
- Standalone board tables: `document_board_states` (mutable draft schema/SVG references + `draft_version` optimistic token), `document_board_versions` (monotonic `+1`, immutable, FK to `(drawing_id, drawing_version)`, `AFTER INSERT OR DELETE` trigger syncing `drawing_content_references` under `source_kind = 'document_board_versions'`), and `document_board_editorial_decisions`.

## 0019 — Observability audit export, Outbox DLQ and webhook replay (`0019_observability_audit_dlq.sql`)

Forward `0019_observability_audit_dlq.sql` (`P8-T035` / `ADR-080`) preserves `0001_core.sql` through `0018_editorial_productivity.sql` byte-for-byte and brings the manifest to **19 migrations / 136 public tables including `schema_migrations` / 45 `z_core_change` triggers** (no triggers added). It adds:

- `outbox_events`: `replay_count`, `last_replayed_at`, `last_replayed_by_user_id` (`ON DELETE SET NULL`), `discarded_at`, `discarded_by_user_id` (`ON DELETE SET NULL`), `discard_reason`; checks for replay/discard state, trimmed reason 1..500 and discard-only-while-unprocessed; `outbox_events_dlq_idx` and `outbox_events_core_audit_target_idx`.
- `webhook_deliveries`: `replay_count`, `last_replayed_at`, `last_replayed_by_user_id` (`ON DELETE SET NULL`), replay count/state checks, and `webhook_deliveries_org_state_created_idx` / `webhook_deliveries_project_state_created_idx`.
- Audit query indexes on `core_change_audit` (4) and `organization_change_audit` (3), plus `organization_change_audit_operation_check` extended to the 9 existing + 5 new observability operations (14 total).
- `ops_replay_requests`: `(principal_id, scope_key, operation, request_key)` idempotency ledger with 5-operation enum, 2xx status and JSON-object response checks plus `completed_at` index for the automatic `*_requests` 30-day cleanup discovery.

## 0013 — WorkingCopy/Revision body_sha256 digests and lightweight triggers (`0013_working_copy_digest_and_light_triggers.sql`)

Forward `0013_working_copy_digest_and_light_triggers.sql` (`P8-T032`) preserves `0001_core.sql` through `0012_admin_chunk_projection_queue.sql` byte-for-byte and brings the manifest to **13 migrations / 149 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no tables or `z_core_change` triggers added). It adds:

- `public.core_jsonb_sha256(jsonb)`: deterministic SHA-256 hex digest of PostgreSQL canonical `jsonb::text`.
- `public.document_revisions.body_sha256` (`text NOT NULL` with 64-hex check, backfilled with `document_revisions_immutable` temporarily disabled during migration, maintained on insert via `document_revisions_body_sha256`).
- `public.document_working_copies.body_sha256` (`text NOT NULL` with 64-hex check), `asset_ref_ids` (`text[] NOT NULL DEFAULT '{}'`), and `drawing_refs` (`text[] NOT NULL DEFAULT '{}'`), deterministically backfilled and maintained via `document_working_copies_a_precomputed_meta` (adopts Core's transaction-local `docfabric.precomputed_wc_meta` digest/ref fingerprint when matched, otherwise recomputes authoritatively from `NEW.body`).
- `public.compute_working_copy_unapproved_changes()`: upgraded to `O(1)` comparison over `(title, audience, body_sha256)` against the approved `document_revisions` row (preserving `TRUE` when unapproved or missing).
- `public.core_track_document_wc_asset_references()` & `public.core_track_document_wc_drawing_references()`: lightweight reference synchronization on `document_working_copies` comparing `OLD` vs `NEW` reference arrays and performing `FOR KEY SHARE`, retired-asset tombstone guards, and reference ledger updates only when referenced IDs actually change.
- Physical storage tuning on `public.document_working_copies` (`fillfactor = 75` and tighter table/TOAST `autovacuum` thresholds).

## 0012 — Admin chunk projection delay queue (`0012_admin_chunk_projection_queue.sql`)

Forward `0012_admin_chunk_projection_queue.sql` (`P8-T031`) preserves `0001_core.sql` through `0011_space_folder_labels.sql` byte-for-byte and brings the manifest to **12 migrations / 149 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no `z_core_change` trigger added). It adds:

- `public.admin_chunk_projection_queue`: durable `(project_id, entity_kind, entity_id, locale)` coalescing delay queue for admin AI semantic chunk projection (`dirty_version`, `first_dirty_at`, `last_dirty_at`, `available_at`, `attempts`, `last_error`, `last_event_id`, intentionally without `projects`/`outbox_events` foreign keys so high-concurrency draft coalescing and `FOR UPDATE SKIP LOCKED` claims stay lock-free against parent rows), plus `admin_chunk_projection_queue_due_idx` and `admin_chunk_projection_queue_project_idx`.

## 0011 — Space folder localized labels (`0011_space_folder_labels.sql`)

Forward `0011_space_folder_labels.sql` preserves `0001_core.sql` through `0010_cleanup_tombstones_and_indexes.sql` byte-for-byte and brings the manifest to **11 migrations / 148 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no tables or triggers added). It adds:

- `public.space_nodes.labels`: `jsonb NOT NULL DEFAULT '{}'::jsonb` storing per-locale folder display names (`{ "<locale>": "<name>" }`), constrained by `space_nodes_labels_check` (`jsonb_typeof(labels) = 'object'` and `labels = '{}'::jsonb` for non-folder nodes).

## 0010 — Cleanup tombstones and operational history indexes (`0010_cleanup_tombstones_and_indexes.sql`)

Forward `0010_cleanup_tombstones_and_indexes.sql` (`P8-T028`) preserves `0001_core.sql` through `0009_ai_job_translation_checkpoint.sql` byte-for-byte and brings the manifest to **10 migrations / 148 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no `z_core_change` trigger added). It adds:

- `public.object_cleanup_tombstones`: durable retry tombstones (`object_key`, `source_kind` in `'drawing'`|`'transfer'`, `attempts`, `last_error`, `available_at`) for drawing/transfer object deletions executed strictly outside DB transactions.
- 13 `completed_at` indexes on the remaining idempotency `*_requests` tables (`faq_requests`, `publication_{activation,build,create,rollback}_requests`, `site_{audience_confirmation,create,deactivate,entrypoint_create,preview,runtime_create}_requests`, `snippet_requests`, `webhook_subscription_create_requests`).
- `auth_sessions_revoked_expiry` partial index (`revoked_at` where not null) and `search_query_metrics_occurred_at_idx` leading `(occurred_at)` index for history/analytics retention sweeps.

## 0009 — AI translation checkpoint and token billing ledger (`0009_ai_job_translation_checkpoint.sql`)

Forward `0009_ai_job_translation_checkpoint.sql` (Wave 4 `P8-T023`; originally authored as `0008`, renumbered when merged after `P8-T022`) preserves `0001_core.sql` through `0008_analytics_incremental_and_cleanup_indexes.sql` byte-for-byte and brings the manifest to **9 migrations / 147 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no tables or triggers added). It adds two columns to `ai_jobs` so a worker that loses its lease or restarts can resume after the last completed batch without re-billing the whole document:

- `checkpoint_payload jsonb` with a `jsonb_typeof(...) = 'object'` check (nullable while no batch is durable).
- `billed_prompt_tokens bigint NOT NULL DEFAULT 0` with a `>= 0` check, accumulated batch-by-batch in the same fee ledger.

## 0008 — Analytics dirty-day ledger and retention indexes (`0008_analytics_incremental_and_cleanup_indexes.sql`)

Forward `0008_analytics_incremental_and_cleanup_indexes.sql` (Wave 4 `P8-T022`) preserves `0001_core.sql` through `0007_perf_indexes_and_projections.sql` byte-for-byte and brings the manifest to **9 migrations / 147 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no `z_core_change` trigger added). It adds:

- `public.analytics_event_days` (one row per UTC day with `page_views`/`feedback`/`searches` flags and `marked_at`). Both analytics writers and the search metric writer upsert the marker in the same statement as the detail insert, so the hourly retention job recomputes only changed days plus the current/previous day and never scans the whole 90-day raw window. The marker is cleared in the same short transaction that rewrites the day, conditional on `marked_at`, so a concurrent event or a crash re-marks the day instead of losing it.
- `search_query_metrics_reader_site_time` partial index (`site_id, occurred_at` where `surface='reader'`), `analytics_feedback_votes_site_created` (`site_id, created_at`), `outbox_events_processed` partial index (`processed_at` where not null), and `ai_usage_events_created` (`created_at`) for the current-day report reads and the batched retention deletes.
- `core_change_immutable()` relaxation: deleting an already-`processed` outbox row is allowed only inside a transaction that opts in with `set_config('docfabric.purge_processed_outbox','true',true)`. `core_change_audit`, unprocessed envelopes, and ordinary DELETEs/UPDATEs remain immutable.

## 0007 — Performance indexes and precomputed projections (`0007_perf_indexes_and_projections.sql`)

Forward `0007_perf_indexes_and_projections.sql` (Wave 1 `P8-T013`) preserves `0001_core.sql` through `0006_document_expiry_indexes.sql` byte-for-byte and brings the manifest to **7 migrations / 146 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no tables added, no `z_core_change` triggers added). It adds:

- Precomputed `documents.updated_at timestamptz NOT NULL DEFAULT now()` backfilled from `GREATEST(created_at, MAX(document_working_copies.updated_at))` and maintained in place via `BEFORE UPDATE` trigger `documents_touch_updated_at` (`touch_document_updated_at()`).
- Precomputed `document_working_copies.has_unapproved_changes boolean NOT NULL DEFAULT true` backfilled from `document_variants`/`document_revisions` and maintained in place via `BEFORE INSERT OR UPDATE` trigger `document_working_copies_unapproved_changes` (`compute_working_copy_unapproved_changes()`), eliminating TOAST body comparisons during document/tree list reads without emitting extra `z_core_change` events.
- 18 missing composite/partial btree indexes across `documents`, `projects`, `faqs`, `snippets`, `outbox_events`, `publication_activations`, `publication_builds`, `site_previews`, `document_annotation_mentions`, `ai_jobs`, `document_transfer_jobs`, `webhook_deliveries`, `asset_versions`, and `space_nodes`, plus the 3 missing `expires_at` indexes on `faq_list_snapshots`, `publication_history_list_snapshots`, and `snippet_list_snapshots`.

**Upgrade window (measured 2026-12-13, `P8-T027`).** `0007` runs its two table backfills and 21 non-concurrent `CREATE INDEX` statements inside the runner's single migration transaction, so both backfilled tables stay exclusively locked from their `ALTER TABLE` until commit. On PostgreSQL 17.2 with 6.5KB bodies: a 9.59M-row / 5.26GB / 100k-document database upgraded `0005`→`0009` in **51.1s** (`0007` 48.2s, WAL ~480MB); a 1.92M-row / 20k-document database in **6.0s** (WAL ~96MB). A 200ms continuous sampler saw lock waiters in 255/261 samples (max 5 concurrent); old-instance document reads and draft writes were cancelled by their 10s `lock_timeout` (`55P03`), while reads of the other tables stayed at ~20ms P99. A long read transaction on `documents` makes `ALTER TABLE` queue and later ordinary reads queue behind it; with `lock_timeout=5s` the upgrade fails after 5.0s and rolls back cleanly (`schema_migrations` unchanged, no column/index residue). The migration file is frozen (checksums of applied migrations never change), so the operational answer is an explicit downtime window — see [deploy/README.md](../../deploy/README.md#升级停机窗口0005--0009). A future zero-downtime upgrade would need a new forward migration (or a runner that supports statements outside the transaction), not an edit to `0007`.

## 0006 — Document expiry/review scan indexes (`0006_document_expiry_indexes.sql`)

Forward `0006_document_expiry_indexes.sql` (perf-bugfix batch 3) preserves `0001_core.sql` through `0005_outbound_webhooks.sql` byte-for-byte and brings the manifest to **6 migrations / 146 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no tables, columns or triggers added). It adds two partial btree indexes backing the daily worker expiry scan (`EmitDocumentExpiryEvents` in `internal/worker/webhook_expiry.go`), whose `review_date` / `expiration_date` due-window predicate previously forced a full `documents` scan:

- `documents_expiration_due_idx` on `documents (expiration_date)` `WHERE deleted_at IS NULL AND expiration_date IS NOT NULL`.
- `documents_review_due_idx` on `documents (review_date)` `WHERE deleted_at IS NULL AND review_date IS NOT NULL`.

## 0005 — Outbound webhooks and notification delivery (`0005_outbound_webhooks.sql`)

Forward `0005_outbound_webhooks.sql` (P3-T064 / ADR-071) preserves `0001_core.sql`, `0002_drawings.sql`, `0003_site_seo_and_redirects.sql`, and `0004_mcp_and_token_scopes.sql` byte-for-byte and brings the manifest to **5 migrations / 146 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no new `z_core_change` triggers). It adds:

- `public.notification_smtp_settings`: Organization-scoped 1:1 SMTP server for the email notification channel (`host` ≤ 255, `port` 1..65535, optional `username`/`password_encrypted` that must appear together, `from_address` ≤ 320, optional `from_name`, closed `security IN ('starttls','tls','none')`, `enabled` default `false`, `metadata_version`). Missing rows read as authoritative defaults.
- `public.webhook_subscriptions`: Organization-level (`project_id IS NULL`) or project-level (`project_id` + composite FK to `projects(id, organization_id)`) subscriptions with a closed `channel IN ('webhook','feishu','wecom','dingtalk','slack','smtp')`, channel-consistent `target_url`/`recipients` pairing, `event_filters jsonb` (`{"business": [...], "raw": bool}`), optional sealed `secret_encrypted` (`v1.<nonce>.<ct>` shape) with `secret_prefix` mask, `enabled`, and `metadata_version`.
- `public.webhook_deliveries`: At-least-once delivery queue with `UNIQUE (subscription_id, event_id)` fan-out idempotency, closed `event_type IN ('notification.event.v1','core.change.v1')`, `event_kind` pairing for business events, `state IN ('pending','succeeded','dead')`, attempts/backoff columns (`attempts`, `max_attempts`, `available_at`, `last_attempt_at`, `completed_at`), `response_status`, closed `error_code` set, masked `error_message` ≤ 1000, `duration_ms`, `is_test` + `triggered_by_user_id`, and partial indexes for the pending queue and per-scope history.
- `public.webhook_subscription_create_requests`: 24-hour idempotency ledger of subscription creation, keyed by `(principal_id, organization_id, request_key)` and cascading away with the subscription it created. A replay re-reads the subscription; no plaintext secret is ever stored here.
- `public.webhook_fanout()` + `z_webhook_fanout` (`AFTER INSERT ON outbox_events`): expands every `notification.event.v1` (subscribed business kind) and optionally every `core.change.v1` envelope into delivery rows for the matching organization-level and project-level enabled subscriptions in the same transaction. Rows inserted as already processed are audit-only and are never fanned out.
- `public.core_insert_notification_event(...)` + `z_notify_editorial_documents` / `z_notify_editorial_faqs` / `z_notify_annotation_mentions` / `z_notify_publication_activations`: same-transaction business event emission for editorial submit/approve/return, `@mention` inserts and publication activations; envelopes carry only kind, scope, target, actor display name, title, summary and a console deep link (never bodies or annotation text).
- `public.core_capture_webhook_change()` + `z_webhook_audit_*` triggers: paired transactional audit for subscription create/update/delete, secret rotation, test deliveries, and SMTP settings changes, each operation restricted to the row change it may make. Project-scoped rows land in `outbox_events` as a standard `core.change.v1` envelope with target kind `webhook_subscription` (pre-marked `processed_at`, so the Worker outbox loop never claims them) paired with `core_change_audit`; organization-scoped rows land in `organization_change_outbox` as `core.notification-settings.change.v1` paired with `organization_change_audit`. Both shapes follow `api/events/*.schema.json` and never carry a target URL, a recipient or a secret.
- `public.organization_change_audit` operation whitelist extended with `notification-subscription-{create,update,delete,rotate,test}` and `notification-smtp-settings-update`.

## 0004 — Reader MCP toggle and API token access scopes (`0004_mcp_and_token_scopes.sql`)

Forward `0004_mcp_and_token_scopes.sql` (P3-T050 / ADR-069) preserves `0001_core.sql`, `0002_drawings.sql`, and `0003_site_seo_and_redirects.sql` byte-for-byte and brings the manifest to **4 migrations / 142 public tables including `schema_migrations` / 42 `z_core_change` triggers**. It adds:

- `public.site_distribution_settings.mcp_enabled`: `boolean NOT NULL DEFAULT true` (controls per-site reader `/_mcp` endpoint availability; missing rows default to `true`).
- `public.identity_credentials.access_scope`: `text NOT NULL DEFAULT 'read_write'` with `identity_credentials_access_scope_check` (`IN ('read_only', 'read_write')`), so existing credentials preserve `read_write` while newly issued `read_only` tokens are enforced across `/mcp/v1` and `/api/v1/*`.

## 0003 — Site SEO, real-time redirects and AI-Ready distribution (`0003_site_seo_and_redirects.sql`)

Forward `0003_site_seo_and_redirects.sql` (P3-T044 / ADR-068) preserves `0001_core.sql` and `0002_drawings.sql` byte-for-byte and brings the manifest to **3 migrations / 142 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no new `z_core_change` triggers). It adds:

- `public.site_distribution_settings`: 1:1 Site-scoped (`ON DELETE CASCADE`) distribution policy (`robots_disallow_all`, `robots_extra_rules` <= 4000 chars, `llms_txt_enabled`, `llms_full_txt_enabled`, `llms_full_max_bytes` 65536..10485760 default 2097152, `markdown_endpoints_enabled`, `metadata_version`, timestamps). Existing Sites require zero backfill and read authoritative defaults until first `PUT`.
- `public.site_redirects`: Site-scoped (`ON DELETE CASCADE`) real-time path redirects with `UNIQUE (site_id, source_path)`, closed `status_code IN (301, 302, 307, 308)`, path length/prefix/distinctness bounds, `note` <= 200 chars, nullable `created_by_user_id` (`ON DELETE SET NULL`), and `site_redirects_site_updated_idx` on `(site_id, updated_at DESC, id)`.

## 0002 — Drawing Board tables and reference ledger (`0002_drawings.sql`)

Forward `0002_drawings.sql` (P2-T122 / ADR-064) preserves `0001_core.sql` byte-for-byte and brings the manifest to **2 migrations / 140 public tables including `schema_migrations` / 42 `z_core_change` triggers** (no new `z_core_change` triggers). It adds:

- `public.drawings`: project-scoped drawing identity (`drw_...`), `title` (<= 200 chars), `current_version`, immutable `(id, project_id)` identity guard and archived-Project write guard.
- `public.drawing_revisions`: append-only immutable version snapshots `(drawing_id, version)` with monotonic version trigger, 64-hex SHA-256 and byte-size bounds for `schema.json` (1..4 MiB), `svg` (1..4 MiB) and optional `png` (1..8 MiB), dimensions (1..16384), `extracted_text` (<= 32 KiB), archive guard and cleanup-gated immutability.
- `public.drawing_content_references`, `public.core_drawing_references(jsonb)` and `drawing_references` triggers across Document/Snippet/FAQ WorkingCopies & Revisions, `publications` and `publication_faq_payloads`.

---

### Pre-Release Historical Migration Notes (0001–0070, Archived Reference)

## Space cover image asset

Forward `0070_space_cover_image.sql` preserves 0001–0069 byte-for-byte and brings the manifest to **70 migrations / 137 public tables / 42 `z_core_change` triggers**. It adds nullable `cover_image_asset_id core_id` to `public.spaces` and backfills `coverImageAssetId` onto active `space_list_snapshots` entries.

## Space EPUB export job type

Forward `0069_transfer_job_epub.sql` preserves 0001–0068 byte-for-byte and brings the manifest to **69 migrations / 137 public tables / 42 `z_core_change` triggers**. It extends `document_transfer_jobs_job_type_check` and `document_transfer_jobs_direction_type_check` on `document_transfer_jobs` to admit `export_space_epub` under `direction = 'export'`.

## Document inline annotations and comments (P2-T115)

Forward `0068_document_annotations.sql` preserves 0001–0067 byte-for-byte and brings the manifest to **68 migrations / 137 public tables / 42 `z_core_change` triggers**. It adds three purely external annotation tables (`document_annotation_threads`, `document_annotation_comments`, `document_annotation_mentions`) scoped to `(document_id, locale)` (referencing `document_variants` with `ON DELETE CASCADE`) without modifying `KDoc V1`, `document_working_copies`, or `document_revisions`. `document_annotation_threads` enforces closed `status` (`open`/`resolved`) paired with `resolved_at`/`resolved_by_user_id`, closed `anchor_kind` (`text_range`/`block`), object-only JSONB `anchor_payload`/`anchor_context`, non-negative `comment_count`, soft-delete `deleted_at`, and filtered doc/project indexes. `document_annotation_comments` enforces `1..4000` trimmed body length, a partial unique index `(thread_id) WHERE is_root = true` guaranteeing one root comment per thread, and chronological order `(thread_id, created_at ASC, id ASC)`. `document_annotation_mentions` keys explicit `@mentions` by `(comment_id, mentioned_user_id)` with `read_at` and an inbox index `(mentioned_user_id, project_id, read_at, created_at DESC)`. None of the three tables register `z_core_change` triggers, ensuring zero search/publication projection contamination. See [ADR-062](../../docs/adr/ADR-062-document-inline-annotations-and-comments.md) D2.

## Derived Mermaid render cache

Forward `0067_mermaid_render_cache.sql` preserves 0001–0066 byte-for-byte and brings the manifest to **67 migrations / 134 public tables / 42 `z_core_change` triggers**. It adds `mermaid_render_cache`, keyed by `(project_id, code_sha256)`, storing object-storage references (`object_key`, `media_type = 'image/png'`, `byte_size` `1..8 MiB`, `width_px`/`height_px` `1..16384`, `image_sha256`, `renderer_version >= 1`) to browser-rendered light-theme PNG diagrams so PDF (Typst) and Word (`.docx`) exports embed rendered graphics without altering KDoc V1 or Project Asset libraries.

## Document transfer jobs (P2-T103)

Forward `0066_document_transfer_jobs.sql` preserves 0001–0065 byte-for-byte and brings the manifest to **66 migrations / 133 public tables / 42 `z_core_change` triggers**. It adds `document_transfer_jobs`, the single durable job table for the Phase 2 batch P2-E24 export pipeline (and, unchanged, the P2-E25 import pipeline): Organization/Project-scoped rows with `space_id`/`created_by_user_id` set-null references, closed `direction` / `job_type` / `status` enums with the direction-type pair and the import-only `pending_confirm` state enforced together, object-only `input_payload`/`preview_payload`/`result_payload` JSONB slots, all-or-nothing artifact metadata (`artifact_storage_key`, `artifact_media_type`, `artifact_filename`, `artifact_size_bytes >= 0`, `artifact_sha256` as 64 lowercase hex, `expires_at`), progress/attempt boundaries, and `expires_at > created_at`. A succeeded export and an expired job must still reference their artifact so the retention sweep can reclaim the exact object. Three indexes back the only query patterns: Worker claim `(status, available_at)`, Project task page `(project_id, created_at DESC)` and expiry cleanup `(expires_at) WHERE artifact_storage_key IS NOT NULL`. See [ADR-061](../../docs/adr/ADR-061-document-import-export-and-typst-publishing.md) D2.

## Publication snapshot, build history and rollback deletion

Forward `0065_publication_deletion.sql` preserves 0001–0064 byte-for-byte and keeps the manifest at **65 migrations / 132 public tables / 42 `z_core_change` triggers**. It allows dropping `NOT NULL` on `publication_rollbacks.previous_publication_id` / `previous_build_id`, upgrades `core_publication_snapshot_immutable()`, `core_publication_faq_payload_immutable()`, `core_publication_api_payload_immutable()`, `core_publication_build_guard()`, and `core_activation_scope()` to allow controlled `DELETE` (and clearing `previous_*` / `retry_of` pointers) when `docfabric.publication_delete_confirmed = 'true'` for non-active, non-running records, and upgrades `publications` / `publication_faq_payloads` `asset_references` triggers to `AFTER INSERT OR DELETE` to release orphan asset references upon snapshot deletion.

## P9-T007 Chunk embedding cache and projection inbox

Forward `0064_ai_embedding_chunks.sql` preserves 0001–0063 byte-for-byte and brings the manifest to **64 migrations / 132 public tables / 42 `z_core_change` triggers**. It adds `ai_chunk_embedding_cache` (PK `(organization_id, embedding_model_key, content_hash)` with `dimensions` `1..32768` and `cardinality(vector) = dimensions` check for deduplicated vector caching) and `ai_chunk_projection_inbox` (PK `(consumer, event_id)`, tracking `attempts`, `last_error`, `available_at`, and `processed_at`, intentionally without an `outbox_events` foreign key to prevent `FOR UPDATE` self-deadlock). See [ADR-059](../../docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md) D6.

## P2-T086 Content two-stage deletion and trash

Forward `0063_content_deletion_and_trash.sql` preserves 0001–0062 byte-for-byte and keeps the manifest at **63 migrations / 130 public tables / 42 `z_core_change` triggers**. It adds soft-delete columns (`deleted_at`, `deleted_by`, paired NULL `CHECK`s, partial trash indexes, and `documents.deleted_from_parent_node_id`) on `documents`, `document_variants`, `faqs`, `faq_variants`, and `api_definitions`; replaces `documents_space_slug_key` and `api_definitions_project_id_slug_key` with partial unique indexes over `WHERE deleted_at IS NULL`; updates the five immutability triggers (`core_document_revision_immutable`, `immutable_editorial_decision`, `core_faq_revision_immutable`, `immutable_faq_editorial_decision`, `core_api_definition_revision_immutable`) to permit `DELETE` only when `docfabric.purge_confirmed = 'true'` and the owning entity/variant is trashed; updates `faq_archive_guard()` and `core_api_definition_guard()` to allow trashing, restoring/reopening, and purging archived FAQ variants and archived API definitions (including restore slug reallocation); updates `core_space_node_hierarchy()`, `core_site_source_scope()`, and `core_site_navigation_shape()` to reject trashed documents/APIs; drops the `publication_api_payloads` foreign key to `api_definition_revisions` in favor of a `BEFORE INSERT` guard (`publication_api_payloads_target_guard`) so historical snapshots survive source API purge; and upgrades `document_revisions` / `faq_revisions` `asset_references` triggers to `AFTER INSERT OR DELETE` to release orphan asset references upon purge without touching `publications` or `publication_faq_payloads`. See [ADR-060](../../docs/adr/ADR-060-content-deletion-trash-and-force-unbind.md).

## P9-T001 Phase 9 AI foundation

Forward `0062_ai_foundation.sql` preserves 0001–0061 byte-for-byte and brings the manifest to **62 migrations / 130 public tables / 42 `z_core_change` triggers**. It adds `organization_ai_settings` (default `enabled=false`, closed JSONB config slots `chat_config`/`embedding_config`/`vision_config` with encrypted `*_api_key_encrypted bytea` columns, `metadata_version`, and trigger `organization_ai_settings_shape` / `core_organization_ai_settings_shape()` enforcing closed keys and parameter bounds), `project_ai_settings` (`authoring_enabled` and `knowledge_assistant_enabled` both default `false`), `site_ai_settings` (`hybrid_search_enabled` and `reader_qa_enabled` default `false`, `rate_limit_rpm` default `20` CHECK `1..120`), generic async `ai_jobs` (`job_type` CHECK including `translate_variant` and Phase 2 reserved types, `status` CHECK, `(status, available_at)` and `(project_id, created_at DESC)` indexes), and zero-content metering table `ai_usage_events` (`(organization_id, created_at)` index, no prompt/body/answer text columns). See [ADR-059](../../docs/adr/ADR-059-ai-authoring-translation-and-rag-knowledge-assistant.md).

## P3-T038 Controlled site appearance

Forward `0061_site_appearance.sql` preserves 0001–0060 byte-for-byte and brings the manifest to **61 migrations / 125 public tables / 42 `z_core_change` triggers**. It adds `site_theme.appearance jsonb NOT NULL DEFAULT '{}'::jsonb` and installs `core_site_appearance_shape()` (plus helpers `core_site_appearance_url_safe()` and `core_site_appearance_links_valid()`) as `BEFORE INSERT OR UPDATE ON site_theme`, enforcing closed top-level/nested keys, `colorMode`/`homeMode`/`contentWidth` enums, safe relative (`/`, not `//`) or `http(s)://` URLs, string length caps, and array bounds (`headerLinks <= 5`, `hero.quickTopics <= 6`, `footer.columns <= 2`, column `links <= 6`) while keeping `core_site_theme_shape()` 8-token validation intact and existing rows lossless (`'{}'::jsonb`). See [ADR-058](../../docs/adr/ADR-058-site-templates-appearance-and-reader-ux.md).

## P2-T080 Product version retirement

Forward `0060_retire_product_versions.sql` preserves 0001–0059 and brings the manifest to **60 migrations / 125 public tables / 42 `z_core_change` triggers**. It strips `productVersionId` from `sites.draft` JSONB without triggering synthetic `core_capture_change()` events, drops `projects.default_product_version_id` (and its composite foreign key) and `applicable_product_version_ids` from `document_working_copies`, `document_revisions`, `faq_working_copies`, `faq_revisions`, and `api_definitions` (DDL bypasses row-level immutable triggers so historical revisions stay intact), rebuilds `search_query_metrics_reader_filters` without `product_version_filter` before dropping the column, and drops `project_version_create_requests`, `project_version_list_snapshots`, `project_versions` (removing its `z_core_change` trigger) and `core_version_status`. Historical `publications.manifest`, `outbox_events`, and `core_change_audit` remain immutable and untouched. See [ADR-057](../../docs/adr/ADR-057-retire-product-versions-and-publication-v3.md).

## P2-T074 Space unified tree and Collection retirement

Forward `0059_space_unified_tree.sql` preserves 0001–0058 and brings the manifest to **59 migrations / 128 public tables** (retiring 4 Collection tables and adding 4 unified-tree/idempotency tables). It adds `space_nodes` (`kind IN ('folder', 'document')`, single same-Space parent, dense 1-based sibling `position`, `UNIQUE(document_id)` and `id = document_id` for documents, Space-unique folder `slug`), the `core_space_node_hierarchy()` trigger forbidding placing any `folder` under a `document`, and 24-hour durable replay tables (`space_folder_create_requests`, `document_duplicate_requests`, `document_variant_create_requests`). Existing `collections` migrate losslessly as `folder` nodes, `documents` attach to their primary or first `collection_documents` parent (or root) with densely renumbered positions, `site_sources`/`site_navigation` rewrite `collection` entries in-place to `subtree` (`rootNodeId`), `core_site_source_scope()` / `core_site_navigation_shape()` / `core_capture_change()` are replaced without emitting spurious backfill events, and `collection_documents`, `collection_create_requests`, `collection_list_snapshots`, and `collections` are dropped. See [ADR-056](../../docs/adr/ADR-056-space-unified-tree-and-authoring.md).

## P3-T033 publication reference diagnostics

0057 preserves 0001–0056 and brings the manifest to **57 migrations / 128 tables**. `publication_reference_diagnostics` stores one immutable row per Publication snapshot with the build-time document link / excerpt resolution findings (`items` JSON array + `truncated`); the existing `core_publication_snapshot_immutable` trigger blocks any rewrite. The table is a publisher-only read model reached through the authenticated Publication detail operation; the manifest remains the only reader input and no target identity is stored for masked targets. See [P3-T033](../../docs/issues/phase-3/P3-T033.md).

## P3-T002 Site content sources

0017 preserves 0001–0016 and brings the manifest to **17 migrations / 48 tables**. `site_sources` stores one replaceable JSON source list per Site (`{kind,label,spaceId,collectionId}`, at most 20, Space/Collection scopes only). A scope trigger rejects duplicates and out-of-Space/out-of-Project references so even trusted direct SQL cannot park illegal configuration; `core_capture_change` is replaced additively with a `site_sources` branch (site_id-keyed identity) and the same metadata-only event/audit pairing applies. Resolution stores nothing and recomputes from current document state. See ADR-021.

## P3-T001 Site storage

0016 preserves 0001–0015 and brings the manifest to **16 migrations / 47 tables**. Project-owned `sites` holds replaceable draft JSON and a separate current Publication pointer; no permanent Site type or Space ownership exists. `project_site_pins` accepts at most three unique same-Project identities. Durable Site creation replay and fixed-expiry list snapshots use separate tables. Site identity/Project cannot be reassigned. Two new source triggers use the established metadata-only event/audit producer. HTTP authorization, draft semantic validation, strong ETags and archive freeze are verified through real Core integration; see ADR-020.

## P1-T011 forward Core event/audit migration

0015 preserves all fourteen predecessor SQL files and brings the manifest to
**15 migrations / 43 tables**. Eighteen allowlisted Core business row producers
insert private `core.change.v1` notifications and paired immutable
`core_change_audit` rows in the authenticated request transaction. Event envelope
columns/payload and audit rows reject ordinary modification; Worker retry/status
bookkeeping remains writable. Trusted SQL without request context is outside this
producer; this is not universal database auditing. No backfill or business handler
is installed. See [the formal contract](../../api/events/README.md) and
[ADR-019](../../docs/adr/ADR-019-core-change-events-audit.md).

## P1-T008 forward Snippet migration

0014 preserves all thirteen predecessor SQL files. The manifest now has **14
migrations / 42 tables**: snippet_working_copies, snippet_requests and
snippet_list_snapshots add independent drafts, atomic 24h POST replay and durable
15-minute permission-bound pagination. Identity/Project/terminal archive guards,
revision allocation locks, metadata rotation and exact approved draft-basis checks
complement the existing 0003 immutable body/paired terminal approval triggers.
API permission/archive and KDoc reference validation belong to the Core service;
the migration alone does not prove business acceptance. See ADR-018 and T008.

## P1-T007 forward Asset version migration

Forward `0013_asset_versions.sql` brings **13 versions / 39 tables**. It gives
`assets` a per-write `metadata_version` token (existing rows start at
`migrated`), makes the Asset identity/Project immutable, allocates
`asset_versions.version` as exactly the current maximum plus one per Asset
(duplicate, skip and backfill are rejected before the primary key) and rotates
the owning Asset's token after every appended version so a stale If-Match on
the Asset representation fails. It adds `asset_create_requests` and
`asset_version_create_requests` (24-hour durable exact replay of `createAsset`
and `replaceAsset`) plus `asset_list_snapshots`/`asset_version_list_snapshots`
(15-minute permission-generation-bound cursors). Object bytes never enter the
database: `object_key` names a version-specific key in S3-compatible storage,
written before the metadata commit and deleted again when that commit fails
([ADR-017](../../docs/adr/ADR-017-asset-versions.md)). The twelve previous
migrations stay byte-identical; the 0003 `asset_versions` immutability trigger
keeps protecting history.

## P1-T006 forward Revision and editorial migration

Forward `0012_revision_editorial.sql` brings **12 versions / 35 tables**.
It adds append-only exact editorial decisions, transactional 24-hour request
replays, 15-minute revision-list snapshots and editorial nonce/metadata rotation.
The previous eleven migrations stay byte-identical. Approved-pointer rotation
continues through 0011; no existing Revision or decision can be ordinarily rewritten.

## P1-T005 forward WorkingCopy context migration

The manifest now has **11 versions / 32 tables**. Forward
`0011_working_copy_context.sql` adds only a trigger/function: an actual approved
Revision pointer change rotates the draft storage nonce and Document metadata
basis, including A→B→A. A no-op pointer update preserves both. No Revision is
created or changed. [ADR-015](../../docs/adr/ADR-015-working-copy-save.md) describes
the real HTTP conditional-save transaction and complete authorized conflict context.

## P1-T004 forward Document protocol migration

`0010_document_protocol.sql` adds `document_create_requests` (24h atomic replay)
and `document_list_snapshots` (15m scoped permission-bound management snapshots).
Domain identity, same-Space membership and unique Locale reuse 0001 constraints;
no old migration is changed. The manifest now has 10 versions and 32 tables.
Creation validates formal KDoc and same-Project applicability/Owner in its HTTP
transaction; the database JSONB columns alone do not enforce those service rules.
See [ADR-014](../../docs/adr/ADR-014-document-creation-management.md).

P1-T001 adds `0005_identity_projects.sql` without changing 0001–0004: explicit
Organization memberships, expiring/revocable hashed bearer credentials, atomic
Project creation results and list snapshot handles. There are now 24 public tables
including migration history. Organization and Project membership mutations advance
the Organization permission generation; Project organization ownership is immutable.
Existing rows survive upgrade, but historical project membership does not silently
create Organization membership. See [ADR-009](../../docs/adr/ADR-009-initial-identity.md)
and `pnpm core:integration` for runtime authorization and real upgrade evidence.

This is the Core storage foundation, with ordered migrations and a checksummed
`public.schema_migrations` ledger. It is not a service or a Phase 0 exit approval.

## Run and reproduce

From the repository root, `pnpm db:smoke` starts the exact PostgreSQL 17.2 image
digest in [manifest.json](manifest.json), without network, host ports or host data
mounts. It waits for PostgreSQL, verifies an empty database, applies every manifest
migration, checks replay/drift/rollback and storage round trips, and removes its
container and anonymous volume in `finally`. Docker is required. No production
database is used. The existing local image was inspected before selection; its
digest fixes both server and bundled psql. This is a reproducibility baseline, not
a deployment image recommendation. No new npm or Go dependency was needed; package
lockfiles are unchanged.

`pnpm db:constraints` (P0-T013) applies the same image controls to two databases in
one disposable container: a fresh empty database taking the full ordered set, and
an upgrade database that first applies the delivered T012 prefix (0001–0002,
pinned explicitly since the manifest grew past 0003) and then upgrades through
the full ordered set. Both databases then run the identical
positive and negative acceptance suite described below.

For a separately prepared PostgreSQL database, use `PGDATABASE=your_database
PGHOST=your_host PGUSER=your_user pnpm db:migrate` with psql available. Alternatively
set `DOCFABRIC_DB_CONTAINER` to an existing PostgreSQL container (psql as postgres);
set `PGDATABASE` for its database name. Credentials stay in standard libpq environment
or `.pgpass`, never command arguments or repository files. `db:migrate` defaults to
the deliberately named `docfabric_migration_smoke` database; it never creates a DB.

The runner uses [psql ON_ERROR_STOP](https://www.postgresql.org/docs/17/app-psql.html),
one transaction and a transaction advisory lock. SQL and history commit together.
An unchanged applied prefix is skipped; checksum/name drift, unknown history and
gaps fail before DDL. Missing/unowned/unordered/empty input fails before connection.
There is no automatic down/reset: add a reviewed forward migration. Repository SQL
is trusted reviewed code; manifest names and transaction/psql controls are checked.

## Parent-plan coverage

| Parent table            | Stored identity / relationships                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| organizations           | Organization identity; Project is a separate child scope                                                                                               |
| users                   | Principal identity; no guessed authentication provider                                                                                                 |
| projects                | Organization FK, lifecycle, default Locale, nullable same-Project default product version, metadata token                                              |
| project_versions        | Product versions, distinct from content and API revisions                                                                                              |
| spaces                  | Exactly one Project, independent of Sites, lifecycle, per-write metadata concurrency token (0007)                                                      |
| collections             | Same-Space organization only; no ACL or publication navigation; nullable same-Space parent, dense sibling position and per-write metadata token (0008) |
| collection_documents    | Existing identity membership, same Space composite FKs, optional single Primary                                                                        |
| documents               | One non-null Space, same Project composite FK, optional owner, metadata token                                                                          |
| document_variants       | Document/Locale key, editorial state, nullable exact approved/review Revision FKs                                                                      |
| document_working_copies | Mutable KDoc JSONB, title, Audience, explicit applicable-version snapshot, opaque version token                                                        |
| document_revisions      | Exact Document/Locale/revision_no key, saved-source token, complete content/metadata snapshot                                                          |
| assets                  | Project-owned asset identity, library default AltText and per-write metadata token (0013)                                                              |
| asset_versions          | Exact Asset/version key, unique version-specific object key, MIME/size/digest; older versions retained, allocation max+1 (0013)                        |
| snippets                | Project-owned reuse identity                                                                                                                           |
| snippet_revisions       | Exact Snippet/revision/Locale key and KDoc; nullable paired approval actor/time                                                                        |
| outbox_events           | Project/aggregate/event type/payload, retry and processing fields plus `last_error` (0004); the worker lives in `backend/internal/worker`              |

Only three additional domain tables are necessary: `project_memberships`,
`space_role_grants`, `document_role_grants`. Each stores a direct user/role input.
The enum contains only administrator/editor/reviewer/viewer. No role implies an
action grant; a site responsible person is a future Site relation, not a fifth role.
Organization roles are not silently Project memberships. Effective permissions,
inheritance/removal behavior, last-admin protection, deny exceptions and action
evaluation remain Phase 1 design/implementation. These tables do not freeze a
complete permission policy; Document direct grants represent explicit exceptions
as inputs, not a denial or effective-access cache. Collections carry no grants.

`schema_migrations` is migration infrastructure, giving 20 public tables in total.
`0003_data_constraints.sql` adds no tables; it appends the storage-level invariants:

- `document_variants` row CHECKs tie editorial states to their exact targets:
  `in_review` requires `review_revision`, `approved` requires `approved_revision`.
  The reverse direction is deliberately open (a draft may already name a review
  target), because state transitions are a Phase 1 service concern.
- `document_revisions` and `asset_versions` reject ordinary UPDATE and DELETE
  outright: saved history, complete snapshots and pinned Asset versions are
  immutable at the storage layer.
- `snippet_revisions` rejects DELETE, keeps identity/body/created_at immutable on
  UPDATE, and allows the paired `(approved_at, approved_by)` to move only once
  from NULL to set — approval is terminal, matching Publication's exact
  `(snippetId, revision, locale)` bindings.
- Monotonic allocation: `document_revisions.revision_no` must be exactly the
  current maximum + 1 per `(document_id, locale)`; a `snippet_revisions` row must
  either open revision maximum + 1 for its snippet or add one more locale snapshot
  to the current maximum revision. Backfilling older snippet revisions and
  skipping or repeating numbers are rejected; concurrent allocators still collide
  on the primary key, which remains the final uniqueness arbiter.

The plpgsql block `BEGIN` keyword shares its line with the dollar-quote opener on
purpose: the migration runner conservatively rejects any line-leading or
post-semicolon `BEGIN` as transaction control, and the constraint migrations keep
that delivered guard untouched instead of relaxing it. Exceptional maintenance
that must bypass these guards requires an explicit reviewed forward migration.

`0004_outbox_worker.sql` (P0-T015) is such a forward migration: it adds
`outbox_events.last_error` — the most recent failure reason the worker records
on each failed attempt, cleared on success — and nothing else. The delivered
0001–0003 bytes are untouched; dead-letter state stays derived
(`processed_at IS NULL AND attempts >= cap`) rather than a new status column.

## Contract mapping and deferred enforcement

IDs and Locale/token/revision ranges match OpenAPI 0.2.0; IDs are text, not forced
UUIDs. Locale casing normalization is a producer responsibility, as in the formal
contract. Since P1-T005, storage `version` is a random nonce used with the full
representation, principal and effective role to derive the opaque wire
`workingCopyVersion` (ADR-015); it is not an integer counter or Revision. Saves
and approval-context changes rotate the nonce; ETag quotes the exposed token.
Future `source_working_copy_version` must record that same unquoted exposed token,
not the raw nonce. Metadata tokens are separate representations.
`expectedApprovedRevision` is comparison input, not a replacement lock or new column.
Current approved/review targets are exact same-Document/Locale FKs, never “latest”.

Applicable product versions are explicit JSONB arrays in both draft and Revision,
matching the wire snapshot. The service must validate unique IDs and same-Project
version existence in a transaction; these arrays have no SQL default derived from
the Project. JSONB body shape checks are not KDoc validation: use the existing
formal validator. Embedded Snippet/Asset reference existence, approval, scope and
cycle checks remain business validation. Snippet revision rows are keyed by
`(snippet_id, revision_no, locale)`, matching Publication `(snippetId, revision, locale)`
bindings so a given Snippet revision can hold localized snapshots across locales. No
mutable “current body” replaces historic Snippet/Asset rows. Asset object keys must
remain version-specific; default AltText is copied/overridden into future resolved
snapshots, and cannot change an existing Publication.

No trigger creates a Revision on draft save, approves on submission, or publishes
on approval. No Site/Publication/Active pointer/auto-activation column, FAQ fake
Space or API document-review state is introduced. FAQ and API remain independent
Project sources; DefinitionRevision tables belong to their later tasks. Renderer
receives Publication packages and does not connect to this database.

P0-T013 delivers the systematic negative data-constraint acceptance, monotonic
revision allocation, and ordinary UPDATE/DELETE protection for immutable
Revision/Snippet/Asset history listed above; `pnpm db:constraints` proves them on
both a fresh database and a T012 upgrade. WorkingCopy optimistic concurrency is
proven as the minimal data-access pattern — save with `WHERE ... AND version =
<expected>` affecting exactly one row, stale tokens affecting zero — but rotating
tokens per representation and mapping conflicts onto the formal problem+json/412
protocol remains the service's job. No cascading deletion is enabled. Phase 1/3
must still enforce archive write rejection, authorization masking before
conflicts, exact review/approval decisions, future-only defaults and genuine
transactional concurrency through real service transactions. Review decision
audit history is a later workflow concern; the nullable variant pointers are not
that history. Cursor snapshots and 24-hour POST idempotency storage are likewise
unimplemented service obligations. No probe here proves ACL, archive enforcement,
concurrent requests, durable replay or publication atomicity.

Architecture: [ADR index](../../docs/adr/README.md),
[OpenAPI protocol](../../api/PROTOCOL.md),
[parent plan](../../docs/plans/PHASE-0.md#p0-t012-第一批-postgresql-migration).

## P1-T010 forward permission migration

`0006_effective_permissions.sql` adds Space `inherit/restricted` and Document `inherit/custom` modes with existing rows defaulting to inheritance. It does not create a new table (24 public tables including migration history). Direct grant/mode mutations advance the Organization generation; grant keys and parent scopes are immutable. Project/Organization membership guards prevent removing the last eligible Project administrator, counting only administrators with Organization admission membership. Historical orphaned Projects remain repairable by trusted operators and are not assigned synthetic members. Credential revocation remains available for emergencies. `pnpm core:integration` tests fresh and prior-version migration replay, last-admin rejection and live policy composition; migrations 0001–0005 remain unchanged.

## P1-T003 forward collection structure migration

`0008_collection_structure.sql` gives `collections` a nullable same-Space `parent_id` (root when null), a dense 1-based `position` backfilled per `(space_id, parent_id)` in id order, and a per-write `metadata_version` token starting at `migrated` for existing rows. It adds `collection_create_requests` (24-hour durable exact replay of `createCollection`, scoped to principal + path Space + key) and `collection_list_snapshots` (15-minute permission-generation-bound snapshot cursors for `listCollections`). Sibling renumbering, cycle prevention, membership same-Space validation and archive rejection stay service-transaction obligations (ADR-012); migrations 0001–0007 remain unchanged. `pnpm db:smoke`/`pnpm db:constraints` cover the upgraded 28-table shape on both fresh and upgrade databases.

## P1-T009 forward product version migration

`0009_project_versions.sql` turns `project_versions` into the governed registry: a per-Project unique `key` (backfilled from each row's id, shape-checked to allow identifier forms like `v3.1`), a `core_version_status` of `active`/`maintenance`/`archived` (existing rows start active) and a per-write `metadata_version` token starting at `migrated`. It adds `project_version_create_requests` (24-hour durable exact replay of `createProjectVersion`, scoped to principal + path Project + key) and `project_version_list_snapshots` (15-minute permission-generation-bound snapshot cursors for `listProjectVersions`). One-way status transitions, default-eligibility (an archived version can never be the Project default) and archived-write rejection stay service-transaction obligations (ADR-013); migrations 0001–0008 remain unchanged. `pnpm db:smoke`/`pnpm db:constraints` cover the upgraded 30-table shape on both fresh and upgrade databases.

## P3-T006 build candidates — forward 0021

21 migrations / 58 tables. `publication_builds` records exact snapshot identity,
progress/history, safe failure and retry ancestry; terminal rows and identities
are guarded. `publication_build_artifacts` is write-once metadata for verified S3
ZIP bytes. Build replay/list snapshots and the per-consumer event-ID inbox are
runtime tables. Only queued INSERTs emit Core events/audits. Existing migrations,
immutable publications, Site draft and activation pointer are preserved. See
[ADR-023](../../docs/adr/ADR-023-publication-build-candidates.md).

## 0022 — Site preview contexts (P3-T007)

Forward 0022 adds immutable same-Site/same-Project `site_previews` and 24-hour `site_preview_requests` (22 migrations / 60 tables). Context captures configuration, permission and committed content audit basis without duplicating KDoc/Manifest or mutating drafts. The metadata-only preview producer brings the total to 26 source kinds. Existing 0001–0021 SQL remains byte-for-byte unchanged.

## 0026 — Site serving deactivation (P3-T012)

Forward 0026 (26 migrations / 71 tables) adds `sites.serving_state` (`serving` default, one-way to `deactivated`), the per-Site unique immutable `site_deactivations` record (capturing the exact live head pair at pause time) and 24-hour `site_deactivate_requests` replay storage. Scope triggers bind record/Site/Project/head; the serving-state guard only allows the explicit `site-deactivate` command, requires the record first and admits no restore path. Existing 0001–0025 SQL remains byte-for-byte unchanged. See [ADR-029](../../docs/adr/ADR-029-site-deactivation-archive-reader.md).

## 0037 — Local accounts, console sessions and API tokens (P7-T008/P7-T009)

Forward 0037 (37 migrations / 101 tables) adds global account identity to `users` (`email` lowercased with a partial unique index, Argon2id PHC `password_hash`, `must_change_password`, `status`, `updated_at`), makes `auth_sessions.provider_id` nullable and adds `auth_method`, and adds `auth_login_selections` (five-minute single-use Organization selection after a multi-Organization password login) and `auth_login_throttles` (per-email-hash failure window). `identity_credentials` gains a stable `id`, optional `organization_id`, `name`, `token_prefix` and `created_by`; trusted CLI/bootstrap rows keep the metadata columns NULL and remain global, while console-issued tokens always carry the issuing Organization. Session and token Organization scope is enforced by the service, not by a trigger; existing 0001–0036 SQL remains byte-for-byte unchanged. Password hashes are one-way Argon2id strings; the OIDC AES-GCM key is not reused for passwords. See [ADR-043](../../docs/adr/ADR-043-local-accounts-console-sessions.md). `pnpm db:smoke`/`pnpm db:constraints` cover the upgraded 101-table shape on fresh and upgrade databases and the new identity constraints.

## 0040 — Exact Asset version previews (P2-T037)

Adds `asset_preview_jobs`, `asset_preview_attempts` and
`asset_preview_backfill`. The insert trigger queues new exact versions.
The Worker queues existing versions in bounded batches and maintains
inspection and derived receipts separately from immutable source metadata.
The cleanup journal gains variant and generation-attempt keys. Existing
journal rows keep their original key, attempt history and deletion state.
See [ADR-017](../../docs/adr/ADR-017-asset-versions.md).

## 0047 — Space metadata (P2-T050)

Backfills each Space with an immutable, Project-unique ID-derived slug, empty
description, Customer classification, inherited language and unset maintenance
IDs. It preserves Space identity and existing names, lifecycle, permissions and
content. The migration upgrades retained Space list snapshots and marks old
create-replay rows by leaving their response metadata version null. The new
Core extends those historical replay representations on read. A candidate
snapshot table stores ordered IDs and expiry for paged maintenance choices.
The Team grant and membership generation trigger uses the deleted row's
Organization, including during cascading deletes.
The 47-migration schema has 125 public tables including migration history.
Apply the migration before upgrading Core. See [ADR-050](../../docs/adr/ADR-050-space-organization-settings.md).

## P7-T010 Organization profiles

0048 adds an empty description default and a separate profile metadata version
to `organizations`. The metadata trigger rotates the version only when the name
or description changes. Trusted SQL changes also rotate the profile validator.
Core sets authenticated request context to produce one immutable Organization
event and audit pair in the profile update transaction. The two Organization
tables bring the manifest to **48 migrations / 127 public tables**.
The upgrade preserves existing names, permission generation, sessions and
content and does not backfill events. Apply this forward migration before
enabling the new OpenAPI 0.66.0 endpoints. See
[ADR-050](../../docs/adr/ADR-050-space-organization-settings.md).

## P2-T070 Publication snapshot and build sequence numbers

0049 adds Site-scoped monotonically increasing `snapshot_no` (`publications`) and
`build_no` (`publication_builds`), each with `CHECK (... >= 1)`,
`UNIQUE (site_id, ...)`, and a `BEFORE INSERT` guard under the `sites` row lock.
Existing rows are backfilled `1..N` per `site_id` ordered by `(created_at, id COLLATE "C")`
without touching `manifest`, `effective_theme`, `summary`, or any stored build
artifacts, and without emitting spurious change events. Schema remains **127 public
tables across 49 ordered migrations**. See
[ADR-052](../../docs/adr/ADR-052-entity-id-readability-slugs.md).

## Global usernames and identifier-keyed login throttling

0051 adds an optional, globally unique, lowercase `users.username` (3–32
characters, `[a-z0-9._-]` with alphanumeric ends). Existing rows with an email
are backfilled from the email local part, resolving collisions with `-2`,
`-3`, …; users without an email stay NULL. The password-login throttle column
is renamed from `email_hash` to `identifier_hash` because the counter is now
keyed by the resolved account identity, so email and username attempts share
one lockout bucket. Schema remains **127 public tables across 50 ordered
migrations**. See the 2026-11-19 amendment in
[ADR-043](../../docs/adr/ADR-043-local-accounts-console-sessions.md).
