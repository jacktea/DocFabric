# ADR-034 — FAQ publication sources, pinned payloads and reader pages

Status: Accepted for P5-T004 implementation, 2026-11-07. Extends
ADR-003/021/022/024/025/026/027/028/029/032/033.

FAQ is a Project-owned identity with independent Locale variants. P5-T001 froze
exact editorial revisions; P5-T002 froze 0..N Project categories; P5-T003
delivered management UI. None of those deliveries may be published by a Site.
P5-T004 starts consuming approved FAQ revisions without changing the meaning of
a Document, a Space or an existing Publication.

## Sources

A Site source of kind `faq_category` selects exactly one Project FAQ category
by opaque `categoryId`. It is an independent source family: it never writes
`space_sources`, never creates a FAQ copy, never enters a Space document pool
and never changes Document/Space semantics. The source label remains authored
display text. Old `space` and `collection` payloads keep their exact shape;
`spaceId`/`collectionId` are null for the FAQ variant and only `categoryId`
carries the scope.

FAQ candidates are the active memberships of the selected category at snapshot
time. Identity dedup across category sources uses `faqId` (never a Locale), so
one FAQ selected by two categories publishes once. A category archived before
generation contributes no candidate and raises the existing
`archived_sources` build warning through the snapshot summary; an existing
Publication keeps its frozen payload. FAQ categories are management and
publishing selection metadata, explicitly not a Site Navigation Folder and not
an ACL.

Uncategorized FAQs are not publishable in V1: no source selects them. The
reader's "all questions" view is the deduplicated union of the selected
categories, not a project-wide FAQ pool, and unselected categories are absent.
This is the explicit product reading required by the frozen "FAQ Category for
publishing selection" design.

## Snapshot resolution

The Publication V1 schema already carries `faqs[]`, `hidden[].kind=faq` and
`navTarget.kind=faq`; no schema byte changes. For every configured target
Locale and every candidate identity the snapshot pins the exact
`approved_revision` when the Locale variant is not archived and the revision's
applicability covers the Site product-version context. Under the explicit
`fallback-to-default` policy a missing target translation may use the default
Locale and is marked `fallback=true`; otherwise the identity is recorded as a
`hiddenFaq` with the only frozen reason `missing_approved_translation` and the
snapshot summary classifies it (missing Locale, no approved revision, version
mismatch, archived variant). Drafts, review targets and unapproved revisions
never enter a snapshot.

Each visible FAQ entry carries scope `project`, `projectId`, `faqId`, exact
`revision`, Locale result, frozen Audience, the revision question as `title`, a
reader `route` and a fixed `payload` resource. FAQ routes are
`<basePath>/<locale>/faq/<opaque-slug>` and participate in the same global route
claim as documents and navigation pages; a collision is a `/routes`
422. The derived FAQ index route `<basePath>/<locale>/faq` is reserved for the
reader and also rejects a document/navigation collision.

The FAQ answer is formal KDoc (ADR-032). Image/attachment references pin the
latest Asset version at generation time exactly like Document bodies; snippet
references pin exact approved revisions in the same Locale and extend the same
snippet closure/cycle rules; document references must resolve to a document
visible in the same target Locale of the same snapshot. No consumer re-resolves
Core or "latest".

FAQ payloads are immutable resources inside the build artifact at
`faqs/<faqId>/r<revision>-<locale>.json`. The payload schema
(`packages/publication-schema/faq-payload.schema.json`) is a closed envelope:
schema/version, project/faq/revision/Locale, question, Audience, applicable
product versions, the KDoc answer, the same four binding arrays as a Document,
and the categories of this Publication that contain the FAQ. Payload bytes,
path and SHA-256 are frozen in the manifest and stored in
`publication_faq_payloads` in the snapshot transaction. The Worker packages
those exact bytes; public reads, activation and rollback verify them; the
Renderer only parses the verified payload.

## Audience risk

A public Site whose pinned content includes any non-Public FAQ Audience is the
same anonymous exposure ADR-003 rule 7 / ADR-025 already governs. The
confirmation report and the exact-set attestation therefore carry either
`documentId` or `faqId` (exactly one) plus Audience; the stored coverage shape
is extended additively by migration 0031 and old `{documentId,audience}` rows
remain valid. The snapshot gate requires every flagged FAQ pair to be covered,
and existing per-document 422 behavior stays unchanged.

## Reader

The Help Center reader renders only the activated Publication's FAQ entries.
The FAQ index page shows the category filter with counts computed from the same
manifest FAQ set, an explicit uncategorized-free aggregate ("all questions"),
fallback badges, empty/no-FAQ states, 768px single column and keyboard paths.
Each FAQ has a detail route rendering the pinned payload through the shared
KDoc renderer. Category filtering and (P5-T005) search operate on the same
Publication; no draft, editorial state, internal storage id or index status is
exposed in reader text. When the current Publication has no FAQ, the FAQ entry
point may present an explicit empty state, never invented content.

## Contract and migration

OpenAPI 0.34.0 is additive: `faq_category` source variant, `faq` resolution
summary, `faqs` snapshot summary and FAQ identity in Audience
exposure/coverage. No operation, event kind or event operation is added; source
edits keep emitting the existing `site-sources-replace` event and snapshots the
existing `publication-snapshot-create` event. Migration 0031 adds one
write-once payload table and extends the Audience coverage shape trigger; the
30 historical migrations, existing tables, the Publication V1 schema, KDoc V1,
Search projection schemas and existing fixtures remain byte-identical.

P5-T004 does not deliver FAQ search/indexing (P5-T005), API publication
(Phase 6), restricted-site authentication (Phase 7), category hierarchy/ACL/restore,
FAQ copies in Spaces or any navigation-folder semantics for categories.
