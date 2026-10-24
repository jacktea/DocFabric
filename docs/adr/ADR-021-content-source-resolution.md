# ADR-021 — Site content sources and locale resolution

- Status: Accepted for P3-T002 implementation
- Date: 2026-10-24
- Basis: approved 2026-10-17 design decisions (rules 5/7), P3-T002 refinement, ADR-003/011/013/016/020 and Publication V1 schema

A Site's sources are draft configuration, not a Publication. This task adds
`getSiteSources`, `replaceSiteSources` and `resolveSiteSources` on
OpenAPI 0.13.0 (34 paths / 59 operations). Space and Collection are the only
source kinds; a Collection source must reference a Collection inside the named
Space of the same Project as the Site. Sources list at most 20 ordered entries,
each `{kind,label,spaceId,collectionId}`; exact duplicates (same kind and
scope) are 422 input errors, while a Collection source overlapping its own
Space source is legal and resolved by identity deduplication. FAQ and API
definition sources stay unopened until Phase 5/6 and are never mocked.
Replacing sources touches only `site_sources` (one row per Site, forward
migration 0017, 17 migrations / 48 tables), requires administrator or the
currently admitted Site owner — the same admission as saving the draft — and
uses that row's own strong ETag (428 missing, 400 malformed, 412 stale) plus
409 on archived Project/Site. It never mutates source WorkingCopies, Spaces,
Collections, variants or the current Publication pointer, and emits one
metadata-only `core.change.v1` event (`site-sources-replace` /
`site_sources`) with paired audit inside the same transaction.

Resolution is a read that recomputes from current state; it stores nothing.
Per source it reports the scope's document-identity count (`candidates`,
0 with an `archivedSpace` flag when the Space is archived — archived Spaces
are excluded from resolution entirely, matching frozen rule 7 and the
Publication schema's `resolution.archivedSpaces`). Across sources, identities
deduplicate: `rawReferences` sums per-source candidates, `dedupedCandidates`
counts the union, so overlapping Space/Collection sources never double-count.
Per enabled target Locale the funnel classifies each identity by consuming
only the exact `approved_revision` pointer and that revision's frozen
`applicable_product_version_ids`: usable (with an explicit `fallback` count
when resolved through the configured `fallbackLocale` under policy
`fallback`), `hiddenMissingLocale`, `hiddenNoApprovedRevision`,
`excludedVersionMismatch` (Site product-version context not in the frozen
revision's applicability; a null context disables the filter) and
`excludedArchivedVariant` (an archived editorial variant is a frozen terminal
and is not re-resolved). The default `hide` policy warns and hides missing
target translations; `fallback` never masquerades — every fallback use is
counted and surfaced. A variant with a usable approval is never excluded
merely because a WorkingCopy exists. Vocabulary deliberately mirrors the
Publication V1 schema (`missing_approved_translation`, `archivedSpaces`,
`fallback-to-default`) so the P3-T005 snapshot generator can reuse this
model without renaming.

Item-level enumeration (which `(documentId, locale, revisionNo)` tuples a
future build pins) is intentionally not exposed here; the preview carries
counts and per-source/per-Locale summaries only. The publication artifact in
P3-T005/P3-T006 re-runs this same model under the build transaction and pins
exact revisions there. Resolution reads stay available on archived Projects
(the exclusion itself must be observable); source writes and reads require
administrator-or-owner admission so restricted-Space scope counts never
reach ordinary members.

Validation: real PostgreSQL/HTTP covers dedup across overlapping sources,
archived-Space exclusion, hide vs fallback policies, no-approval/version/
archived-variant exclusions, WorkingCopy non-exclusion, authorization/403/404,
conditional-write 428/400/412, replay-free full replacement atomicity (no
partial rows, audit or outbox records on rejection), and event pairing.
Browser verification drives the real UI for source configuration, resolution
preview, locale warnings and conflict retention. Self review is explicitly
not independent review.
